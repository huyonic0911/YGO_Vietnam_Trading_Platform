import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { AuctionsService } from '../auctions/auctions.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StrikesService } from '../strikes/strikes.service';

export type TargetType = 'user' | 'listing' | 'auction' | 'deal' | 'message';
export type ReportAction = 'dismiss' | 'warn' | 'strike' | 'void_bid';

/** Báo cáo người dùng / tin đăng / phiên / giao dịch / tin nhắn. Người dùng gửi, moderator xử lý qua hàng đợi (có audit, liên kết strike và void bid). */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly strikes: StrikesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly auctions: AuctionsService,
  ) {}

  /** Tìm người bị báo cáo; ném 404 nếu đối tượng không tồn tại hoặc người báo cáo không liên quan (deal/tin nhắn). */
  private async resolveTarget(reporterId: string, type: TargetType, id: string): Promise<{ targetId: string; userId: string | null }> {
    const nf = () => new AppError(404, 'not_found', 'Không tìm thấy đối tượng báo cáo');
    if (type === 'user') {
      const u = await this.db.selectFrom('users').select('id').where('username', '=', id.toLowerCase()).executeTakeFirst();
      if (!u) throw nf();
      return { targetId: u.id, userId: u.id };
    }
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw nf();
    if (type === 'listing') {
      const r = await this.db.selectFrom('listing_items').select('seller_id').where('id', '=', id).where('status', '<>', 'draft').executeTakeFirst();
      if (!r) throw nf();
      return { targetId: id, userId: r.seller_id };
    }
    if (type === 'auction') {
      const r = await this.db.selectFrom('auctions').select('seller_id').where('id', '=', id).executeTakeFirst();
      if (!r) throw nf();
      return { targetId: id, userId: r.seller_id };
    }
    if (type === 'deal') {
      const r = await this.db.selectFrom('deals').select(['buyer_id', 'seller_id']).where('id', '=', id).executeTakeFirst();
      if (!r || (r.buyer_id !== reporterId && r.seller_id !== reporterId)) throw nf();
      return { targetId: id, userId: r.buyer_id === reporterId ? r.seller_id : r.buyer_id };
    }
    const m = await sql<{ sender_id: string; conversation_id: string }>`SELECT sender_id, conversation_id FROM messages WHERE id = ${id}::uuid LIMIT 1`.execute(this.db);
    const msg = m.rows[0];
    if (!msg) throw nf();
    const c = await this.db.selectFrom('conversations').select(['user_a', 'user_b']).where('id', '=', msg.conversation_id).executeTakeFirst();
    if (!c || (c.user_a !== reporterId && c.user_b !== reporterId)) throw nf(); // chỉ thành viên hội thoại mới báo cáo được tin nhắn
    return { targetId: id, userId: msg.sender_id };
  }

  async create(reporterId: string, type: TargetType, rawTarget: string, reason: string) {
    const t = await this.resolveTarget(reporterId, type, rawTarget);
    if (t.userId === reporterId) throw new AppError(422, 'cannot_report_self', 'Không thể tự báo cáo chính mình');
    try {
      const r = await this.db.insertInto('reports').values({ reporter_id: reporterId, target_type: type, target_id: t.targetId, target_user_id: t.userId, reason, action: null, handled_by: null, handled_at: null, resolution_note: null })
        .returning(['id', 'status', 'created_at']).executeTakeFirstOrThrow();
      return { id: r.id, status: r.status };
    } catch (e: any) {
      if (e?.code === '23505') throw new AppError(409, 'report_exists', 'Bạn đã có một báo cáo đang chờ xử lý về đối tượng này');
      throw e;
    }
  }

  queue(status: 'open' | 'actioned' | 'dismissed', limit: number) {
    return sql<any>`SELECT r.id, r.target_type, r.target_id, r.reason, r.created_at, r.action, r.resolution_note, rp.username AS reporter, tu.username AS target_user,
        (SELECT count(*) FROM user_strikes s WHERE s.user_id = r.target_user_id) AS strikes
      FROM reports r JOIN users rp ON rp.id = r.reporter_id LEFT JOIN users tu ON tu.id = r.target_user_id
      WHERE r.status = ${status} ORDER BY r.created_at LIMIT ${limit}`.execute(this.db).then((x) => x.rows.map((r: any) => ({ id: r.id, targetType: r.target_type, targetId: r.target_id, reason: r.reason, reporter: r.reporter, targetUser: r.target_user, targetStrikes: Number(r.strikes), at: r.created_at, action: r.action, note: r.resolution_note })));
  }

  /** Xử lý báo cáo: bỏ qua / nhắc nhở / strike / void bid. Mọi hành động đều ghi audit và thông báo cho người báo cáo. */
  async resolve(actorId: string, reportId: string, input: { action: ReportAction; note: string; bidId?: string }, ip: string) {
    const r = await this.db.selectFrom('reports').selectAll().where('id', '=', reportId).executeTakeFirst();
    if (!r) throw new AppError(404, 'not_found', 'Không tìm thấy báo cáo');
    if (r.status !== 'open') throw new AppError(409, 'already_resolved', 'Báo cáo đã được xử lý');
    if (input.action === 'void_bid' && !input.bidId) throw new AppError(422, 'bid_required', 'Cần chỉ rõ bid cần hủy');
    if (['strike', 'warn'].includes(input.action) && !r.target_user_id) throw new AppError(422, 'no_target_user', 'Báo cáo không gắn với người dùng nào');

    // Chiếm quyền xử lý một cách nguyên tử: chỉ một moderator thắng khi xử lý đồng thời
    const claimed = await this.db.updateTable('reports').set({ status: input.action === 'dismiss' ? 'dismissed' : 'actioned', action: input.action, handled_by: actorId, handled_at: new Date(), resolution_note: input.note })
      .where('id', '=', reportId).where('status', '=', 'open').returning('id').executeTakeFirst();
    if (!claimed) throw new AppError(409, 'already_resolved', 'Báo cáo đã được xử lý');
    try {
      if (input.action === 'strike') await this.strikes.add({ userId: r.target_user_id!, reason: `Báo cáo: ${input.note}`, sourceType: 'report', sourceId: reportId, createdBy: actorId });
      if (input.action === 'warn') await this.notifications.notify(r.target_user_id!, 'moderator_warning', { note: input.note }, `warn:${reportId}`);
      if (input.action === 'void_bid') await this.auctions.voidBid(actorId, input.bidId!, input.note, ip);
    } catch (e) {
      // Hành động phụ thất bại: trả báo cáo về hàng đợi để không "xử lý" mà thực tế chưa làm gì
      await this.db.updateTable('reports').set({ status: 'open', action: null, handled_by: null, handled_at: null, resolution_note: null }).where('id', '=', reportId).execute();
      throw e;
    }
    await this.audit.record({ actorId, action: 'report.resolved', targetType: 'report', targetId: reportId, ip, metadata: { action: input.action, note: input.note, targetUser: r.target_user_id } });
    await this.notifications.notify(r.reporter_id, 'report_resolved', { reportId, action: input.action }, `rep:${reportId}`);
    return { id: reportId, action: input.action };
  }
}
