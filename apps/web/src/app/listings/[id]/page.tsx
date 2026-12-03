import { notFound } from 'next/navigation';
import { ListingDetail } from '@/components/ListingDetail';
import { t } from '@/messages/vi';
import { getListing } from '@/lib/public-api';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const l = await getListing((await params).id);
  return l ? { title: `${l.title || l.card?.name_en || 'Tin đăng'} — ${t.appName}`, robots: l.status === 'active' ? undefined : { index: false } } : { title: t.pages.notFoundTitle };
}

export default async function ListingPage({ params }: { params: Promise<{ id: string }> }) {
  const l = await getListing((await params).id);
  if (!l) notFound();
  return <ListingDetail l={l} />;
}
