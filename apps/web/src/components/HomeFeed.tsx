'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { AuctionTile, type AuctionRow } from './AuctionList';
import { useAuth } from './AuthProvider';
import { ListingTile, type TileItem } from './ListingTile';

/** Trang chủ: giới thiệu + phiên đấu giá đang diễn ra + sản phẩm mới đăng (công khai, không cần đăng nhập). */
export function HomeFeed() {
  const { user, loading, authedJson } = useAuth();
  const [auctions, setAuctions] = useState<AuctionRow[] | null>(null);
  const [items, setItems] = useState<TileItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fail = (e: unknown) => setError(errorText(e instanceof ApiError ? e.code : undefined));
    authedJson<AuctionRow[]>('GET', 'auctions').then((r) => setAuctions(r.slice(0, 4)), fail);
    authedJson<{ items: TileItem[] }>('GET', 'listings?sort=new&limit=8').then((r) => setItems(r.items), fail);
  }, [authedJson]);

  return (
    <div className="home market stack">
      <section className="home-hero">
        <h1>{t.home.title}</h1>
        <p>{t.home.subtitle}</p>
        <div className="row">
          <Link href="/listings" className="btn">{t.home.ctaMarket}</Link>
          <Link href="/auctions" className="btn btn-secondary">{t.home.ctaAuctions}</Link>
          {!loading && (user ? <Link href="/sell" className="btn btn-secondary">{t.nav.sell}</Link> : <Link href="/register" className="btn btn-secondary">{t.nav.register}</Link>)}
        </div>
      </section>

      {error && <p role="alert" className="error">{error}</p>}

      <section className="stack" aria-label={t.home.liveAuctions}>
        <div className="home-head"><h2>{t.home.liveAuctions}</h2><Link href="/auctions">{t.home.viewAll}</Link></div>
        {auctions && auctions.length === 0 && <p className="hint">{t.auction.browseEmpty}</p>}
        <ul className="grid" style={{ listStyle: 'none', padding: 0 }}>{(auctions ?? []).map((a) => <AuctionTile key={a.id} a={a} />)}</ul>
      </section>

      <section className="stack" aria-label={t.home.latest}>
        <div className="home-head"><h2>{t.home.latest}</h2><Link href="/listings">{t.home.viewAll}</Link></div>
        {items && items.length === 0 && <p className="hint">{t.market.empty}</p>}
        <ul className="grid" style={{ listStyle: 'none', padding: 0 }}>{(items ?? []).map((i) => <ListingTile key={i.id} item={i} />)}</ul>
      </section>
    </div>
  );
}
