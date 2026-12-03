import { Body, Controller, Get, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../common/zod-pipe';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RateLimit, RateLimitGuard } from '../ratelimit/rate-limit.guard';
import { CARRIERS, ProfilesService } from './profiles.service';

// Văn bản người dùng nhập: bỏ ký tự điều khiển (giữ xuống dòng ở trường nhiều dòng). Việc escape HTML là của frontend.
const CTRL_SINGLE = /[\u0000-\u001f\u007f\u2028\u2029]/;
const CTRL_MULTI = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;
const line = (max: number) => z.string().trim().min(1).max(max).refine((v) => !CTRL_SINGLE.test(v), 'Chứa ký tự không hợp lệ');
const text = (max: number) => z.string().trim().max(max).refine((v) => !CTRL_MULTI.test(v), 'Chứa ký tự không hợp lệ');

const patchSchema = z
  .object({
    displayName: line(60),
    bio: text(500),
    shipOnly: z.boolean(),
    avatarMediaId: z.string().uuid().nullable(),
    coverMediaId: z.string().uuid().nullable(),
    carriers: z.array(z.enum(CARRIERS)).max(11),
    locations: z.array(z.object({ province: line(60), ward: line(80), street: line(200), isDefault: z.boolean().optional() }).strict()).max(10),
  })
  .partial()
  .strict(); // từ chối trường lạ (chống mass-assignment: role, status, userId...)

const usernameParam = z.string().regex(/^[a-z0-9_]{3,30}$/i);

@Controller()
@UseGuards(RateLimitGuard)
export class ProfilesController {
  constructor(private readonly profiles: ProfilesService) {}

  @Get('profile/me')
  @UseGuards(JwtAuthGuard)
  me(@Req() req: AuthedRequest) {
    return this.profiles.getOwn(req.user.id);
  }

  @Patch('profile/me')
  @UseGuards(JwtAuthGuard)
  @RateLimit({ name: 'profile_update', limit: 60, windowSec: 3600 })
  update(@Req() req: AuthedRequest, @Body(new ZodPipe(patchSchema)) body: z.infer<typeof patchSchema>) {
    return this.profiles.update(req.user.id, body);
  }

  @Get('users/:username')
  @RateLimit({ name: 'public_profile', limit: 120, windowSec: 60 })
  publicProfile(@Param('username', new ZodPipe(usernameParam)) username: string) {
    return this.profiles.getPublicByUsername(username);
  }
}
