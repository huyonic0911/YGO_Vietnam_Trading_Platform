import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { ChatService, MAX_BODY, MAX_MEDIA } from './chat.service';

const uuid = z.string().uuid();
const username = z.string().regex(/^[a-zA-Z0-9_]{3,30}$/);
const openSchema = z.object({ username }).strict();
const sendSchema = z.object({ clientMsgId: uuid, body: z.string().max(MAX_BODY + 200).optional(), mediaIds: z.array(uuid).max(MAX_MEDIA).optional() }).strict();
const historyQuery = z.object({ after: z.coerce.number().int().min(0).optional(), before: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });
const readSchema = z.object({ seq: z.number().int().min(0) }).strict();
const blockSchema = z.object({ username }).strict();
const reportSchema = z.object({ conversationId: uuid, messageId: uuid.optional(), reason: z.string().trim().min(5).max(1000) }).strict();
const presenceQuery = z.object({ ids: z.string().max(40 * 50).transform((s) => s.split(',').filter(Boolean)).pipe(z.array(uuid).max(50)) });

/** Chỉ người đã đăng nhập (L1 trở lên) mới dùng chat: khách (L0) không có token nên bị chặn ở JwtAuthGuard. */
@Controller('chat')
@UseGuards(RateLimitGuard, JwtAuthGuard)
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Post('ws-ticket')
  @HttpCode(200)
  @RateLimit({ name: 'chat_ticket', limit: 30, windowSec: 60 })
  ticket(@Req() req: AuthedRequest) { return this.chat.createWsTicket(req.user.id); }

  @Post('conversations')
  @HttpCode(200)
  @RateLimit({ name: 'chat_open', limit: 60, windowSec: 3600 })
  open(@Req() req: AuthedRequest, @Body(new ZodPipe(openSchema)) b: z.infer<typeof openSchema>) { return this.chat.openConversation(req.user.id, b.username); }

  @Get('conversations')
  list(@Req() req: AuthedRequest) { return this.chat.listConversations(req.user.id, 50); }

  @Get('conversations/:id/messages')
  history(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(historyQuery)) q: z.infer<typeof historyQuery>) { return this.chat.history(req.user.id, id, q); }

  /** Đường gửi dự phòng khi WebSocket không khả dụng; cùng logic và cùng idempotency với kênh WS. */
  @Post('conversations/:id/messages')
  send(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(sendSchema)) b: z.infer<typeof sendSchema>) {
    return this.chat.send(req.user.id, { conversationId: id, ...b });
  }

  @Post('conversations/:id/read')
  @HttpCode(200)
  async read(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(readSchema)) b: z.infer<typeof readSchema>) { return { seq: await this.chat.markRead(req.user.id, id, b.seq) }; }

  @Post('blocks')
  @HttpCode(204)
  block(@Req() req: AuthedRequest, @Body(new ZodPipe(blockSchema)) b: z.infer<typeof blockSchema>) { return this.chat.block(req.user.id, b.username); }

  @Delete('blocks/:username')
  @HttpCode(204)
  unblock(@Req() req: AuthedRequest, @Param('username', new ZodPipe(username)) u: string) { return this.chat.unblock(req.user.id, u); }

  @Get('blocks')
  blocks(@Req() req: AuthedRequest) { return this.chat.listBlocks(req.user.id); }

  @Post('reports')
  @HttpCode(204)
  @RateLimit({ name: 'chat_report', limit: 20, windowSec: 3600 })
  report(@Req() req: AuthedRequest, @Body(new ZodPipe(reportSchema)) b: z.infer<typeof reportSchema>) { return this.chat.report(req.user.id, b); }

  @Get('presence')
  presence(@Query(new ZodPipe(presenceQuery)) q: z.infer<typeof presenceQuery>) { return this.chat.presence(q.ids); }
}
