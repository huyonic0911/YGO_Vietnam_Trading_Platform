import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/app-error';
import { loadEnv } from '../../config/env';

export const TURNSTILE_FETCH = Symbol('TURNSTILE_FETCH');
export type FetchFn = typeof fetch;
const URL_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

@Injectable()
export class TurnstileService {
  private readonly secret = loadEnv().TURNSTILE_SECRET;
  constructor(@Inject(TURNSTILE_FETCH) private readonly doFetch: FetchFn) {}

  /** Chưa cấu hình secret (chỉ cho phép ngoài production) thì bỏ qua. */
  get enabled() {
    return !!this.secret;
  }

  /** Ném 400 nếu thiếu/sai token. Fail-closed khi Cloudflare không phản hồi. */
  async assert(token: string | undefined, ip: string): Promise<void> {
    if (!this.secret) return;
    const fail = () => new AppError(400, 'captcha_failed', 'Xác minh captcha không thành công');
    if (!token || token.length > 2048) throw fail();
    try {
      const res = await this.doFetch(URL_VERIFY, {
        method: 'POST',
        body: new URLSearchParams({ secret: this.secret, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(5000),
      });
      const data = (await res.json()) as { success?: boolean };
      if (data.success !== true) throw fail();
    } catch (e) {
      throw e instanceof AppError ? e : fail();
    }
  }
}
