import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { clientIp } from '../../common/client-ip';
import { ZodPipe } from '../../common/zod-pipe';
import { loadEnv } from '../../config/env';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { RequireTrust } from '../trust/trust.guard';
import { AuctionsService, LIMITS } from './auctions.service';

const trustCf = loadEnv().TRUST_CF_HEADER;
const ip = (req: Request) => clientIp(req, trustCf);
const uuid = z.string().uuid();
const money = (min: number, max: number) => z.number().int().min(min).max(max);
const clean = (max: number) => z.string().trim().min(1).max(max).refine((v) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v), 'Chứa ký tự không hợp lệ');

const createSchema = z.object({
  title: clean(100),
  startsAt: z.string().datetime().transform((s) => new Date(s)).optional(),
  endsAt: z.string().datetime().transform((s) => new Date(s)),
  softClose: z.object({ windowSec: z.number().int().min(0).max(600), extSec: z.number().int().min(0).max(600), maxExt: z.number().int().min(0).max(10) }).strict().optional(),
  onlyL2: z.boolean().optional(),
  shippingFee: money(0, 100_000_000).optional(),
  lots: z.array(z.object({ listingId: uuid, startPrice: money(LIMITS.minPrice, LIMITS.maxPrice), step: money(LIMITS.minStep, LIMITS.maxStep) }).strict()).min(1).max(LIMITS.maxLots),
  payment: z.object({ bank: clean(60), holder: clean(100), account: z.string().trim().regex(/^[0-9A-Za-z ]{4,30}$/, 'Số tài khoản không hợp lệ') }).strict().optional(),
}).strict();
const bidSchema = z.object({ amount: z.number().int().min(LIMITS.minPrice).max(LIMITS.maxPrice), clientBidId: uuid.optional() }).strict();
const commentSchema = z.object({ text: z.string().max(400) }).strict();
const limitQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });

@Controller()
@UseGuards(RateLimitGuard)
export class AuctionsController {
  constructor(private readonly auctions: AuctionsService) {}

  /** Đấu giá cần cấp L2 (đã khai Facebook), giống đăng bán. */
  @Post('auctions')
  @RequireTrust(2)
  @RateLimit({ name: 'auction_create', limit: 20, windowSec: 3600 })
  create(@Req() req: AuthedRequest, @Body(new ZodPipe(createSchema)) b: z.infer<typeof createSchema>) {
    return this.auctions.create(req.user.id, b);
  }

  @Post('auctions/:id/cancel')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  cancel(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.auctions.cancel(req.user.id, id); }

  @Get('auctions')
  @RateLimit({ name: 'auction_read', limit: 240, windowSec: 60 })
  browse() { return this.auctions.listPublic(); }

  @Get('me/auctions')
  @UseGuards(JwtAuthGuard)
  mine(@Req() req: AuthedRequest) { return this.auctions.listMine(req.user.id); }

  @Get('auctions/:id')
  @RateLimit({ name: 'auction_read', limit: 240, windowSec: 60 })
  get(@Param('id', ParseUUIDPipe) id: string) { return this.auctions.view(id); }

  @Get('auctions/:id/state')
  @RateLimit({ name: 'auction_read', limit: 240, windowSec: 60 })
  state(@Param('id', ParseUUIDPipe) id: string) { return this.auctions.state(id); }

  @Get('auctions/lots/:lotId/bids')
  @RateLimit({ name: 'auction_read', limit: 240, windowSec: 60 })
  bids(@Param('lotId', ParseUUIDPipe) lotId: string, @Query(new ZodPipe(limitQuery)) q: z.infer<typeof limitQuery>) { return this.auctions.bids(lotId, q.limit); }

  /** Chỉ người đã đăng nhập (L1+) mới đặt giá; "chỉ L2" do phiên quy định. */
  @Post('auctions/lots/:lotId/bids')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  bid(@Req() req: AuthedRequest, @Param('lotId', ParseUUIDPipe) lotId: string, @Body(new ZodPipe(bidSchema)) b: z.infer<typeof bidSchema>) {
    return this.auctions.placeBid(req.user.id, ip(req), lotId, b.amount, b.clientBidId);
  }

  /** Comment có thể kèm giá ("lên 250k"): parser quyết định đặt ngay, chờ xác nhận hay chỉ đăng comment. */
  @Post('auctions/lots/:lotId/comments')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  comment(@Req() req: AuthedRequest, @Param('lotId', ParseUUIDPipe) lotId: string, @Body(new ZodPipe(commentSchema)) b: z.infer<typeof commentSchema>) {
    return this.auctions.comment(req.user.id, ip(req), lotId, b.text);
  }

  @Post('auctions/confirmations/:id/confirm')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  confirm(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.auctions.confirmBid(req.user.id, ip(req), id); }

  @Get('auctions/lots/:lotId/comments')
  @RateLimit({ name: 'auction_read', limit: 240, windowSec: 60 })
  comments(@Param('lotId', ParseUUIDPipe) lotId: string, @Query(new ZodPipe(limitQuery)) q: z.infer<typeof limitQuery>) { return this.auctions.comments(lotId, q.limit); }

  @Get('auctions/:id/payment')
  @UseGuards(JwtAuthGuard)
  payment(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.auctions.paymentInfo(req.user.id, id, ip(req)); }
}
