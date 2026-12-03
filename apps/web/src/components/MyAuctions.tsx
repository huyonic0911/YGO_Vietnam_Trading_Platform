'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

interface Row { id: string; title: string; status: string; starts_at: string; ends_at: string }
const label = (s: string) => ({ scheduled: t.auction.scheduled, live: t.auction.live, closed: t.auction.closed, cancelled: t.auction.cancelled } as Record<string, string>)[s] ?? s;

export function MyAuctions() {
  const { user, loading, authedJson } = useAuth();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => authedJson<Row[]>('GET', 'me/auctions').then(setRows, (e) => setError(errorText(e instanceof ApiError ? e.code : undefined))), [authedJson]);
  useEffect(() => { if (user) load(); }, [user, load]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;
  async function cancel(id: string) {
    setError(null);
    try { await authedJson('POST', `auctions/${id}/cancel`); await load(); } catch (e) { setError(errorText(e instanceof ApiError ? e.code : undefined)); }
  }
  return (
    <div className="stack">
      <h1>{t.auction.mine}</h1>
      <p><Link href="/auctions/new">{t.auction.newTitle}</Link></p>
      {error && <p role="alert" className="error">{error}</p>}
      {rows && (rows.length === 0 ? <p className="hint">{t.market.empty}</p> : (
        <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
          {rows.map((r) => (
            <li key={r.id} className="item">
              <strong>{r.title}</strong>
              <span className="hint">{label(r.status)} · {new Date(r.ends_at).toLocaleString('vi-VN')}</span>
              <div className="row">
                <Link href={`/auctions/${r.id}`}>{t.auction.open}</Link>
                {r.status === 'scheduled' && <button type="button" className="btn btn-secondary" onClick={() => cancel(r.id)}>{t.auction.cancelAuction}</button>}
              </div>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}
