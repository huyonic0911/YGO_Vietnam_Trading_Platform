'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { t } from '@/messages/vi';
import { useAuth } from '../AuthProvider';

/**
 * Chặn ở giao diện cho người dùng thường và phiên chưa qua 2FA. Đây chỉ là trải nghiệm: quyền thật do API cưỡng chế
 * (RolesGuard + claim mfa), nên bỏ qua guard này cũng không truy cập được dữ liệu.
 */
export function AdminGuard({ children }: { children: ReactNode }) {
  const { user, loading, mfa } = useAuth();
  const path = usePathname();
  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin} <Link href="/login">{t.nav.login}</Link></p>;
  if (user.role === 'user') return <p role="alert" className="error">{t.admin.forbidden}</p>;
  if (!mfa) return <p role="alert">{t.admin.mfaNeeded} <Link href="/settings/security">{t.admin.mfaLink}</Link></p>;

  const links: [string, string, boolean][] = [
    ['/admin/users', t.admin.nav.users, true], ['/admin/verifications', t.admin.nav.verifications, true],
    ['/admin/reports', t.admin.nav.reports, true], ['/admin/disputes', t.admin.nav.disputes, true], ['/admin/user-reports', t.admin.nav.userReports, true], ['/admin/flags', t.admin.nav.flags, true], ['/admin/blocklist', t.admin.nav.blocklist, true], ['/admin/audit', t.admin.nav.audit, user.role === 'admin'],
  ];
  return (
    <div className="admin-shell stack">
      <h1>{t.admin.title}</h1>
      <nav aria-label="Quản trị" className="admin-nav">
        {links.filter(([, , show]) => show).map(([href, label]) => <Link key={href} href={href} aria-current={path === href ? 'page' : undefined}>{label}</Link>)}
      </nav>
      {children}
    </div>
  );
}
