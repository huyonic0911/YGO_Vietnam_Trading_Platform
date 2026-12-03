'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { NavIcon, type NavIconName } from './NavIcon';
import { useUnreadCount } from './NotificationBell';
import { ThemeToggle } from './ThemeToggle';

interface Item { href: string; label: string; icon: NavIconName; badge?: number }

/** Khung trang kiểu "thanh bên + thanh trên cùng": điều hướng nhóm ở bên trái (tối), tìm kiếm/đăng nhập ở thanh trên, nội dung ở giữa. */
export function AppShell({ children }: { children: ReactNode }) {
  const { user, loading, logout } = useAuth();
  const pathname = usePathname();
  const unread = useUnreadCount();
  const [open, setOpen] = useState(false); // ngăn kéo thanh bên trên điện thoại
  const [pendingHref, setPendingHref] = useState<string | null>(null); // mục vừa bấm, trang mới chưa tải xong

  useEffect(() => { setOpen(false); setPendingHref(null); }, [pathname]);

  const groups: { label: string; items: Item[]; mobileOnly?: boolean }[] = [
    { label: t.shell.browse, items: [
      { href: '/', label: t.shell.home, icon: 'home' },
      { href: '/listings', label: t.nav.market, icon: 'market' },
      { href: '/auctions', label: t.nav.browseAuctions, icon: 'auction' },
    ] },
    ...(user ? [
      { label: t.shell.mine, items: [
        { href: '/sell', label: t.nav.sell, icon: 'plus' as const },
        { href: '/me/auctions', label: t.nav.auctions, icon: 'list' as const },
        { href: '/holdings', label: t.nav.holdings, icon: 'box' as const },
        { href: '/chat', label: t.nav.chat, icon: 'chat' as const },
        { href: '/notifications', label: t.nav.notifications, icon: 'bell' as const, badge: unread },
      ] },
      { label: t.shell.account, items: [
        { href: '/profile', label: t.nav.profile, icon: 'user' as const },
        { href: '/settings/trust', label: t.nav.trust, icon: 'shield' as const },
        { href: '/settings/security', label: t.nav.security, icon: 'lock' as const },
        ...(user.role !== 'user' ? [{ href: '/admin', label: t.nav.admin, icon: 'admin' as const }] : []),
      ] },
    ] : []),
    // Khách chưa đăng nhập: trên điện thoại thanh trên cùng hẹp nên đưa Đăng nhập/Đăng ký vào ngăn kéo
    ...(!loading && !user ? [{ label: t.shell.account, mobileOnly: true, items: [
      { href: '/login', label: t.nav.login, icon: 'user' as const },
      { href: '/register', label: t.nav.register, icon: 'plus' as const },
    ] }] : []),
    { label: t.shell.support, items: [{ href: '/help', label: t.nav.help, icon: 'help' }] },
  ];

  const matches = (path: string, href: string) => (href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`));
  // Tô sáng NGAY mục vừa bấm (không đợi trang mới tải xong) để người dùng thấy phản hồi tức thì
  const isActive = (href: string) => (pendingHref ? href === pendingHref : matches(pathname, href));

  // Chỉ ở môi trường DEV: Next biên dịch từng trang khi truy cập lần đầu (chậm 0,5–2 giây), nên làm "nóng" trước các trang trong menu
  // khi trình duyệt rảnh. Bản production không cần (đã biên dịch sẵn + Link tự tải trước).
  const hrefs = groups.flatMap((g) => g.items.map((i) => i.href)).join('|');
  useEffect(() => {
    if (process.env.NODE_ENV !== 'development' || loading) return;
    let cancelled = false;
    const warm = async () => {
      for (const href of hrefs.split('|')) {
        if (cancelled) return;
        if (href === pathname) continue;
        try { await fetch(href, { credentials: 'same-origin', headers: { 'x-warmup': '1' } }); } catch { /* bỏ qua */ }
      }
    };
    const id = window.setTimeout(() => { void warm(); }, 1500);
    return () => { cancelled = true; window.clearTimeout(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, hrefs]);
  return (
    <div className="app">
      <aside id="app-sidebar" className={`sidebar${open ? ' open' : ''}`} aria-label={t.shell.navLabel}>
        <Link href="/" className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true">Y</span>
          <span>{t.appName}</span>
        </Link>
        <nav>
          {groups.map((g) => (
            <div key={g.label} className={`nav-group${g.mobileOnly ? ' mobile-only' : ''}`}>
              <div className="nav-label">{g.label}</div>
              {g.items.map((it) => (
                <Link key={it.href} href={it.href} className="nav-link" aria-current={isActive(it.href) ? 'page' : undefined} onClick={() => { if (!matches(pathname, it.href)) setPendingHref(it.href); }}>
                  <NavIcon name={it.icon} />
                  <span>{it.label}</span>
                  {it.badge ? <span className="unread-badge" aria-label={`${it.badge}`}>{it.badge > 99 ? '99+' : it.badge}</span> : null}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </aside>
      {open && <button type="button" className="sidebar-scrim" aria-label={t.viewer.close} onClick={() => setOpen(false)} />}

      <div className="app-main">
        {pendingHref && <div className="nav-progress" role="progressbar" aria-label={t.shell.loading} />}
        <header className="topbar">
          <button type="button" className="topbar-menu" aria-label={t.shell.openMenu} aria-controls="app-sidebar" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <NavIcon name="menu" size={22} />
          </button>
          <div className="topbar-right">
            <ThemeToggle />
            {loading ? null : user ? (
              <>
                <Link href="/profile" className="topbar-user">{user.displayName}</Link>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => logout()}>{t.nav.logout}</button>
              </>
            ) : (
              <>
                <Link href="/login" className="topbar-login">{t.nav.login}</Link>
                <Link href="/register" className="btn btn-sm">{t.nav.register}</Link>
              </>
            )}
          </div>
        </header>
        <main className="container">{children}</main>
      </div>
    </div>
  );
}
