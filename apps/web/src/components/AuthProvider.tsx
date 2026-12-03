'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type Session, type SessionUser } from '@/lib/api';

interface AuthState {
  user: SessionUser | null;
  accessToken: string | null;
  /** Phiên hiện tại đã qua 2FA (cần cho khu quản trị). */
  mfa: boolean;
  /** true khi đang thử khôi phục phiên từ cookie lúc tải trang. */
  loading: boolean;
  setSession(s: Session | null): void;
  logout(): Promise<void>;
  /** Gọi API (qua proxy /api/v1) kèm access token; gặp 401 thì refresh đúng một lần rồi thử lại. */
  authedJson<T = unknown>(method: string, path: string, body?: unknown): Promise<T>;
}

const Ctx = createContext<AuthState | null>(null);

/** Access token chỉ nằm trong bộ nhớ; phiên được khôi phục bằng cookie httpOnly qua /api/auth/refresh. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const started = useRef(false);
  const tokenRef = useRef<string | null>(null);
  const inflight = useRef<Promise<Session | null> | null>(null);
  tokenRef.current = session?.accessToken ?? null;

  useEffect(() => {
    if (started.current) return; // StrictMode gọi effect hai lần: refresh token chỉ dùng được một lần
    started.current = true;
    api.refresh().then(setSessionState, () => setSessionState(null)).finally(() => setLoading(false));
  }, []);

  const setSession = useCallback((s: Session | null) => setSessionState(s), []);
  const logout = useCallback(async () => {
    await api.logout().catch(() => undefined);
    setSessionState(null);
  }, []);

  /** Mọi lời gọi cần refresh dùng chung một request: refresh token chỉ dùng được một lần. */
  const refreshOnce = useCallback((): Promise<Session | null> => {
    inflight.current ??= api.refresh().then(
      (s) => { tokenRef.current = s.accessToken; setSessionState(s); return s; },
      () => { tokenRef.current = null; setSessionState(null); return null; },
    ).finally(() => { inflight.current = null; });
    return inflight.current;
  }, []);

  const authedJson = useCallback(async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    const call = async (): Promise<Response> => {
      try {
        return await fetch(`/api/v1/${path}`, {
          method, credentials: 'same-origin',
          headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(tokenRef.current ? { authorization: `Bearer ${tokenRef.current}` } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch { throw new ApiError(0, 'network'); }
    };
    let res = await call();
    if (res.status === 401 && (await refreshOnce())) res = await call();
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'internal', data?.error?.message, data?.error?.retryAfterSec);
    return data as T;
  }, [refreshOnce]);

  const value = useMemo<AuthState>(() => ({ user: session?.user ?? null, accessToken: session?.accessToken ?? null, mfa: session?.mfa === true, loading, setSession, logout, authedJson }), [session, loading, setSession, logout, authedJson]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth phải nằm trong <AuthProvider>');
  return v;
}
