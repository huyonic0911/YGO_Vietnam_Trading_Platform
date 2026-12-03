'use client';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

interface TrustMe { level: 1 | 2; facebook: { url: string } | null; ownerVerified: boolean }
interface Legit { id: string; url: string }
interface Verification { id: string; code: string; code_expires_at: string; status: string; review_note: string | null }

const msg = (e: unknown) => errorText(e instanceof ApiError ? e.code : undefined);

function Notice({ error, ok }: { error?: string | null; ok?: string | null }): ReactNode {
  return <>{error && <p role="alert" className="error">{error}</p>}{ok && <p role="status">{ok}</p>}</>;
}

export function TrustSettings() {
  const { user, loading, authedJson: api } = useAuth();
  const [trust, setTrust] = useState<TrustMe | null>(null);
  const [legit, setLegit] = useState<Legit[]>([]);
  const [ver, setVer] = useState<Verification | null>(null);
  const [fbUrl, setFbUrl] = useState('');
  const [fb, setFb] = useState<{ error?: string; ok?: string }>({});
  const [lg, setLg] = useState<{ error?: string }>({});
  const [vf, setVf] = useState<{ error?: string; ok?: string }>({});
  const [rp, setRp] = useState<{ error?: string; ok?: string }>({});
  const [legitUrl, setLegitUrl] = useState('');
  const [proof, setProof] = useState('');

  const load = useCallback(async () => {
    const [tr, lk, v] = await Promise.all([api<TrustMe>('GET', 'trust/me'), api<Legit[]>('GET', 'trust/legit-links'), api<Verification | null>('GET', 'trust/verification')]);
    setTrust(tr); setLegit(lk); setVer(v); setFbUrl(tr.facebook?.url ?? '');
  }, [api]);

  useEffect(() => { if (user) load().catch((e) => setFb({ error: msg(e) })); }, [user, load]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;
  if (!trust) return <Notice error={fb.error} />;

  const run = async (set: (s: { error?: string; ok?: string }) => void, fn: () => Promise<unknown>, ok?: string) => {
    set({});
    try { await fn(); await load(); set({ ok }); } catch (e) { set({ error: msg(e) }); }
  };

  const declare = (ev: FormEvent) => { ev.preventDefault(); return run(setFb, () => api('PUT', 'trust/facebook', { url: fbUrl }), t.settings.declared); };
  const remove = () => run(setFb, () => api('DELETE', 'trust/facebook'), t.settings.removed);
  const addLegit = (ev: FormEvent) => { ev.preventDefault(); return run(setLg as any, async () => { await api('POST', 'trust/legit-links', { url: legitUrl }); setLegitUrl(''); }); };
  const getCode = () => run(setVf, () => api('POST', 'trust/verification'));
  const submitProof = (ev: FormEvent) => { ev.preventDefault(); return run(setVf, () => api('POST', 'trust/verification/submit', { proofUrl: proof }), t.settings.verifyPending); };
  const report = async (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    const form = ev.currentTarget;
    setRp({});
    try {
      await api('POST', 'trust/impersonation-reports', {
        targetUsername: String(fd.get('target') ?? '').trim(), description: String(fd.get('description') ?? '').trim(),
        ...(String(fd.get('evidence') ?? '').trim() ? { evidenceUrl: String(fd.get('evidence')).trim() } : {}),
      });
      form.reset();
      setRp({ ok: t.settings.reportSent });
    } catch (e) { setRp({ error: msg(e) }); }
  };

  const activeCode = ver && ver.status === 'issued';
  return (
    <div className="stack">
      <h1>{t.settings.trustTitle}</h1>
      <p>{t.settings.levelNow}: <strong>L{trust.level}</strong>{trust.ownerVerified && <span className="badge badge-ok"> {t.trust.ownerVerified}</span>}</p>

      <form onSubmit={declare} className="stack">
        <label>{t.settings.facebookUrl}
          <input value={fbUrl} maxLength={300} placeholder="https://www.facebook.com/ten.ban" onChange={(e) => setFbUrl(e.target.value)} />
        </label>
        <p className="hint">{t.settings.facebookHint}</p>
        <Notice error={fb.error} ok={fb.ok} />
        <div className="row">
          <button className="btn">{t.settings.declare}</button>
          {trust.facebook && <button type="button" className="btn btn-secondary" onClick={remove}>{t.settings.remove}</button>}
        </div>
      </form>

      <section className="stack" aria-labelledby="legit-t">
        <h2 id="legit-t">{t.settings.legitTitle} <span className="tag">{t.trust.selfDeclared}</span></h2>
        <p className="hint">{t.settings.legitHint}</p>
        {legit.length === 0 ? <p className="hint">{t.settings.none}</p> : (
          <ul>{legit.map((l) => (
            <li key={l.id} className="row"><span className="prewrap">{l.url}</span>
              <button type="button" className="link" onClick={() => run(setLg as any, () => api('DELETE', `trust/legit-links/${l.id}`))}>{t.profile.removeLocation}</button></li>
          ))}</ul>
        )}
        <form onSubmit={addLegit} className="row">
          <input aria-label={t.settings.legitAdd} value={legitUrl} maxLength={300} onChange={(e) => setLegitUrl(e.target.value)} />
          <button className="btn btn-secondary">{t.settings.legitAdd}</button>
        </form>
        <Notice error={lg.error} />
      </section>

      {trust.level === 2 && !trust.ownerVerified && (
        <section className="stack" aria-labelledby="ver-t">
          <h2 id="ver-t">{t.settings.verifyTitle}</h2>
          <p className="hint">{t.settings.verifyHint}</p>
          {ver?.status === 'pending' && <p role="status">{t.settings.verifyPending}</p>}
          {ver?.status === 'rejected' && <p className="error">{t.settings.verifyRejected}{ver.review_note ? `: ${ver.review_note}` : ''}</p>}
          {activeCode ? (
            <>
              <p>{t.settings.verifyCode}: <strong data-testid="verify-code">{ver!.code}</strong> <span className="hint">({t.settings.verifyExpires}: {new Date(ver!.code_expires_at).toLocaleString('vi-VN')})</span></p>
              <form onSubmit={submitProof} className="stack">
                <label>{t.settings.verifyProof}<input value={proof} maxLength={300} onChange={(e) => setProof(e.target.value)} /></label>
                <button className="btn">{t.settings.verifySubmit}</button>
              </form>
            </>
          ) : ver?.status !== 'pending' && <button type="button" className="btn btn-secondary" onClick={getCode}>{t.settings.verifyGetCode}</button>}
          <Notice error={vf.error} ok={vf.ok} />
        </section>
      )}

      <form onSubmit={report} className="stack" aria-labelledby="rep-t">
        <h2 id="rep-t">{t.settings.reportTitle}</h2>
        <p className="hint">{t.settings.reportHint}</p>
        <label>{t.settings.reportTarget}<input name="target" maxLength={30} /></label>
        <label>{t.settings.reportDescription}<textarea name="description" rows={3} maxLength={1000} /></label>
        <label>{t.settings.reportEvidence}<input name="evidence" maxLength={300} /></label>
        <Notice error={rp.error} ok={rp.ok} />
        <button className="btn btn-secondary">{t.settings.reportSubmit}</button>
      </form>
    </div>
  );
}
