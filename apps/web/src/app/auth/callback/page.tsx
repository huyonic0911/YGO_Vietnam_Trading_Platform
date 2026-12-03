import { Suspense } from 'react';
import { CallbackHandler } from '@/components/CallbackHandler';

export default function CallbackPage() {
  return <div className="card"><Suspense><CallbackHandler /></Suspense></div>;
}
