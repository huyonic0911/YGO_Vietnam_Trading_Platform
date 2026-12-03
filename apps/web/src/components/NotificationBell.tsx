'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

/** Số thông báo chưa đọc của người đang đăng nhập, làm mới định kỳ (30 giây). */
export function useUnreadCount() {
  const { user, authedJson } = useAuth();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    const load = () => authedJson<{ count: number }>('GET', 'notifications/unread-count').then((r) => { if (alive) setCount(r.count); }, () => undefined);
    load();
    const id = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(id); };
  }, [user, authedJson]);
  return user ? count : 0;
}

/** Liên kết thông báo kèm số chưa đọc. Trang /notifications có danh sách đầy đủ. */
export function NotificationBell() {
  const { user } = useAuth();
  const count = useUnreadCount();
  if (!user) return null;
  return <Link href="/notifications" aria-label={count > 0 ? `${t.nav.notifications}, ${count}` : t.nav.notifications}>{t.nav.notifications}{count > 0 && <span className="unread-badge">{count > 99 ? '99+' : count}</span>}</Link>;
}
