'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

/** Mua thường (giá cố định). Thẻ được giữ cho người mua và đưa vào holding; tiền chuyển trực tiếp giữa hai bên. */
export function BuyButton({ listingId, sellerUsername }: { listingId: string; sellerUsername?: string }) {
  const { user, authedJson } = useAuth();
  const [state, setState] = useState<{ error?: string; groupId?: string }>({});
  const [busy, setBusy] = useState(false);
  if (!user) return <p className="hint"><Link href="/login">{t.nav.login}</Link></p>;
  if (user.username === sellerUsername) return null;
  async function buy() {
    setBusy(true); setState({});
    try { const r = await authedJson<{ groupId: string }>('POST', `listings/${listingId}/buy`); setState({ groupId: r.groupId }); }
    catch (e) { setState({ error: errorText(e instanceof ApiError ? e.code : undefined) }); setBusy(false); }
  }
  if (state.groupId) return <p role="status">{t.deal.bought} <Link href={`/holdings/${state.groupId}`}>{t.nav.holdings}</Link></p>;
  return <div className="stack"><button className="btn" disabled={busy} onClick={buy}>{t.deal.buy}</button>{state.error && <p role="alert" className="error">{state.error}</p>}</div>;
}
