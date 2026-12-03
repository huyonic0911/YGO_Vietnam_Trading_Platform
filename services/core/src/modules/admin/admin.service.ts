import { Inject, Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { MfaService } from '../auth/mfa.service';
import { TrustService } from '../trust/trust.service';
import { User, UsersService } from '../users/users.service';

export interface Actor { id: string; role: User['role']; ip: string }

/** Thao tác quản trị. Mỗi thao tác ghi audit log CÙNG transaction với thay đổi. */
@Injectable()
export class AdminService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly trust: TrustService,
  ) {}

  listUsers(q: string | undefined, limit: number) {
    return this.users.search({ q, limit });
  }

  async setStatus(actor: Actor, targetId: string, status: User['status'], reason: string) {
    const target = await this.mustFind(targetId);
    if (target.id === actor.id) throw new AppError(403, 'cannot_target_self', 'Không thể tự thay đổi trạng thái của chính mình');
    // Moderator chỉ xử lý người dùng thường; việc với moderator/admin thuộc về admin.
    if (actor.role === 'moderator' && target.role !== 'user') {
      throw new AppError(403, 'forbidden', 'Moderator không được thao tác với moderator/admin');
    }
    await this.db.transaction().execute(async (trx) => {
      await this.users.setStatus(target.id, status, trx);
      await this.audit.record(
        { actorId: actor.id, action: 'user.status_changed', targetType: 'user', targetId: target.id, ip: actor.ip,
          metadata: { from: target.status, to: status, reason } },
        trx,
      );
    });
    if (status !== 'active') await this.auth.logoutAll(target.id); // thu hồi mọi phiên
    return { id: target.id, status };
  }

  async setRole(actor: Actor, targetId: string, role: User['role']) {
    const target = await this.mustFind(targetId);
    if (target.id === actor.id) throw new AppError(403, 'cannot_target_self', 'Không thể tự đổi vai trò của chính mình');
    await this.db.transaction().execute(async (trx) => {
      await this.users.setRole(target.id, role, trx);
      await this.audit.record(
        { actorId: actor.id, action: 'user.role_changed', targetType: 'user', targetId: target.id, ip: actor.ip,
          metadata: { from: target.role, to: role } },
        trx,
      );
    });
    await this.auth.logoutAll(target.id); // quyền đổi thì phiên cũ không còn hiệu lực
    return { id: target.id, role };
  }

  async resetMfa(actor: Actor, targetId: string, reason: string) {
    const target = await this.mustFind(targetId);
    await this.mfa.reset(target.id);
    await this.audit.record({
      actorId: actor.id, action: 'user.mfa_reset', targetType: 'user', targetId: target.id, ip: actor.ip, metadata: { reason },
    });
    await this.auth.logoutAll(target.id);
    return { id: target.id };
  }

  async blockFacebook(actor: Actor, url: string, reason: string) {
    const r = await this.trust.blockFacebook(url, reason, actor.id);
    await this.audit.record({
      actorId: actor.id, action: 'facebook.blocked', targetType: 'facebook_url', targetId: url.slice(0, 300), ip: actor.ip,
      metadata: { reason, detachedUserId: r.detachedUserId },
    });
    return r;
  }

  async unblockFacebook(actor: Actor, url: string) {
    await this.trust.unblockFacebook(url);
    await this.audit.record({
      actorId: actor.id, action: 'facebook.unblocked', targetType: 'facebook_url', targetId: url.slice(0, 300), ip: actor.ip,
    });
  }

  private async mustFind(id: string): Promise<User> {
    const u = await this.users.findById(id);
    if (!u) throw new AppError(404, 'user_not_found', 'Không tìm thấy người dùng');
    return u;
  }
}
