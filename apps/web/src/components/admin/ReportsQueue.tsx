'use client';
import { useCallback, useEffect, useState } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';
import { msg, Status, validReason } from './common';

interface Rep { id: string; targetType: string; targetId: string; reason: string; reporter: string; targetUser: string | null; targetStrikes: number }
const ACTIONS = [['dismiss', 'dismiss'], ['warn', 'warn'], ['strike', 'strike'], ['void_bid', 'voidBid']] as const;

export function UserReportsAdmin() {
  const { authedJson } = useAuth();
  const [rows, setRows] = useState<Rep[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => authedJson<Rep[]>('GET', 'admin/reports?status=open&limit=50').then((r) => { setRows(r); setError(null); }, (e) => setError(msg(e))), [authedJson]);
  useEffect(() => { load(); }, [load]);
  return <div className="stack"><Status error={error} />{rows && (rows.length === 0 ? <p className="hint">{t.admin.empty}</p> : rows.map((r) => <ReportItem key={r.id} r={r} onDone={load} />))}</div>;
}

function ReportItem({ r, onDone }: { r: Rep; onDone(): void }) {
  const { authedJson } = useAuth();
  const [note, setNote] = useState('');
  const [bidId, setBidId] = useState('');
  const [state, setState] = useState<{ error?: string }>({});
  async function run(action: string) {
    if (!validReason(note)) return setState({ error: t.admin.reasonShort });
    try { await authedJson('POST', `admin/reports/${r.id}/resolve`, { action, note: note.trim(), ...(action === 'void_bid' ? { bidId: bidId.trim() } : {}) }); onDone(); } catch (e) { setState({ error: msg(e) }); }
  }
  return (
    <section className="item" aria-label={`${r.reporter} → ${r.targetUser ?? r.targetId}`}>
      <p>{t.admin.reports.target}: <strong>{r.targetType}</strong> {r.targetUser && `(@${r.targetUser})`} · {t.admin.reports.strikes}: {r.targetStrikes}</p>
      <p>{t.admin.reporter}: @{r.reporter}</p>
      <p className="prewrap">{r.reason}</p>
      <label>{t.admin.note}<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <label>{t.admin.reports.bidId}<input value={bidId} inputMode="numeric" onChange={(e) => setBidId(e.target.value)} /></label>
      <div className="row">{ACTIONS.map(([a, k]) => <button key={a} type="button" className="btn btn-secondary" onClick={() => run(a)}>{t.admin.reports[k]}</button>)}</div>
      <Status error={state.error} />
    </section>
  );
}
