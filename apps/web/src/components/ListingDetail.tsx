import Link from 'next/link';
import { formatVnd } from '@/lib/format';
import type { ListingView } from '@/lib/public-api';
import { t } from '@/messages/vi';
import { ConditionBadge } from './ConditionBadge';
import { ZoomableImage } from './ImageViewer';
import { BuyButton } from './BuyButton';
import { ReportButton } from './ReportButton';

export function ListingDetail({ l }: { l: ListingView }) {
  const status = l.status === 'active' && l.channel === 'auction' ? t.market.auctioning : l.status === 'sold' ? t.market.soldOut : l.status === 'reserved' ? t.market.reserved : t.market.onSale;
  const name = l.title || l.card?.name_en || '';
  return (
    <article className="market stack">
      <h1>{name}</h1>
      <p><strong className="price">{formatVnd(l.price)}</strong> <span className="badge">{status}</span></p>
      <p className="hint">{[l.printing?.setCode, l.printing?.rarity].filter(Boolean).join(' · ')} {t.market.condition}: <ConditionBadge code={l.condition} />{l.origin ? <> · {t.sell.origin}: <span className="origin-badge">{l.origin}</span></> : null}</p>
      <div className="gallery">{l.photos.filter((p) => p.url).map((p) => <ZoomableImage key={p.mediaId} thumb={p.thumbUrl ?? p.url!} full={p.url} alt={name} />)}</div>
      {l.note && <section><h2>{t.market.note}</h2><p className="prewrap">{l.note}</p><p className="hint">{t.market.sellerNote}</p></section>}
      {l.status === 'active' && l.channel === 'auction' && <p className="hint">{t.market.inAuction}</p>}
      {l.status === 'active' && l.channel !== 'auction' && <BuyButton listingId={l.id} sellerUsername={l.seller?.username} />}
      {l.card && <p><Link href={`/prices/${l.card.id}?condition=${encodeURIComponent(l.condition)}`}>{t.price.viewPrices}</Link></p>}
      <ReportButton targetType="listing" targetId={l.id} />
      {l.seller && <p>{t.market.seller}: <Link href={`/u/${l.seller.username}`}>{l.seller.displayName} (@{l.seller.username})</Link></p>}
    </article>
  );
}
