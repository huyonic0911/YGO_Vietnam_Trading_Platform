'use client';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { codeSchema } from '@/lib/validation';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

interface Identity { provider: 'google' | 'facebook'; display_name: string | null }
const msg = (e: unknown) => errorText(e instanceof ApiError ? e.code : undefined);

export function SecuritySettings() {
  const { user, loading, accessToken, authedJson, setSession } = useAuth();
  const params = useSearchParams();
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [mfaOn, setMfaOn] = useState(false);
  const [ids, setIds] = useState<Identity[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(params.get('linked') ? t.settings.linkedOk : null);

  const loadIds = useCallback(() => authedJson<Identity[]>('GET', 'auth/identities').then(setIds, (e) => setError(msg(e))), [authedJson]);
  useEffect(() => { if (user) { loadIds(); authedJson<{ mfa: boolean }>('GET', 'auth/me').then((m) => setMfaOn(m.mfa)).catch(() => undefined); } }, [user, loadIds, authedJson]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;

  async function start() {
    setError(null);
    try { setSetup(await authedJson('POST', 'auth/mfa/setup')); } catch (e) { setError(msg(e)); }
  }
  async function confirm(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    setError(null);
    const parsed = codeSchema.safeParse({ code: new FormData(ev.currentTarget).get('code') });
    if (!parsed.success) return setError(parsed.error.issues[0].message);
    try {
      setSession(await api.enableMfa(accessToken!, parsed.data.code)); // phiên mới (mfa) + cookie mới do BFF đặt
      setSetup(null); setMfaOn(true); setOk(t.settings.mfaEnabled);
    } catch (e) { setError(msg(e)); }
  }
  async function link(provider: 'google' | 'facebook') {
    setError(null);
    try {
      const { authorizeUrl } = await authedJson<{ authorizeUrl: string }>('POST', `auth/oauth/${provider}/link`);
      const u = new URL(authorizeUrl);
      if (u.protocol !== 'https:') throw new ApiError(0, 'internal');
      window.location.assign(u.toString());
    } catch (e) { setError(msg(e)); }
  }
  async function unlink(provider: string) {
    setError(null);
    try { await authedJson('DELETE', `auth/identities/${provider}`); await loadIds(); } catch (e) { setError(msg(e)); }
  }

  const has = (p: string) => ids.some((i) => i.provider === p);
  return (
    <div className="stack">
      <h1>{t.settings.securityTitle}</h1>
      {error && <p role="alert" className="error">{error}</p>}
      {ok && <p role="status">{ok}</p>}

      <section className="stack" aria-labelledby="mfa-t">
        <h2 id="mfa-t">{t.settings.mfaTitle}</h2>
        {user.role !== 'user' && <p className="hint">{t.settings.mfaStaffNote}</p>}
        {mfaOn ? <p>{t.settings.mfaEnabled}</p> : !setup ? (
          <button type="button" className="btn" onClick={start}>{t.settings.mfaStart}</button>
        ) : (
          <>
            <p>{t.settings.mfaSecret}: <code data-testid="mfa-secret">{setup.secret}</code></p>
            <p><a href={setup.otpauthUri}>{t.settings.mfaOpen}</a></p>
            <form onSubmit={confirm} className="stack">
              <label>{t.settings.mfaConfirm}<input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} /></label>
              <button className="btn">{t.login.mfaSubmit}</button>
            </form>
          </>
        )}
      </section>

      <section className="stack" aria-labelledby="id-t">
        <h2 id="id-t">{t.settings.identities}</h2>
        {ids.length === 0 ? <p className="hint">{t.settings.none}</p> : (
          <ul>{ids.map((i) => (
            <li key={i.provider} className="row">{i.provider === 'google' ? 'Google' : 'Facebook'}{i.display_name ? ` (${i.display_name})` : ''}
              <button type="button" className="link" onClick={() => unlink(i.provider)}>{t.settings.unlink}</button></li>
          ))}</ul>
        )}
        <div className="row">
          {!has('google') && <button type="button" className="btn btn-secondary" onClick={() => link('google')}>{t.settings.linkGoogle}</button>}
          {!has('facebook') && <button type="button" className="btn btn-secondary" onClick={() => link('facebook')}>{t.settings.linkFacebook}</button>}
        </div>
      </section>
    </div>
  );
}
