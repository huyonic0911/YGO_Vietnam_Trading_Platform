'use client';
import Link from 'next/link';
import { t } from '@/messages/vi';

/** Ranh giới lỗi: không hiển thị chi tiết kỹ thuật cho người dùng. */
export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <section role="alert">
      <h1>{t.pages.errorTitle}</h1>
      <p>{t.pages.errorBody}</p>
      <button type="button" onClick={reset}>{t.pages.retry}</button>{' '}
      <Link href="/">{t.pages.home}</Link>
    </section>
  );
}
