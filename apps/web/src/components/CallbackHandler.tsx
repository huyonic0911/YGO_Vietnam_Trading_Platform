'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, isMfaChallenge } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { stashPendingMfa } from '@/lib/pending-mfa';
import { useAuth } from './AuthProvider';

/** Trang đích sau OAuth: chỉ nhận ticket dùng một lần (không có token trên URL), đổi lấy phiên rồi xóa ticket khỏi URL. */
export function CallbackHandler() {
  const params = useSearchParams();
  const router = useRouter();
  const { setSession } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return; // ticket chỉ đổi được một lần; chặn gọi lặp do StrictMode
    ran.current = true;
    const linked = params.get('linked');
    if (linked === 'google' || linked === 'facebook') { router.replace(`/settings/security?linked=${linked}`); return; } // liên kết thêm: không có ticket
    const ticket = params.get('ticket');
    const err = params.get('error');
    if (err || !ticket) { setError(errorText(err ?? 'invalid_ticket')); return; }
    window.history.replaceState(null, '', '/auth/callback'); // không để ticket nằm lại trong lịch sử
    api.oauthExchange(ticket).then(
      (r) => {
        if (isMfaChallenge(r)) { stashPendingMfa(r.mfaToken); router.replace('/login'); return; } // không để token trên URL
        setSession(r);
        router.replace('/');
      },
      (e) => setError(errorText(e instanceof ApiError ? e.code : undefined)),
    );
  }, [params, router, setSession]);

  if (error) {
    return (
      <div className="stack">
        <p role="alert" className="error">{t.callback.failed} {error}</p>
        <Link href="/login">{t.callback.back}</Link>
      </div>
    );
  }
  return <p role="status">{t.callback.working}</p>;
}
