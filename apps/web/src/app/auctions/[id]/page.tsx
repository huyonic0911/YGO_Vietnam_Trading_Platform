'use client';
import { use } from 'react';
import { AuctionPage } from '@/components/AuctionPage';

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <AuctionPage auctionId={id} />;
}
