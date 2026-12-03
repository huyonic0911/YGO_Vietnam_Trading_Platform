import Link from 'next/link';
import { t } from '@/messages/vi';
import type { PublicProfile } from '@/lib/public-api';
import { ListingSearch } from './ListingSearch';
import { ReputationBadges } from './ReputationBadges';
import { ReportButton } from './ReportButton';
import { TrustBadges } from './TrustBadges';

/** Trang công khai của người dùng. Mọi văn bản người dùng nhập đều là text (React tự escape), không render HTML. */
export function PublicProfileView({ p }: { p: PublicProfile }) {
  return (
    <article className="stack">
      {p.coverUrl && <img src={p.coverUrl} alt="" className="cover" />}
      <header className="row">
        {p.avatarUrl && <img src={p.avatarUrl} alt="" className="avatar" width={72} height={72} />}
        <div>
          <h1>{p.displayName}</h1>
          <p className="hint">@{p.username}</p>
        </div>
      </header>
      <p><Link href={`/chat?with=${encodeURIComponent(p.username)}`}>{t.nav.chat}</Link></p>
      {p.bio && <p className="prewrap">{p.bio}</p>}
      {p.locations.length > 0 && (
        <p>{t.profile.locations}: {p.locations.map((l) => [l.ward, l.province].filter(Boolean).join(', ')).join(' · ')}</p>
      )}
      {p.shipOnly && <p>{t.profile.shipOnly}</p>}
      {p.carriers.length > 0 && <p>{t.profile.carriers}: {p.carriers.map((c) => t.carriers[c] ?? c).join(', ')}</p>}
      <TrustBadges trust={p.trust} memberSince={p.memberSince} />
      {p.reputation && <ReputationBadges reputation={p.reputation} />}
      <ReportButton targetType="user" targetId={p.username} />
      <section aria-label={t.market.onSale} className="stack"><h2>{t.market.onSale}</h2><ListingSearch seller={p.username} /></section>
    </article>
  );
}
