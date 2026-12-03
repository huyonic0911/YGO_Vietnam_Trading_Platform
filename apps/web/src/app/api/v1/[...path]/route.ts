import { NextRequest, NextResponse } from 'next/server';
import { isAllowed } from '@/lib/proxy-config';
import { rejectForeignOrigin } from '@/lib/session';

const base = () => (process.env.API_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');

/** Chuyển tiếp có kiểm soát tới API lõi, mang theo Authorization của người dùng. Không bao giờ chuyển Set-Cookie. */
async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const joined = path.join('/');
  if (!isAllowed(joined, req.method)) return NextResponse.json({ error: { code: 'not_found', message: '' } }, { status: 404 });
  if (req.method !== 'GET') {
    const blocked = rejectForeignOrigin(req);
    if (blocked) return blocked;
  }
  const headers: Record<string, string> = {};
  for (const h of ['authorization', 'content-type', 'cf-connecting-ip', 'user-agent']) {
    const v = req.headers.get(h);
    if (v) headers[h] = v;
  }
  const hasBody = !['GET', 'DELETE'].includes(req.method);
  let res: Response;
  try {
    res = await fetch(`${base()}/${joined}${req.nextUrl.search}`, {
      method: req.method, headers, body: hasBody ? await req.text() : undefined,
      signal: AbortSignal.timeout(15_000), cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ error: { code: 'network', message: 'upstream unreachable' } }, { status: 502 });
  }
  const out = new NextResponse(res.status === 204 ? null : await res.text(), { status: res.status });
  const ct = res.headers.get('content-type');
  if (ct) out.headers.set('content-type', ct);
  const ra = res.headers.get('retry-after');
  if (ra) out.headers.set('retry-after', ra);
  out.headers.set('cache-control', 'no-store');
  return out;
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
