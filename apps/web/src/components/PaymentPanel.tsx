'use client';
import { useState } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

/** Chỉ người thắng (và người bán) xem được; mỗi lần bấm xem đều được ghi audit ở server. Chỉ tải khi người dùng bấm. */
export function PaymentPanel({ auctionId }: { auctionId: string }) {
  const { authedJson } = useAuth();
  const [info, setInfo] = useState<{ bank: string; holder: string; account: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function load() {
    setError(null);
    try { setInfo(await authedJson('GET', `auctions/${auctionId}/payment`)); } catch (e) { setError(e instanceof ApiError && e.code === 'not_found' ? t.auction.paymentHint : errorText(e instanceof ApiError ? e.code : undefined)); }
  }
  return (
    <section className="item" aria-label={t.auction.payment}>
      <h2>{t.auction.payment}</h2>
      <p className="hint">{t.auction.paymentHint}</p>
      {!info && <button type="button" className="btn btn-secondary" onClick={load}>{t.auction.seePayment}</button>}
      {error && <p role="alert" className="error">{error}</p>}
      {info && <dl><dt>{t.auction.bank}</dt><dd>{info.bank}</dd><dt>{t.auction.holder}</dt><dd>{info.holder}</dd><dt>{t.auction.account}</dt><dd>{info.account}</dd></dl>}
    </section>
  );
}
