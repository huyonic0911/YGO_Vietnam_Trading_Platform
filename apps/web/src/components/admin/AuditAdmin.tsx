'use client';
import { useCallback, useEffect, useState } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';
import { msg, Status } from './common';

interface Entry { id: string; actor_id: string | null; action: string; target_type: string | null; target_id: string | null; metadata: unknown; created_at: string }
const PAGE = 50;

export function AuditAdmin() {
  const { authedJson } = useAuth();
  const [rows, setRows] = useState<Entry[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: string) => {
    try {
      const qs = new URLSearchParams({ limit: String(PAGE), ...(before ? { before } : {}) });
      const page = await authedJson<Entry[]>('GET', `admin/audit?${qs}`);
      setRows((prev) => (before ? [...prev, ...page] : page));
      setMore(page.length === PAGE);
      setError(null);
    } catch (e) { setError(msg(e)); }
  }, [authedJson]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="stack">
      <Status error={error} />
      {rows.length === 0 && !error ? <p className="hint">{t.admin.empty}</p> : (
        <table>
          <thead><tr><th>{t.admin.when}</th><th>{t.admin.actor}</th><th>{t.admin.action}</th><th>{t.admin.targetCol}</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td>{new Date(r.created_at).toLocaleString('vi-VN')}</td>
              <td>{r.actor_id ? r.actor_id.slice(0, 8) : 'hệ thống'}</td>
              <td>{r.action}</td>
              <td>{r.target_type ? `${r.target_type}:${(r.target_id ?? '').slice(0, 24)}` : ''}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {more && <button type="button" className="btn btn-secondary" onClick={() => load(rows[rows.length - 1].id)}>{t.admin.loadMore}</button>}
    </div>
  );
}
