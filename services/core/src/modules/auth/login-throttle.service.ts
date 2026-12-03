import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/app-error';
import { RateLimitService } from '../ratelimit/rate-limit.service';

export const LOGIN_POLICY = {
  windowSec: 15 * 60,
  captchaAfter: 3,      // lần sai theo (ip, username) thì bắt đầu đòi captcha
  lockIpUser: 5,        // khóa tạm (ip, username)
  lockUser: 20,         // khóa tạm username (chống brute-force phân tán nhiều IP)
};

/**
 * Khóa tạm khi đăng nhập sai. Áp dụng như nhau cho username không tồn tại, nên không lộ tài khoản nào có thật.
 * Cái giá: kẻ tấn công có thể khóa tạm một username (tối đa 15 phút); ngưỡng theo username đặt cao hơn để giảm tác hại.
 */
@Injectable()
export class LoginThrottleService {
  constructor(private readonly limiter: RateLimitService) {}

  private keys(username: string, ip: string) {
    const u = username.toLowerCase();
    return { ipUser: `login_fail:${ip}:${u}`, user: `login_fail_user:${u}` };
  }

  /** Gọi TRƯỚC khi kiểm tra mật khẩu. Trả về cờ cần captcha. */
  async check(username: string, ip: string): Promise<{ captchaRequired: boolean }> {
    const k = this.keys(username, ip);
    const [a, b] = await Promise.all([this.limiter.count(k.ipUser), this.limiter.count(k.user)]);
    if (a.count >= LOGIN_POLICY.lockIpUser || b.count >= LOGIN_POLICY.lockUser) {
      throw new AppError(429, 'login_locked', 'Đăng nhập sai quá nhiều lần, thử lại sau', Math.max(a.ttl, b.ttl));
    }
    return { captchaRequired: a.count >= LOGIN_POLICY.captchaAfter };
  }

  async recordFailure(username: string, ip: string) {
    const k = this.keys(username, ip);
    await Promise.all([
      this.limiter.hit(k.ipUser, Infinity, LOGIN_POLICY.windowSec),
      this.limiter.hit(k.user, Infinity, LOGIN_POLICY.windowSec),
    ]);
  }

  async recordSuccess(username: string, ip: string) {
    await this.limiter.reset(this.keys(username, ip).ipUser);
  }
}
