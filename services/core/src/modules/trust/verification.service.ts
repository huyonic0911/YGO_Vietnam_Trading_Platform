import { Inject, Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { FacebookUrlError, normalizeFacebookLink } from './facebook-url';

const CODE_TTL_MS = 48 * 3600 * 1000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // bỏ ký tự dễ nhầm: 0/O, 1/I/L
export const newCode = () => `YGO-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

/**
 * Xác minh chủ sở hữu Facebook (tùy chọn): người dùng đăng mã lên Facebook, nộp link bằng chứng, moderator đối chiếu
 * thủ công. Server không bao giờ truy cập Facebook. Huy hiệu gắn với link lúc duyệt: đổi link thì huy hiệu mất.
 */
@Injectable()
export class VerificationService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly audit: AuditService) {}

  async current(userId: string) {
    const r = await this.db
      .selectFrom('verification_requests')
      .select(['id', 'code', 'code_expires_at', 'status', 'proof_url', 'review_note', 'created_at'])
      .where('user_id', '=', userId)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!r) return null;
    const expired = r.status === 'issued' && r.code_expires_at <= new Date();
    return { ...r, status: expired ? ('expired' as const) : r.status };
  }

  async issue(userId: string) {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'verify:' + userId}))`.execute(trx);
      const tp = await trx.selectFrom('trust_profiles').select(['facebook_key', 'owner_verified_key']).where('user_id', '=', userId).executeTakeFirst();
      if (!tp?.facebook_key) throw new AppError(403, 'facebook_required', 'Cần khai link Facebook trước khi xác minh');
      if (tp.owner_verified_key === tp.facebook_key) throw new AppError(409, 'already_verified', 'Đã xác minh chủ sở hữu');

      const active = await trx.selectFrom('verification_requests').selectAll().where('user_id', '=', userId).where('status', 'in', ['issued', 'pending']).executeTakeFirst();
      if (active?.status === 'pending') throw new AppError(409, 'verification_pending', 'Yêu cầu đang chờ moderator duyệt');
      if (active) {
        if (active.code_expires_at > new Date()) return { code: active.code, expiresAt: active.code_expires_at };
        await trx.updateTable('verification_requests').set({ status: 'expired' }).where('id', '=', active.id).execute();
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newCode();
        const exists = await trx.selectFrom('verification_requests').select('id').where('code', '=', code).executeTakeFirst();
        if (exists) continue;
        const expiresAt = new Date(Date.now() + CODE_TTL_MS);
        await trx.insertInto('verification_requests').values({ user_id: userId, code, code_expires_at: expiresAt }).execute();
        return { code, expiresAt };
      }
      throw new Error('không tạo được mã duy nhất');
    });
  }

  async submit(userId: string, rawProof: unknown) {
    let proof;
    try {
      proof = normalizeFacebookLink(rawProof);
    } catch (e) {
      if (e instanceof FacebookUrlError) throw new AppError(422, 'invalid_proof_url', 'Cần link facebook.com tới bài viết/bình luận có chứa mã');
      throw e;
    }
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'verify:' + userId}))`.execute(trx);
      const req = await trx.selectFrom('verification_requests').selectAll().where('user_id', '=', userId).where('status', '=', 'issued').forUpdate().executeTakeFirst();
      if (!req) throw new AppError(404, 'no_active_code', 'Chưa có mã xác minh đang hiệu lực');
      if (req.code_expires_at <= new Date()) {
        await trx.updateTable('verification_requests').set({ status: 'expired' }).where('id', '=', req.id).execute();
        throw new AppError(410, 'code_expired', 'Mã đã hết hạn, hãy tạo mã mới');
      }
      const tp = await trx.selectFrom('trust_profiles').select('facebook_key').where('user_id', '=', userId).executeTakeFirst();
      if (!tp?.facebook_key) throw new AppError(403, 'facebook_required', 'Cần khai link Facebook trước khi xác minh');
      await trx.updateTable('verification_requests')
        .set({ status: 'pending', proof_url: proof.url, facebook_key: tp.facebook_key, submitted_at: new Date() })
        .where('id', '=', req.id)
        .execute();
      return { status: 'pending' as const };
    });
  }

  /** Hàng đợi cho moderator. */
  queue(status: 'pending' | 'approved' | 'rejected', limit: number, username?: string) {
    let q = this.db
      .selectFrom('verification_requests as v')
      .innerJoin('users as u', 'u.id', 'v.user_id')
      .leftJoin('trust_profiles as t', 't.user_id', 'v.user_id')
      .select(['v.id', 'v.code', 'v.proof_url', 'v.submitted_at', 'v.status', 'v.review_note', 'u.username', 't.facebook_url'])
      .where('v.status', '=', status)
      .orderBy('v.submitted_at')
      .limit(limit);
    if (username) q = q.where('u.username', '=', username.toLowerCase());
    return q.execute();
  }

  async decide(actor: { id: string; ip: string }, id: string, decision: 'approve' | 'reject', note: string) {
    return this.db.transaction().execute(async (trx) => {
      const req = await trx.selectFrom('verification_requests').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!req) throw new AppError(404, 'not_found', 'Không tìm thấy yêu cầu');
      if (req.status !== 'pending') throw new AppError(409, 'not_pending', 'Yêu cầu không còn ở trạng thái chờ duyệt');
      if (decision === 'approve') {
        const tp = await trx.selectFrom('trust_profiles').select('facebook_key').where('user_id', '=', req.user_id).forUpdate().executeTakeFirst();
        // Người dùng đã đổi link sau khi nộp: bằng chứng không còn ứng với link hiện tại.
        if (!tp?.facebook_key || tp.facebook_key !== req.facebook_key) {
          throw new AppError(409, 'facebook_changed', 'Link Facebook đã thay đổi sau khi nộp bằng chứng');
        }
        await trx.updateTable('trust_profiles').set({ owner_verified_at: new Date(), owner_verified_key: tp.facebook_key }).where('user_id', '=', req.user_id).execute();
      }
      await trx.updateTable('verification_requests')
        .set({ status: decision === 'approve' ? 'approved' : 'rejected', reviewed_by: actor.id, reviewed_at: new Date(), review_note: note })
        .where('id', '=', id)
        .execute();
      await this.audit.record(
        { actorId: actor.id, action: `verification.${decision === 'approve' ? 'approved' : 'rejected'}`, targetType: 'user', targetId: req.user_id, ip: actor.ip, metadata: { requestId: id, note } },
        trx,
      );
      return { id, status: decision === 'approve' ? 'approved' : 'rejected' };
    });
  }
}
