import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { ListingsModule } from '../listings/listings.module';
import { MediaModule } from '../media/media.module';
import { PricesModule } from '../prices/prices.module';
import { StatsModule } from '../stats/stats.module';
import { StrikesModule } from '../strikes/strikes.module';
import { DealsController } from './deals.controller';
import { DealsService } from './deals.service';
import { HoldingService } from './holding.service';
import { RatingsService } from './ratings.service';

/** Phần lõi dùng chung cho API và worker. */
@Module({
  imports: [ListingsModule, MediaModule, ChatModule, PricesModule, StatsModule, StrikesModule, AuthModule],
  providers: [HoldingService, DealsService, RatingsService],
  exports: [HoldingService, DealsService, RatingsService],
})
export class DealsCoreModule {}

@Module({ imports: [AuthModule, DealsCoreModule, StatsModule], controllers: [DealsController] })
export class DealsModule {}
