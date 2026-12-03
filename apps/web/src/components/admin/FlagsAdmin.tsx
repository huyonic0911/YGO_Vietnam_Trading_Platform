'use client';
import { useEffect, useState } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';
import { msg, Status } from './common';

interface Flags { repeatedPairs: { a: string; b: string; deals: number }[]; sharedIp: { dealId: string; buyer: string; seller: string }[]; newAccountBursts: { username: string; deals: number }[] }

export function FlagsAdmin() {
  const { authedJson } = useAuth();
  const [f, setF] = useState<Flags | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { authedJson<Flags>('GET', 'admin/deals-flagged').then(setF, (e) => setError(msg(e))); }, [authedJson]);
  const List = ({ title, items }: { title: string; items: string[] }) => <section className="stack"><h2>{title}</h2>{items.length ? <ul>{items.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="hint">{t.admin.flags.none}</p>}</section>;
  return (
    <div className="stack">
      <Status error={error} />
      {f && <>
        <List title={t.admin.flags.pairs} items={f.repeatedPairs.map((p) => `@${p.a} ↔ @${p.b}: ${p.deals}`)} />
        <List title={t.admin.flags.ip} items={f.sharedIp.map((p) => `@${p.buyer} ↔ @${p.seller} (${p.dealId.slice(0, 8)})`)} />
        <List title={t.admin.flags.bursts} items={f.newAccountBursts.map((p) => `@${p.username}: ${p.deals}`)} />
      </>}
    </div>
  );
}
