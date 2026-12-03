import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { loadEnv } from '../../config/env';
import { REDIS_B } from '../../redis/redis.module';

export const userChannel = (userId: string) => `rt:user:${userId}`;

/** Khung gửi tới thiết bị của một người dùng qua Redis Pub/Sub (hoạt động xuyên nhiều tiến trình gateway). */
export type UserFrame = { t: string; [k: string]: unknown };

/**
 * Pub/Sub trên Redis-B. Mất tin Pub/Sub là chấp nhận được vì tin đã được ghi vào PG trước khi publish;
 * client bù bằng `sync` theo seq khi kết nối lại.
 */
@Injectable()
export class EventsService implements OnApplicationShutdown {
  private readonly subs: Redis[] = [];
  constructor(@Inject(REDIS_B) private readonly redis: Redis) {}

  async publishToUsers(userIds: string[], frame: UserFrame): Promise<void> {
    const payload = JSON.stringify(frame);
    await Promise.all([...new Set(userIds)].map((u) => this.redis.publish(userChannel(u), payload))).catch(() => undefined);
  }

  /** Phát một khung tới kênh Pub/Sub tùy ý (vd. `auction:<id>`). Mất khung là chấp nhận được: client resync bằng GET state. */
  async publishChannel(channel: string, frame: UserFrame): Promise<void> {
    await this.redis.publish(channel, JSON.stringify(frame)).catch(() => undefined);
  }

  /** Ngắt mọi kết nối realtime của người dùng (bị khóa, đăng xuất mọi thiết bị, đổi quyền, ...). */
  kick(userId: string, reason: string): Promise<void> {
    return this.publishToUsers([userId], { t: '__kick', reason });
  }

  /** Kết nối subscriber riêng (một kết nối Redis đã subscribe không dùng được cho lệnh khác). */
  createSubscriber(): Redis {
    const sub = new Redis(loadEnv().REDIS_B_URL, { maxRetriesPerRequest: null });
    this.subs.push(sub);
    return sub;
  }

  async onApplicationShutdown() {
    await Promise.all(this.subs.map((s) => s.quit().catch(() => undefined)));
  }
}
