import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { ALLOWED_TYPES, MAX_UPLOAD_BYTES, MediaService, PURPOSES } from './media.service';

const createSchema = z.object({
  purpose: z.enum(PURPOSES),
  contentType: z.enum(ALLOWED_TYPES), // không nhận SVG, GIF, PDF, HTML...
  size: z.number().int().min(1).max(MAX_UPLOAD_BYTES),
}).strict();

@Controller('media')
@UseGuards(RateLimitGuard, JwtAuthGuard)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post()
  @RateLimit({ name: 'media_create', limit: 300, windowSec: 3600 })
  create(@Req() req: AuthedRequest, @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>) {
    return this.media.createUpload(req.user.id, body);
  }

  @Post(':id/complete')
  @HttpCode(202)
  @RateLimit({ name: 'media_complete', limit: 600, windowSec: 3600 })
  complete(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.media.complete(req.user.id, id);
  }

  @Get(':id')
  get(@Req() req: AuthedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.media.get(req.user.id, id);
  }
}
