import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { AppError } from '../../common/app-error';
import { clientIp } from '../../common/client-ip';
import { ZodPipe } from '../../common/zod-pipe';
import { loadEnv } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import { AuthedRequest } from '../auth/jwt-auth.guard';
import { ImpersonationService } from '../trust/impersonation.service';
import { VerificationService } from '../trust/verification.service';
import { AuctionsService } from '../auctions/auctions.service';
import { DealsService } from '../deals/deals.service';
import { ReportsService } from '../reports/reports.service';
import { AdminService } from './admin.service';
import { Roles } from './roles.guard';

const trustCf = loadEnv().TRUST_CF_HEADER;
const actor = (req: AuthedRequest) => ({ id: req.user.id, role: req.user.role, ip: clientIp(req as Request, trustCf) });

const reason = z.string().trim().min(3, 'Cần nêu lý do').max(500);
const statusSchema = z.object({ status: z.enum(['active', 'locked', 'banned']), reason });
const roleSchema = z.object({ role: z.enum(['user', 'moderator', 'admin']) });
const reasonOnly = z.object({ reason });
const blockSchema = z.object({ url: z.string().max(300), reason });
const urlOnly = z.object({ url: z.string().max(300) });
const listSchema = z.object({ q: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(100).default(25) });
const queueSchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), username: z.string().regex(/^[a-zA-Z0-9_]{3,30}$/).optional() });
const verifyQueue = queueSchema.extend({ status: z.enum(['pending', 'approved', 'rejected']).default('pending') });
const reportQueue = queueSchema.extend({ status: z.enum(['open', 'upheld', 'rejected']).default('open') });
const verifyDecision = z.object({ decision: z.enum(['approve', 'reject']), note: reason });
const reportDecision = z.object({ decision: z.enum(['uphold', 'reject']), note: reason, blocklist: z.boolean().optional() });
const dealQueue = queueSchema.extend({ status: z.enum(['disputed', 'bom_reported', 'open', 'bom_confirmed']).default('disputed') });
const dealResolve = z.object({ outcome: z.enum(['reporter_right', 'reporter_wrong', 'no_fault', 'completed']), note: reason });
const reportQueueSchema = queueSchema.extend({ status: z.enum(['open', 'actioned', 'dismissed']).default('open') });
const reportResolve = z.object({ action: z.enum(['dismiss', 'warn', 'strike', 'void_bid']), note: reason, bidId: z.string().regex(/^\d{1,18}$/).optional() });
const auditSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().positive().optional(),
  actorId: z.string().uuid().optional(),
  action: z.string().max(80).optional(),
});

@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly audit: AuditService,
    private readonly verification: VerificationService,
    private readonly impersonation: ImpersonationService,
    private readonly auctions: AuctionsService,
    private readonly deals: DealsService,
    private readonly reports: ReportsService,
  ) {}

  @Get('users')
  @Roles('moderator', 'admin')
  users(@Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>) {
    return this.admin.listUsers(q.q, q.limit);
  }

  @Post('users/:id/status')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  status(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(statusSchema)) b: z.infer<typeof statusSchema>) {
    return this.admin.setStatus(actor(req), id, b.status, b.reason);
  }

  @Post('users/:id/role')
  @HttpCode(200)
  @Roles('admin')
  role(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(roleSchema)) b: z.infer<typeof roleSchema>) {
    return this.admin.setRole(actor(req), id, b.role);
  }

  @Post('users/:id/mfa-reset')
  @HttpCode(200)
  @Roles('admin')
  mfaReset(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonOnly)) b: z.infer<typeof reasonOnly>) {
    return this.admin.resetMfa(actor(req), id, b.reason);
  }

  @Post('facebook-blocklist')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  block(@Req() req: AuthedRequest, @Body(new ZodPipe(blockSchema)) b: z.infer<typeof blockSchema>) {
    return this.admin.blockFacebook(actor(req), b.url, b.reason);
  }

  @Post('facebook-blocklist/remove')
  @HttpCode(204)
  @Roles('moderator', 'admin')
  async unblock(@Req() req: AuthedRequest, @Body(new ZodPipe(urlOnly)) b: z.infer<typeof urlOnly>) {
    await this.admin.unblockFacebook(actor(req), b.url);
  }

  @Get('verifications')
  @Roles('moderator', 'admin')
  verifications(@Query(new ZodPipe(verifyQueue)) q: z.infer<typeof verifyQueue>) {
    return this.verification.queue(q.status, q.limit, q.username);
  }

  @Post('verifications/:id/decide')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  decideVerification(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(verifyDecision)) b: z.infer<typeof verifyDecision>) {
    return this.verification.decide(actor(req), id, b.decision, b.note);
  }

  @Get('impersonation-reports')
  @Roles('moderator', 'admin')
  impersonationReports(@Query(new ZodPipe(reportQueue)) q: z.infer<typeof reportQueue>) {
    return this.impersonation.queue(q.status, q.limit, q.username);
  }

  @Post('impersonation-reports/:id/resolve')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  resolveReport(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reportDecision)) b: z.infer<typeof reportDecision>) {
    return this.impersonation.resolve(actor(req), id, b);
  }

  /** Hủy hiệu lực một bid (bắt buộc lý do, có audit) và tính lại người dẫn đầu của lot. */
  @Post('bids/:id/void')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  voidBid(@Req() req: AuthedRequest, @Param('id') id: string, @Body(new ZodPipe(reasonOnly)) b: z.infer<typeof reasonOnly>) {
    if (!/^\d{1,18}$/.test(id)) throw new AppError(400, 'bad_request', 'Mã bid không hợp lệ');
    const a = actor(req);
    return this.auctions.voidBid(a.id, id, b.reason, a.ip);
  }

  @Get('auctions/:id/flagged-bids')
  @Roles('moderator', 'admin')
  flagged(@Param('id', ParseUUIDPipe) id: string) { return this.auctions.flaggedBids(id); }

  @Get('deals')
  @Roles('moderator', 'admin')
  dealQueueList(@Query(new ZodPipe(dealQueue)) q: z.infer<typeof dealQueue>) { return this.deals.queue(q.status, q.limit); }

  @Get('deals-flagged')
  @Roles('moderator', 'admin')
  dealsFlagged() { return this.deals.flagged(); }

  @Post('deals/:id/resolve')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  dealResolve(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(dealResolve)) b: z.infer<typeof dealResolve>) { const a = actor(req); return this.deals.resolve(a.id, id, b.outcome, b.note, a.ip); }

  @Post('deals/:id/void')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  dealVoid(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonOnly)) b: z.infer<typeof reasonOnly>) { const a = actor(req); return this.deals.voidDeal(a.id, id, b.reason, a.ip); }

  @Get('reports')
  @Roles('moderator', 'admin')
  reportQueueList(@Query(new ZodPipe(reportQueueSchema)) q: z.infer<typeof reportQueueSchema>) { return this.reports.queue(q.status, q.limit); }

  @Post('reports/:id/resolve')
  @HttpCode(200)
  @Roles('moderator', 'admin')
  reportResolveAction(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reportResolve)) b: z.infer<typeof reportResolve>) { const a = actor(req); return this.reports.resolve(a.id, id, b, a.ip); }

  @Get('audit')
  @Roles('admin')
  auditLog(@Query(new ZodPipe(auditSchema)) q: z.infer<typeof auditSchema>) {
    return this.audit.list(q);
  }
}
