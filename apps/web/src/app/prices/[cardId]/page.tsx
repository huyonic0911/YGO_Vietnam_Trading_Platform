'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense, use } from 'react';
import { CONDITION_CODES } from '@/lib/condition';
import { PriceChart } from '@/components/PriceChart';

const UUID = /^[0-9a-f-]{36}$/i;
const COND = new Set<string>(CONDITION_CODES);

function Inner({ cardId }: { cardId: string }) {
  const q = useSearchParams();
  const cond = q.get('condition') ?? 'NM';
  const entry = q.get('entry') ?? undefined;
  return <PriceChart cardId={cardId} entry={entry && UUID.test(entry) ? entry : undefined} locale={q.get('locale') ?? undefined} edition={q.get('edition') ?? undefined} condition={COND.has(cond) ? cond : 'NM'} days={Math.min(730, Math.max(7, Number(q.get('days')) || 90))} />;
}

export default function Page({ params }: { params: Promise<{ cardId: string }> }) {
  const { cardId } = use(params);
  return <div className="card market">{UUID.test(cardId) ? <Suspense><Inner cardId={cardId} /></Suspense> : null}</div>;
}
