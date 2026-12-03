import { Suspense } from 'react';
import { SecuritySettings } from '@/components/SecuritySettings';

export default function SecurityPage() {
  return <div className="card"><Suspense><SecuritySettings /></Suspense></div>;
}
