import { INestApplication } from '@nestjs/common';
import { createHash } from 'crypto';
import Redis from 'ioredis';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { OAUTH_FETCH } from '../src/modules/auth/oauth/oauth.service';
import { REDIS_B } from '../src/redis/redis.module';
import { createApp, Http, makeUser, registerUser, totpNow, uniq } from './helpers';

interface FakeProfile { id: string; name?: string | null; email?: string | null; email_verified?: boolean }

describe('OAuth Google/Facebook (2.2)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let redis: Redis;
  const profiles = new Map<string, FakeProfile>();
  const calls: { url: string; body?: URLSearchParams; headers?: any }[] = [];

  // Nhà cung cấp giả: code "ok-<key>" đổi được access token; "bad" thì token endpoint trả lỗi.
  const fakeFetch = (async (url: string, init: any = {}) => {
    calls.push({ url, body: init.body, headers: init.headers });
    const json = (status: number, data: unknown) => ({ ok: status < 400, status, json: async () => data }) as Response;
    if (/oauth2\.googleapis\.com\/token|graph\.facebook\.com\/v19\.0\/oauth\/access_token/.test(url)) {
      const code = (init.body as URLSearchParams).get('code')!;
      return code.startsWith('ok-') ? json(200, { access_token: `at-${code.slice(3)}` }) : json(400, { error: 'invalid_grant' });
    }
    const m = /openidconnect\.googleapis\.com\/v1\/userinfo/.test(url)
      ? /^Bearer at-(.+)$/.exec(init.headers?.Authorization ?? '')
      : /access_token=at-([^&]+)/.exec(url);
    const p = m && profiles.get(decodeURIComponent(m[1]));
    if (!p) return json(401, {});
    return json(200, url.includes('google') ? { sub: p.id, name: p.name, email: p.email, email_verified: p.email_verified } : { id: p.id, name: p.name, email: p.email });
  }) as unknown as typeof fetch;

  beforeAll(async () => {
    Object.assign(process.env, {
      GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret', FACEBOOK_APP_ID: 'fid', FACEBOOK_APP_SECRET: 'fsecret',
      OAUTH_REDIRECT_BASE: 'http://localhost:3000', WEB_BASE_URL: 'http://localhost:3001',
    });
    ({ app, db, http } = await createApp((b) => b.overrideProvider(OAUTH_FETCH).useValue(fakeFetch)));
    redis = app.get(REDIS_B);
  });
  afterAll(async () => {
    for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET']) delete process.env[k];
    await app.close();
  });
  beforeEach(() => calls.splice(0));

  const newProfile = (over: Partial<FakeProfile> = {}) => {
    const key = uniq('p');
    const p = { id: uniq('sub'), name: 'Nguyễn Văn A', email: null, email_verified: false, ...over };
    profiles.set(key, p);
    return { key, code: `ok-${key}`, profile: p };
  };
  const start = async (provider: string, auth?: string) => {
    const r = auth ? await http().post(`/auth/oauth/${provider}/link`).set('Authorization', auth) : await http().post(`/auth/oauth/${provider}/start`);
    const url = new URL(r.body.authorizeUrl);
    return { res: r, url, state: url.searchParams.get('state')! };
  };
  const callback = (provider: string, q: Record<string, string>) => http().get(`/auth/oauth/${provider}/callback`).query(q);
  const loc = (res: { headers: any }) => new URL(res.headers.location);
  const login = async (provider: string, profile = newProfile()) => {
    const { state } = await start(provider);
    const cb = await callback(provider, { code: profile.code, state });
    const l = loc(cb);
    const ticket = l.searchParams.get('ticket');
    const ex = ticket ? await http().post('/auth/oauth/exchange').send({ ticket }) : null;
    return { cb, l, ticket, ex, profile };
  };

  describe('bắt đầu đăng nhập', () => {
    it('Google: URL ủy quyền đúng tham số, có PKCE S256, redirect_uri cố định, state ngẫu nhiên', async () => {
      const { res, url } = await start('google');
      expect(res.status).toBe(200);
      expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        client_id: 'gid', response_type: 'code', scope: 'openid email profile',
        redirect_uri: 'http://localhost:3000/auth/oauth/google/callback', code_challenge_method: 'S256',
      });
      expect(url.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect((await start('google')).state).not.toBe(url.searchParams.get('state'));
    });

    it('Facebook: không PKCE; scope public_profile,email', async () => {
      const { url } = await start('facebook');
      expect(url.hostname).toBe('www.facebook.com');
      expect(url.searchParams.get('scope')).toBe('public_profile,email');
      expect(url.searchParams.has('code_challenge')).toBe(false);
    });

    it('nhà cung cấp lạ -> 422; chưa cấu hình khóa -> 404', async () => {
      expect((await http().post('/auth/oauth/twitter/start')).status).toBe(422);
      const saved = process.env.FACEBOOK_APP_ID;
      delete process.env.FACEBOOK_APP_ID;
      const r = await http().post('/auth/oauth/facebook/start');
      process.env.FACEBOOK_APP_ID = saved;
      expect([r.status, r.body.error.code]).toEqual([404, 'provider_not_configured']);
    });

    it('liên kết cần đăng nhập', async () => {
      expect((await http().post('/auth/oauth/google/link')).status).toBe(401);
    });
  });

  describe('đăng nhập', () => {
    it('đăng nhập lần đầu tạo tài khoản không mật khẩu; chuyển về web chỉ kèm ticket (không token)', async () => {
      const { cb, l, ex, profile } = await login('google', newProfile({ name: 'Trần B' }));
      expect(cb.status).toBe(302);
      expect(l.origin + l.pathname).toBe('http://localhost:3001/auth/callback');
      expect([...l.searchParams.keys()]).toEqual(['ticket']);
      expect(cb.headers['cache-control']).toBe('no-store');
      expect(ex!.status).toBe(200);
      expect(ex!.body.user.displayName).toBe('Trần B');
      expect(ex!.body.user.username).toMatch(/^gg_[0-9a-f]{10}$/);
      const row = await db.selectFrom('users').selectAll().where('id', '=', ex!.body.user.id).executeTakeFirstOrThrow();
      expect(row.password_hash).toBeNull();
      const idn = await db.selectFrom('auth_identities').selectAll().where('provider_user_id', '=', profile.profile.id).executeTakeFirstOrThrow();
      expect(idn.user_id).toBe(row.id);
    });

    it('đăng nhập lại cùng tài khoản social -> cùng người dùng; không có đường đăng nhập mật khẩu', async () => {
      const p = newProfile();
      const a = await login('facebook', p);
      const b = await login('facebook', p);
      expect(b.ex!.body.user.id).toBe(a.ex!.body.user.id);
      const res = await http().post('/auth/login').send({ username: a.ex!.body.user.username, password: 'bat-ky-mat-khau' });
      expect(res.status).toBe(401);
      expect((await http().get('/auth/me').set('Authorization', `Bearer ${a.ex!.body.accessToken}`)).status).toBe(200);
    });

    it('yêu cầu gửi tới nhà cung cấp đúng: secret, redirect_uri cố định, code_verifier khớp code_challenge', async () => {
      const p = newProfile();
      const { url, state } = await start('google');
      await callback('google', { code: p.code, state });
      const tok = calls.find((c) => c.url.includes('oauth2.googleapis.com/token'))!;
      const body = Object.fromEntries(tok.body!);
      expect(body).toMatchObject({ grant_type: 'authorization_code', code: p.code, client_id: 'gid', client_secret: 'gsecret', redirect_uri: 'http://localhost:3000/auth/oauth/google/callback' });
      expect(createHash('sha256').update(body.code_verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
      const f = await start('facebook');
      await callback('facebook', { code: newProfile().code, state: f.state });
      const ftok = calls.find((c) => c.url.includes('graph.facebook.com/v19.0/oauth/access_token'))!;
      expect(ftok.body!.has('code_verifier')).toBe(false);
    });

    it('tên hiển thị được làm sạch: ký tự điều khiển, quá dài, rỗng', async () => {
      const a = await login('google', newProfile({ name: 'A\u0000B\nC\u2028D' }));
      expect(a.ex!.body.user.displayName).toBe('A B C D');
      const b = await login('google', newProfile({ name: 'x'.repeat(200) }));
      expect(b.ex!.body.user.displayName).toHaveLength(60);
      const c = await login('google', newProfile({ name: null }));
      expect(c.ex!.body.user.displayName).toBe('Người dùng');
    });

    it('hai callback đồng thời cho cùng một tài khoản social mới: chỉ tạo một người dùng', async () => {
      const p = newProfile();
      const states = await Promise.all([start('google'), start('google'), start('google'), start('google')]);
      const cbs = await Promise.all(states.map((s) => callback('google', { code: p.code, state: s.state })));
      const tickets = cbs.map((c) => loc(c).searchParams.get('ticket'));
      expect(tickets.every(Boolean)).toBe(true);
      const exs = await Promise.all(tickets.map((t) => http().post('/auth/oauth/exchange').send({ ticket: t })));
      expect(new Set(exs.map((e) => e.body.user.id)).size).toBe(1);
      expect(await db.selectFrom('auth_identities').select('id').where('provider_user_id', '=', p.profile.id).execute()).toHaveLength(1);
    });
  });

  describe('chống chiếm tài khoản qua email', () => {
    it('Google xác minh email trùng với tài khoản local: KHÔNG gộp, tạo tài khoản riêng không có email', async () => {
      const email = `${uniq('victim')}@example.com`;
      const local = await registerUser(http, { email }); // kẻ tấn công đăng ký trước bằng email của nạn nhân
      const { ex, profile } = await login('google', newProfile({ email, email_verified: true }));
      expect(ex!.body.user.id).not.toBe(local.body.user.id);
      const created = await db.selectFrom('users').selectAll().where('id', '=', ex!.body.user.id).executeTakeFirstOrThrow();
      expect(created.email).toBeNull();
      expect(await db.selectFrom('auth_identities').select('id').where('user_id', '=', local.body.user.id).execute()).toEqual([]);
      const idn = await db.selectFrom('auth_identities').selectAll().where('provider_user_id', '=', profile.profile.id).executeTakeFirstOrThrow();
      expect(idn.user_id).toBe(created.id);
    });

    it('email Google đã xác minh và chưa ai dùng thì được lưu; email Facebook (không có cờ xác minh) thì không', async () => {
      const gEmail = `${uniq('g')}@example.com`;
      const g = await login('google', newProfile({ email: gEmail, email_verified: true }));
      expect((await db.selectFrom('users').select('email').where('id', '=', g.ex!.body.user.id).executeTakeFirstOrThrow()).email).toBe(gEmail);
      const fEmail = `${uniq('f')}@example.com`;
      const f = await login('facebook', newProfile({ email: fEmail }));
      expect((await db.selectFrom('users').select('email').where('id', '=', f.ex!.body.user.id).executeTakeFirstOrThrow()).email).toBeNull();
      expect((await db.selectFrom('auth_identities').select('email_verified').where('user_id', '=', f.ex!.body.user.id).executeTakeFirstOrThrow()).email_verified).toBe(false);
    });

    it('Google email chưa xác minh thì không lưu', async () => {
      const r = await login('google', newProfile({ email: `${uniq('u')}@example.com`, email_verified: false }));
      expect((await db.selectFrom('users').select('email').where('id', '=', r.ex!.body.user.id).executeTakeFirstOrThrow()).email).toBeNull();
    });
  });

  describe('bảo vệ state / callback', () => {
    it('state chỉ dùng được một lần', async () => {
      const p = newProfile();
      const { state } = await start('google');
      expect(loc(await callback('google', { code: p.code, state })).searchParams.get('ticket')).toBeTruthy();
      expect(loc(await callback('google', { code: p.code, state })).searchParams.get('error')).toBe('invalid_state');
    });

    it.each([
      ['thiếu state', {}],
      ['state sai định dạng', { state: 'x' }],
      ['state lạ', { state: 'A'.repeat(43) }],
    ])('lỗi invalid_state: %s', async (_n, q) => {
      const r = await callback('google', { code: newProfile().code, ...q });
      expect(loc(r).searchParams.get('error')).toBe('invalid_state');
    });

    it('state của nhà cung cấp này không dùng được ở nhà cung cấp khác', async () => {
      const { state } = await start('google');
      expect(loc(await callback('facebook', { code: newProfile().code, state })).searchParams.get('error')).toBe('invalid_state');
    });

    it('state hết hạn', async () => {
      const { state } = await start('google');
      await redis.del(`oauth_state:${state}`);
      expect(loc(await callback('google', { code: newProfile().code, state })).searchParams.get('error')).toBe('invalid_state');
    });

    it('người dùng từ chối cấp quyền -> oauth_denied; đổi code thất bại -> oauth_failed, không tạo tài khoản', async () => {
      const a = await start('google');
      expect(loc(await callback('google', { error: 'access_denied', state: a.state })).searchParams.get('error')).toBe('oauth_denied');
      // Chỉ đếm user social (gg_/fb_): các file test khác chạy song song và cũng tạo user nên tổng số user không ổn định.
      const before = Number((await db.selectFrom('users').select((eb) => eb.fn.countAll<string>().as('n')).where((eb) => eb.or([eb('username', 'like', 'gg\\_%'), eb('username', 'like', 'fb\\_%')])).executeTakeFirstOrThrow()).n);
      const b = await start('google');
      expect(loc(await callback('google', { code: 'bad', state: b.state })).searchParams.get('error')).toBe('oauth_failed');
      const c = await start('google');
      expect(loc(await callback('google', { code: 'ok-khong-co-profile', state: c.state })).searchParams.get('error')).toBe('oauth_failed');
      const after = Number((await db.selectFrom('users').select((eb) => eb.fn.countAll<string>().as('n')).where((eb) => eb.or([eb('username', 'like', 'gg\\_%'), eb('username', 'like', 'fb\\_%')])).executeTakeFirstOrThrow()).n);
      expect(after).toBe(before);
    });

    it('đích chuyển hướng cố định theo cấu hình, bỏ qua tham số lạ (không open redirect)', async () => {
      const { state } = await start('google');
      const r = await callback('google', { code: newProfile().code, state, redirect: 'https://evil.com', next: '//evil.com', redirect_uri: 'https://evil.com' });
      expect(loc(r).origin).toBe('http://localhost:3001');
      expect(r.headers.location).not.toContain('evil.com');
    });

    it('tài khoản bị khóa/ban: không cấp ticket', async () => {
      for (const status of ['locked', 'banned'] as const) {
        const p = newProfile();
        const first = await login('google', p);
        await db.updateTable('users').set({ status }).where('id', '=', first.ex!.body.user.id).execute();
        const again = await login('google', p);
        expect([again.l.searchParams.get('error'), again.ticket]).toEqual([`account_${status}`, null]);
      }
    });
  });

  describe('ticket', () => {
    it('chỉ đổi được một lần; ticket lạ/hết hạn bị từ chối', async () => {
      const { ticket } = await login('google');
      expect((await http().post('/auth/oauth/exchange').send({ ticket })).status).toBe(401);
      expect((await http().post('/auth/oauth/exchange').send({ ticket: 'khong-co' })).status).toBe(401);
      const p = newProfile();
      const { state } = await start('google');
      const t = loc(await callback('google', { code: p.code, state })).searchParams.get('ticket')!;
      await redis.del(`oauth_ticket:${t}`);
      expect((await http().post('/auth/oauth/exchange').send({ ticket: t })).status).toBe(401);
    });

    it('tài khoản có 2FA: đổi ticket trả challenge, không cấp phiên', async () => {
      const p = newProfile();
      const first = await login('google', p);
      const auth = `Bearer ${first.ex!.body.accessToken}`;
      const setup = await http().post('/auth/mfa/setup').set('Authorization', auth);
      await http().post('/auth/mfa/enable').set('Authorization', auth).send({ code: totpNow(setup.body.secret) });
      const again = await login('google', p);
      expect(again.ex!.body).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });
      expect(again.ex!.body.accessToken).toBeUndefined();
    });
  });

  describe('liên kết / hủy liên kết', () => {
    it('người đã đăng nhập liên kết Google; sau đó đăng nhập bằng Google vào đúng tài khoản đó', async () => {
      const u = await makeUser(http);
      const p = newProfile();
      const { state } = await start('google', u.auth);
      const cb = await callback('google', { code: p.code, state });
      expect(loc(cb).searchParams.get('linked')).toBe('google');
      const list = await http().get('/auth/identities').set('Authorization', u.auth);
      expect(list.body.map((i: any) => i.provider)).toEqual(['google']);
      const viaGoogle = await login('google', p);
      expect(viaGoogle.ex!.body.user.id).toBe(u.id);
    });

    it('tài khoản social đã gắn với người khác -> identity_in_use; liên kết trùng nhà cung cấp -> provider_already_linked', async () => {
      const a = await makeUser(http);
      const b = await makeUser(http);
      const p = newProfile();
      await callback('google', { code: p.code, state: (await start('google', a.auth)).state });
      const other = await callback('google', { code: p.code, state: (await start('google', b.auth)).state });
      expect(loc(other).searchParams.get('error')).toBe('identity_in_use');
      const again = await callback('google', { code: newProfile().code, state: (await start('google', a.auth)).state });
      expect(loc(again).searchParams.get('error')).toBe('provider_already_linked');
    });

    it('state liên kết gắn với người dùng đã đăng nhập; không thể dùng làm state đăng nhập', async () => {
      const u = await makeUser(http);
      const { state } = await start('google', u.auth);
      const p = newProfile();
      const cb = await callback('google', { code: p.code, state });
      expect(loc(cb).searchParams.get('ticket')).toBeNull();
      expect(loc(cb).searchParams.get('linked')).toBe('google');
      expect((await db.selectFrom('auth_identities').select('user_id').where('provider_user_id', '=', p.profile.id).executeTakeFirstOrThrow()).user_id).toBe(u.id);
    });

    it('không hủy được cách đăng nhập duy nhất; có mật khẩu thì hủy được; hủy cái chưa liên kết -> 404', async () => {
      const social = await login('google');
      const sAuth = `Bearer ${social.ex!.body.accessToken}`;
      const blocked = await http().delete('/auth/identities/google').set('Authorization', sAuth);
      expect([blocked.status, blocked.body.error.code]).toEqual([409, 'last_login_method']);
      const u = await makeUser(http);
      await callback('google', { code: newProfile().code, state: (await start('google', u.auth)).state });
      expect((await http().delete('/auth/identities/google').set('Authorization', u.auth)).status).toBe(204);
      expect((await http().delete('/auth/identities/google').set('Authorization', u.auth)).status).toBe(404);
    });

    it('/auth/identities cần đăng nhập', async () => {
      expect((await http().get('/auth/identities')).status).toBe(401);
      expect((await http().delete('/auth/identities/google')).status).toBe(401);
    });
  });
});
