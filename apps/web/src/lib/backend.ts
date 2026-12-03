import type { NextRequest } from 'next/server';

export interface BackendResult {
  status: number;
  body: any;
  retryAfterSec?: number;
}

const base = () => (process.env.API_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');

/**
 * Gọi API lõi từ server Next.js. Chuyển tiếp IP thật của khách (Cloudflare gắn CF-Connecting-IP) để rate limit và
 * khóa đăng nhập tính theo từng người dùng chứ không theo IP của máy chủ web. Backend chỉ tin header này khi
 * TRUST_CF_HEADER=true (origin đã khóa sau Cloudflare Tunnel).
 */
export async function callBackend(path: string, req: NextRequest, payload?: unknown, bearer?: string): Promise<BackendResult> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const ip = req.headers.get('cf-connecting-ip');
  if (ip) headers['cf-connecting-ip'] = ip;
  const ua = req.headers.get('user-agent');
  if (ua) headers['user-agent'] = ua;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  try {
    const res = await fetch(`${base()}${path}`, {
      method: 'POST',
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
      cache: 'no-store',
    });
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    const ra = Number(res.headers.get('retry-after'));
    return { status: res.status, body, retryAfterSec: Number.isFinite(ra) && ra > 0 ? ra : undefined };
  } catch {
    return { status: 502, body: { error: { code: 'network', message: 'upstream unreachable' } } };
  }
}
