import { NextRequest, NextResponse } from 'next/server';
import { callBackend } from '@/lib/backend';
import { rejectForeignOrigin, sessionResponse } from '@/lib/session';

/** Bật 2FA: backend cấp phiên mới (mfa=true) và thu hồi phiên cũ, nên refresh token mới phải được đặt vào cookie ở đây. */
export async function POST(req: NextRequest) {
  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;
  const bearer = req.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!bearer) return NextResponse.json({ error: { code: 'unauthorized', message: '' } }, { status: 401 });
  const { code } = await req.json().catch(() => ({}));
  return sessionResponse(await callBackend('/auth/mfa/enable', req, { code }, bearer));
}
