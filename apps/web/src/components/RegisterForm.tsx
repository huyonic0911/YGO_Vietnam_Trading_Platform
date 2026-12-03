'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { fieldErrors, registerSchema } from '@/lib/validation';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { SocialButtons } from './SocialButtons';
import { Turnstile } from './Turnstile';

const FIELD_FOR_CODE: Record<string, string> = { username_taken: 'username', email_taken: 'email' };

export function RegisterForm() {
  const router = useRouter();
  const { setSession } = useAuth();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);

  async function onSubmit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    setFormError(null);
    const fd = new FormData(ev.currentTarget);
    const parsed = registerSchema.safeParse({
      username: fd.get('username'), password: fd.get('password'),
      displayName: fd.get('displayName') ?? undefined, email: fd.get('email') ?? undefined,
    });
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    setErrors({});
    setBusy(true);
    try {
      setSession(await api.register({ ...parsed.data, turnstileToken: captcha ?? undefined }));
      router.push('/');
    } catch (e) {
      const code = e instanceof ApiError ? e.code : 'internal';
      const field = FIELD_FOR_CODE[code];
      if (field) setErrors({ [field]: errorText(code) }); else setFormError(errorText(code));
      setCaptchaReset((n) => n + 1); // token Turnstile chỉ dùng được một lần
      setCaptcha(null);
    } finally { setBusy(false); }
  }

  const input = (name: string, label: string, props: Record<string, unknown> = {}) => (
    <>
      <label>{label}
        <input name={name} aria-invalid={!!errors[name]} aria-describedby={errors[name] ? `${name}-err` : undefined} {...props} />
      </label>
      {errors[name] && <p id={`${name}-err`} className="error">{errors[name]}</p>}
    </>
  );

  return (
    <div className="stack">
      <form onSubmit={onSubmit} noValidate className="stack" aria-labelledby="register-title">
        <h1 id="register-title">{t.register.title}</h1>
        {input('username', t.fields.username, { autoComplete: 'username', autoCapitalize: 'none' })}
        {input('password', t.fields.password, { type: 'password', autoComplete: 'new-password' })}
        {input('displayName', t.fields.displayName, { autoComplete: 'nickname' })}
        {input('email', t.fields.email, { type: 'email', autoComplete: 'email' })}
        <p className="hint">{t.register.emailHint}</p>
        <Turnstile onToken={setCaptcha} resetKey={captchaReset} />
        {formError && <p role="alert" className="error">{formError}</p>}
        <button className="btn" disabled={busy}>{t.register.submit}</button>
      </form>
      <SocialButtons />
      <p>{t.register.haveAccount} <Link href="/login">{t.nav.login}</Link></p>
    </div>
  );
}
