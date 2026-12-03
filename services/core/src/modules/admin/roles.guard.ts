import { applyDecorators, CanActivate, ExecutionContext, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../common/app-error';
import { AuthedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { User } from '../users/users.service';

type Role = User['role'];
const META = 'allowed_roles';

/**
 * Chỉ cho các vai trò liệt kê. Moderator/admin còn phải qua 2FA ở phiên hiện tại (claim mfa),
 * nên mật khẩu bị lộ một mình không đủ để dùng quyền quản trị.
 */
export const Roles = (...roles: Exclude<Role, 'user'>[]) => applyDecorators(SetMetadata(META, roles), UseGuards(RolesGuard));

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: JwtAuthGuard) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    await this.auth.canActivate(ctx); // 401 nếu chưa đăng nhập
    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(META, [ctx.getHandler(), ctx.getClass()]) ?? [];
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    if (!roles.includes(req.user.role)) throw new AppError(403, 'forbidden', 'Bạn không có quyền thực hiện thao tác này');
    if (!req.mfa) throw new AppError(403, 'mfa_required', 'Cần xác thực hai bước (2FA) để dùng chức năng quản trị');
    return true;
  }
}
