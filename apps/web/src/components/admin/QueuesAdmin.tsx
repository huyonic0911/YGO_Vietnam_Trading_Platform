'use client';
import { useCallback, useEffect, useState } from 'react';
import { safeFacebookHref } from '../TrustBadges';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';
import { msg, Status, validReason } from './common';

const REL = 'noopener noreferrer nofollow ugc';
const FbLink = ({ url }: { url: string | null }) => {
  const href = url ? safeFacebookHref(url) : null;
  return href ? <a href={href} target="_blank" rel={REL}>{href.replace('https://www.', '')}</a> : <span className="hint">—</span>;
};

interface Verification { id: string; code: string; proof_url: string | null; username: string; facebook_url: string | null }
interface Report { id: string; reporter: string; target: string; description: string; evidence_url: string | null; target_facebook_url: string | null }

/** Hàng đợi chung: tải danh sách, mỗi mục có ghi chú bắt buộc và nút quyết định; xong thì bỏ khỏi danh sách. */
function useQueue<T extends { id: string }>(path: string) {
  const { authedJson } = useAuth();
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => authedJson<T[]>('GET', path).then((r) => { setItems(r); setError(null); }, (e) => setError(msg(e))), [authedJson, path]);
  useEffect(() => { load(); }, [load]);
  return { items, error, setError, remove: (id: string) => setItems((xs) => (xs ? xs.filter((x) => x.id !== id) : xs)), authedJson };
}

export function VerificationsAdmin() {
  const q = useQueue<Verification>('admin/verifications?status=pending&limit=50');
  return (
    <div className="stack">
      <p className="hint">{t.admin.externalNote}</p>
      <Status error={q.error} />
      {q.items && (q.items.length === 0 ? <p className="hint">{t.admin.empty}</p> : q.items.map((v) => <VerificationItem key={v.id} v={v} q={q} />))}
    </div>
  );
}

function VerificationItem({ v, q }: { v: Verification; q: ReturnType<typeof useQueue<Verification>> }) {
  const [note, setNote] = useState('');
  const [state, setState] = useState<{ error?: string }>({});
  async function decide(decision: 'approve' | 'reject') {
    if (!validReason(note)) return setState({ error: t.admin.reasonShort });
    try { await q.authedJson('POST', `admin/verifications/${v.id}/decide`, { decision, note: note.trim() }); q.remove(v.id); } catch (e) { setState({ error: msg(e) }); }
  }
  return (
    <section className="item" aria-label={v.username}>
      <strong>{v.username}</strong>
      <p>{t.admin.code}: <code>{v.code}</code></p>
      <p>{t.admin.fbNow}: <FbLink url={v.facebook_url} /></p>
      <p>{t.admin.proof}: <FbLink url={v.proof_url} /></p>
      <label>{t.admin.note}<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="row">
        <button type="button" className="btn" onClick={() => decide('approve')}>{t.admin.approve}</button>
        <button type="button" className="btn btn-secondary" onClick={() => decide('reject')}>{t.admin.reject}</button>
      </div>
      <Status error={state.error} />
    </section>
  );
}

export function ReportsAdmin() {
  const q = useQueue<Report>('admin/impersonation-reports?status=open&limit=50');
  return (
    <div className="stack">
      <p className="hint">{t.admin.externalNote}</p>
      <Status error={q.error} />
      {q.items && (q.items.length === 0 ? <p className="hint">{t.admin.empty}</p> : q.items.map((r) => <ReportItem key={r.id} r={r} q={q} />))}
    </div>
  );
}

function ReportItem({ r, q }: { r: Report; q: ReturnType<typeof useQueue<Report>> }) {
  const [note, setNote] = useState('');
  const [block, setBlock] = useState(false);
  const [state, setState] = useState<{ error?: string }>({});
  async function resolve(decision: 'uphold' | 'reject') {
    if (!validReason(note)) return setState({ error: t.admin.reasonShort });
    try {
      await q.authedJson('POST', `admin/impersonation-reports/${r.id}/resolve`, { decision, note: note.trim(), ...(decision === 'uphold' && block ? { blocklist: true } : {}) });
      q.remove(r.id);
    } catch (e) { setState({ error: msg(e) }); }
  }
  return (
    <section className="item" aria-label={`${r.reporter} → ${r.target}`}>
      <p>{t.admin.reporter}: <strong>{r.reporter}</strong> · {t.admin.target}: <strong>{r.target}</strong></p>
      <p className="prewrap">{r.description}</p>
      <p>{t.admin.fbNow} ({t.admin.target.toLowerCase()}): <FbLink url={r.target_facebook_url} /></p>
      <p>{t.admin.evidence}: <FbLink url={r.evidence_url} /></p>
      <label>{t.admin.note}<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} /> {t.admin.alsoBlock}</label>
      <div className="row">
        <button type="button" className="btn" onClick={() => resolve('uphold')}>{t.admin.uphold}</button>
        <button type="button" className="btn btn-secondary" onClick={() => resolve('reject')}>{t.admin.reject}</button>
      </div>
      <Status error={state.error} />
    </section>
  );
}
