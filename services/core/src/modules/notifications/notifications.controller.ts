import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../common/app-error';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { NotificationsService } from './notifications.service';

const listQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), cursor: z.string().max(200).optional(), unread: z.enum(['true', 'false']).optional() });
const readSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(100).optional() }).strict();

@Controller('notifications')
@UseGuards(RateLimitGuard, JwtAuthGuard)
export class NotificationsController {
  constructor(private readonly n: NotificationsService) {}

  @Get()
  @RateLimit({ name: 'notif_read', limit: 120, windowSec: 60 })
  async list(@Req() req: AuthedRequest, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    let before: { t: string; id: string } | undefined;
    if (q.cursor) {
      try { before = z.object({ t: z.string().datetime(), id: z.string().uuid() }).parse(JSON.parse(Buffer.from(q.cursor, 'base64url').toString())); }
      catch { throw new AppError(422, 'invalid_cursor', 'Con trỏ phân trang không hợp lệ'); }
    }
    const r = await this.n.list(req.user.id, { limit: q.limit, before, unreadOnly: q.unread === 'true' });
    return { items: r.items, nextCursor: r.nextCursor ? Buffer.from(JSON.stringify(r.nextCursor)).toString('base64url') : null };
  }

  @Get('unread-count')
  @RateLimit({ name: 'notif_read', limit: 120, windowSec: 60 })
  async unread(@Req() req: AuthedRequest) { return { count: await this.n.unreadCount(req.user.id) }; }

  @Post('read')
  @HttpCode(200)
  async read(@Req() req: AuthedRequest, @Body(new ZodPipe(readSchema)) b: z.infer<typeof readSchema>) { return { updated: await this.n.markRead(req.user.id, b.ids) }; }
}
