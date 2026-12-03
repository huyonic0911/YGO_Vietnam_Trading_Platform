'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { describeNotification, type NotifItem } from '@/lib/notification-text';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

export function NotificationsPage() {
  const { user, loading, authedJson } = useAuth();
  const [items, setItems] = useState<NotifItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (after?: string) => {
    try {
      const r = await authedJson<{ items: NotifItem[]; nextCursor: string | null }>('GET', `notifications?${new URLSearchParams({ limit: '20', ...(after ? { cursor: after } : {}) })}`);
      setItems((p) => (after && p ? [...p, ...r.items] : r.items));
      setCursor(r.nextCursor);
    } catch (e) { setError(errorText(e instanceof ApiError ? e.code : undefined)); }
  }, [authedJson]);
  useEffect(() => { if (user) load(); }, [user, load]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;
  async function readAll() {
    try { await authedJson('POST', 'notifications/read', {}); setItems((p) => p && p.map((n) => ({ ...n, read: true }))); } catch (e) { setError(errorText(e instanceof ApiError ? e.code : undefined)); }
  }
  async function open(n: NotifItem) {
    if (n.read) return;
    setItems((p) => p && p.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
    authedJson('POST', 'notifications/read', { ids: [n.id] }).catch(() => undefined);
  }
  return (
    <div className="stack">
      <h1>{t.notif.title}</h1>
      {items && items.some((n) => !n.read) && <button type="button" className="btn btn-secondary" onClick={readAll}>{t.notif.markAll}</button>}
      {error && <p role="alert" className="error">{error}</p>}
      {items && (items.length === 0 ? <p className="hint">{t.notif.empty}</p> : (
        <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
          {items.map((n) => {
            const d = describeNotification(n);
            return (
              <li key={n.id} className="item" style={{ fontWeight: n.read ? 400 : 700 }} data-read={n.read}>
                {d.href ? <Link href={d.href} onClick={() => open(n)}>{d.text}</Link> : <button type="button" className="link" onClick={() => open(n)}>{d.text}</button>}
                <span className="hint">{new Date(n.at).toLocaleString('vi-VN')}</span>
              </li>
            );
          })}
        </ul>
      ))}
      {cursor && <button type="button" className="btn btn-secondary" onClick={() => load(cursor)}>{t.notif.loadMore}</button>}
    </div>
  );
}
