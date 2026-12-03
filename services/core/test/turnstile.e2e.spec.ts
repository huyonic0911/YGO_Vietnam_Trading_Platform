import { INestApplication } from '@nestjs/common';
import { createApp, Http, randomIp, registerUser } from './helpers';
import { TURNSTILE_FETCH } from '../src/modules/auth/turnstile.service';

describe('Turnstile (2.3)', () => {
  let app: INestApplication;
  let http: Http;
  const calls: { url: string; body: URLSearchParams }[] = [];
  let behavior: 'ok' | 'reject' | 'down' = 'ok';

  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body as URLSearchParams });
    if (behavior === 'down') throw new Error('network');
    return { json: async () => ({ success: behavior === 'ok' }) } as Response;
  }) as unknown as typeof fetch;

  beforeAll(async () => {
    process.env.TURNSTILE_SECRET = 'secret-cua-test';
    ({ app, http } = await createApp((b) => b.overrideProvider(TURNSTILE_FETCH).useValue(fakeFetch)));
  });
  afterAll(async () => {
    delete process.env.TURNSTILE_SECRET;
    await app.close();
  });
  beforeEach(() => {
    calls.length = 0;
    behavior = 'ok';
  });

  it('register thiếu token bị từ chối, không gọi Cloudflare', async () => {
    const { res } = await registerUser(http);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('captcha_failed');
    expect(calls).toHaveLength(0);
  });

  it('register với token hợp lệ: gửi đúng secret, token, IP tới Cloudflare', async () => {
    const ip = randomIp();
    const { res } = await registerUser(http, { turnstileToken: 'tok-1' }, ip);
    expect(res.status).toBe(201);
    expect(calls[0].url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(Object.fromEntries(calls[0].body)).toEqual({ secret: 'secret-cua-test', response: 'tok-1', remoteip: ip });
  });

  it('Cloudflare báo sai token: từ chối, không tạo user', async () => {
    behavior = 'reject';
    const { username, res } = await registerUser(http, { turnstileToken: 'tok-sai' });
    expect(res.status).toBe(400);
    const login = await http().post('/auth/login').send({ username, password: 'correct-horse-battery' });
    expect(login.status).toBe(401);
  });

  it('Cloudflare không phản hồi: fail-closed', async () => {
    behavior = 'down';
    expect((await registerUser(http, { turnstileToken: 'tok' })).res.status).toBe(400);
  });

  it('đăng nhập: sau 3 lần sai thì đòi captcha, có token hợp lệ thì vào được', async () => {
    const { username, password } = await registerUser(http, { turnstileToken: 'tok' });
    const ip = randomIp();
    for (let i = 0; i < 3; i++) {
      expect((await http(ip).post('/auth/login').send({ username, password: 'sai-mat-khau-xyz' })).status).toBe(401);
    }
    calls.length = 0;
    const need = await http(ip).post('/auth/login').send({ username, password });
    expect(need.status).toBe(401);
    expect(need.body.error.code).toBe('captcha_required');

    const ok = await http(ip).post('/auth/login').send({ username, password, turnstileToken: 'tok-login' });
    expect(ok.status).toBe(200);
  });

  it('đăng nhập sai mật khẩu kèm captcha hợp lệ vẫn 401 invalid_credentials', async () => {
    const { username } = await registerUser(http, { turnstileToken: 'tok' });
    const ip = randomIp();
    for (let i = 0; i < 3; i++) await http(ip).post('/auth/login').send({ username, password: 'sai-mat-khau-xyz' });
    const res = await http(ip).post('/auth/login').send({ username, password: 'van-sai-mat-khau', turnstileToken: 't' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('invalid_credentials');
  });
});
