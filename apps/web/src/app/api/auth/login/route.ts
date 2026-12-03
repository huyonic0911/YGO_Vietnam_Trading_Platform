import { NextRequest } from 'next/server';
import { callBackend } from '@/lib/backend';
import { rejectForeignOrigin, sessionResponse } from '@/lib/session';

export async function POST(req: NextRequest) {
  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;
  const { username, password, turnstileToken } = await req.json().catch(() => ({}));
  return sessionResponse(await callBackend('/auth/login', req, { username, password, turnstileToken }));
}
