import { applyDecorators, CanActivate, ExecutionContext, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../common/app-error';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TrustLevel, TrustService } from './trust.service';

const META = 'min_trust_level';

/**
 * Yêu cầu cấp tối thiểu: 1 = phải đăng nhập (401 nếu không), 2 = đã khai Facebook (403 nếu chưa).
 * Dùng làm hàng rào cho chat/bid (L1+) và đăng bán (L2) ở các bước sau.
 */
export const RequireTrust = (level: Exclude<TrustLevel, 0>) =>
  applyDecorators(SetMetadata(META, level), UseGuards(TrustGuard));

@Injectable()
export class TrustGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: JwtAuthGuard,
    private readonly trust: TrustService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const min = this.reflector.getAllAndOverride<TrustLevel | undefined>(META, [ctx.getHandler(), ctx.getClass()]) ?? 1;
    await this.auth.canActivate(ctx); // 401 nếu chưa đăng nhập hoặc token không hợp lệ
    if (min >= 2) {
      const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
      const level = await this.trust.levelOf(user.id);
      if (level < min) throw new AppError(403, 'trust_level_required', `Cần khai link Facebook (cấp L${min}) để thực hiện thao tác này`);
    }
    return true;
  }
}
