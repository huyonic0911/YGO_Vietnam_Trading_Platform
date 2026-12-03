import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { ReportsService } from './reports.service';

const schema = z.object({
  targetType: z.enum(['user', 'listing', 'auction', 'deal', 'message']),
  targetId: z.string().trim().min(1).max(64),
  reason: z.string().trim().min(10, 'Tối thiểu 10 ký tự').max(1000).refine((v) => !/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(v), 'Chứa ký tự không hợp lệ'),
}).strict();

@Controller('reports')
@UseGuards(RateLimitGuard, JwtAuthGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post()
  @HttpCode(201)
  @RateLimit({ name: 'report_create', limit: 20, windowSec: 86400 })
  create(@Req() req: AuthedRequest, @Body(new ZodPipe(schema)) b: z.infer<typeof schema>) { return this.reports.create(req.user.id, b.targetType, b.targetId, b.reason); }
}
