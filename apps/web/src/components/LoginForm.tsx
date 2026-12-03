'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { takePendingMfa } from '@/lib/pending-mfa';
import { api, ApiError, isMfaChallenge } from '@/lib/api';
import { codeSchema, fieldErrors, loginSchema } from '@/lib/validation';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { SocialButtons } from './SocialButtons';
import { Turnstile } from './Turnstile';

export function LoginForm() {
  const router = useRouter();
  const { setSession } = useAuth();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [needCaptcha, setNeedCaptcha] = useState(false);
  const [captchaReset, setCaptchaReset] = useState(0);

  // Quay lại từ đăng nhập OAuth của tài khoản có 2FA: tiếp tục ở bước nhập mã.
  useEffect(() => { const tok = takePendingMfa(); if (tok) setMfaToken(tok); }, []);

  function fail(e: unknown) {
    const code = e instanceof ApiError ? e.code : 'internal';
    if (code === 'captcha_required') { setNeedCaptcha(true); setCaptchaReset((n) => n + 1); }
    if (code === 'invalid_mfa_token') setMfaToken(null); // phải đăng nhập lại từ đầu
    setFormError(errorText(code));
  }

  async function onLogin(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    setFormError(null);
    const fd = new FormData(ev.currentTarget);
    const parsed = loginSchema.safeParse({ username: fd.get('username'), password: fd.get('password') });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      const r = await api.login({ ...parsed.data, turnstileToken: captcha ?? undefined });
      if (isMfaChallenge(r)) setMfaToken(r.mfaToken);
      else { setSession(r); router.push('/'); }
    } catch (e) { fail(e); }
    finally { setBusy(false); }
  }

  async function onMfa(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    setFormError(null);
    const parsed = codeSchema.safeParse({ code: new FormData(ev.currentTarget).get('code') });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      setSession(await api.verifyMfa({ mfaToken: mfaToken!, code: parsed.data.code }));
      router.push('/');
    } catch (e) { fail(e); }
    finally { setBusy(false); }
  }

  if (mfaToken) {
    return (
      <form onSubmit={onMfa} noValidate className="stack" aria-labelledby="mfa-title">
        <h1 id="mfa-title">{t.login.mfaTitle}</h1>
        <p>{t.login.mfaHint}</p>
        <label>{t.fields.code}
          <input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} aria-invalid={!!errors.code} aria-describedby={errors.code ? 'code-err' : undefined} />
        </label>
        {errors.code && <p id="code-err" className="error">{errors.code}</p>}
        {formError && <p role="alert" className="error">{formError}</p>}
        <button className="btn" disabled={busy}>{t.login.mfaSubmit}</button>
      </form>
    );
  }

  return (
    <div className="stack">
      <form onSubmit={onLogin} noValidate className="stack" aria-labelledby="login-title">
        <h1 id="login-title">{t.login.title}</h1>
        <label>{t.fields.username}
          <input name="username" autoComplete="username" autoCapitalize="none" aria-invalid={!!errors.username} aria-describedby={errors.username ? 'username-err' : undefined} />
        </label>
        {errors.username && <p id="username-err" className="error">{errors.username}</p>}
        <label>{t.fields.password}
          <input name="password" type="password" autoComplete="current-password" aria-invalid={!!errors.password} aria-describedby={errors.password ? 'password-err' : undefined} />
        </label>
        {errors.password && <p id="password-err" className="error">{errors.password}</p>}
        {needCaptcha && <Turnstile onToken={setCaptcha} resetKey={captchaReset} />}
        {formError && <p role="alert" className="error">{formError}</p>}
        <button className="btn" disabled={busy}>{t.login.submit}</button>
      </form>
      <SocialButtons />
      <p>{t.login.noAccount} <Link href="/register">{t.nav.register}</Link></p>
    </div>
  );
}
