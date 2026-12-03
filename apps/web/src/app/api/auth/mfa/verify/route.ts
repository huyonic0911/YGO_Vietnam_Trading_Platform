import { NextRequest } from 'next/server';
import { callBackend } from '@/lib/backend';
import { rejectForeignOrigin, sessionResponse } from '@/lib/session';

export async function POST(req: NextRequest) {
  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;
  const { mfaToken, code } = await req.json().catch(() => ({}));
  return sessionResponse(await callBackend('/auth/mfa/verify', req, { mfaToken, code }));
}
