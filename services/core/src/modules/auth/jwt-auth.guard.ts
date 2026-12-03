import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { AppError } from '../../common/app-error';
import { User, UsersService } from '../users/users.service';

export type AuthedRequest = Request & { user: User; mfa: boolean };

/** Yêu cầu access token hợp lệ; tải user để chặn ngay tài khoản bị khóa hoặc token đã bị revoke. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService, private readonly users: UsersService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    const unauth = () => new AppError(401, 'unauthorized', 'Cần đăng nhập');
    if (!token) throw unauth();
    let payload: { sub: string; tv: number; typ?: string; mfa?: boolean };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw unauth();
    }
    if (payload.typ !== 'access') throw unauth(); // chặn dùng mfa_challenge token làm access token
    const user = await this.users.findById(payload.sub);
    if (!user || user.status !== 'active' || user.token_version !== payload.tv) throw unauth();
    req.user = user;
    req.mfa = payload.mfa === true;
    return true;
  }
}
