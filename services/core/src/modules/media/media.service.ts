import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Kysely } from 'kysely';
import { AppError } from '../../common/app-error';
import { loadEnv } from '../../config/env';
import { DB } from '../../db/db.module';
import { Database, MediaTable } from '../../db/schema';
import { StorageService } from './storage.service';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // ảnh; video (chat) thêm ở Bước 4
export const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PURPOSES = ['avatar', 'cover', 'listing', 'chat'] as const;
export type Purpose = (typeof PURPOSES)[number];

const PRESIGN_TTL_SEC = 300;
const PENDING_TTL_SEC = 3600;
const MAX_PENDING_PER_USER = 20;

@Injectable()
export class MediaService {
  private readonly log = new Logger('Media');
  private readonly baseUrl = loadEnv().PUBLIC_MEDIA_BASE_URL.replace(/\/$/, '');

  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly storage: StorageService) {}

  /** Cấp URL PUT có chữ ký vào quarantine. Chưa có gì được tin cho tới khi worker kiểm tra xong. */
  async createUpload(userId: string, input: { purpose: Purpose; contentType: (typeof ALLOWED_TYPES)[number]; size: number }) {
    const { n } = await this.db
      .selectFrom('media')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('owner_id', '=', userId)
      .where('status', '=', 'pending')
      .where('expires_at', '>', new Date())
      .executeTakeFirstOrThrow();
    if (Number(n) >= MAX_PENDING_PER_USER) throw new AppError(429, 'too_many_pending', 'Có quá nhiều tệp đang chờ tải lên, hãy hoàn tất hoặc đợi hết hạn');

    const id = randomUUID();
    const key = `quarantine/${userId}/${id}`;
    const expiresAt = new Date(Date.now() + PENDING_TTL_SEC * 1000);
    await this.db
      .insertInto('media')
      .values({ id, owner_id: userId, purpose: input.purpose, declared_type: input.contentType, declared_size: String(input.size), quarantine_key: key, expires_at: expiresAt })
      .execute();
    const uploadUrl = await this.storage.presignPut(key, input.contentType, input.size, PRESIGN_TTL_SEC);
    return { id, uploadUrl, method: 'PUT' as const, headers: { 'Content-Type': input.contentType }, expiresAt: new Date(Date.now() + PRESIGN_TTL_SEC * 1000) };
  }

  /** Người dùng báo đã PUT xong: xác nhận object tồn tại đúng kích thước đã khai rồi xếp job xử lý. */
  async complete(userId: string, id: string) {
    const m = await this.mustOwn(userId, id);
    if (m.status !== 'pending') throw new AppError(409, 'already_completed', 'Tệp đã được xử lý hoặc đang xử lý');
    if (m.expires_at <= new Date()) throw new AppError(410, 'upload_expired', 'Phiên tải lên đã hết hạn');

    const head = await this.storage.head(this.storage.quarantine, m.quarantine_key);
    if (!head) throw new AppError(409, 'not_uploaded', 'Chưa thấy tệp được tải lên');
    if (head.size !== Number(m.declared_size)) {
      await this.reject(m.id, m.quarantine_key, 'size_mismatch');
      throw new AppError(422, 'size_mismatch', 'Kích thước tệp không khớp với khai báo');
    }
    return this.db.transaction().execute(async (trx) => {
      // Nguyên tử: chỉ một request chuyển được pending -> uploaded.
      const claimed = await trx
        .updateTable('media')
        .set({ status: 'uploaded', uploaded_at: new Date() })
        .where('id', '=', id)
        .where('status', '=', 'pending')
        .returning('id')
        .executeTakeFirst();
      if (!claimed) throw new AppError(409, 'already_completed', 'Tệp đã được xử lý hoặc đang xử lý');
      await trx.insertInto('media_jobs').values({ media_id: id }).onConflict((oc) => oc.column('media_id').doNothing()).execute();
      return { id, status: 'uploaded' as const };
    });
  }

  async get(userId: string, id: string) {
    return this.view(await this.mustOwn(userId, id));
  }

  /** Dùng khi gắn media vào hồ sơ/tin đăng: phải của chính người dùng, đã xử lý xong và đúng mục đích. */
  async assertReady(userId: string, id: string, purpose: Purpose) {
    const m = await this.db.selectFrom('media').selectAll().where('id', '=', id).where('owner_id', '=', userId).executeTakeFirst();
    if (!m || m.status !== 'ready' || m.purpose !== purpose) {
      throw new AppError(422, 'media_not_ready', 'Ảnh không tồn tại, chưa xử lý xong hoặc không đúng loại');
    }
    return m;
  }

  async publicUrls(ids: (string | null)[]): Promise<Map<string, string>> {
    const clean = ids.filter((x): x is string => !!x);
    if (!clean.length) return new Map();
    const rows = await this.db.selectFrom('media').select(['id', 'public_key']).where('id', 'in', clean).where('status', '=', 'ready').execute();
    return new Map(rows.filter((r) => r.public_key).map((r) => [r.id, `${this.baseUrl}/${r.public_key}`]));
  }

  /** URL thumbnail công khai theo id media (chỉ media đã ready). */
  async thumbUrls(ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const rows = await this.db.selectFrom('media').select(['id', 'thumb_key']).where('id', 'in', ids).where('status', '=', 'ready').execute();
    return new Map(rows.filter((r) => r.thumb_key).map((r) => [r.id, `${this.baseUrl}/${r.thumb_key}`]));
  }

  /** Dọn quarantine của upload quá hạn chưa hoàn tất. Chạy định kỳ ở worker. */
  async sweepExpired(limit = 100): Promise<number> {
    const rows = await this.db.selectFrom('media').select(['id', 'quarantine_key']).where('status', '=', 'pending').where('expires_at', '<=', new Date()).limit(limit).execute();
    for (const r of rows) await this.reject(r.id, r.quarantine_key, 'expired');
    return rows.length;
  }

  /** Từ chối và xóa tệp khỏi quarantine. Giữ dòng media để người dùng thấy lý do. */
  async reject(id: string, quarantineKey: string, reason: string): Promise<void> {
    await this.db.updateTable('media').set({ status: 'rejected', reject_reason: reason }).where('id', '=', id).where('status', 'in', ['pending', 'uploaded', 'processing']).execute();
    await this.storage.delete(this.storage.quarantine, quarantineKey).catch((e) => this.log.warn(`không xóa được ${quarantineKey}: ${e.message}`));
  }

  private async mustOwn(userId: string, id: string) {
    // Người khác nhận 404 (không phải 403) để không lộ sự tồn tại của media.
    const m = await this.db.selectFrom('media').selectAll().where('id', '=', id).where('owner_id', '=', userId).executeTakeFirst();
    if (!m) throw new AppError(404, 'not_found', 'Không tìm thấy tệp');
    return m;
  }

  private view(m: { id: string; purpose: string; status: string; reject_reason: string | null; width: number | null; height: number | null; public_key: string | null; thumb_key: string | null }) {
    return {
      id: m.id,
      purpose: m.purpose,
      status: m.status,
      rejectReason: m.reject_reason,
      width: m.width,
      height: m.height,
      url: m.public_key ? `${this.baseUrl}/${m.public_key}` : null,
      thumbUrl: m.thumb_key ? `${this.baseUrl}/${m.thumb_key}` : null,
    };
  }
}
