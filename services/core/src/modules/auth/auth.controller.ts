import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { clientIp } from '../../common/client-ip';
import { loadEnv } from '../../config/env';
import { ZodPipe } from '../../common/zod-pipe';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { AuthService } from './auth.service';
import { MfaService } from './mfa.service';
import { AuthedRequest, JwtAuthGuard } from './jwt-auth.guard';

const registerSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,30}$/, 'Chỉ gồm a-z, 0-9, _ (3-30 ký tự)'),
  password: z.string().min(8, 'Tối thiểu 8 ký tự').max(128),
  displayName: z.string().trim().min(1).max(60).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  turnstileToken: z.string().max(2048).optional(),
});
const loginSchema = z.object({ username: z.string().min(1).max(100).refine((v) => !v.includes('\u0000'), 'invalid'), password: z.string().min(1).max(128), turnstileToken: z.string().max(2048).optional() });
const mfaVerifySchema = z.object({ mfaToken: z.string().min(1).max(2000), code: z.string().max(10) });
const mfaEnableSchema = z.object({ code: z.string().max(10) });
const refreshSchema = z.object({ refreshToken: z.string().min(1).max(200) });

const trustCf = loadEnv().TRUST_CF_HEADER;
const meta = (req: Request) => ({ ip: clientIp(req, trustCf), userAgent: req.headers['user-agent'] });

@Controller('auth')
@UseGuards(RateLimitGuard)
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly mfa: MfaService) {}

  @Post('register')
  @RateLimit({ name: 'auth_register', limit: 10, windowSec: 3600 })
  register(@Body(new ZodPipe(registerSchema)) body: z.infer<typeof registerSchema>, @Req() req: Request) {
    return this.auth.register(body, meta(req));
  }

  @Post('login')
  @RateLimit({ name: 'auth_login', limit: 30, windowSec: 60 })
  @HttpCode(200)
  login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @Req() req: Request) {
    return this.auth.login(body, meta(req));
  }

  @Post('mfa/verify')
  @HttpCode(200)
  @RateLimit({ name: 'auth_mfa_verify', limit: 30, windowSec: 60 })
  mfaVerify(@Body(new ZodPipe(mfaVerifySchema)) body: z.infer<typeof mfaVerifySchema>, @Req() req: Request) {
    return this.auth.verifyMfa(body.mfaToken, body.code, meta(req));
  }

  @Post('mfa/setup')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  mfaSetup(@Req() req: AuthedRequest) {
    return this.mfa.setup(req.user.id, req.user.username);
  }

  @Post('mfa/enable')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  mfaEnable(@Req() req: AuthedRequest, @Body(new ZodPipe(mfaEnableSchema)) body: z.infer<typeof mfaEnableSchema>) {
    return this.auth.enableMfa(req.user, body.code, meta(req));
  }

  @Post('refresh')
  @RateLimit({ name: 'auth_refresh', limit: 60, windowSec: 60 })
  @HttpCode(200)
  refresh(@Body(new ZodPipe(refreshSchema)) body: z.infer<typeof refreshSchema>, @Req() req: Request) {
    return this.auth.refresh(body.refreshToken, meta(req));
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Body(new ZodPipe(refreshSchema)) body: z.infer<typeof refreshSchema>) {
    await this.auth.logout(body.refreshToken);
  }

  @Post('logout-all')
  @HttpCode(204)
  @UseGuards(JwtAuthGuard)
  async logoutAll(@Req() req: AuthedRequest) {
    await this.auth.logoutAll(req.user.id);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() req: AuthedRequest) {
    const u = req.user;
    return { id: u.id, username: u.username, displayName: u.display_name, role: u.role, email: u.email, mfa: req.mfa };
  }
}
