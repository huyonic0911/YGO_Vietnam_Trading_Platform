'use client';
import { useEffect, useState } from 'react';
import { t } from '@/messages/vi';

type Theme = 'light' | 'dark';
const KEY = 'ygo-theme';

/** Chuyển giao diện sáng/tối; lưu lựa chọn trong trình duyệt (nếu bị chặn thì chỉ áp dụng cho phiên này). */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => { setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'); }, []);
  if (!theme) return null;
  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  const label = next === 'light' ? t.theme.toLight : t.theme.toDark;
  return (
    <button type="button" className="theme-toggle" aria-label={label} title={label} aria-pressed={theme === 'dark'}
      onClick={() => { document.documentElement.dataset.theme = next; try { localStorage.setItem(KEY, next); } catch { /* bỏ qua */ } setTheme(next); }}>
      {next === 'light' ? (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      ) : (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
      )}
    </button>
  );
}
