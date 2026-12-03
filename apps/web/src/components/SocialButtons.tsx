'use client';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';

export function SocialButtons() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function go(provider: 'google' | 'facebook') {
    setBusy(true);
    setError(null);
    try {
      const { authorizeUrl } = await api.oauthStart(provider);
      // Chỉ chuyển hướng tới đúng nhà cung cấp (https), không tin URL tùy ý từ phản hồi.
      const u = new URL(authorizeUrl);
      if (u.protocol !== 'https:') throw new ApiError(0, 'internal');
      window.location.assign(u.toString());
    } catch (e) {
      setError(errorText(e instanceof ApiError ? e.code : undefined));
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <div className="divider"><span>{t.social.or}</span></div>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => go('google')}>{t.social.google}</button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => go('facebook')}>{t.social.facebook}</button>
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  );
}
