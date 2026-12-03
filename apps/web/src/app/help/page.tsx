import { t } from '@/messages/vi';

export const metadata = { title: t.pages.helpTitle };

export default function HelpPage() {
  return (
    <section>
      <h1>{t.pages.helpTitle}</h1>
      {t.pages.help.map((item) => (
        <details key={item.q}>
          <summary>{item.q}</summary>
          <p>{item.a}</p>
        </details>
      ))}
    </section>
  );
}
