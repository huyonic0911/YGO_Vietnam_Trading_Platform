import { Inject, Injectable, Logger } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import sharp from 'sharp';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { sniffImageType } from './image-sniff';
import { MediaService, Purpose } from './media.service';
import { StorageService } from './storage.service';

sharp.cache(false);
sharp.concurrency(1);

/** Lỗi không thể khắc phục bằng thử lại (tệp xấu): từ chối ngay. */
class Rejected extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

const MAX_PIXELS = 40_000_000; // chặn decompression bomb: ảnh nhỏ về byte nhưng khổng lồ về điểm ảnh
const MAX_ATTEMPTS = 3;
const STUCK_AFTER_MIN = 5;

const LAYOUT: Record<Purpose, { width: number; height: number; fit: 'cover' | 'inside' }> = {
  avatar: { width: 512, height: 512, fit: 'cover' },
  cover: { width: 1600, height: 1600, fit: 'inside' }, // giữ nguyên tỉ lệ vùng người dùng đã chọn
  listing: { width: 2048, height: 2048, fit: 'inside' },
  chat: { width: 2048, height: 2048, fit: 'inside' },
};

/**
 * Worker: tải từ quarantine, kiểm tra byte đầu và kích thước, giải mã + mã hóa lại hoàn toàn sang WebP (loại bỏ EXIF/GPS,
 * dữ liệu nối đuôi, polyglot), tạo thumbnail, đẩy sang bucket public rồi xóa bản gốc. Hàng đợi là bảng PG (SKIP LOCKED).
 */
@Injectable()
export class MediaProcessor {
  private readonly log = new Logger('MediaProcessor');
  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly storage: StorageService, private readonly media: MediaService) {}

  /** Xử lý một job. Trả false khi hàng đợi trống. */
  async processNext(): Promise<boolean> {
    const claimed = await sql<{ id: string; media_id: string; attempts: number }>`
      UPDATE media_jobs SET state = 'running', locked_at = now(), attempts = attempts + 1
      WHERE id = (
        SELECT id FROM media_jobs
        WHERE (state = 'queued' AND run_after <= now())
           OR (state = 'running' AND locked_at < now() - make_interval(mins => ${STUCK_AFTER_MIN}))
        ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, media_id, attempts`.execute(this.db);
    const job = claimed.rows[0];
    if (!job) return false;

    const m = await this.db.selectFrom('media').selectAll().where('id', '=', job.media_id).executeTakeFirst();
    if (!m || !['uploaded', 'processing'].includes(m.status)) {
      await this.finish(job.id, 'done');
      return true;
    }
    await this.db.updateTable('media').set({ status: 'processing' }).where('id', '=', m.id).execute();
    try {
      await this.run(m);
      await this.finish(job.id, 'done');
    } catch (e: any) {
      if (e instanceof Rejected) {
        await this.media.reject(m.id, m.quarantine_key, e.reason);
        await this.finish(job.id, 'done');
      } else if (job.attempts >= MAX_ATTEMPTS) {
        this.log.error(`media ${m.id} thất bại sau ${job.attempts} lần: ${e.message}`);
        await this.media.reject(m.id, m.quarantine_key, 'processing_failed');
        await this.finish(job.id, 'failed', e.message);
      } else {
        // Lỗi tạm thời (mạng/S3): xếp lại với độ trễ tăng dần.
        await this.db.updateTable('media').set({ status: 'uploaded' }).where('id', '=', m.id).execute();
        await sql`UPDATE media_jobs SET state = 'queued', locked_at = NULL, last_error = ${String(e.message).slice(0, 500)},
                  run_after = now() + make_interval(secs => ${job.attempts * 5}) WHERE id = ${job.id}`.execute(this.db);
      }
    }
    return true;
  }

  async processAll(max = 100): Promise<number> {
    let n = 0;
    while (n < max && (await this.processNext())) n++;
    return n;
  }

  private finish(id: string, state: 'done' | 'failed', err?: string) {
    return this.db.updateTable('media_jobs').set({ state, locked_at: null, last_error: err?.slice(0, 500) ?? null }).where('id', '=', id).execute();
  }

  private async run(m: { id: string; owner_id: string; purpose: Purpose; declared_type: string; declared_size: string; quarantine_key: string }) {
    const declared = Number(m.declared_size);
    let buf: Buffer;
    try {
      buf = await this.storage.get(this.storage.quarantine, m.quarantine_key, declared);
    } catch (e: any) {
      if (e?.message === 'object_too_large') throw new Rejected('size_mismatch'); // lớn hơn đã khai
      if (e?.name === 'NoSuchKey') throw new Rejected('missing_object');
      throw e;
    }
    if (buf.length !== declared) throw new Rejected('size_mismatch');
    const real = sniffImageType(buf);
    if (!real) throw new Rejected('invalid_image'); // không phải JPEG/PNG/WebP (SVG, HTML, ZIP, ...)
    if (real !== m.declared_type) throw new Rejected('type_mismatch');

    const L = LAYOUT[m.purpose];
    let main: { data: Buffer; info: sharp.OutputInfo };
    let thumb: Buffer;
    try {
      const open = () => sharp(buf, { limitInputPixels: MAX_PIXELS, failOn: 'error' });
      main = await open().rotate() // áp dụng hướng EXIF rồi bỏ metadata
        .resize({ width: L.width, height: L.height, fit: L.fit, withoutEnlargement: L.fit === 'inside' })
        .webp({ quality: 85 })
        .toBuffer({ resolveWithObject: true });
      thumb = await open().rotate().resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
    } catch {
      throw new Rejected('invalid_image'); // hỏng, quá lớn về điểm ảnh, v.v.
    }

    const publicKey = `${m.purpose}/${m.id}.webp`;
    const thumbKey = `${m.purpose}/${m.id}_thumb.webp`;
    await this.storage.put(this.storage.publicBucket, publicKey, main.data, 'image/webp');
    await this.storage.put(this.storage.publicBucket, thumbKey, thumb, 'image/webp');
    await this.db
      .updateTable('media')
      .set({ status: 'ready', public_key: publicKey, thumb_key: thumbKey, width: main.info.width, height: main.info.height, size: String(main.data.length), ready_at: new Date() })
      .where('id', '=', m.id)
      .execute();
    await this.storage.delete(this.storage.quarantine, m.quarantine_key).catch((e) => this.log.warn(`không xóa được bản gốc: ${e.message}`));
  }
}
