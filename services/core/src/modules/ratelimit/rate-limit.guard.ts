import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '../../common/app-error';
import { clientIp } from '../../common/client-ip';
import { loadEnv } from '../../config/env';
import { RateLimitService } from './rate-limit.service';

const META = 'rate_limit';
export interface RateLimitOpts { name: string; limit: number; windowSec: number }

/** Giới hạn theo IP client cho một endpoint. */
export const RateLimit = (opts: RateLimitOpts) => SetMetadata(META, opts);

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly trustCf = loadEnv().TRUST_CF_HEADER;
  constructor(private readonly reflector: Reflector, private readonly limiter: RateLimitService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const opts = this.reflector.get<RateLimitOpts | undefined>(META, ctx.getHandler());
    if (!opts) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const r = await this.limiter.hit(`${opts.name}:${clientIp(req, this.trustCf)}`, opts.limit, opts.windowSec);
    if (!r.allowed) throw new AppError(429, 'rate_limited', 'Quá nhiều yêu cầu, thử lại sau', r.retryAfterSec);
    return true;
  }
}
