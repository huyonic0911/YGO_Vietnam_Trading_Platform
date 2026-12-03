import { Module } from '@nestjs/common';
import { DealsCoreModule } from '../deals/deals.module';
import { AuthModule } from '../auth/auth.module';
import { ListingsModule } from '../listings/listings.module';
import { MediaModule } from '../media/media.module';
import { TrustModule } from '../trust/trust.module';
import { AuctionCloser } from './auction-closer.service';
import { AuctionEngine } from './auction-engine.service';
import { AuctionsController } from './auctions.controller';
import { AuctionsService } from './auctions.service';
import { BidWriter } from './bid-writer.service';

/** Phần lõi dùng chung cho API và worker (không cần HTTP). */
@Module({
  imports: [ListingsModule, MediaModule, TrustModule, DealsCoreModule],
  providers: [AuctionEngine, BidWriter, AuctionsService, AuctionCloser],
  exports: [AuctionEngine, BidWriter, AuctionsService, AuctionCloser],
})
export class AuctionsCoreModule {}

@Module({ imports: [AuthModule, TrustModule, AuctionsCoreModule], controllers: [AuctionsController] })
export class AuctionsModule {}
