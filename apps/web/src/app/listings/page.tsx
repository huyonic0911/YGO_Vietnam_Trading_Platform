import { ListingSearch } from '@/components/ListingSearch';
import { t } from '@/messages/vi';

export const metadata = { title: t.market.title };

export default function ListingsPage() {
  return <><h1>{t.market.title}</h1><ListingSearch /></>;
}
