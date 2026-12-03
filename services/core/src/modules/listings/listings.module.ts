import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { TrustModule } from '../trust/trust.module';
import { ListingsController } from './listings.controller';
import { ListingsService } from './listings.service';

@Module({
  imports: [TrustModule, MediaModule],
  controllers: [ListingsController],
  providers: [ListingsService],
  exports: [ListingsService],
})
export class ListingsModule {}
