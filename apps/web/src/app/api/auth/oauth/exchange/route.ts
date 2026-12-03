import { NextRequest } from 'next/server';
import { callBackend } from '@/lib/backend';
import { rejectForeignOrigin, sessionResponse } from '@/lib/session';

export async function POST(req: NextRequest) {
  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;
  const { ticket } = await req.json().catch(() => ({}));
  return sessionResponse(await callBackend('/auth/oauth/exchange', req, { ticket }));
}
