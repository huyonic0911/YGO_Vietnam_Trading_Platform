import { loadEnv } from '../../../config/env';

export type ProviderName = 'google' | 'facebook';
export const PROVIDERS: ProviderName[] = ['google', 'facebook'];

/** Mọi chuỗi từ nhà cung cấp đều là dữ liệu không tin cậy: bỏ ký tự điều khiển (kể cả NUL, Postgres từ chối) và giới hạn độ dài. */
const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  return t || null;
};

export interface ProviderProfile {
  id: string;
  name: string | null;
  email: string | null;
  /** Chỉ true khi nhà cung cấp xác nhận rõ ràng. Facebook không cung cấp cờ này nên luôn false. */
  emailVerified: boolean;
}

export interface ProviderConfig {
  name: ProviderName;
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  pkce: boolean;
  profileRequest(accessToken: string): { url: string; headers: Record<string, string> };
  parseProfile(json: any): ProviderProfile | null;
}

/** Trả về cấu hình nhà cung cấp, hoặc null nếu chưa cấu hình khóa (khi đó endpoint trả 404). */
export function getProvider(name: string): ProviderConfig | null {
  const env = loadEnv();
  if (name === 'google' && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    return {
      name: 'google',
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scope: 'openid email profile',
      pkce: true,
      profileRequest: (t) => ({ url: 'https://openidconnect.googleapis.com/v1/userinfo', headers: { Authorization: `Bearer ${t}` } }),
      parseProfile: (j) =>
        clean(j?.sub, 255) ? { id: clean(j.sub, 255)!, name: clean(j.name, 200), email: clean(j.email, 254)?.toLowerCase() ?? null, emailVerified: j.email_verified === true } : null,
    };
  }
  if (name === 'facebook' && env.FACEBOOK_APP_ID && env.FACEBOOK_APP_SECRET) {
    return {
      name: 'facebook',
      clientId: env.FACEBOOK_APP_ID,
      clientSecret: env.FACEBOOK_APP_SECRET,
      authorizeUrl: 'https://www.facebook.com/v19.0/dialog/oauth',
      tokenUrl: 'https://graph.facebook.com/v19.0/oauth/access_token',
      scope: 'public_profile,email',
      pkce: false,
      profileRequest: (t) => ({ url: `https://graph.facebook.com/me?fields=id,name,email&access_token=${encodeURIComponent(t)}`, headers: {} }),
      parseProfile: (j) =>
        clean(j?.id, 255) ? { id: clean(j.id, 255)!, name: clean(j.name, 200), email: clean(j.email, 254)?.toLowerCase() ?? null, emailVerified: false } : null,
    };
  }
  return null;
}
