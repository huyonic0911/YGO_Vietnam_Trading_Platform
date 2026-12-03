import Link from 'next/link';
import { ConditionBadge } from './ConditionBadge';
import { formatVnd } from '@/lib/format';
import { t } from '@/messages/vi';

export interface TileItem {
  id: string; price: number; condition: string; origin?: string; thumbUrl: string | null;
  title?: string; card?: { name: string } | null; printing: { setCode: string | null; rarity: string | null } | null; seller: { username: string };
}

export function ListingTile({ item }: { item: TileItem }) {
  return (
    <li className="tile">
      <Link href={`/listings/${item.id}`}>
        {item.thumbUrl ? <img src={item.thumbUrl} alt={item.title || item.card?.name || ''} loading="lazy" /> : <div className="noimg" aria-hidden="true" />}
        <div className="body">
          <strong>{item.title || item.card?.name}</strong>
          <span className="hint"><ConditionBadge code={item.condition} />{item.origin ? <span className="origin-badge">{item.origin}</span> : null} {[item.printing?.setCode, item.printing?.rarity].filter(Boolean).join(' · ')}</span>
          <span className="price">{formatVnd(item.price)}</span>
          <span className="hint">{t.market.seller}: @{item.seller.username}</span>
        </div>
      </Link>
    </li>
  );
}
