import { NextRequest, NextResponse } from 'next/server';
import { callBackend } from '@/lib/backend';
import { errorResponse, rejectForeignOrigin } from '@/lib/session';

const PROVIDERS = new Set(['google', 'facebook']);

export async function POST(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const blocked = rejectForeignOrigin(req);
  if (blocked) return blocked;
  const { provider } = await ctx.params;
  if (!PROVIDERS.has(provider)) return NextResponse.json({ error: { code: 'not_found', message: '' } }, { status: 404 });
  const r = await callBackend(`/auth/oauth/${provider}/start`, req);
  return r.status === 200 && typeof r.body?.authorizeUrl === 'string' ? NextResponse.json({ authorizeUrl: r.body.authorizeUrl }) : errorResponse(r);
}
