'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';
import { msg, Status, validReason } from './common';

interface Row { id: string; username: string; display_name: string; role: 'user' | 'moderator' | 'admin'; status: 'active' | 'locked' | 'banned' }

function UserRow({ u, isAdmin, onChanged }: { u: Row; isAdmin: boolean; onChanged(): void }) {
  const { authedJson } = useAuth();
  const [status, setStatus] = useState(u.status);
  const [role, setRole] = useState(u.role);
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ error?: string; ok?: string }>({});

  async function act(path: string, body: unknown) {
    setState({});
    try { await authedJson('POST', `admin/users/${u.id}/${path}`, body); setState({ ok: t.admin.done }); onChanged(); } catch (e) { setState({ error: msg(e) }); }
  }
  const needReason = (fn: () => void) => (validReason(reason) ? fn() : setState({ error: t.admin.reasonShort }));

  return (
    <li className="item">
      <strong>{u.username}</strong> <span className="hint">{u.display_name} · {t.admin.roles[u.role]} · {t.admin.statuses[u.status]}</span>
      <label>{t.admin.reason}<input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="row">
        <label>{t.admin.status}
          <select value={status} onChange={(e) => setStatus(e.target.value as Row['status'])}>
            {Object.entries(t.admin.statuses).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-secondary" onClick={() => needReason(() => act('status', { status, reason: reason.trim() }))}>{t.admin.apply} ({t.admin.status.toLowerCase()})</button>
      </div>
      {isAdmin && (
        <div className="row">
          <label>{t.admin.role}
            <select value={role} onChange={(e) => setRole(e.target.value as Row['role'])}>
              {Object.entries(t.admin.roles).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-secondary" onClick={() => act('role', { role })}>{t.admin.apply} ({t.admin.role.toLowerCase()})</button>
          <button type="button" className="btn btn-secondary" onClick={() => needReason(() => act('mfa-reset', { reason: reason.trim() }))}>{t.admin.resetMfa}</button>
        </div>
      )}
      <Status error={state.error} ok={state.ok} />
    </li>
  );
}

export function UsersAdmin() {
  const { user, authedJson } = useAuth();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((term: string) => {
    const qs = new URLSearchParams({ limit: '25', ...(term.trim() ? { q: term.trim() } : {}) });
    return authedJson<Row[]>('GET', `admin/users?${qs}`).then((r) => { setRows(r); setError(null); }, (e) => setError(msg(e)));
  }, [authedJson]);
  useEffect(() => { load(''); }, [load]);

  const submit = (ev: FormEvent) => { ev.preventDefault(); return load(q); };
  return (
    <div className="stack">
      <form onSubmit={submit} className="row">
        <input aria-label={t.admin.search} value={q} maxLength={60} onChange={(e) => setQ(e.target.value)} />
        <button className="btn">{t.admin.searchBtn}</button>
      </form>
      <Status error={error} />
      {rows && (rows.length === 0 ? <p className="hint">{t.admin.empty}</p> : (
        <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
          {rows.map((u) => <UserRow key={u.id} u={u} isAdmin={user?.role === 'admin'} onChanged={() => load(q)} />)}
        </ul>
      ))}
    </div>
  );
}
