import { NextRequest, NextResponse } from 'next/server';
import type { BackendResult } from './backend';

export const REFRESH_COOKIE = 'ygo_rt';
const REFRESH_MAX_AGE = 60 * 60 * 24 * 30;

/**
 * Refresh token chỉ nằm trong cookie httpOnly: JavaScript của trang (kể cả khi bị XSS) không đọc được.
 * Path giới hạn ở /api/auth nên trình duyệt không gửi nó tới bất kỳ route nào khác; SameSite=Strict chặn CSRF.
 */
export function setRefreshCookie(res: NextResponse, token: string) {
  res.cookies.set({
    name: REFRESH_COOKIE, value: token, httpOnly: true, secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict', path: '/api/auth', maxAge: REFRESH_MAX_AGE,
  });
}

export function clearRefreshCookie(res: NextResponse) {
  res.cookies.set({ name: REFRESH_COOKIE, value: '', httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/api/auth', maxAge: 0 });
}

/**
 * Chống CSRF thêm một lớp: các POST thay đổi trạng thái phải đến từ chính origin của trang.
 * Trả về lỗi 403 nếu thiếu hoặc khác origin.
 */
export function rejectForeignOrigin(req: NextRequest): NextResponse | null {
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? req.nextUrl.host;
  let ok = false;
  try { ok = !!origin && new URL(origin).host === host; } catch { ok = false; }
  return ok ? null : NextResponse.json({ error: { code: 'forbidden_origin', message: 'forbidden' } }, { status: 403 });
}

/** Chuyển lỗi của backend sang phản hồi cho trình duyệt (giữ mã lỗi, thời gian chờ). */
export function errorResponse(r: BackendResult): NextResponse {
  const code = r.body?.error?.code ?? (r.status === 502 ? 'network' : 'internal');
  const res = NextResponse.json({ error: { code, message: r.body?.error?.message ?? '', ...(r.retryAfterSec ? { retryAfterSec: r.retryAfterSec } : {}) } }, { status: r.status >= 400 ? r.status : 500 });
  if (r.retryAfterSec) res.headers.set('retry-after', String(r.retryAfterSec));
  return res;
}

/**
 * Nếu backend trả phiên đầy đủ: đặt refresh token vào cookie và LOẠI NÓ khỏi thân phản hồi.
 * Nếu trả challenge 2FA: chuyển tiếp nguyên vẹn (mfaToken sống 5 phút, chưa phải phiên).
 */
export function sessionResponse(r: BackendResult, okStatus = 200): NextResponse {
  if (r.status >= 400 || !r.body) return errorResponse(r);
  if (r.body.mfaRequired) return NextResponse.json({ mfaRequired: true, mfaToken: r.body.mfaToken }, { status: 200 });
  const { refreshToken, ...rest } = r.body;
  const res = NextResponse.json(rest, { status: okStatus });
  if (typeof refreshToken === 'string') setRefreshCookie(res, refreshToken);
  res.headers.set('cache-control', 'no-store');
  return res;
}
