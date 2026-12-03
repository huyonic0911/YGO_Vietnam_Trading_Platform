import { notFound } from 'next/navigation';
import { PublicProfileView } from '@/components/PublicProfileView';
import { getPublicProfile } from '@/lib/public-api';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ username: string }> }) {
  const p = await getPublicProfile('users', (await params).username);
  return { title: p ? `${p.displayName} (@${p.username})` : 'Không tìm thấy' };
}

export default async function UserPage({ params }: { params: Promise<{ username: string }> }) {
  const p = await getPublicProfile('users', (await params).username);
  if (!p) notFound();
  return <PublicProfileView p={p} />;
}
