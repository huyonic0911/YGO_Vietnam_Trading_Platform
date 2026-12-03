import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module';
import { AuditModule } from './modules/audit/audit.module';
import { ChatWsModule } from './modules/chat/chat-ws.module';
import { RateLimitModule } from './modules/ratelimit/ratelimit.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { RedisModule } from './redis/redis.module';

/** Tiến trình ws-gateway: chỉ cần DB, Redis và logic chat; không phục vụ HTTP API. */
@Module({ imports: [DbModule, RedisModule, RealtimeModule, AuditModule, RateLimitModule, ChatWsModule] })
export class WsAppModule {}
