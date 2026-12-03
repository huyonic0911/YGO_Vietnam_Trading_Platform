import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { RequireTrust } from '../trust/trust.guard';
import { ListingsService, MAX_PHOTOS } from './listings.service';

const uuid = z.string().uuid();
const printing = z.object({ entryId: uuid, locale: z.string().max(10), edition: z.string().max(20) }).strict();
const clean = (max: number) => z.string().trim().max(max).refine((v) => !/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(v), 'Chứa ký tự không hợp lệ');
const price = z.number().int().min(1000, 'Giá tối thiểu 1.000đ').max(1_000_000_000, 'Giá tối đa 1.000.000.000đ');
const condition = z.enum(['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO']);
const origin = z.enum(['US', 'UK', 'JP', 'JK', 'AE', 'KR']);

const createSchema = z.object({ cardId: uuid.optional(), printing: printing.optional(), condition, origin: origin.optional(), price, note: clean(2000).optional(), mediaIds: z.array(uuid).max(MAX_PHOTOS).optional() }).strict();
const updateSchema = z.object({ printing: printing.nullable(), condition, origin, price, note: clean(2000), mediaIds: z.array(uuid).max(MAX_PHOTOS) }).partial().strict();
const mineQuery = z.object({
  // một hoặc nhiều trạng thái, phân cách bằng dấu phẩy (vd. "active,sold")
  status: z.string().max(40).transform((s) => s.split(',')).pipe(z.array(z.enum(['draft', 'active', 'reserved', 'sold'])).min(1).max(4)).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(200).optional(),
});

const decodeCursor = (raw?: string) => {
  if (!raw) return undefined;
  try {
    const c = z.object({ t: z.string().datetime(), id: uuid }).parse(JSON.parse(Buffer.from(raw, 'base64url').toString()));
    return c;
  } catch {
    throw new AppError(422, 'invalid_cursor', 'Con trỏ phân trang không hợp lệ');
  }
};

@Controller()
@UseGuards(RateLimitGuard, JwtAuthGuard)
export class ListingsController {
  constructor(private readonly listings: ListingsService) {}

  @Post('listings')
  @RateLimit({ name: 'listing_write', limit: 600, windowSec: 3600 })
  create(@Req() req: AuthedRequest, @Body(new ZodPipe(createSchema)) b: z.infer<typeof createSchema>) {
    return this.listings.createDraft(req.user.id, b);
  }

  @Patch('listings/:id')
  @RateLimit({ name: 'listing_write', limit: 600, windowSec: 3600 })
  update(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateSchema)) b: z.infer<typeof updateSchema>) {
    return this.listings.update(req.user.id, id, b);
  }

  @Delete('listings/:id')
  @HttpCode(204)
  remove(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.listings.deleteListing(req.user.id, id);
  }

  /** Đăng bán cần cấp L2 (đã khai Facebook). Cấp được kiểm tra lại ở từng lần gọi, nên gỡ link là mất quyền ngay. */
  @Post('listings/:id/publish')
  @HttpCode(200)
  @RequireTrust(2)
  @RateLimit({ name: 'listing_publish', limit: 600, windowSec: 3600 })
  publish(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.listings.publish(req.user.id, id, 'fixed');
  }

  @Post('listings/:id/unpublish')
  @HttpCode(200)
  unpublish(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.listings.unpublish(req.user.id, id);
  }

  /** Người bán tự cập nhật tin đang bán -> đã bán. */
  @Post('listings/:id/mark-sold')
  @HttpCode(200)
  @RateLimit({ name: 'listing_write', limit: 600, windowSec: 3600 })
  markSold(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.listings.markSoldBySeller(req.user.id, id);
  }

  /** Mở lại tin đã bán thủ công -> đang bán (cần L2 như đăng bán). */
  @Post('listings/:id/reopen')
  @HttpCode(200)
  @RequireTrust(2)
  @RateLimit({ name: 'listing_write', limit: 600, windowSec: 3600 })
  reopen(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.listings.reopen(req.user.id, id);
  }

  @Get('me/listings')
  mine(@Req() req: AuthedRequest, @Query(new ZodPipe(mineQuery)) q: z.infer<typeof mineQuery>) {
    return this.listings.listOwn(req.user.id, { status: q.status, limit: q.limit, cursor: decodeCursor(q.cursor) }).then((r) => ({
      items: r.items,
      nextCursor: r.nextCursor ? Buffer.from(JSON.stringify(r.nextCursor)).toString('base64url') : null,
    }));
  }

  @Get('me/listings/:id')
  mineOne(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.listings.getOwn(req.user.id, id);
  }
}
