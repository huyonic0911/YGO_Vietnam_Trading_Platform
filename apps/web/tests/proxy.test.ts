// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST, PATCH, DELETE } from '@/app/api/v1/[...path]/route';
import { isAllowed } from '@/lib/proxy-config';

const HOST = 'ygo.test';
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock); process.env.API_BASE_URL = 'http://core:3000'; });
afterEach(() => vi.unstubAllGlobals());

const call = (h: (r: NextRequest, c: any) => Promise<Response>, method: string, path: string, opts: { body?: string; origin?: string | null; headers?: Record<string, string> } = {}) => {
  const headers: Record<string, string> = { host: HOST, ...opts.headers };
  const origin = opts.origin === undefined ? `https://${HOST}` : opts.origin;
  if (origin) headers.origin = origin;
  return h(new NextRequest(`https://${HOST}/api/v1/${path}`, { method, headers, body: opts.body }), { params: Promise.resolve({ path: path.split('?')[0].split('/') }) });
};
const upstream = (status = 200, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetchMock.mockResolvedValueOnce(new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } }));

describe('allowlist', () => {
  it.each([
    ['GET', 'profile/me'], ['PATCH', 'profile/me'], ['POST', 'media'], ['GET', 'media/0a1b2c3d-0000-4000-8000-000000000000'],
    ['POST', 'media/0a1b2c3d-0000-4000-8000-000000000000/complete'], ['PUT', 'trust/facebook'], ['DELETE', 'trust/legit-links/0a1b2c3d-0000-4000-8000-000000000000'],
    ['GET', 'auth/me'], ['GET', 'admin/users'], ['POST', 'admin/verifications/0a1b2c3d-0000-4000-8000-000000000000/decide'],
  ])('cho phép %s %s', (m, p) => expect(isAllowed(p, m)).toBe(true));

  it.each([
    ['POST', 'auth/login'], ['POST', 'auth/register'], ['POST', 'auth/refresh'], ['POST', 'auth/logout'], ['POST', 'auth/mfa/verify'],
    ['POST', 'auth/mfa/enable'], ['GET', 'health'], ['GET', 'users/abc'], ['DELETE', 'profile/me'], ['GET', 'admin/../auth/login'], ['GET', 'admin//users'],
    ['GET', 'profile/%2e%2e/auth'], ['GET', 'media/khong-phai-uuid'], ['POST', 'auth/oauth/exchange'], ['GET', ''],
  ])('chặn %s %s', (m, p) => expect(isAllowed(p, m)).toBe(false));
});

describe('proxy', () => {
  it('chuyển tiếp Authorization, IP khách, UA và query; trả nguyên trạng thái + thân', async () => {
    upstream(200, { ok: 1 });
    const res = await call(GET, 'GET', 'admin/users?q=ab&limit=5', { headers: { authorization: 'Bearer AT', 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'UA', cookie: 'ygo_rt=SECRET', 'x-evil': '1' } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://core:3000/admin/users?q=ab&limit=5');
    expect(init.headers).toEqual({ authorization: 'Bearer AT', 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'UA' }); // không chuyển cookie hay header lạ
    expect(await res.json()).toEqual({ ok: 1 });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('không bao giờ chuyển Set-Cookie của upstream về trình duyệt; giữ Retry-After', async () => {
    upstream(429, { error: { code: 'rate_limited' } }, { 'set-cookie': 'x=1', 'retry-after': '30' });
    const res = await call(PATCH, 'PATCH', 'profile/me', { body: '{}' });
    expect(res.status).toBe(429);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('retry-after')).toBe('30');
  });

  it('204 không có thân', async () => {
    upstream(204);
    const res = await call(DELETE, 'DELETE', 'trust/facebook');
    expect(res.status).toBe(204);
  });

  it('đường dẫn không nằm trong allowlist -> 404, không gọi upstream', async () => {
    const res = await call(POST, 'POST', 'auth/login', { body: '{}' });
    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('phương thức thay đổi trạng thái phải đúng Origin (CSRF); GET thì không cần', async () => {
    for (const origin of ['https://evil.example', null]) {
      const r = await call(PATCH, 'PATCH', 'profile/me', { body: '{}', origin });
      expect([origin, r.status]).toEqual([origin, 403]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    upstream(200, {});
    expect((await call(GET, 'GET', 'profile/me', { origin: null })).status).toBe(200);
  });

  it('upstream sập -> 502 mã network', async () => {
    fetchMock.mockRejectedValueOnce(new Error('down'));
    const res = await call(GET, 'GET', 'profile/me');
    expect([res.status, (await res.json()).error.code]).toEqual([502, 'network']);
  });
});
