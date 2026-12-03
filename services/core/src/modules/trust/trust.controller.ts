import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { ImpersonationService } from './impersonation.service';
import { LegitLinksService } from './legit-links.service';
import { TrustService } from './trust.service';
import { VerificationService } from './verification.service';

const facebookSchema = z.object({ url: z.string().max(300) });
const proofSchema = z.object({ proofUrl: z.string().max(300) });
const reportSchema = z.object({
  targetUsername: z.string().trim().regex(/^[a-zA-Z0-9_]{3,30}$/),
  description: z.string().trim().min(10, 'Mô tả tối thiểu 10 ký tự').max(1000).refine((v) => !/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(v), 'Chứa ký tự không hợp lệ'),
  evidenceUrl: z.string().max(300).optional(),
});

@Controller('trust')
@UseGuards(RateLimitGuard, JwtAuthGuard)
export class TrustController {
  constructor(
    private readonly trust: TrustService,
    private readonly legit: LegitLinksService,
    private readonly verification: VerificationService,
    private readonly impersonation: ImpersonationService,
  ) {}

  @Get('me')
  me(@Req() req: AuthedRequest) {
    return this.trust.getTrust(req.user.id);
  }

  @Put('facebook')
  @RateLimit({ name: 'trust_facebook', limit: 20, windowSec: 3600 })
  declare(@Req() req: AuthedRequest, @Body(new ZodPipe(facebookSchema)) body: z.infer<typeof facebookSchema>) {
    return this.trust.declareFacebook(req.user.id, body.url);
  }

  @Delete('facebook')
  remove(@Req() req: AuthedRequest) {
    return this.trust.removeFacebook(req.user.id);
  }

  @Get('legit-links')
  legitList(@Req() req: AuthedRequest) {
    return this.legit.list(req.user.id);
  }

  @Post('legit-links')
  @RateLimit({ name: 'trust_legit_add', limit: 30, windowSec: 3600 })
  legitAdd(@Req() req: AuthedRequest, @Body(new ZodPipe(facebookSchema)) body: z.infer<typeof facebookSchema>) {
    return this.legit.add(req.user.id, body.url);
  }

  @Delete('legit-links/:id')
  @HttpCode(204)
  legitRemove(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.legit.remove(req.user.id, id);
  }

  @Get('verification')
  verificationCurrent(@Req() req: AuthedRequest) {
    return this.verification.current(req.user.id);
  }

  @Post('verification')
  @HttpCode(200)
  @RateLimit({ name: 'trust_verify_issue', limit: 10, windowSec: 3600 })
  verificationIssue(@Req() req: AuthedRequest) {
    return this.verification.issue(req.user.id);
  }

  @Post('verification/submit')
  @HttpCode(200)
  @RateLimit({ name: 'trust_verify_submit', limit: 10, windowSec: 3600 })
  verificationSubmit(@Req() req: AuthedRequest, @Body(new ZodPipe(proofSchema)) body: z.infer<typeof proofSchema>) {
    return this.verification.submit(req.user.id, body.proofUrl);
  }

  @Post('impersonation-reports')
  @RateLimit({ name: 'trust_impersonation_report', limit: 5, windowSec: 86400 })
  report(@Req() req: AuthedRequest, @Body(new ZodPipe(reportSchema)) body: z.infer<typeof reportSchema>) {
    return this.impersonation.report(req.user.id, body);
  }
}
