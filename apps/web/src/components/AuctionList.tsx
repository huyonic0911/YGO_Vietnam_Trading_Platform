'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { formatVnd } from '@/lib/format';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

export interface AuctionRow { id: string; title: string; status: 'live' | 'scheduled'; startsAt: string; endsAt: string; seller: string; lotCount: number; fromPrice: number | null; firstName: string | null; thumbUrl: string | null }

/** Thẻ một phiên đấu giá (dùng ở trang danh sách và trang chủ). */
export function AuctionTile({ a }: { a: AuctionRow }) {
  return (
    <li className="tile">
      <Link href={`/auctions/${a.id}`}>
        {a.thumbUrl ? <img src={a.thumbUrl} alt={a.firstName ?? a.title} loading="lazy" /> : <div className="noimg" aria-hidden="true" />}
        <div className="body">
          <strong>{a.title}</strong>
          <span className="badge">{a.status === 'live' ? t.auction.live : t.auction.scheduled}</span>
          <span className="hint">{a.lotCount} {t.auction.lotCount}{a.fromPrice !== null ? ` · ${t.auction.fromPrice} ${formatVnd(a.fromPrice)}` : ''}</span>
          <span className="hint">{a.status === 'live' ? t.auction.endsAtLabel : t.auction.startsAtLabel}: {new Date(a.status === 'live' ? a.endsAt : a.startsAt).toLocaleString('vi-VN')}</span>
          <span className="hint">{t.auction.byseller}: @{a.seller}</span>
        </div>
      </Link>
    </li>
  );
}

/** Duyệt các phiên đấu giá đang diễn ra / sắp diễn ra (công khai, không cần đăng nhập). */
export function AuctionList() {
  const { authedJson } = useAuth();
  const [rows, setRows] = useState<AuctionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    authedJson<AuctionRow[]>('GET', 'auctions').then(setRows, (e) => setError(errorText(e instanceof ApiError ? e.code : undefined)));
  }, [authedJson]);
  return (
    <div className="market stack">
      <h1>{t.auction.browseTitle}</h1>
      {error && <p role="alert" className="error">{error}</p>}
      {rows && rows.length === 0 && <p className="hint">{t.auction.browseEmpty}</p>}
      <ul className="grid" style={{ listStyle: 'none', padding: 0 }}>
        {(rows ?? []).map((a) => <AuctionTile key={a.id} a={a} />)}
      </ul>
    </div>
  );
}
