import { Inject, Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { NotificationsService } from '../notifications/notifications.service';
import { DEAL } from './deals.service';

/** Đánh giá hai chiều sau giao dịch hoàn tất. Mỗi bên đánh giá bên kia đúng một lần trong 30 ngày. */
@Injectable()
export class RatingsService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly notifications: NotificationsService) {}

  async create(userId: string, dealId: string, input: { score: number; comment?: string }) {
    const d = await this.db.selectFrom('deals').selectAll().where('id', '=', dealId).executeTakeFirst();
    if (!d || (d.buyer_id !== userId && d.seller_id !== userId)) throw new AppError(404, 'not_found', 'Không tìm thấy giao dịch');
    if (d.status !== 'completed' || !d.completed_at) throw new AppError(409, 'not_completed', 'Chỉ đánh giá được giao dịch đã hoàn tất');
    if (d.completed_at.getTime() + DEAL.ratingWindowDays * 86_400_000 < Date.now()) throw new AppError(409, 'rating_closed', 'Đã quá hạn đánh giá (30 ngày)');
    const isBuyer = d.buyer_id === userId;
    const ratee = isBuyer ? d.seller_id : d.buyer_id;
    try {
      const r = await this.db.insertInto('ratings').values({ deal_id: dealId, rater_id: userId, ratee_id: ratee, ratee_role: isBuyer ? 'seller' : 'buyer', score: input.score, comment: input.comment ?? '' }).returning(['id', 'created_at']).executeTakeFirstOrThrow();
      await this.notifications.notify(ratee, 'rating_received', { dealId, score: input.score }, `rated:${dealId}:${userId}`);
      return { id: r.id };
    } catch (e: any) {
      if (e?.code === '23505') throw new AppError(409, 'already_rated', 'Bạn đã đánh giá giao dịch này');
      throw e;
    }
  }

  /** Hai bên xem đánh giá của giao dịch (của cả hai chiều). */
  async list(userId: string, dealId: string) {
    const d = await this.db.selectFrom('deals').select(['buyer_id', 'seller_id']).where('id', '=', dealId).executeTakeFirst();
    if (!d || (d.buyer_id !== userId && d.seller_id !== userId)) throw new AppError(404, 'not_found', 'Không tìm thấy giao dịch');
    const rows = await this.db.selectFrom('ratings').select(['rater_id', 'ratee_role', 'score', 'comment', 'created_at']).where('deal_id', '=', dealId).execute();
    return rows.map((r) => ({ byMe: r.rater_id === userId, ratedRole: r.ratee_role, score: r.score, comment: r.comment, at: r.created_at }));
  }
}
