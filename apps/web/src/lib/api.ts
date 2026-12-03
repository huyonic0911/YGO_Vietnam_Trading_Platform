export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message = '', public readonly retryAfterSec?: number) {
    super(message || code);
  }
}

export interface SessionUser { id: string; username: string; displayName: string; role: 'user' | 'moderator' | 'admin' }
export interface Session { accessToken: string; expiresIn: number; mfa: boolean; user: SessionUser }
export interface MfaChallenge { mfaRequired: true; mfaToken: string }
export type LoginResult = Session | MfaChallenge;
export const isMfaChallenge = (r: LoginResult): r is MfaChallenge => (r as MfaChallenge).mfaRequired === true;

/** POST JSON tới route BFF cùng origin. Lỗi mạng và lỗi API đều thành ApiError có mã để hiển thị tiếng Việt. */
export async function postJson<T>(path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'internal', data?.error?.message, data?.error?.retryAfterSec);
  return data as T;
}

export const api = {
  login: (b: { username: string; password: string; turnstileToken?: string }) => postJson<LoginResult>('/api/auth/login', b),
  register: (b: { username: string; password: string; displayName?: string; email?: string; turnstileToken?: string }) => postJson<Session>('/api/auth/register', b),
  verifyMfa: (b: { mfaToken: string; code: string }) => postJson<Session>('/api/auth/mfa/verify', b),
  enableMfa: (accessToken: string, code: string) => postJson<Session>('/api/auth/mfa/enable', { code }, { authorization: `Bearer ${accessToken}` }),
  refresh: () => postJson<Session>('/api/auth/refresh'),
  logout: () => postJson<void>('/api/auth/logout'),
  oauthStart: (provider: 'google' | 'facebook') => postJson<{ authorizeUrl: string }>(`/api/auth/oauth/${provider}/start`),
  oauthExchange: (ticket: string) => postJson<LoginResult>('/api/auth/oauth/exchange', { ticket }),
};
