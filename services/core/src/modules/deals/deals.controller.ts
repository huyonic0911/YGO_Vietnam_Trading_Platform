import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { StatsService } from '../stats/stats.service';
import { UsersService } from '../users/users.service';
import { DealsService } from './deals.service';
import { HoldingService } from './holding.service';
import { RatingsService } from './ratings.service';

const clean = (min: number, max: number) => z.string().trim().min(min).max(max).refine((v) => !/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(v), 'Chứa ký tự không hợp lệ');
const reasonSchema = z.object({ reason: clean(10, 500) }).strict();
const textSchema = z.object({ text: clean(5, 1000) }).strict();
const ratingSchema = z.object({ score: z.number().int().min(1).max(5), comment: clean(0, 500).optional() }).strict();
const holdQuery = z.object({ role: z.enum(['buyer', 'seller']).optional(), status: z.enum(['holding', 'negotiating', 'completed', 'expired', 'cancelled']).optional() });

@Controller()
@UseGuards(RateLimitGuard)
export class DealsController {
  constructor(
    private readonly holding: HoldingService, private readonly deals: DealsService, private readonly ratings: RatingsService,
    private readonly stats: StatsService, private readonly users: UsersService,
  ) {}

  /** Mua thường (giá cố định): giữ thẻ rồi đưa vào holding của cặp (người mua, người bán). */
  @Post('listings/:id/buy')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @RateLimit({ name: 'buy', limit: 30, windowSec: 3600 })
  buy(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.holding.buy(req.user.id, id); }

  @Get('holdings')
  @UseGuards(JwtAuthGuard)
  holdings(@Req() req: AuthedRequest, @Query(new ZodPipe(holdQuery)) q: z.infer<typeof holdQuery>) { return this.holding.list(req.user.id, q); }

  @Get('holdings/:id')
  @UseGuards(JwtAuthGuard)
  holdingView(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.holding.view(req.user.id, id); }

  @Post('holdings/:id/negotiate')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  negotiate(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.holding.negotiate(req.user.id, id); }

  @Post('holdings/:id/release')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  release(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.holding.release(req.user.id, id); }

  @Get('deals')
  @UseGuards(JwtAuthGuard)
  list(@Req() req: AuthedRequest) { return this.deals.list(req.user.id); }

  @Get('deals/:id')
  @UseGuards(JwtAuthGuard)
  get(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.deals.get(req.user.id, id); }

  @Post('deals/:id/confirm')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  confirm(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.deals.confirm(req.user.id, id); }

  @Post('deals/:id/report')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @RateLimit({ name: 'deal_report', limit: 20, windowSec: 3600 })
  report(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) b: z.infer<typeof reasonSchema>) { return this.deals.report(req.user.id, id, b.reason); }

  @Post('deals/:id/respond')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  respond(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(textSchema)) b: z.infer<typeof textSchema>) { return this.deals.respond(req.user.id, id, b.text); }

  @Post('deals/:id/cancel')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  cancel(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.deals.cancel(req.user.id, id); }

  @Post('deals/:id/ratings')
  @UseGuards(JwtAuthGuard)
  rate(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ratingSchema)) b: z.infer<typeof ratingSchema>) { return this.ratings.create(req.user.id, id, b); }

  @Get('deals/:id/ratings')
  @UseGuards(JwtAuthGuard)
  ratingList(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.ratings.list(req.user.id, id); }

  /** Chỉ số uy tín công khai theo vai trò (đọc từ user_stats). */
  @Get('users/:username/reputation')
  @RateLimit({ name: 'reputation', limit: 120, windowSec: 60 })
  async reputation(@Param('username', new ZodPipe(z.string().regex(/^[a-zA-Z0-9_]{3,30}$/))) username: string) {
    const u = await this.users.findByUsername(username);
    if (!u || u.status !== 'active') throw new AppError(404, 'not_found', 'Không tìm thấy');
    return this.stats.get(u.id);
  }
}
