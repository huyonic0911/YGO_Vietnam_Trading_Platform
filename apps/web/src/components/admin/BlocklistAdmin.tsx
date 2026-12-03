'use client';
import { useState, type FormEvent } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';
import { msg, Status, validReason } from './common';

export function BlocklistAdmin() {
  const { authedJson } = useAuth();
  const [url, setUrl] = useState('');
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ error?: string; ok?: string }>({});

  async function add(ev: FormEvent) {
    ev.preventDefault();
    if (!validReason(reason)) return setState({ error: t.admin.reasonShort });
    try {
      const r = await authedJson<{ detachedUserId: string | null }>('POST', 'admin/facebook-blocklist', { url: url.trim(), reason: reason.trim() });
      setState({ ok: r.detachedUserId ? `${t.admin.done} (đã gỡ link khỏi một tài khoản đang giữ)` : t.admin.done });
    } catch (e) { setState({ error: msg(e) }); }
  }
  async function remove() {
    try { await authedJson('POST', 'admin/facebook-blocklist/remove', { url: url.trim() }); setState({ ok: t.admin.done }); } catch (e) { setState({ error: msg(e) }); }
  }
  return (
    <form onSubmit={add} className="stack">
      <label>{t.admin.blockUrl}<input value={url} maxLength={300} onChange={(e) => setUrl(e.target.value)} /></label>
      <label>{t.admin.reason}<input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></label>
      <Status error={state.error} ok={state.ok} />
      <div className="row">
        <button className="btn">{t.admin.blockAdd}</button>
        <button type="button" className="btn btn-secondary" onClick={remove}>{t.admin.blockRemove}</button>
      </div>
    </form>
  );
}
