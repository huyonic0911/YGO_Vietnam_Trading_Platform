import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/components/AuthProvider';
import { AppShell } from '@/components/AppShell';
import { ToastProvider } from '@/components/Toast';
import { t } from '@/messages/vi';
import './globals.css';

export const metadata: Metadata = { title: t.appName, description: 'Nền tảng mua bán và đấu giá card Yu-Gi-Oh! tại Việt Nam' };

/** Đặt data-theme trước khi vẽ để không bị chớp: ưu tiên lựa chọn đã lưu, nếu không thì theo hệ điều hành. */
const THEME_SCRIPT = `try{var t=localStorage.getItem('ygo-theme');if(t!=='light'&&t!=='dark'){t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme='light'}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} /></head>
      <body>
        <AuthProvider>
          <ToastProvider>
            <AppShell>{children}</AppShell>
          </ToastProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
