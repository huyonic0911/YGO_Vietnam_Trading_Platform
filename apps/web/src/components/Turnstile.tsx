'use client';
import { useEffect, useRef } from 'react';

declare global {
  interface Window { turnstile?: { render(el: HTMLElement, o: Record<string, unknown>): string; remove(id: string): void; reset(id?: string): void } }
}

const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** Khung captcha Cloudflare. Không cấu hình site key (dev) thì không hiển thị gì và backend cũng không đòi captcha. */
export function Turnstile({ onToken, resetKey = 0 }: { onToken(token: string | null): void; resetKey?: number }) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);

  useEffect(() => {
    if (!siteKey || !box.current) return;
    let cancelled = false;
    const mount = () => {
      if (cancelled || !box.current || !window.turnstile) return;
      widget.current = window.turnstile.render(box.current, {
        sitekey: siteKey,
        callback: (tok: string) => onToken(tok),
        'expired-callback': () => onToken(null),
        'error-callback': () => onToken(null),
      });
    };
    if (window.turnstile) mount();
    else {
      let s = document.querySelector<HTMLScriptElement>(`script[src="${SRC}"]`);
      if (!s) { s = document.createElement('script'); s.src = SRC; s.async = true; document.head.appendChild(s); }
      s.addEventListener('load', mount);
    }
    return () => {
      cancelled = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
    };
  }, [siteKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (resetKey && widget.current) window.turnstile?.reset(widget.current); }, [resetKey]);

  return siteKey ? <div ref={box} data-testid="turnstile" /> : null;
}
