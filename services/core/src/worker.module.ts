import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuctionsCoreModule } from './modules/auctions/auctions.module';
import { RateLimitModule } from './modules/ratelimit/ratelimit.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { RedisModule } from './redis/redis.module';
import { DealsCoreModule } from './modules/deals/deals.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { StatsModule } from './modules/stats/stats.module';
import { ChatModule } from './modules/chat/chat.module';
import { MediaCoreModule } from './modules/media/media-core.module';

@Module({ imports: [DbModule, RedisModule, RealtimeModule, AuditModule, RateLimitModule, MediaCoreModule, AuctionsCoreModule, ChatModule, DealsCoreModule, NotificationsModule, StatsModule] })
export class WorkerModule {}
