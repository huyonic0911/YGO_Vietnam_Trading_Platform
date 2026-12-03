import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { clientIp } from '../../../common/client-ip';
import { ZodPipe } from '../../../common/zod-pipe';
import { loadEnv } from '../../../config/env';
import { RateLimit, RateLimitGuard } from '../../ratelimit/rate-limit.guard';
import { AuthedRequest, JwtAuthGuard } from '../jwt-auth.guard';
import { OAuthService } from './oauth.service';

const trustCf = loadEnv().TRUST_CF_HEADER;
const meta = (req: Request) => ({ ip: clientIp(req, trustCf), userAgent: req.headers['user-agent'] });
const providerParam = z.enum(['google', 'facebook']);
const ticketSchema = z.object({ ticket: z.string().min(1).max(100) });

@Controller('auth')
@UseGuards(RateLimitGuard)
export class OAuthController {
  constructor(private readonly oauth: OAuthService) {}

  @Post('oauth/:provider/start')
  @HttpCode(200)
  @RateLimit({ name: 'oauth_start', limit: 30, windowSec: 60 })
  start(@Param('provider', new ZodPipe(providerParam)) provider: string) {
    return this.oauth.start(provider, 'login');
  }

  /** Liên kết thêm một tài khoản social vào người dùng ĐANG đăng nhập. */
  @Post('oauth/:provider/link')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @RateLimit({ name: 'oauth_link', limit: 30, windowSec: 60 })
  link(@Req() req: AuthedRequest, @Param('provider', new ZodPipe(providerParam)) provider: string) {
    return this.oauth.start(provider, 'link', req.user.id);
  }

  /** Trình duyệt được nhà cung cấp chuyển về đây; luôn chuyển tiếp về web, không bao giờ lộ token trên URL. */
  @Get('oauth/:provider/callback')
  @RateLimit({ name: 'oauth_callback', limit: 60, windowSec: 60 })
  async callback(
    @Param('provider', new ZodPipe(providerParam)) provider: string,
    @Query() q: Record<string, unknown>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const out = await this.oauth.callback(provider, q.code, q.state, q.error, meta(req));
    const url = new URL('/auth/callback', loadEnv().WEB_BASE_URL); // đích cố định theo cấu hình, không nhận từ request
    for (const [k, v] of Object.entries(out)) url.searchParams.set(k, v);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.redirect(302, url.toString());
  }

  @Post('oauth/exchange')
  @HttpCode(200)
  @RateLimit({ name: 'oauth_exchange', limit: 30, windowSec: 60 })
  exchange(@Body(new ZodPipe(ticketSchema)) body: z.infer<typeof ticketSchema>, @Req() req: Request) {
    return this.oauth.exchange(body.ticket, meta(req));
  }

  @Get('identities')
  @UseGuards(JwtAuthGuard)
  identities(@Req() req: AuthedRequest) {
    return this.oauth.listIdentities(req.user.id);
  }

  @Delete('identities/:provider')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  unlink(@Req() req: AuthedRequest, @Param('provider', new ZodPipe(providerParam)) provider: string) {
    return this.oauth.unlink(req.user.id, provider);
  }
}
