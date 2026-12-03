import { t } from '@/messages/vi';
import type { PublicProfile } from '@/lib/public-api';

/** Chỉ hiển thị thành liên kết khi đúng là https://(www.)facebook.com/…: phòng thủ chiều sâu nếu dữ liệu bị lỗi. */
export const safeFacebookHref = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'www.facebook.com' && !u.username && !u.password ? u.toString() : null;
  } catch { return null; }
};

const REL = 'noopener noreferrer nofollow ugc';

/** Khối uy tín công khai. Mọi thông tin do người dùng tự khai đều gắn nhãn "tự khai, chưa kiểm chứng". */
export function TrustBadges({ trust, memberSince }: { trust: PublicProfile['trust']; memberSince: string }) {
  const fb = trust.facebook && safeFacebookHref(trust.facebook.url);
  const legit = trust.legitLinks.map((l) => ({ ...l, href: safeFacebookHref(l.url) })).filter((l) => l.href);
  return (
    <section aria-label="Uy tín" className="stack trust">
      <ul className="badges">
        <li>{t.trust.level}: L{trust.level}</li>
        {trust.ownerVerified && <li className="badge badge-ok">{t.trust.ownerVerified}</li>}
        {legit.length > 0 && <li className="badge badge-ok">{t.trust.hasLegit}</li>}
        {trust.strikeCount > 0 && <li className="badge badge-warn">{t.trust.strikes}: {trust.strikeCount}</li>}
      </ul>
      <p>{t.trust.memberSince}: {new Date(memberSince).toLocaleDateString('vi-VN')}</p>
      {fb ? (
        <p>
          {t.trust.facebook}: <a href={fb} target="_blank" rel={REL}>{fb.replace('https://www.', '')}</a>{' '}
          <span className="tag">{t.trust.selfDeclared}</span>
          <span className="hint block">{t.trust.externalWarning}</span>
        </p>
      ) : <p className="hint">{t.trust.noFacebook}</p>}
      {legit.length > 0 && (
        <div>
          <strong>{t.trust.legitLinks}</strong> <span className="tag">{t.trust.selfDeclared}</span>
          <ul>{legit.map((l) => <li key={l.href}><a href={l.href!} target="_blank" rel={REL}>{l.href!.replace('https://www.', '')}</a></li>)}</ul>
        </div>
      )}
    </section>
  );
}
