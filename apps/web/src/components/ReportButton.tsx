'use client';
import { useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

/** Nút báo cáo dùng chung (người dùng, tin đăng, phiên, giao dịch, tin nhắn). Chỉ hiện khi đã đăng nhập. */
export function ReportButton({ targetType, targetId }: { targetType: 'user' | 'listing' | 'auction' | 'deal' | 'message'; targetId: string }) {
  const { user, authedJson } = useAuth();
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  if (!user) return null;
  async function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const reason = String(new FormData(ev.currentTarget).get('reason') ?? '').trim();
    if (reason.length < 10) return setMsg({ error: errorText('validation_failed') });
    try { await authedJson('POST', 'reports', { targetType, targetId, reason }); setMsg({ ok: t.report.sent }); setOpen(false); } catch (e) { setMsg({ error: errorText(e instanceof ApiError ? e.code : undefined) }); }
  }
  return (
    <div className="stack">
      {!open && <button type="button" className="link" onClick={() => { setOpen(true); setMsg({}); }}>{t.report.button}</button>}
      {open && (
        <form onSubmit={submit} className="stack" aria-label={t.report.button}>
          <label>{t.report.reason}<textarea name="reason" rows={3} maxLength={1000} /></label>
          <div className="row"><button className="btn btn-secondary">{t.report.send}</button><button type="button" className="link" onClick={() => setOpen(false)}>{t.report.cancel}</button></div>
        </form>
      )}
      {msg.error && <p role="alert" className="error">{msg.error}</p>}
      {msg.ok && <p role="status">{msg.ok}</p>}
    </div>
  );
}
