import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod-pipe';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { priceKey, PricesService } from './prices.service';

const q = z.object({
  entry: z.string().uuid().optional(), locale: z.string().max(10).optional(), edition: z.string().max(20).optional(),
  condition: z.enum(['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO']).default('NM'), days: z.coerce.number().int().min(7).max(730).default(90),
});

@Controller('prices')
@UseGuards(RateLimitGuard)
export class PricesController {
  constructor(private readonly prices: PricesService) {}

  /** Biểu đồ nến ngày theo (card, phiên bản in, tình trạng). Công khai. */
  @Get(':cardId')
  @RateLimit({ name: 'prices', limit: 120, windowSec: 60 })
  get(@Param('cardId', ParseUUIDPipe) cardId: string, @Query(new ZodPipe(q)) o: z.infer<typeof q>) {
    return this.prices.candles(priceKey({ cardId, entryId: o.entry, locale: o.locale, edition: o.edition, condition: o.condition }), o.days);
  }
}
