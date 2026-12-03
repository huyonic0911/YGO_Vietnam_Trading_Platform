import { Inject, Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import { AppError } from '../../common/app-error';
import { loadEnv } from '../../config/env';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { User, UsersService } from '../users/users.service';
import { EventsService } from '../realtime/events.service';
import { MfaService } from './mfa.service';
import { LoginThrottleService } from './login-throttle.service';
import { PasswordService } from './password.service';
import { TurnstileService } from './turnstile.service';

export interface RequestMeta {
  ip: string;
  userAgent?: string;
}

export interface MfaChallenge {
  mfaRequired: true;
  mfaToken: string;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  mfa: boolean;
  user: { id: string; username: string; displayName: string; role: User['role'] };
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const invalid = () => new AppError(401, 'invalid_credentials', 'Tên đăng nhập hoặc mật khẩu không đúng');
const badRefresh = () => new AppError(401, 'invalid_refresh_token', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn');

@Injectable()
export class AuthService {
  private readonly env = loadEnv();

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly jwt: JwtService,
    private readonly throttle: LoginThrottleService,
    private readonly turnstile: TurnstileService,
    private readonly mfa: MfaService,
    private readonly events: EventsService,
  ) {}

  async register(
    input: { username: string; password: string; displayName?: string; email?: string; turnstileToken?: string },
    meta: RequestMeta,
  ): Promise<AuthResult> {
    await this.turnstile.assert(input.turnstileToken, meta.ip);
    const user = await this.users.create({
      username: input.username,
      email: input.email,
      passwordHash: await this.passwords.hash(input.password),
      displayName: input.displayName ?? input.username,
    });
    return this.issue(user, randomUUID(), meta, false);
  }

  async login(
    input: { username: string; password: string; turnstileToken?: string },
    meta: RequestMeta,
  ): Promise<AuthResult | MfaChallenge> {
    const { captchaRequired } = await this.throttle.check(input.username, meta.ip);
    if (captchaRequired && this.turnstile.enabled) {
      try {
        await this.turnstile.assert(input.turnstileToken, meta.ip);
      } catch {
        throw new AppError(401, 'captcha_required', 'Cần xác minh captcha để tiếp tục đăng nhập');
      }
    }
    const user = await this.users.findByUsername(input.username);
    const ok = await this.passwords.verify(user?.password_hash, input.password);
    if (!user || !ok) {
      await this.throttle.recordFailure(input.username, meta.ip);
      throw invalid();
    }
    await this.throttle.recordSuccess(input.username, meta.ip);
    return this.completeLogin(user, meta);
  }

  /** Bước cuối của mọi cách đăng nhập (mật khẩu, OAuth): kiểm tra trạng thái, yêu cầu 2FA nếu có, cấp phiên. */
  async completeLogin(user: User, meta: RequestMeta): Promise<AuthResult | MfaChallenge> {
    if (user.status !== 'active') throw new AppError(403, `account_${user.status}`, 'Tài khoản không thể đăng nhập');
    if (await this.mfa.isEnabled(user.id)) {
      // Danh tính đã được xác thực nhưng chưa có phiên: phải qua bước TOTP.
      const mfaToken = await this.jwt.signAsync({ sub: user.id, typ: 'mfa_challenge' }, { expiresIn: 300 });
      return { mfaRequired: true, mfaToken };
    }
    return this.issue(user, randomUUID(), meta, false);
  }

  async verifyMfa(mfaToken: string, code: string, meta: RequestMeta): Promise<AuthResult> {
    const bad = () => new AppError(401, 'invalid_mfa_token', 'Phiên xác thực đã hết hạn, hãy đăng nhập lại');
    let payload: { sub: string; typ: string };
    try {
      payload = await this.jwt.verifyAsync(mfaToken);
    } catch {
      throw bad();
    }
    if (payload.typ !== 'mfa_challenge') throw bad();
    const user = await this.users.findById(payload.sub);
    if (!user || user.status !== 'active') throw bad();
    await this.mfa.verifyLogin(user.id, code);
    return this.issue(user, randomUUID(), meta, true);
  }

  /** Bật 2FA xong thì cấp luôn phiên mới có cờ mfa (không bắt đăng nhập lại). */
  async enableMfa(user: User, code: string, meta: RequestMeta): Promise<AuthResult> {
    await this.mfa.enable(user.id, code);
    await this.logoutAll(user.id); // các phiên cũ (chưa qua 2FA) bị thu hồi
    const fresh = (await this.users.findById(user.id))!;
    return this.issue(fresh, randomUUID(), meta, true);
  }

  /** Rotation: mỗi refresh token dùng đúng một lần. Dùng lại token cũ => thu hồi cả họ (nghi bị đánh cắp). */
  async refresh(token: string, meta: RequestMeta): Promise<AuthResult> {
    const row = await this.db
      .selectFrom('refresh_tokens')
      .selectAll()
      .where('token_hash', '=', sha256(token))
      .executeTakeFirst();
    if (!row) throw badRefresh();

    // Đánh dấu đã dùng một cách nguyên tử: chỉ một request thắng khi gửi đồng thời.
    const claimed = await this.db
      .updateTable('refresh_tokens')
      .set({ used_at: new Date() })
      .where('id', '=', row.id)
      .where('used_at', 'is', null)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', new Date())
      .returning('id')
      .executeTakeFirst();

    if (!claimed) {
      if (row.expires_at > new Date()) await this.revokeFamily(row.family_id); // dùng lại / đã thu hồi
      throw badRefresh();
    }

    const user = await this.users.findById(row.user_id);
    if (!user || user.status !== 'active') throw badRefresh();
    return this.issue(user, row.family_id, meta, row.mfa); // giữ nguyên mức xác thực của phiên
  }

  async logout(token: string): Promise<void> {
    const row = await this.db
      .selectFrom('refresh_tokens')
      .select('family_id')
      .where('token_hash', '=', sha256(token))
      .executeTakeFirst();
    if (row) await this.revokeFamily(row.family_id);
  }

  /** Đăng xuất mọi thiết bị: thu hồi mọi refresh token và vô hiệu access token đang lưu hành. */
  async logoutAll(userId: string): Promise<void> {
    await this.db
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .execute();
    await this.users.bumpTokenVersion(userId);
    await this.events.kick(userId, 'sessions_revoked'); // ngắt các kết nối WebSocket đang mở
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.db
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date() })
      .where('family_id', '=', familyId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  private async issue(user: User, familyId: string, meta: RequestMeta, mfa: boolean): Promise<AuthResult> {
    const refreshToken = randomBytes(32).toString('base64url');
    await this.db
      .insertInto('refresh_tokens')
      .values({
        user_id: user.id,
        family_id: familyId,
        token_hash: sha256(refreshToken),
        expires_at: new Date(Date.now() + this.env.REFRESH_TOKEN_TTL_SEC * 1000),
        used_at: null,
        revoked_at: null,
        ip: meta.ip ?? null,
        user_agent: meta.userAgent?.slice(0, 300) ?? null,
        mfa,
      })
      .execute();
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, typ: 'access', role: user.role, tv: user.token_version, mfa },
      { expiresIn: this.env.ACCESS_TOKEN_TTL_SEC },
    );
    return {
      accessToken,
      refreshToken,
      expiresIn: this.env.ACCESS_TOKEN_TTL_SEC,
      mfa,
      user: { id: user.id, username: user.username, displayName: user.display_name, role: user.role },
    };
  }
}
