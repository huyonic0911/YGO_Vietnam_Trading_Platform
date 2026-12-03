'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { formatVnd } from '@/lib/format';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

interface HoldingRow { id: string; status: string; role: 'buyer' | 'seller'; buyer: string; seller: string; itemCount: number; itemsTotal: number; shippingFee: number | null; expiresAt: string }
interface HoldingView {
  id: string; status: string; role: 'buyer' | 'seller'; buyer: string; seller: string; itemsTotal: number; shippingFee: number | null; shippingNegotiable: boolean; total: number; expiresAt: string;
  items: { id: string; card: string; condition: string; price: number; source: string; thumbUrl: string | null }[]; deal: { id: string; status: string } | null;
}
const code = (e: unknown) => (e instanceof ApiError ? e.code : undefined);

export function HoldingsList() {
  const { user, loading, authedJson } = useAuth();
  const [rows, setRows] = useState<HoldingRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (user) authedJson<HoldingRow[]>('GET', 'holdings').then(setRows, (e) => setError(errorText(code(e)))); }, [user, authedJson]);
  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;
  return (
    <div className="stack">
      <h1>{t.deal.holdingsTitle}</h1>
      {error && <p role="alert" className="error">{error}</p>}
      {rows && (rows.length === 0 ? <p className="hint">{t.deal.empty}</p> : (
        <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
          {rows.map((r) => (
            <li key={r.id} className="item">
              <Link href={`/holdings/${r.id}`}><strong>{r.role === 'buyer' ? `${t.deal.asBuyer} · @${r.seller}` : `${t.deal.asSeller} · @${r.buyer}`}</strong></Link>
              <span className="hint">{t.deal.statuses[r.status] ?? r.status} · {r.itemCount} thẻ · {formatVnd(r.itemsTotal)}{r.shippingFee !== null && ` + ${formatVnd(r.shippingFee)}`}</span>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

export function HoldingDetail({ id }: { id: string }) {
  const { user, loading, authedJson } = useAuth();
  const router = useRouter();
  const [h, setH] = useState<HoldingView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => authedJson<HoldingView>('GET', `holdings/${id}`).then(setH, (e) => setError(errorText(code(e)))), [authedJson, id]);
  useEffect(() => { if (user) load(); }, [user, load]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;
  if (error && !h) return <p role="alert" className="error">{error}</p>;
  if (!h) return null;
  const expired = h.status === 'expired' || (h.status === 'holding' && new Date(h.expiresAt).getTime() <= Date.now());
  const peer = h.role === 'buyer' ? h.seller : h.buyer;

  async function negotiate() {
    setBusy(true); setError(null);
    try { const r = await authedJson<{ dealId: string }>('POST', `holdings/${id}/negotiate`); router.push(`/deals/${r.dealId}`); }
    catch (e) { setError(errorText(code(e))); setBusy(false); }
  }
  async function release() {
    setBusy(true); setError(null);
    try { await authedJson('POST', `holdings/${id}/release`); setOk(t.deal.release); await load(); } catch (e) { setError(errorText(code(e))); }
    setBusy(false);
  }
  return (
    <article className="stack">
      <h1>{t.deal.holdingTitle}</h1>
      <p><span className="badge">{t.deal.statuses[h.status] ?? h.status}</span> · {h.role === 'buyer' ? t.deal.asBuyer : t.deal.asSeller} · @{peer}</p>
      <ul className="grid">{h.items.map((i) => (
        <li key={i.id} className="tile"><div className="body">{i.thumbUrl && <img src={i.thumbUrl} alt={i.card} />}<strong>{i.card}</strong><span className="hint">{i.condition}</span><span className="price">{formatVnd(i.price)}</span></div></li>
      ))}</ul>
      <dl>
        <dt>{t.deal.itemsTotal}</dt><dd>{formatVnd(h.itemsTotal)}</dd>
        <dt>{t.deal.shipping}</dt><dd>{h.shippingNegotiable ? t.deal.shippingNegotiable : formatVnd(h.shippingFee ?? 0)}</dd>
        <dt>{t.deal.total}</dt><dd><strong>{formatVnd(h.total)}</strong>{h.shippingNegotiable && ' + ship'}</dd>
        <dt>{t.deal.expiresAt}</dt><dd>{new Date(h.expiresAt).toLocaleString('vi-VN')}</dd>
      </dl>
      {h.role === 'buyer' && h.status === 'holding' && !expired && <><p className="hint">{t.deal.negotiateHint}</p><button className="btn" disabled={busy} onClick={negotiate}>{t.deal.negotiate}</button></>}
      {h.deal && <p><Link href={`/deals/${h.deal.id}`}>{t.deal.dealTitle}: {t.deal.dealStatuses[h.deal.status] ?? h.deal.status}</Link></p>}
      {h.role === 'seller' && expired && h.status !== 'cancelled' && <><p className="hint">{t.deal.releaseHint}</p><button className="btn btn-secondary" disabled={busy} onClick={release}>{t.deal.release}</button></>}
      <p><Link href={`/chat?with=${encodeURIComponent(peer)}`}>{t.deal.chat}</Link></p>
      {error && <p role="alert" className="error">{error}</p>}
      {ok && <p role="status">{ok}</p>}
    </article>
  );
}
