// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { POST as exchange } from '@/app/api/auth/oauth/exchange/route';
import { POST as oauthStart } from '@/app/api/auth/oauth/[provider]/start/route';
import { POST as refresh } from '@/app/api/auth/refresh/route';
import { POST as register } from '@/app/api/auth/register/route';
import { POST as verifyMfa } from '@/app/api/auth/mfa/verify/route';
import { POST as enableMfa } from '@/app/api/auth/mfa/enable/route';
import { REFRESH_COOKIE } from '@/lib/session';

const SESSION = { accessToken: 'AT', refreshToken: 'SECRET-REFRESH', expiresIn: 900, mfa: false, user: { id: 'u1', username: 'a', displayName: 'A', role: 'user' } };
const HOST = 'ygo.test';

let fetchMock: ReturnType<typeof vi.fn>;
const backend = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  fetchMock.mockResolvedValueOnce(new Response(body === null ? null : JSON.stringify(body), { status, headers }));

function req(path: string, body: unknown = {}, opts: { origin?: string | null; cookie?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { host: HOST, 'content-type': 'application/json', ...opts.headers };
  const origin = opts.origin === undefined ? `https://${HOST}` : opts.origin;
  if (origin) headers.origin = origin;
  if (opts.cookie) headers.cookie = opts.cookie;
  return new NextRequest(`https://${HOST}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}
const setCookie = (res: Response) => res.headers.get('set-cookie') ?? '';

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  process.env.API_BASE_URL = 'http://core:3000';
});
afterEach(() => vi.unstubAllGlobals());

describe('BFF đăng nhập', () => {
  it('đăng nhập: refresh token vào cookie httpOnly/strict/path /api/auth và KHÔNG có trong thân phản hồi', async () => {
    backend(200, SESSION);
    const res = await login(req('/api/auth/login', { username: 'a', password: 'pw' }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ accessToken: 'AT', user: { id: 'u1' } });
    expect(JSON.stringify(body)).not.toContain('SECRET-REFRESH');
    const c = setCookie(res);
    expect(c).toContain(`${REFRESH_COOKIE}=SECRET-REFRESH`);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=strict/i);
    expect(c).toMatch(/Path=\/api\/auth/i);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('chỉ chuyển tiếp các trường cần thiết tới backend (không để lọt trường lạ)', async () => {
    backend(200, SESSION);
    await login(req('/api/auth/login', { username: 'a', password: 'pw', turnstileToken: 'tk', role: 'admin', extra: 1 }));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://core:3000/auth/login');
    expect(JSON.parse(init.body)).toEqual({ username: 'a', password: 'pw', turnstileToken: 'tk' });
  });

  it('chuyển tiếp IP thật và User-Agent để rate limit tính theo từng khách', async () => {
    backend(200, SESSION);
    await login(req('/api/auth/login', { username: 'a', password: 'pw' }, { headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'TestUA' } }));
    const h = fetchMock.mock.calls[0][1].headers;
    expect(h['cf-connecting-ip']).toBe('203.0.113.9');
    expect(h['user-agent']).toBe('TestUA');
  });

  it('tài khoản có 2FA: trả challenge, không đặt cookie', async () => {
    backend(200, { mfaRequired: true, mfaToken: 'MT' });
    const res = await login(req('/api/auth/login', { username: 'a', password: 'pw' }));
    expect(await res.json()).toEqual({ mfaRequired: true, mfaToken: 'MT' });
    expect(setCookie(res)).toBe('');
  });

  it('xác thực 2FA thành công thì đặt cookie', async () => {
    backend(200, { ...SESSION, mfa: true });
    const res = await verifyMfa(req('/api/auth/mfa/verify', { mfaToken: 'MT', code: '123456' }));
    expect(setCookie(res)).toContain(`${REFRESH_COOKIE}=SECRET-REFRESH`);
    expect(JSON.stringify(await res.json())).not.toContain('SECRET-REFRESH');
  });

  it('lỗi backend được giữ nguyên mã và thời gian chờ, không đặt cookie', async () => {
    backend(429, { error: { code: 'login_locked', message: 'x' } }, { 'retry-after': '600' });
    const res = await login(req('/api/auth/login', { username: 'a', password: 'pw' }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { code: 'login_locked', message: 'x', retryAfterSec: 600 } });
    expect(res.headers.get('retry-after')).toBe('600');
    expect(setCookie(res)).toBe('');
  });

  it('backend không phản hồi -> 502 mã network; phản hồi không phải JSON -> không sập', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const a = await login(req('/api/auth/login', { username: 'a', password: 'pw' }));
    expect([a.status, (await a.json()).error.code]).toEqual([502, 'network']);
    fetchMock.mockResolvedValueOnce(new Response('<html>oops</html>', { status: 500 }));
    const b = await login(req('/api/auth/login', { username: 'a', password: 'pw' }));
    expect(b.status).toBe(500);
    expect((await b.json()).error.code).toBe('internal');
  });

  it('đăng ký trả 201 và đặt cookie', async () => {
    backend(201, SESSION);
    const res = await register(req('/api/auth/register', { username: 'a', password: 'pw12345678' }));
    expect(res.status).toBe(201);
    expect(setCookie(res)).toContain(REFRESH_COOKIE);
  });

  it('thân yêu cầu không phải JSON không làm sập handler', async () => {
    backend(422, { error: { code: 'validation_failed', message: '' } });
    const r = new NextRequest(`https://${HOST}/api/auth/login`, { method: 'POST', headers: { host: HOST, origin: `https://${HOST}` }, body: 'khong-phai-json' });
    expect((await login(r)).status).toBe(422);
  });
});

describe('BFF bật 2FA', () => {
  it('chuyển Authorization tới backend, đặt cookie mới, không lộ refresh token trong thân', async () => {
    backend(200, { ...SESSION, refreshToken: 'NEW-RT', mfa: true });
    const res = await enableMfa(req('/api/auth/mfa/enable', { code: '123456' }, { headers: { authorization: 'Bearer AT-OLD' } }));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://core:3000/auth/mfa/enable');
    expect(init.headers.authorization).toBe('Bearer AT-OLD');
    expect(JSON.parse(init.body)).toEqual({ code: '123456' });
    expect(setCookie(res)).toContain(`${REFRESH_COOKIE}=NEW-RT`);
    expect(JSON.stringify(await res.json())).not.toContain('NEW-RT');
  });

  it('thiếu Authorization -> 401, không gọi backend; Origin lạ -> 403', async () => {
    expect((await enableMfa(req('/api/auth/mfa/enable', { code: '1' }))).status).toBe(401);
    expect((await enableMfa(req('/api/auth/mfa/enable', {}, { origin: 'https://evil.example', headers: { authorization: 'Bearer x' } }))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('BFF refresh / logout', () => {
  it('refresh: đọc cookie, xoay cookie, không lộ token trong thân', async () => {
    backend(200, { ...SESSION, refreshToken: 'ROTATED' });
    const res = await refresh(req('/api/auth/refresh', undefined, { cookie: `${REFRESH_COOKIE}=OLD` }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ refreshToken: 'OLD' });
    expect(setCookie(res)).toContain(`${REFRESH_COOKIE}=ROTATED`);
    expect(JSON.stringify(await res.json())).not.toContain('ROTATED');
  });

  it('refresh không có cookie -> 401 và không gọi backend', async () => {
    const res = await refresh(req('/api/auth/refresh'));
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refresh bị backend từ chối (token đã xoay/thu hồi) -> xóa cookie', async () => {
    backend(401, { error: { code: 'invalid_refresh_token', message: '' } });
    const res = await refresh(req('/api/auth/refresh', undefined, { cookie: `${REFRESH_COOKIE}=STALE` }));
    expect(res.status).toBe(401);
    expect(setCookie(res)).toMatch(new RegExp(`${REFRESH_COOKIE}=;.*Max-Age=0`, 'i'));
  });

  it('refresh gặp lỗi mạng tạm thời thì GIỮ cookie (không đăng xuất người dùng oan)', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    const res = await refresh(req('/api/auth/refresh', undefined, { cookie: `${REFRESH_COOKIE}=OK` }));
    expect(res.status).toBe(502);
    expect(setCookie(res)).not.toMatch(/Max-Age=0/i);
  });

  it('logout: thu hồi ở backend và luôn xóa cookie, kể cả khi backend lỗi', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    const res = await logout(req('/api/auth/logout', undefined, { cookie: `${REFRESH_COOKIE}=T` }));
    expect(res.status).toBe(204);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ refreshToken: 'T' });
    expect(setCookie(res)).toMatch(/Max-Age=0/i);
  });
});

describe('BFF OAuth', () => {
  it('start: trả authorizeUrl; nhà cung cấp lạ -> 404 không gọi backend', async () => {
    backend(200, { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' });
    const ok = await oauthStart(req('/api/auth/oauth/google/start'), { params: Promise.resolve({ provider: 'google' }) });
    expect(await ok.json()).toEqual({ authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' });
    fetchMock.mockClear();
    const bad = await oauthStart(req('/api/auth/oauth/evil/start'), { params: Promise.resolve({ provider: '../admin' }) });
    expect(bad.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('exchange: đổi ticket lấy phiên, đặt cookie', async () => {
    backend(200, SESSION);
    const res = await exchange(req('/api/auth/oauth/exchange', { ticket: 'tk' }));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ ticket: 'tk' });
    expect(setCookie(res)).toContain(REFRESH_COOKIE);
  });
});

describe('chống CSRF (kiểm tra Origin)', () => {
  const handlers: [string, (r: NextRequest) => Promise<Response>][] = [
    ['login', login], ['register', register], ['refresh', refresh], ['logout', logout], ['mfa', verifyMfa], ['exchange', exchange],
  ];
  it.each(handlers)('%s từ chối Origin lạ hoặc thiếu Origin, không gọi backend', async (_n, h) => {
    for (const origin of ['https://evil.example', null, 'https://ygo.test.evil.com', 'null']) {
      const res = await h(req('/api/auth/x', {}, { origin, cookie: `${REFRESH_COOKIE}=T` }));
      expect([origin, res.status]).toEqual([origin, 403]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('chấp nhận đúng origin, kể cả khi đứng sau proxy (x-forwarded-host)', async () => {
    backend(200, SESSION);
    const res = await login(req('/api/auth/login', {}, { headers: { host: 'internal:3001', 'x-forwarded-host': HOST } }));
    expect(res.status).toBe(200);
  });
});
