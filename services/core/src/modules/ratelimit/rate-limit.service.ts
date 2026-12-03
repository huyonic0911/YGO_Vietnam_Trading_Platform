import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_B } from '../../redis/redis.module';

// INCR + đặt TTL ở lần đầu, nguyên tử. Trả [số lần, TTL còn lại].
const HIT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return {c, redis.call('TTL', KEYS[1])}`;

@Injectable()
export class RateLimitService {
  constructor(@Inject(REDIS_B) private readonly redis: Redis) {}

  /** Tính một lượt. allowed=false khi vượt limit trong cửa sổ cố định. */
  async hit(key: string, limit: number, windowSec: number) {
    const [count, ttl] = (await this.redis.eval(HIT, 1, `rl:${key}`, windowSec)) as [number, number];
    return { allowed: count <= limit, count, retryAfterSec: Math.max(ttl, 1) };
  }

  async count(key: string): Promise<{ count: number; ttl: number }> {
    const [c, ttl] = await Promise.all([this.redis.get(`rl:${key}`), this.redis.ttl(`rl:${key}`)]);
    return { count: Number(c ?? 0), ttl: Math.max(ttl, 1) };
  }

  reset(key: string) {
    return this.redis.del(`rl:${key}`);
  }
}
