import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { FacebookUrlError, normalizeFacebookUrl } from './facebook-url';

/** 0 = chưa đăng nhập, 1 = đã đăng nhập, 2 = đã khai Facebook. */
export type TrustLevel = 0 | 1 | 2;

export interface TrustInfo {
  level: TrustLevel;
  facebook: { url: string; declaredAt: Date; selfDeclared: true } | null;
  /** Moderator đã đối chiếu mã trên Facebook cho đúng link hiện tại. */
  ownerVerified: boolean;
}

const URL_MESSAGES: Record<string, string> = {
  invalid_url: 'Link không hợp lệ',
  unsupported_host: 'Chỉ chấp nhận link facebook.com',
  not_profile: 'Cần link tới trang cá nhân (facebook.com/ten.ban hoặc profile.php?id=...)',
};

/** Chủ sở hữu `trust_profiles` và `facebook_blocklist`. Không bao giờ gọi mạng tới Facebook. */
@Injectable()
export class TrustService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /** L1 → L2 tự động: chỉ kiểm tra định dạng, trùng lặp, blocklist. Không có bước duyệt. */
  async declareFacebook(userId: string, rawUrl: unknown): Promise<TrustInfo> {
    let n;
    try {
      n = normalizeFacebookUrl(rawUrl);
    } catch (e) {
      if (e instanceof FacebookUrlError) throw new AppError(422, 'invalid_facebook_url', URL_MESSAGES[e.code]);
      throw e;
    }
    if (await this.isBlocked(n.key)) throw new AppError(403, 'facebook_blocked', 'Link Facebook này không được phép sử dụng');
    try {
      await this.db
        .insertInto('trust_profiles')
        .values({ user_id: userId, facebook_key: n.key, facebook_url: n.canonicalUrl, facebook_declared_at: new Date() })
        .onConflict((oc) =>
          oc.column('user_id').doUpdateSet({
            facebook_key: n.key,
            facebook_url: n.canonicalUrl,
            facebook_declared_at: new Date(),
            // giữ huy hiệu nếu khai lại đúng link đã xác minh; đổi sang link khác thì xóa
            owner_verified_at: sql`CASE WHEN trust_profiles.owner_verified_key = ${n.key} THEN trust_profiles.owner_verified_at END`,
            owner_verified_key: sql`CASE WHEN trust_profiles.owner_verified_key = ${n.key} THEN trust_profiles.owner_verified_key END`,
            updated_at: new Date(),
          }),
        )
        .execute();
    } catch (e: any) {
      if (e?.code === '23505') throw new AppError(409, 'facebook_taken', 'Link Facebook này đã được tài khoản khác sử dụng');
      throw e;
    }
    return this.getTrust(userId);
  }

  /** Người dùng tự gỡ link: quay về L1. */
  async removeFacebook(userId: string): Promise<TrustInfo> {
    await this.detach((q) => q.where('user_id', '=', userId));
    return this.getTrust(userId);
  }

  async getTrust(userId: string): Promise<TrustInfo> {
    const row = await this.db
      .selectFrom('trust_profiles')
      .select(['facebook_key', 'facebook_url', 'facebook_declared_at', 'owner_verified_key'])
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (!row?.facebook_url || !row.facebook_declared_at) return { level: 1, facebook: null, ownerVerified: false };
    return {
      level: 2,
      facebook: { url: row.facebook_url, declaredAt: row.facebook_declared_at, selfDeclared: true },
      ownerVerified: row.owner_verified_key === row.facebook_key, // đổi link thì huy hiệu tự mất
    };
  }

  /** Cấp của người dùng ĐÃ đăng nhập (L0 là khách, không có user). */
  async levelOf(userId: string): Promise<TrustLevel> {
    return (await this.getTrust(userId)).level;
  }

  isBlocked(key: string): Promise<boolean> {
    return this.db
      .selectFrom('facebook_blocklist')
      .select('facebook_key')
      .where('facebook_key', '=', key)
      .executeTakeFirst()
      .then(Boolean);
  }

  /** Dùng cho admin (2.7): chặn link và gỡ khỏi người đang giữ. Trả về user bị gỡ link (nếu có). */
  async blockFacebook(rawUrl: string, reason: string, byUserId: string | null): Promise<{ detachedUserId: string | null }> {
    const n = normalizeFacebookUrl(rawUrl);
    return this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('facebook_blocklist')
        .values({ facebook_key: n.key, reason, created_by: byUserId })
        .onConflict((oc) => oc.column('facebook_key').doNothing())
        .execute();
      const holder = await trx
        .updateTable('trust_profiles')
        .set({ facebook_key: null, facebook_url: null, facebook_declared_at: null, owner_verified_at: null, owner_verified_key: null, updated_at: new Date() })
        .where('facebook_key', '=', n.key)
        .returning('user_id')
        .executeTakeFirst();
      return { detachedUserId: holder?.user_id ?? null };
    });
  }

  async unblockFacebook(rawUrl: string): Promise<void> {
    await this.db.deleteFrom('facebook_blocklist').where('facebook_key', '=', normalizeFacebookUrl(rawUrl).key).execute();
  }

  /** Gỡ link khỏi tài khoản mạo danh (về L1) – dùng cho quy trình khiếu nại (2.6). */
  async detachByUserId(userId: string): Promise<void> {
    await this.detach((q) => q.where('user_id', '=', userId));
  }

  private async detach(where: (q: any) => any) {
    await where(
      this.db
        .updateTable('trust_profiles')
        .set({ facebook_key: null, facebook_url: null, facebook_declared_at: null, owner_verified_at: null, owner_verified_key: null, updated_at: new Date() }),
    ).execute();
  }
}
