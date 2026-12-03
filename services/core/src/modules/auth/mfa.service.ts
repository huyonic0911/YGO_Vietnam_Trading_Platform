import { Inject, Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { randomBytes } from 'crypto';
import { AppError } from '../../common/app-error';
import { loadEnv } from '../../config/env';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { RateLimitService } from '../ratelimit/rate-limit.service';
import { SecretBox } from './secret-box';
import { base32Encode, otpauthUri, verifyTotp } from './totp';

const MFA_FAIL_MAX = 5;
const MFA_FAIL_WINDOW_SEC = 15 * 60;

/** Chủ sở hữu `user_totp`. Secret mã hóa AES-GCM khi lưu. */
@Injectable()
export class MfaService {
  private readonly box = new SecretBox(Buffer.from(loadEnv().TOTP_ENC_KEY, 'base64'));
  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly limiter: RateLimitService) {}

  async isEnabled(userId: string): Promise<boolean> {
    const r = await this.db.selectFrom('user_totp').select('enabled_at').where('user_id', '=', userId).executeTakeFirst();
    return !!r?.enabled_at;
  }

  /** Tạo secret mới (chưa bật). Gọi lại khi chưa bật sẽ thay secret; đã bật thì từ chối. */
  async setup(userId: string, account: string) {
    if (await this.isEnabled(userId)) throw new AppError(409, 'mfa_already_enabled', '2FA đã được bật');
    const secret = randomBytes(20);
    const enc = this.box.seal(secret);
    await this.db
      .insertInto('user_totp')
      .values({ user_id: userId, secret_enc: enc, enabled_at: null })
      .onConflict((oc) => oc.column('user_id').doUpdateSet({ secret_enc: enc, last_step: '0', enabled_at: null }))
      .execute();
    const b32 = base32Encode(secret);
    return { secret: b32, otpauthUri: otpauthUri(b32, account) };
  }

  /** Xác nhận lần đầu để bật 2FA. */
  async enable(userId: string, code: string): Promise<void> {
    if (!(await this.checkCode(userId, code, false))) throw new AppError(401, 'invalid_mfa_code', 'Mã xác thực không đúng');
    await this.db.updateTable('user_totp').set({ enabled_at: new Date() }).where('user_id', '=', userId).execute();
  }

  /** Xác thực mã khi đăng nhập; có giới hạn số lần sai (mã chỉ 6 chữ số). */
  async verifyLogin(userId: string, code: string): Promise<void> {
    const key = `mfa_fail:${userId}`;
    const { count, ttl } = await this.limiter.count(key);
    if (count >= MFA_FAIL_MAX) throw new AppError(429, 'mfa_locked', 'Nhập sai mã quá nhiều lần, thử lại sau', ttl);
    if (!(await this.checkCode(userId, code, true))) {
      await this.limiter.hit(key, Infinity, MFA_FAIL_WINDOW_SEC);
      throw new AppError(401, 'invalid_mfa_code', 'Mã xác thực không đúng');
    }
    await this.limiter.reset(key);
  }

  /** Admin đặt lại 2FA (người dùng mất thiết bị). */
  async reset(userId: string): Promise<void> {
    await this.db.deleteFrom('user_totp').where('user_id', '=', userId).execute();
    await this.limiter.reset(`mfa_fail:${userId}`);
  }

  /** Kiểm tra mã và ghi nhận bước đã dùng một cách nguyên tử (chống replay kể cả khi gửi đồng thời). */
  private async checkCode(userId: string, code: string, requireEnabled: boolean): Promise<boolean> {
    const row = await this.db.selectFrom('user_totp').selectAll().where('user_id', '=', userId).executeTakeFirst();
    if (!row || (requireEnabled && !row.enabled_at)) return false;
    const step = verifyTotp(this.box.open(row.secret_enc), code, Date.now(), Number(row.last_step));
    if (step === null) return false;
    const claimed = await this.db
      .updateTable('user_totp')
      .set({ last_step: String(step) })
      .where('user_id', '=', userId)
      .where('last_step', '=', row.last_step)
      .returning('user_id')
      .executeTakeFirst();
    return !!claimed;
  }
}
