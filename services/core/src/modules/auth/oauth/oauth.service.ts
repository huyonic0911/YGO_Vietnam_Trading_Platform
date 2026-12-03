import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { Kysely } from 'kysely';
import Redis from 'ioredis';
import { AppError } from '../../../common/app-error';
import { loadEnv } from '../../../config/env';
import { DB } from '../../../db/db.module';
import { Database } from '../../../db/schema';
import { REDIS_B } from '../../../redis/redis.module';
import { UsersService, User } from '../../users/users.service';
import { AuthResult, AuthService, MfaChallenge, RequestMeta } from '../auth.service';
import { getProvider, ProviderConfig, ProviderProfile } from './providers';

export const OAUTH_FETCH = Symbol('OAUTH_FETCH');

const STATE_TTL_SEC = 600;
const TICKET_TTL_SEC = 60;
const b64 = (n: number) => randomBytes(n).toString('base64url');

interface StatePayload {
  provider: string;
  mode: 'login' | 'link';
  userId?: string;
  verifier?: string;
}

export type CallbackOutcome = { ticket: string } | { linked: string } | { error: string };

/**
 * OAuth 2.0 authorization code (+ PKCE với Google). Nguyên tắc an toàn:
 * - redirect_uri lấy từ cấu hình, không bao giờ từ request;
 * - state dùng một lần, gắn với nhà cung cấp, chế độ và (khi liên kết) người dùng đã đăng nhập;
 * - đăng nhập social KHÔNG BAO GIỜ tự liên kết vào tài khoản đã có, kể cả khi email trùng và đã được nhà cung cấp xác minh
 *   (tài khoản local không verify email nên có thể bị đăng ký trước để chiếm quyền); liên kết chỉ do người đã đăng nhập chủ động;
 * - trình duyệt không nhận token trên URL: chỉ nhận ticket dùng một lần, sống 60 giây, rồi đổi lấy phiên bằng POST.
 */
@Injectable()
export class OAuthService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(REDIS_B) private readonly redis: Redis,
    @Inject(OAUTH_FETCH) private readonly doFetch: typeof fetch,
    private readonly users: UsersService,
    private readonly auth: AuthService,
  ) {}

  private provider(name: string): ProviderConfig {
    const p = getProvider(name);
    if (!p) throw new AppError(404, 'provider_not_configured', 'Nhà cung cấp đăng nhập không khả dụng');
    return p;
  }

  private redirectUri(p: ProviderConfig) {
    return `${loadEnv().OAUTH_REDIRECT_BASE.replace(/\/$/, '')}/auth/oauth/${p.name}/callback`;
  }

  async start(providerName: string, mode: 'login' | 'link', userId?: string): Promise<{ authorizeUrl: string }> {
    const p = this.provider(providerName);
    const state = b64(32);
    const payload: StatePayload = { provider: p.name, mode, userId };
    const url = new URL(p.authorizeUrl);
    url.searchParams.set('client_id', p.clientId);
    url.searchParams.set('redirect_uri', this.redirectUri(p));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', p.scope);
    url.searchParams.set('state', state);
    if (p.pkce) {
      payload.verifier = b64(48);
      url.searchParams.set('code_challenge', createHash('sha256').update(payload.verifier).digest('base64url'));
      url.searchParams.set('code_challenge_method', 'S256');
    }
    await this.redis.set(`oauth_state:${state}`, JSON.stringify(payload), 'EX', STATE_TTL_SEC);
    return { authorizeUrl: url.toString() };
  }

  /** Xử lý redirect từ nhà cung cấp. Không ném lỗi: mọi kết quả đều thành URL chuyển hướng về web. */
  async callback(providerName: string, code: unknown, state: unknown, providerError: unknown, meta: RequestMeta): Promise<CallbackOutcome> {
    if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) return { error: 'invalid_state' };
    const raw = await this.redis.getdel(`oauth_state:${state}`); // dùng một lần
    if (!raw) return { error: 'invalid_state' };
    const st = JSON.parse(raw) as StatePayload;
    const p = getProvider(providerName);
    if (!p || st.provider !== p.name) return { error: 'invalid_state' };
    if (providerError) return { error: 'oauth_denied' };
    if (typeof code !== 'string' || !code || code.length > 2048) return { error: 'oauth_failed' };

    let profile: ProviderProfile | null;
    try {
      profile = await this.fetchProfile(p, code, st.verifier);
    } catch {
      return { error: 'oauth_failed' };
    }
    if (!profile) return { error: 'oauth_failed' };

    try {
      if (st.mode === 'link') {
        await this.link(st.userId!, p.name, profile);
        return { linked: p.name };
      }
      const user = await this.findOrCreateUser(p.name, profile);
      if (user.status !== 'active') return { error: `account_${user.status}` };
      const ticket = b64(32);
      await this.redis.set(`oauth_ticket:${ticket}`, JSON.stringify({ userId: user.id, ip: meta.ip }), 'EX', TICKET_TTL_SEC);
      return { ticket };
    } catch (e) {
      return { error: e instanceof AppError ? e.code : 'oauth_failed' };
    }
  }

  /** Đổi ticket (dùng một lần) lấy phiên; qua 2FA nếu tài khoản có bật. */
  async exchange(ticket: string, meta: RequestMeta): Promise<AuthResult | MfaChallenge> {
    const raw = ticket.length <= 100 ? await this.redis.getdel(`oauth_ticket:${ticket}`) : null;
    if (!raw) throw new AppError(401, 'invalid_ticket', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn');
    const user = await this.users.findById((JSON.parse(raw) as { userId: string }).userId);
    if (!user) throw new AppError(401, 'invalid_ticket', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn');
    return this.auth.completeLogin(user, meta);
  }

  listIdentities(userId: string) {
    return this.db.selectFrom('auth_identities').select(['provider', 'display_name', 'created_at']).where('user_id', '=', userId).execute();
  }

  async unlink(userId: string, provider: string): Promise<void> {
    const user = (await this.users.findById(userId))!;
    const ids = await this.db.selectFrom('auth_identities').select('provider').where('user_id', '=', userId).execute();
    if (!ids.some((i) => i.provider === provider)) throw new AppError(404, 'not_found', 'Chưa liên kết nhà cung cấp này');
    // Không để tài khoản mất mọi cách đăng nhập.
    if (!user.password_hash && ids.length < 2) {
      throw new AppError(409, 'last_login_method', 'Đây là cách đăng nhập duy nhất, hãy đặt mật khẩu hoặc liên kết cách khác trước');
    }
    await this.db.deleteFrom('auth_identities').where('user_id', '=', userId).where('provider', '=', provider as any).execute();
  }

  // ---- nội bộ ----

  private async fetchProfile(p: ProviderConfig, code: string, verifier?: string): Promise<ProviderProfile | null> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri(p),
      client_id: p.clientId,
      client_secret: p.clientSecret,
    });
    if (verifier) body.set('code_verifier', verifier);
    const tokenRes = await this.doFetch(p.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
      signal: AbortSignal.timeout(8000),
    });
    const token = (await tokenRes.json()) as { access_token?: string };
    if (!tokenRes.ok || typeof token.access_token !== 'string') return null;
    const req = p.profileRequest(token.access_token);
    const profRes = await this.doFetch(req.url, { headers: req.headers, signal: AbortSignal.timeout(8000) });
    if (!profRes.ok) return null;
    return p.parseProfile(await profRes.json());
  }

  private async link(userId: string, provider: ProviderConfig['name'], profile: ProviderProfile) {
    try {
      await this.db
        .insertInto('auth_identities')
        .values({ user_id: userId, provider, provider_user_id: profile.id, email: profile.email, email_verified: profile.emailVerified, display_name: profile.name })
        .execute();
    } catch (e: any) {
      if (e?.code === '23505') {
        const mine = e.constraint === 'auth_identities_user_id_provider_key'; // (user_id, provider); khác với (provider, provider_user_id)
        throw new AppError(409, mine ? 'provider_already_linked' : 'identity_in_use', mine ? 'Bạn đã liên kết nhà cung cấp này' : 'Tài khoản social này đã gắn với người dùng khác');
      }
      throw e;
    }
  }

  private async findOrCreateUser(provider: ProviderConfig['name'], profile: ProviderProfile): Promise<User> {
    const existing = await this.db
      .selectFrom('auth_identities')
      .select(['id', 'user_id'])
      .where('provider', '=', provider)
      .where('provider_user_id', '=', profile.id)
      .executeTakeFirst();
    if (existing) {
      await this.db.updateTable('auth_identities').set({ last_login_at: new Date() }).where('id', '=', existing.id).execute();
      return (await this.users.findById(existing.user_id))!;
    }

    // Tài khoản mới hoàn toàn. Email chỉ được lưu khi nhà cung cấp xác minh VÀ chưa ai dùng; nếu trùng thì bỏ email,
    // tuyệt đối không gộp vào tài khoản có sẵn.
    const displayName = (profile.name ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, 60) || 'Người dùng';
    let email = profile.emailVerified ? profile.email : null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const username = `${provider === 'google' ? 'gg' : 'fb'}_${randomBytes(5).toString('hex')}`;
      try {
        // User + identity cùng một transaction: không để lại user mồ côi khi hai callback chạy đồng thời.
        return await this.db.transaction().execute(async (trx) => {
          const user = await this.users.create({ username, email, passwordHash: null, displayName }, trx);
          await trx
            .insertInto('auth_identities')
            .values({ user_id: user.id, provider, provider_user_id: profile.id, email: profile.email, email_verified: profile.emailVerified, display_name: profile.name, last_login_at: new Date() })
            .execute();
          return user;
        });
      } catch (e: any) {
        if (e instanceof AppError && e.code === 'email_taken') { email = null; continue; }
        if (e instanceof AppError && e.code === 'username_taken') continue;
        if (e?.code === '23505') {
          const w = await this.db.selectFrom('auth_identities').select('user_id').where('provider', '=', provider).where('provider_user_id', '=', profile.id).executeTakeFirst();
          if (w) return (await this.users.findById(w.user_id))!; // request khác đã tạo xong
        }
        throw e;
      }
    }
    throw new Error('không tạo được tài khoản');
  }
}
