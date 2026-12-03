'use client';
import { useCallback, useEffect, useState } from 'react';
import { formatVnd } from '@/lib/format';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';
import { msg, Status, validReason } from './common';

interface DealRow { id: string; status: string; amount: number; buyer: string; seller: string; reportedBy: string | null; reason: string | null; response: string | null; respondBy: string | null }
const OUTCOMES = [['reporter_right', 'reporterRight'], ['reporter_wrong', 'reporterWrong'], ['no_fault', 'noFault'], ['completed', 'completed']] as const;

export function DisputesAdmin() {
  const { authedJson } = useAuth();
  const [status, setStatus] = useState<'disputed' | 'bom_reported'>('disputed');
  const [rows, setRows] = useState<DealRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => authedJson<DealRow[]>('GET', `admin/deals?status=${status}&limit=50`).then((r) => { setRows(r); setError(null); }, (e) => setError(msg(e))), [authedJson, status]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="stack">
      <label>{t.admin.deals.status}<select value={status} onChange={(e) => setStatus(e.target.value as 'disputed' | 'bom_reported')}><option value="disputed">{t.deal.dealStatuses.disputed}</option><option value="bom_reported">{t.deal.dealStatuses.bom_reported}</option></select></label>
      <Status error={error} />
      {rows && (rows.length === 0 ? <p className="hint">{t.admin.empty}</p> : rows.map((r) => <DisputeItem key={r.id} r={r} onDone={load} />))}
    </div>
  );
}

function DisputeItem({ r, onDone }: { r: DealRow; onDone(): void }) {
  const { authedJson } = useAuth();
  const [note, setNote] = useState('');
  const [state, setState] = useState<{ error?: string }>({});
  async function run(path: string, body: object) {
    if (!validReason(note)) return setState({ error: t.admin.reasonShort });
    try { await authedJson('POST', `admin/deals/${r.id}/${path}`, { ...body, ...(path === 'void' ? { reason: note.trim() } : { note: note.trim() }) }); onDone(); } catch (e) { setState({ error: msg(e) }); }
  }
  return (
    <section className="item" aria-label={`${r.buyer} ↔ ${r.seller}`}>
      <strong>@{r.buyer} ↔ @{r.seller}</strong> <span className="hint">{formatVnd(r.amount)} · {t.deal.dealStatuses[r.status]}</span>
      <p>{t.admin.deals.reporter}: @{r.reportedBy}</p>
      <p className="prewrap">{r.reason}</p>
      {r.response && <p className="prewrap hint">{t.admin.deals.response}: {r.response}</p>}
      <label>{t.admin.note}<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="row">
        {OUTCOMES.map(([o, k]) => <button key={o} type="button" className="btn btn-secondary" onClick={() => run('resolve', { outcome: o })}>{t.admin.deals[k]}</button>)}
        <button type="button" className="btn btn-secondary" onClick={() => run('void', {})}>{t.admin.deals.void}</button>
      </div>
      <Status error={state.error} />
    </section>
  );
}
