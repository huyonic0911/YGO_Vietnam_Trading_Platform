import Link from 'next/link';
import { t } from '@/messages/vi';

export default function NotFound() {
  return (
    <section>
      <h1>{t.pages.notFoundTitle}</h1>
      <p>{t.pages.notFoundBody}</p>
      <Link href="/">{t.pages.home}</Link>
    </section>
  );
}
