import { NextRequest, NextResponse } from 'next/server';
import { callBackend } from '@/lib/backend';
import { clearRefreshCookie, errorResponse, REFRESH_COOKIE, rejectForeignOrigin, sessionResponse } from '@/lib/session';

/** Đổi refresh token trong cookie lấy access token mới (và xoay cookie). Không có/hết hạn thì xóa cookie. */
export async function POST(req: NextRequest) {
  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;
  const token = req.cookies.get(REFRESH_COOKIE)?.value;
  if (!token) return NextResponse.json({ error: { code: 'unauthorized', message: '' } }, { status: 401 });
  const r = await callBackend('/auth/refresh', req, { refreshToken: token });
  if (r.status === 401) {
    const res = errorResponse(r);
    clearRefreshCookie(res); // token đã bị xoay/thu hồi: bỏ cookie để không thử lại vô ích
    return res;
  }
  return sessionResponse(r);
}
