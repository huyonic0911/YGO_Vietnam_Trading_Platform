import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod-pipe';
import { ListingsService } from '../listings/listings.service';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { SearchService } from './search.service';

const cardsQuery = z.object({ q: z.string().trim().min(2, 'Nhập ít nhất 2 ký tự').max(80), limit: z.coerce.number().int().min(1).max(50).default(20) });
const listingsQuery = z.object({
  q: z.string().trim().min(2).max(80).optional(),
  type: z.enum(['monster', 'spell', 'trap', 'skill', 'token']).optional(),
  attribute: z.string().trim().max(20).optional(),
  level: z.coerce.number().int().min(0).max(13).optional(),
  rarity: z.string().trim().max(60).optional(),
  condition: z.enum(['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO']).optional(),
  minPrice: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
  maxPrice: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
  seller: z.string().regex(/^[a-zA-Z0-9_]{3,30}$/).optional(),
  sort: z.enum(['new', 'price_asc', 'price_desc']).default('new'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
}).refine((v) => v.minPrice === undefined || v.maxPrice === undefined || v.minPrice <= v.maxPrice, { message: 'Giá tối thiểu phải ≤ giá tối đa', path: ['minPrice'] });

/** Công khai (L0 cũng xem được) nhưng giới hạn theo IP để chống cào và lạm dụng. */
@Controller()
@UseGuards(RateLimitGuard)
export class SearchController {
  constructor(private readonly search: SearchService, private readonly listings: ListingsService) {}

  @Get('search/cards')
  @RateLimit({ name: 'search', limit: 120, windowSec: 60 })
  cards(@Query(new ZodPipe(cardsQuery)) q: z.infer<typeof cardsQuery>) {
    return this.search.cards(q.q, q.limit);
  }

  @Get('cards/:id/printings')
  @RateLimit({ name: 'search', limit: 120, windowSec: 60 })
  printings(@Param('id', ParseUUIDPipe) id: string) {
    return this.search.printings(id);
  }

  @Get('listings')
  @RateLimit({ name: 'search', limit: 120, windowSec: 60 })
  find(@Query(new ZodPipe(listingsQuery)) q: z.infer<typeof listingsQuery>) {
    return this.search.listings(q);
  }

  @Get('listings/:id')
  @RateLimit({ name: 'search', limit: 120, windowSec: 60 })
  one(@Param('id', ParseUUIDPipe) id: string) {
    return this.listings.getPublic(id);
  }
}
