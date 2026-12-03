/** Logo ảnh của đơn vị vận chuyển (public/carriers); "Tự giao"/"Khác" không có logo nên dùng chữ lồng. */
const IMG: Record<string, string> = {
  ghn: 'ghn.jpeg', ghtk: 'ghtk.png', spx: 'spx.png', viettel_post: 'viettel_post.png', vnpost: 'vnpost.png',
  jt: 'jt.jpeg', ninja_van: 'ninja_van.webp', grab: 'grab.jpg', ahamove: 'ahamove.png',
};

const BRAND: Record<string, { bg: string; fg: string; mark: string }> = {
  self: { bg: '#64748b', fg: '#fff', mark: 'Tự' },
  other: { bg: '#94a3b8', fg: '#fff', mark: '···' },
};

export function CarrierLogo({ id, name }: { id: string; name?: string }) {
  const img = IMG[id];
  if (img) return <span className="carrier-logo carrier-logo-img"><img src={`/carriers/${img}`} alt={name ?? ''} width={44} height={44} loading="lazy" /></span>;
  const b = BRAND[id] ?? BRAND.other;
  return <span className="carrier-logo" style={{ background: b.bg, color: b.fg }} aria-hidden="true" data-len={b.mark.length}>{b.mark}</span>;
}
