import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { AuthProvider } from '@/components/AuthProvider';

export const router = { push: vi.fn(), replace: vi.fn() };
export let searchParams = new URLSearchParams();
export const setSearchParams = (q: string) => { searchParams = new URLSearchParams(q); };

export const SESSION = { accessToken: 'AT', expiresIn: 900, mfa: false, user: { id: 'u1', username: 'a', displayName: 'Người A', role: 'user' } };

type Route = (body: any, method: string) => { status?: number; body?: unknown };
/** fetch giả theo đường dẫn; mặc định /api/auth/refresh trả 401 (chưa đăng nhập). Ghi lại mọi lời gọi. */
export function mockApi(routes: Record<string, Route | ReturnType<Route>> = {}) {
  const calls: { path: string; body: any }[] = [];
  const fn = vi.fn(async (path: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    const key = path.split('?')[0]; // route giả khớp theo đường dẫn, bỏ query string
    const r = routes[key] ?? (key === '/api/auth/refresh' ? { status: 401, body: { error: { code: 'unauthorized' } } } : { status: 500, body: {} });
    const out = typeof r === 'function' ? r(body, (init?.method ?? 'GET').toUpperCase()) : r;
    const status = out.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(out.body ?? {}), { status });
  });
  vi.stubGlobal('fetch', fn);
  return { calls, fn, to: (path: string) => calls.filter((c) => c.path.split('?')[0] === path) };
}

export const renderWithAuth = (ui: ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
export const err = (status: number, code: string) => ({ status, body: { error: { code, message: '' } } });
