import { AuctionList } from '@/components/AuctionList';
import { t } from '@/messages/vi';

export const metadata = { title: t.auction.browseTitle };

export default function AuctionsPage() { return <AuctionList />; }
