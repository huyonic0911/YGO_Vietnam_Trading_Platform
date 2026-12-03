/**
 * Chuẩn hóa link Facebook cá nhân thành khóa duy nhất. Thuần túy: KHÔNG gọi mạng (xem kiến trúc: server không
 * truy cập URL Facebook).
 *
 * Giới hạn đã biết: username và id số của cùng một người cho hai khóa khác nhau (không thể nối chúng nếu
 * không hỏi Facebook), nên một người vẫn có thể khai cả hai dạng cho hai tài khoản. Giảm thiểu bằng khiếu nại mạo danh.
 */
export type FacebookUrlErrorCode = 'invalid_url' | 'unsupported_host' | 'not_profile';

export class FacebookUrlError extends Error {
  constructor(public readonly code: FacebookUrlErrorCode) {
    super(code);
  }
}

export interface NormalizedFacebookUrl {
  key: string;         // 'u:johndoe' | 'id:100012345678901'
  canonicalUrl: string;
}

const HOSTS = new Set([
  'facebook.com', 'www.facebook.com', 'm.facebook.com', 'mbasic.facebook.com', 'web.facebook.com',
  'touch.facebook.com', 'mobile.facebook.com', 'fb.com', 'www.fb.com',
]);

const RESERVED = new Set(`groups pages page pg watch marketplace events event photo photos photo.php permalink.php
story.php share sharer sharer.php login login.php help policies policy privacy stories reel reels video videos hashtag
gaming public profile l.php dialog plugins ads business settings notifications messages friends bookmarks search
home.php about legal terms careers developers directory recover recovery checkpoint security messenger fundraisers
jobs games live saved memories lite composer flx ajax rsrc.php tr people`.split(/\s+/));

const NUMERIC_ID = /^\d{5,20}$/;
const USERNAME = /^[a-z0-9.]{5,50}$/;

/** Phân tích và kiểm tra host Facebook (dùng chung cho link cá nhân và link bài viết). Không gọi mạng. */
function parseFacebookHost(raw: unknown): URL {
  if (typeof raw !== 'string') throw new FacebookUrlError('invalid_url');
  let s = raw.trim();
  if (!s || s.length > 300 || /[\u0000-\u001f\u007f\s]/.test(s)) throw new FacebookUrlError('invalid_url');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;

  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new FacebookUrlError('invalid_url');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new FacebookUrlError('unsupported_host');
  if (u.username || u.password || u.port) throw new FacebookUrlError('invalid_url');
  if (!HOSTS.has(u.hostname.toLowerCase())) throw new FacebookUrlError('unsupported_host');
  return u;
}

export function normalizeFacebookUrl(raw: unknown): NormalizedFacebookUrl {
  const u = parseFacebookHost(raw);
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs.some((x) => x.includes('%'))) throw new FacebookUrlError('invalid_url');
  if (segs.length === 0) throw new FacebookUrlError('not_profile');

  const first = segs[0].toLowerCase();
  const byId = (id: string) => ({
    key: `id:${id}`,
    canonicalUrl: `https://www.facebook.com/profile.php?id=${id}`,
  });

  if (first === 'profile.php' && segs.length === 1) {
    const id = u.searchParams.get('id') ?? '';
    if (NUMERIC_ID.test(id)) return byId(id);
    throw new FacebookUrlError('not_profile');
  }
  if (first === 'people' && segs.length === 3 && NUMERIC_ID.test(segs[2])) return byId(segs[2]);
  if (segs.length === 1 && NUMERIC_ID.test(first)) return byId(first); // facebook.com/<id>

  if (segs.length === 1 && USERNAME.test(first) && !RESERVED.has(first) && !first.endsWith('.php')) {
    const handle = first.replace(/\./g, ''); // Facebook bỏ qua dấu chấm trong username
    if (handle.length >= 5) return { key: `u:${handle}`, canonicalUrl: `https://www.facebook.com/${first}` };
  }
  throw new FacebookUrlError('not_profile');
}

// ---- Link bài viết (legit link, bằng chứng xác minh) ----
const LINK_QUERY_KEYS = ['story_fbid', 'id', 'fbid', 'set', 'v', 'p', 'comment_id', 'reply_comment_id'];
const REDIRECTORS = new Set(['l.php', 'login', 'login.php', 'dialog', 'plugins', 'sharer', 'sharer.php', 'tr', 'ads', 'flx', 'rsrc.php', 'recover']);

/**
 * Chuẩn hóa link bài viết/ảnh/nhóm trên Facebook: bỏ tham số theo dõi và fragment, chỉ giữ tham số định danh.
 * Từ chối link chuyển hướng (l.php...) và trang gốc không trỏ tới nội dung cụ thể.
 */
export function normalizeFacebookLink(raw: unknown): { key: string; url: string } {
  const u = parseFacebookHost(raw);
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs.some((x) => x.includes('%')) || u.pathname.length > 200) throw new FacebookUrlError('invalid_url');
  if (segs.length === 0 || REDIRECTORS.has(segs[0].toLowerCase())) throw new FacebookUrlError('not_profile');
  const params = new URLSearchParams();
  for (const k of LINK_QUERY_KEYS) {
    const v = u.searchParams.get(k);
    if (v !== null && /^[A-Za-z0-9._-]{1,100}$/.test(v)) params.set(k, v);
  }
  const first = segs[0].toLowerCase();
  const pointsToContent = segs.length >= 2 || (first.endsWith('.php') && params.size > 0);
  if (!pointsToContent) throw new FacebookUrlError('not_profile');
  const path = `/${segs.join('/')}`;
  const qs = params.toString();
  return { key: `${path.toLowerCase()}${qs ? `?${qs}` : ''}`, url: `https://www.facebook.com${path}${qs ? `?${qs}` : ''}` };
}
