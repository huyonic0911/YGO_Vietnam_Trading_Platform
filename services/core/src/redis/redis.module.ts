import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { loadEnv } from '../config/env';

export const REDIS_A = Symbol('REDIS_A');

/** Redis-B: cache, rate limit, presence. Mất dữ liệu được (LRU), không lưu trạng thái nghiệp vụ. */
export const REDIS_B = Symbol('REDIS_B');

@Global()
@Module({
  providers: [
    { provide: REDIS_B, useFactory: () => new Redis(loadEnv().REDIS_B_URL, { maxRetriesPerRequest: 2 }) },
    // Redis-A: trạng thái đấu giá. Không giới hạn số lần thử lại ngắn vì mất Redis-A là sự cố; lệnh sẽ chờ kết nối lại.
    { provide: REDIS_A, useFactory: () => new Redis(loadEnv().REDIS_A_URL, { maxRetriesPerRequest: 3 }) },
  ],
  exports: [REDIS_B, REDIS_A],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_B) private readonly redis: Redis, @Inject(REDIS_A) private readonly redisA: Redis) {}
  async onApplicationShutdown() {
    await Promise.all([this.redis.quit(), this.redisA.quit()].map((p) => p.catch(() => undefined)));
  }
}
