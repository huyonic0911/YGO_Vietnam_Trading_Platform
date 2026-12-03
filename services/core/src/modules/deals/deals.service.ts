import { Inject, Injectable, Logger } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { ListingsService } from '../listings/listings.service';
import { Notification, NotificationsService } from '../notifications/notifications.service';
import { PricesService } from '../prices/prices.service';
import { StatsService } from '../stats/stats.service';
import { StrikesService } from '../strikes/strikes.service';

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const DEAL = { remindDays: [2, 5], unconfirmedAfterDays: 7, contestHours: 48, ratingWindowDays: 30 };
const notFound = () => new AppError(404, 'not_found', 'Không tìm thấy giao dịch');
const invalid = (status: string) => new AppError(409, 'invalid_state', `Không thể thực hiện khi giao dịch ở trạng thái "${status}"`);

/**
 * Máy trạng thái giao dịch. Nguyên tắc:
 *  - mọi chuyển trạng thái nằm trong transaction giữ khóa dòng (SELECT ... FOR UPDATE) và kiểm tra trạng thái hiện tại;
 *  - thông báo ghi cùng transaction (outbox), đẩy realtime sau commit;
 *  - các việc sau commit (đánh dấu thẻ đã bán, ghi giá, dựng lại thống kê) đều idempotent và được tick() sửa nếu worker chết giữa chừng.
 */
@Injectable()
export class DealsService {
  private readonly log = new Logger('Deals');
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly listings: ListingsService,
    private readonly notifications: NotificationsService,
    private readonly stats: StatsService,
    private readonly prices: PricesService,
    private readonly strikes: StrikesService,
    private readonly audit: AuditService,
  ) {}

  // ---------- đọc ----------

  async list(userId: string) {
    const rows = await sql<any>`
      SELECT d.id, d.status, d.amount, d.shipping_fee, d.created_at, d.buyer_id, d.seller_id, b.username AS buyer, s.username AS seller
      FROM deals d JOIN users b ON b.id = d.buyer_id JOIN users s ON s.id = d.seller_id
      WHERE d.buyer_id = ${userId}::uuid OR d.seller_id = ${userId}::uuid ORDER BY d.created_at DESC LIMIT 50`.execute(this.db);
    return rows.rows.map((r: any) => ({ id: r.id, status: r.status, role: r.buyer_id === userId ? 'buyer' : 'seller', buyer: r.buyer, seller: r.seller, amount: Number(r.amount), shippingFee: r.shipping_fee === null ? null : Number(r.shipping_fee), createdAt: r.created_at }));
  }

  async get(userId: string, dealId: string) {
    const d = await this.db.selectFrom('deals').selectAll().where('id', '=', dealId).executeTakeFirst();
    if (!d || (d.buyer_id !== userId && d.seller_id !== userId)) throw notFound(); // người ngoài nhận 404
    const events = await this.db.selectFrom('deal_events').select(['type', 'actor_id', 'meta', 'created_at']).where('deal_id', '=', dealId).orderBy('id').execute();
    const role = d.buyer_id === userId ? 'buyer' : 'seller';
    const confirmDeadline = d.first_confirmed_at ? new Date(d.first_confirmed_at.getTime() + DEAL.unconfirmedAfterDays * DAY) : null;
    return {
      id: d.id, groupId: d.group_id, status: d.status, role, amount: Number(d.amount), shippingFee: d.shipping_fee === null ? null : Number(d.shipping_fee),
      buyerConfirmedAt: d.buyer_confirmed_at, sellerConfirmedAt: d.seller_confirmed_at, confirmDeadline,
      report: d.reported_by ? { byMe: d.reported_by === userId, reason: d.report_reason, at: d.reported_at, respondBy: d.contest_until, response: d.response_text } : null,
      completedAt: d.completed_at,
      events: events.map((e) => ({ type: e.type, byMe: e.actor_id === userId, at: e.created_at })),
    };
  }

  // ---------- xác nhận hai bên ----------

  /** Người mua: "Đã nhận hàng". Người bán: "Đã giao hàng và nhận đủ tiền". Hoàn tất khi đủ cả hai. Idempotent. */
  async confirm(userId: string, dealId: string) {
    const pushes: (Notification | null)[] = [];
    const out = await this.db.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('deals').selectAll().where('id', '=', dealId).forUpdate().executeTakeFirst();
      if (!d || (d.buyer_id !== userId && d.seller_id !== userId)) throw notFound();
      if (d.status === 'completed') return { status: 'completed', completedNow: false };
      if (d.status !== 'open') throw invalid(d.status);
      const isBuyer = d.buyer_id === userId;
      const col = isBuyer ? 'buyer_confirmed_at' : 'seller_confirmed_at';
      const now = new Date();
      const mine = d[col] ?? now;
      const other = isBuyer ? d.seller_confirmed_at : d.buyer_confirmed_at;
      const done = !!other;
      await trx.updateTable('deals').set({
        [col]: mine, first_confirmed_at: d.first_confirmed_at ?? now, status: done ? 'completed' : 'open', completed_at: done ? now : null, updated_at: now,
      } as any).where('id', '=', dealId).execute();
      await this.event(trx, dealId, userId, isBuyer ? 'buyer_confirmed' : 'seller_confirmed');
      const peer = isBuyer ? d.seller_id : d.buyer_id;
      if (done) {
        await trx.updateTable('holding_groups').set({ status: 'completed', closed_at: now }).where('id', '=', d.group_id).execute();
        for (const u of [d.buyer_id, d.seller_id]) pushes.push(await this.notifications.insert(trx, u, 'deal_completed', { dealId }, `completed:${dealId}:${u}`));
      } else {
        pushes.push(await this.notifications.insert(trx, peer, 'deal_confirm_requested', { dealId, by: isBuyer ? 'buyer' : 'seller' }, `confirm:${dealId}:${isBuyer ? 'b' : 's'}`));
      }
      return { status: done ? 'completed' : 'open', completedNow: done };
    });
    await this.notifications.push(pushes);
    if (out.completedNow) await this.settleCompleted(dealId);
    return { status: out.status };
  }

  /** Việc sau khi hoàn tất (idempotent): thẻ -> sold, ghi giá, dựng lại thống kê hai bên. */
  async settleCompleted(dealId: string): Promise<void> {
    const d = await this.db.selectFrom('deals').selectAll().where('id', '=', dealId).executeTakeFirst();
    if (!d || d.status !== 'completed') return;
    await this.markItems(d.group_id, 'sold');
    await this.prices.recordDeal(dealId);
    await Promise.all([this.stats.refresh(d.buyer_id), this.stats.refresh(d.seller_id)]);
  }

  // ---------- bom hàng hai chiều ----------

  async report(userId: string, dealId: string, reason: string) {
    const pushes: (Notification | null)[] = [];
    const contestUntil = await this.db.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('deals').selectAll().where('id', '=', dealId).forUpdate().executeTakeFirst();
      if (!d || (d.buyer_id !== userId && d.seller_id !== userId)) throw notFound();
      if (d.status !== 'open') throw invalid(d.status);
      const until = new Date(Date.now() + DEAL.contestHours * HOUR);
      await trx.updateTable('deals').set({ status: 'bom_reported', reported_by: userId, reported_at: new Date(), report_reason: reason, contest_until: until, updated_at: new Date() }).where('id', '=', dealId).execute();
      await this.event(trx, dealId, userId, 'bom_reported', { reason });
      pushes.push(await this.notifications.insert(trx, d.buyer_id === userId ? d.seller_id : d.buyer_id, 'bom_reported', { dealId, respondBy: until }, `bomrep:${dealId}`));
      return until;
    });
    await this.notifications.push(pushes);
    return { status: 'bom_reported', respondBy: contestUntil };
  }

  /** Bên bị báo phản hồi trong 48 giờ => chuyển moderator quyết định. */
  async respond(userId: string, dealId: string, text: string) {
    const pushes: (Notification | null)[] = [];
    await this.db.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('deals').selectAll().where('id', '=', dealId).forUpdate().executeTakeFirst();
      if (!d || (d.buyer_id !== userId && d.seller_id !== userId)) throw notFound();
      if (d.status !== 'bom_reported') throw invalid(d.status);
      if (d.reported_by === userId) throw new AppError(403, 'forbidden', 'Chỉ bên bị báo mới phản hồi được');
      if (d.contest_until && d.contest_until <= new Date()) throw new AppError(409, 'contest_closed', 'Đã quá hạn phản hồi');
      await trx.updateTable('deals').set({ status: 'disputed', response_text: text, updated_at: new Date() }).where('id', '=', dealId).execute();
      await this.event(trx, dealId, userId, 'responded', { text });
      pushes.push(await this.notifications.insert(trx, d.reported_by!, 'bom_responded', { dealId }, `bomresp:${dealId}`));
    });
    await this.notifications.push(pushes);
    return { status: 'disputed' };
  }

  /** Hai bên thống nhất hủy: một bên đề nghị, bên kia đồng ý thì hủy và nhả thẻ. */
  async cancel(userId: string, dealId: string) {
    const pushes: (Notification | null)[] = [];
    const out = await this.db.transaction().execute(async (trx) => {
      const d = await trx.selectFrom('deals').selectAll().where('id', '=', dealId).forUpdate().executeTakeFirst();
      if (!d || (d.buyer_id !== userId && d.seller_id !== userId)) throw notFound();
      if (d.status !== 'open') throw invalid(d.status);
      const peer = d.buyer_id === userId ? d.seller_id : d.buyer_id;
      const theirs = await trx.selectFrom('deal_events').select('id').where('deal_id', '=', dealId).where('type', '=', 'cancel_requested').where('actor_id', '=', peer).executeTakeFirst();
      if (theirs) {
        await trx.updateTable('deals').set({ status: 'cancelled', updated_at: new Date() }).where('id', '=', dealId).execute();
        await this.event(trx, dealId, userId, 'cancelled');
        pushes.push(await this.notifications.insert(trx, peer, 'deal_cancelled', { dealId }, `cancelled:${dealId}`));
        return 'cancelled';
      }
      const mine = await trx.selectFrom('deal_events').select('id').where('deal_id', '=', dealId).where('type', '=', 'cancel_requested').where('actor_id', '=', userId).executeTakeFirst();
      if (!mine) {
        await this.event(trx, dealId, userId, 'cancel_requested');
        pushes.push(await this.notifications.insert(trx, peer, 'deal_cancel_requested', { dealId }, `cancelreq:${dealId}:${userId}`));
      }
      return 'requested';
    });
    if (out === 'cancelled') await this.releaseGroupItems(dealId);
    await this.notifications.push(pushes);
    return { status: out === 'cancelled' ? 'cancelled' : 'open', cancelRequested: out === 'requested' };
  }

  // ---------- worker ----------

  /** Nhắc ngày 2/5, chuyển `unconfirmed` sau 7 ngày, tự xác nhận bom khi hết 48 giờ không phản hồi, sửa việc dang dở. */
  async tick() {
    const now = new Date();
    const res = { reminded: 0, unconfirmed: 0, bomConfirmed: 0, repaired: 0 };
    const pushes: (Notification | null)[] = [];

    for (const day of DEAL.remindDays) {
      const col = day === 2 ? 'reminded_day2_at' : 'reminded_day5_at';
      const due = await this.db.updateTable('deals').set({ [col]: now } as any).where('status', '=', 'open').where(col as any, 'is', null)
        .where('first_confirmed_at', '<=', new Date(now.getTime() - day * DAY)).returning(['id', 'buyer_id', 'seller_id', 'buyer_confirmed_at']).execute();
      for (const d of due) {
        const silent = d.buyer_confirmed_at ? d.seller_id : d.buyer_id; // bên chưa xác nhận
        pushes.push(await this.notifications.insert(undefined, silent, 'deal_confirm_reminder', { dealId: d.id, day }, `remind${day}:${d.id}`));
        res.reminded++;
      }
    }

    const stale = await this.db.updateTable('deals').set({ status: 'unconfirmed', updated_at: now }).where('status', '=', 'open')
      .where('first_confirmed_at', '<=', new Date(now.getTime() - DEAL.unconfirmedAfterDays * DAY)).returning(['id', 'group_id', 'buyer_id', 'seller_id']).execute();
    for (const d of stale) {
      await this.db.updateTable('holding_groups').set({ status: 'completed', closed_at: now }).where('id', '=', d.group_id).execute();
      await this.markItems(d.group_id, 'sold'); // hàng thực tế đã rời tay người bán; deal không tính thành công cũng không tính bom
      await this.db.insertInto('deal_events').values({ deal_id: d.id, actor_id: null, type: 'unconfirmed', meta: '{}' }).execute();
      for (const u of [d.buyer_id, d.seller_id]) pushes.push(await this.notifications.insert(undefined, u, 'deal_unconfirmed', { dealId: d.id }, `unconf:${d.id}:${u}`));
      await Promise.all([this.stats.refresh(d.buyer_id), this.stats.refresh(d.seller_id)]);
      res.unconfirmed++;
    }

    const bom = await this.db.selectFrom('deals').select(['id', 'reported_by', 'buyer_id', 'seller_id']).where('status', '=', 'bom_reported').where('contest_until', '<=', now).execute();
    for (const d of bom) {
      if (await this.confirmBom(d.id, d.reported_by === d.buyer_id ? d.seller_id : d.buyer_id, null, 'Không phản hồi trong 48 giờ', ['bom_reported'])) res.bomConfirmed++;
    }

    // Sửa việc dang dở: deal hoàn tất gần đây mà chưa kịp đánh dấu thẻ/ghi giá (worker chết giữa chừng)
    const recent = await this.db.selectFrom('deals').select('id').where('status', '=', 'completed').where('completed_at', '>', new Date(now.getTime() - 3 * DAY)).limit(200).execute();
    for (const d of recent) {
      const missing = await sql<{ n: string }>`
        SELECT count(*) AS n FROM holding_items hi JOIN deals dd ON dd.group_id = hi.group_id
        LEFT JOIN price_trades pt ON pt.deal_id = dd.id AND pt.listing_id = hi.listing_id
        WHERE dd.id = ${d.id}::uuid AND hi.released_at IS NULL AND pt.id IS NULL`.execute(this.db);
      if (Number(missing.rows[0].n) > 0) { await this.settleCompleted(d.id); res.repaired++; }
    }
    await this.notifications.push(pushes);
    return res;
  }

  /** Xác định bom: bên có lỗi nhận strike, thẻ được nhả, thống kê dựng lại. Chỉ chạy được từ các trạng thái cho phép (idempotent). */
  private async confirmBom(dealId: string, against: string, resolvedBy: string | null, note: string, from: string[]): Promise<boolean> {
    const pushes: (Notification | null)[] = [];
    const done = await this.db.transaction().execute(async (trx) => {
      const d = await trx.updateTable('deals').set({ status: 'bom_confirmed', bom_against: against, resolved_by: resolvedBy, resolution_note: note, updated_at: new Date() })
        .where('id', '=', dealId).where('status', 'in', from as any).returning(['group_id', 'buyer_id', 'seller_id']).executeTakeFirst();
      if (!d) return null;
      await this.strikes.add({ userId: against, reason: `Bom hàng: ${note}`, sourceType: 'deal', sourceId: dealId, createdBy: resolvedBy ?? undefined }, trx);
      await this.event(trx, dealId, resolvedBy, 'bom_confirmed', { against, note });
      for (const u of [d.buyer_id, d.seller_id]) pushes.push(await this.notifications.insert(trx, u, 'bom_confirmed', { dealId, againstMe: u === against }, `bomc:${dealId}:${u}`));
      return d;
    });
    if (!done) return false;
    await this.releaseGroupItems(dealId);
    await Promise.all([this.stats.refresh(done.buyer_id), this.stats.refresh(done.seller_id)]);
    await this.notifications.push(pushes);
    return true;
  }

  // ---------- moderator ----------

  queue(status: string, limit: number) {
    return sql<any>`SELECT d.id, d.status, d.amount, d.report_reason, d.response_text, d.reported_at, d.contest_until, b.username AS buyer, s.username AS seller, r.username AS reported_by
      FROM deals d JOIN users b ON b.id = d.buyer_id JOIN users s ON s.id = d.seller_id LEFT JOIN users r ON r.id = d.reported_by
      WHERE d.status = ${status} ORDER BY d.updated_at LIMIT ${limit}`.execute(this.db).then((r) => r.rows.map((x: any) => ({ id: x.id, status: x.status, amount: Number(x.amount), buyer: x.buyer, seller: x.seller, reportedBy: x.reported_by, reason: x.report_reason, response: x.response_text, reportedAt: x.reported_at, respondBy: x.contest_until })));
  }

  /** Moderator quyết định deal tranh chấp. `reporter_right` => bom_confirmed + strike bên bị báo; `reporter_wrong` => hủy + strike người báo sai. */
  async resolve(actorId: string, dealId: string, outcome: 'reporter_right' | 'reporter_wrong' | 'no_fault' | 'completed', note: string, ip: string) {
    const d = await this.db.selectFrom('deals').selectAll().where('id', '=', dealId).executeTakeFirst();
    if (!d) throw notFound();
    if (!['disputed', 'bom_reported'].includes(d.status)) throw invalid(d.status);
    const reporter = d.reported_by!;
    const accused = reporter === d.buyer_id ? d.seller_id : d.buyer_id;
    if (outcome === 'reporter_right') {
      if (!(await this.confirmBom(dealId, accused, actorId, note, ['bom_reported', 'disputed']))) throw invalid('đã thay đổi');
    } else if (outcome === 'completed') {
      const now = new Date();
      const r = await this.db.updateTable('deals').set({ status: 'completed', buyer_confirmed_at: sql`coalesce(buyer_confirmed_at, ${now})`, seller_confirmed_at: sql`coalesce(seller_confirmed_at, ${now})`, first_confirmed_at: sql`coalesce(first_confirmed_at, ${now})`, completed_at: now, resolved_by: actorId, resolution_note: note, updated_at: now } as any)
        .where('id', '=', dealId).where('status', 'in', ['bom_reported', 'disputed']).returning('group_id').executeTakeFirst();
      if (!r) throw invalid('đã thay đổi');
      await this.db.updateTable('holding_groups').set({ status: 'completed', closed_at: now }).where('id', '=', r.group_id).execute();
      await this.settleCompleted(dealId);
    } else {
      const r = await this.db.transaction().execute(async (trx) => {
        const u = await trx.updateTable('deals').set({ status: 'cancelled', resolved_by: actorId, resolution_note: note, updated_at: new Date() }).where('id', '=', dealId).where('status', 'in', ['bom_reported', 'disputed']).returning('id').executeTakeFirst();
        if (!u) return null;
        if (outcome === 'reporter_wrong') await this.strikes.add({ userId: reporter, reason: `Báo bom sai: ${note}`, sourceType: 'deal', sourceId: dealId, createdBy: actorId }, trx);
        await this.event(trx, dealId, actorId, outcome, { note });
        return u;
      });
      if (!r) throw invalid('đã thay đổi');
      await this.releaseGroupItems(dealId);
    }
    await this.audit.record({ actorId, action: 'deal.resolved', targetType: 'deal', targetId: dealId, ip, metadata: { outcome, note } });
    const pushes = [d.buyer_id, d.seller_id].map((u) => this.notifications.insert(undefined, u, 'dispute_resolved', { dealId, outcome }, `disp:${dealId}:${u}`));
    await this.notifications.push(await Promise.all(pushes));
    return { id: dealId, outcome };
  }

  /** Moderator void (gian lận): loại khỏi chỉ số VÀ biểu đồ giá, dựng lại thống kê hai bên. */
  async voidDeal(actorId: string, dealId: string, reason: string, ip: string) {
    const d = await this.db.transaction().execute(async (trx) => {
      const row = await trx.selectFrom('deals').selectAll().where('id', '=', dealId).forUpdate().executeTakeFirst();
      if (!row) throw notFound();
      if (row.status === 'void') throw new AppError(409, 'already_voided', 'Giao dịch đã bị void');
      await trx.updateTable('deals').set({ status: 'void', voided_at: new Date(), resolved_by: actorId, resolution_note: reason, updated_at: new Date() }).where('id', '=', dealId).execute();
      await this.event(trx, dealId, actorId, 'voided', { reason });
      await this.audit.record({ actorId, action: 'deal.voided', targetType: 'deal', targetId: dealId, ip, metadata: { reason, from: row.status } }, trx);
      return row;
    });
    await this.prices.excludeDeal(dealId, 'void');
    if (['open', 'bom_reported', 'disputed'].includes(d.status)) await this.releaseGroupItems(dealId);
    await Promise.all([this.stats.refresh(d.buyer_id), this.stats.refresh(d.seller_id)]);
    return { id: dealId, status: 'void' };
  }

  /** Cờ nghi làm giả cho moderator: cặp giao dịch lặp, trùng IP, tài khoản mới có nhiều giao dịch dồn dập. */
  async flagged() {
    const pairs = await sql<any>`SELECT u1.username AS a, u2.username AS b, count(*) AS n FROM deals d
      JOIN users u1 ON u1.id = LEAST(d.buyer_id, d.seller_id) JOIN users u2 ON u2.id = GREATEST(d.buyer_id, d.seller_id)
      WHERE d.status = 'completed' GROUP BY 1, 2 HAVING count(*) >= 3 ORDER BY n DESC LIMIT 100`.execute(this.db);
    const ip = await sql<any>`SELECT d.id, ub.username AS buyer, us.username AS seller FROM deals d JOIN users ub ON ub.id = d.buyer_id JOIN users us ON us.id = d.seller_id
      WHERE d.status = 'completed' AND EXISTS (SELECT 1 FROM refresh_tokens a JOIN refresh_tokens b ON a.ip = b.ip AND a.ip IS NOT NULL
        WHERE a.user_id = d.buyer_id AND b.user_id = d.seller_id AND a.created_at > now() - interval '30 days' AND b.created_at > now() - interval '30 days') LIMIT 100`.execute(this.db);
    const bursts = await sql<any>`SELECT u.username, count(*) AS n FROM users u JOIN deals d ON (d.buyer_id = u.id OR d.seller_id = u.id) AND d.status = 'completed'
      WHERE u.created_at > now() - interval '7 days' GROUP BY u.username HAVING count(*) >= 3 ORDER BY n DESC LIMIT 100`.execute(this.db);
    return {
      repeatedPairs: pairs.rows.map((r: any) => ({ a: r.a, b: r.b, deals: Number(r.n) })),
      sharedIp: ip.rows.map((r: any) => ({ dealId: r.id, buyer: r.buyer, seller: r.seller })),
      newAccountBursts: bursts.rows.map((r: any) => ({ username: r.username, deals: Number(r.n) })),
    };
  }

  // ---------- nội bộ ----------

  private event(trx: Kysely<Database>, dealId: string, actor: string | null, type: string, meta: Record<string, unknown> = {}) {
    return trx.insertInto('deal_events').values({ deal_id: dealId, actor_id: actor, type, meta: JSON.stringify(meta) }).execute();
  }

  private async markItems(groupId: string, to: 'sold') {
    const items = await this.db.selectFrom('holding_items').select('listing_id').where('group_id', '=', groupId).where('released_at', 'is', null).execute();
    for (const i of items) if (to === 'sold') await this.listings.markSold(i.listing_id);
  }

  /** Nhả thẻ về bán lại + đóng holding (deal bị hủy / bom). Idempotent. */
  private async releaseGroupItems(dealId: string) {
    const d = await this.db.selectFrom('deals').select(['group_id']).where('id', '=', dealId).executeTakeFirst();
    if (!d) return;
    const items = await this.db.updateTable('holding_items').set({ released_at: new Date() }).where('group_id', '=', d.group_id).where('released_at', 'is', null).returning('listing_id').execute();
    await this.db.updateTable('holding_groups').set({ status: 'cancelled', closed_at: new Date() }).where('id', '=', d.group_id).where('status', 'in', ['holding', 'negotiating']).execute();
    for (const i of items) await this.listings.release(i.listing_id);
  }
}
