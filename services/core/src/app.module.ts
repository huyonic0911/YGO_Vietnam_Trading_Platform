import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { HttpErrorFilter } from './common/http-exception.filter';
import { AuctionsModule } from './modules/auctions/auctions.module';
import { ChatModule } from './modules/chat/chat.module';
import { RealtimeModule } from './modules/realtime/realtime.module';
import { DbModule } from './db/db.module';
import { HealthModule } from './health/health.module';
import { AdminModule } from './modules/admin/admin.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { ListingsModule } from './modules/listings/listings.module';
import { MediaModule } from './modules/media/media.module';
import { ProfilesModule } from './modules/profiles/profiles.module';
import { DealsModule } from './modules/deals/deals.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { PricesModule } from './modules/prices/prices.module';
import { ReportsModule } from './modules/reports/reports.module';
import { StatsModule } from './modules/stats/stats.module';
import { RateLimitModule } from './modules/ratelimit/ratelimit.module';
import { RedisModule } from './redis/redis.module';
import { TrustModule } from './modules/trust/trust.module';
import { SearchModule } from './modules/search/search.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [DbModule, RedisModule, RealtimeModule, AuditModule, RateLimitModule, HealthModule, UsersModule, AuthModule, TrustModule, AdminModule, ProfilesModule, MediaModule, ListingsModule, SearchModule, ChatModule, AuctionsModule, NotificationsModule, PricesModule, StatsModule, DealsModule, ReportsModule],
  providers: [{ provide: APP_FILTER, useClass: HttpErrorFilter }],
})
export class AppModule {}
