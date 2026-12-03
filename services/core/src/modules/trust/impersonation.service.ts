import { Inject, Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { StrikesService } from '../strikes/strikes.service';
import { UsersService } from '../users/users.service';
import { FacebookUrlError, normalizeFacebookLink } from './facebook-url';

/** Khiếu nại mạo danh: người dùng tố một tài khoản dùng link Facebook của mình; moderator xử lý. */
@Injectable()
export class ImpersonationService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly strikes: StrikesService,
  ) {}

  async report(reporterId: string, input: { targetUsername: string; description: string; evidenceUrl?: string }) {
    const target = await this.users.findByUsername(input.targetUsername);
    if (!target || target.status !== 'active') throw new AppError(404, 'user_not_found', 'Không tìm thấy người dùng');
    if (target.id === reporterId) throw new AppError(422, 'cannot_report_self', 'Không thể tự báo cáo chính mình');
    let evidence: string | null = null;
    if (input.evidenceUrl) {
      try {
        evidence = normalizeFacebookLink(input.evidenceUrl).url;
      } catch (e) {
        if (e instanceof FacebookUrlError) throw new AppError(422, 'invalid_evidence_url', 'Link bằng chứng phải là link facebook.com tới nội dung cụ thể');
        throw e;
      }
    }
    const tp = await this.db.selectFrom('trust_profiles').select('facebook_key').where('user_id', '=', target.id).executeTakeFirst();
    try {
      const row = await this.db
        .insertInto('impersonation_reports')
        .values({
          reporter_id: reporterId,
          target_user_id: target.id,
          target_facebook_key: tp?.facebook_key ?? null,
          description: input.description,
          evidence_url: evidence,
        })
        .returning(['id', 'status', 'created_at'])
        .executeTakeFirstOrThrow();
      return row;
    } catch (e: any) {
      if (e?.code === '23505') throw new AppError(409, 'report_exists', 'Bạn đã có một báo cáo đang chờ xử lý về tài khoản này');
      throw e;
    }
  }

  queue(status: 'open' | 'upheld' | 'rejected', limit: number, username?: string) {
    let q = this.db
      .selectFrom('impersonation_reports as r')
      .innerJoin('users as rep', 'rep.id', 'r.reporter_id')
      .innerJoin('users as tgt', 'tgt.id', 'r.target_user_id')
      .leftJoin('trust_profiles as t', 't.user_id', 'r.target_user_id')
      .select([
        'r.id', 'r.status', 'r.description', 'r.evidence_url', 'r.created_at', 'r.resolution_note',
        'rep.username as reporter', 'tgt.username as target', 't.facebook_url as target_facebook_url',
      ])
      .where('r.status', '=', status)
      .orderBy('r.created_at')
      .limit(limit);
    // Lọc theo người báo hoặc người bị tố để moderator tìm nhanh khi hàng đợi dài.
    if (username) q = q.where((eb) => eb.or([eb('rep.username', '=', username.toLowerCase()), eb('tgt.username', '=', username.toLowerCase())]));
    return q.execute();
  }

  /**
   * uphold: gỡ link của tài khoản bị tố (về L1) nếu vẫn là link bị tố, thêm strike, tùy chọn đưa link vào blocklist.
   * reject: chỉ đóng báo cáo. Mọi thao tác nằm trong một transaction cùng audit log.
   */
  async resolve(
    actor: { id: string; ip: string },
    id: string,
    input: { decision: 'uphold' | 'reject'; note: string; blocklist?: boolean },
  ) {
    return this.db.transaction().execute(async (trx) => {
      const rep = await trx.selectFrom('impersonation_reports').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!rep) throw new AppError(404, 'not_found', 'Không tìm thấy báo cáo');
      if (rep.status !== 'open') throw new AppError(409, 'already_resolved', 'Báo cáo đã được xử lý');

      let detached = false;
      let blocked = false;
      if (input.decision === 'uphold') {
        const tp = await trx.selectFrom('trust_profiles').select(['facebook_key']).where('user_id', '=', rep.target_user_id).forUpdate().executeTakeFirst();
        if (tp?.facebook_key && tp.facebook_key === rep.target_facebook_key) {
          await trx
            .updateTable('trust_profiles')
            .set({ facebook_key: null, facebook_url: null, facebook_declared_at: null, owner_verified_at: null, owner_verified_key: null, updated_at: new Date() })
            .where('user_id', '=', rep.target_user_id)
            .execute();
          detached = true;
          if (input.blocklist) {
            await trx
              .insertInto('facebook_blocklist')
              .values({ facebook_key: tp.facebook_key, reason: `mạo danh (báo cáo ${id})`, created_by: actor.id })
              .onConflict((oc) => oc.column('facebook_key').doNothing())
              .execute();
            blocked = true;
          }
        }
        await this.strikes.add({ userId: rep.target_user_id, reason: input.note, sourceType: 'impersonation_report', sourceId: id, createdBy: actor.id }, trx);
      }
      await trx
        .updateTable('impersonation_reports')
        .set({ status: input.decision === 'uphold' ? 'upheld' : 'rejected', handled_by: actor.id, handled_at: new Date(), resolution_note: input.note })
        .where('id', '=', id)
        .execute();
      await this.audit.record(
        { actorId: actor.id, action: `impersonation.${input.decision === 'uphold' ? 'upheld' : 'rejected'}`, targetType: 'user', targetId: rep.target_user_id, ip: actor.ip,
          metadata: { reportId: id, reporterId: rep.reporter_id, note: input.note, detached, blocked } },
        trx,
      );
      return { id, status: input.decision === 'uphold' ? 'upheld' : 'rejected', detached, blocked };
    });
  }
}
