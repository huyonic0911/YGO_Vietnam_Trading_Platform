import type { Reputation } from '@/components/ReputationBadges';

export interface PublicProfile {
  reputation?: Reputation;
  username: string;
  displayName: string;
  memberSince: string;
  bio: string;
  shipOnly: boolean;
  carriers: string[];
  locations: { province: string; ward: string; isDefault: boolean }[];
  avatarUrl: string | null;
  coverUrl: string | null;
  trust: {
    level: 1 | 2;
    facebook: { url: string; selfDeclared: true } | null;
    ownerVerified: boolean;
    legitLinks: { url: string; selfDeclared: true }[];
    strikeCount: number;
  };
}

const base = () => (process.env.API_BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');

/** Gọi API từ server component. Trả null khi không tồn tại (404) hoặc API lỗi, để trang hiển thị 404 thay vì sập. */
export async function getPublicProfile(kind: 'users', key: string): Promise<PublicProfile | null> {
  if (!/^[a-zA-Z0-9_-]{3,40}$/.test(key)) return null;
  try {
    const res = await fetch(`${base()}/${kind}/${encodeURIComponent(key)}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    return res.ok ? ((await res.json()) as PublicProfile) : null;
  } catch {
    return null;
  }
}

export interface ListingView {
  id: string; status: string; channel?: string | null; condition: string; origin?: string; price: number; note: string;
  title?: string;
  card: { id: string; name_en: string; card_type: string; attribute: string | null; level: number | null } | null;
  printing: { setCode: string | null; rarity: string | null } | null;
  photos: { mediaId: string; url: string | null; thumbUrl: string | null }[];
  seller: { username: string; displayName: string } | null;
  publishedAt: string | null;
}

export async function getListing(id: string): Promise<ListingView | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  try {
    const res = await fetch(`${base()}/listings/${id}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    return res.ok ? ((await res.json()) as ListingView) : null;
  } catch {
    return null;
  }
}
