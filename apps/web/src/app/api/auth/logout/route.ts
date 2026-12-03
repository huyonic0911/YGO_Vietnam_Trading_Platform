import { NextRequest, NextResponse } from 'next/server';
import { callBackend } from '@/lib/backend';
import { clearRefreshCookie, REFRESH_COOKIE, rejectForeignOrigin } from '@/lib/session';

/** Thu hồi phiên ở backend (nếu có thể) và luôn xóa cookie. */
export async function POST(req: NextRequest) {
  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;
  const token = req.cookies.get(REFRESH_COOKIE)?.value;
  if (token) await callBackend('/auth/logout', req, { refreshToken: token });
  const res = new NextResponse(null, { status: 204 });
  clearRefreshCookie(res);
  return res;
}
