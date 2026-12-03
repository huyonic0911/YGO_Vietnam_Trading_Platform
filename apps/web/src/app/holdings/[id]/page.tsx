'use client';
import { use } from 'react';
import { HoldingDetail } from '@/components/HoldingViews';

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <div className="card"><HoldingDetail id={id} /></div>;
}
