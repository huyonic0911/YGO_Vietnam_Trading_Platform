import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { ChatService } from '../chat/chat.service';
import { ListingsService } from '../listings/listings.service';
import { MediaService } from '../media/media.service';
import { Notification, NotificationsService } from '../notifications/notifications.service';

export const HOLD = { days: Number(process.env.HOLDING_DAYS ?? 14), remindBeforeDays: 3 };
const DAY = 86_400_000;

export interface AddItemInput { buyerId: string; sellerId: string; listingId: string; price: number; source: 'auction' | 'fixed'; sourceRef?: string; shippingFee?: number | null }

/**
 * Holding group theo cặp (người mua, người bán): các thẻ thắng/mua được gom vào một nhóm đang "giữ", tính tổng tiền + phí ship.
 * Mỗi thẻ chỉ nằm trong MỘT holding đang hiệu lực (ràng buộc unique ở DB), nên không thể bán/giữ trùng một thẻ vật lý.
 */
@Injectable()
export class HoldingService {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly listings: ListingsService,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly chat: ChatService,
  ) {}

  /** Thêm một thẻ vào holding của cặp; idempotent theo thẻ (gọi lại khi worker thử lại không tạo trùng). */
  async addItem(i: AddItemInput): Promise<{ groupId: string; created: boolean }> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const pushes: (Notification | null)[] = [];
      try {
        const out = await this.db.transaction().execute(async (trx) => {
          const existing = await trx.selectFrom('holding_items').select('group_id').where('listing_id', '=', i.listingId).where('released_at', 'is', null).executeTakeFirst();
          if (existing) return { groupId: existing.group_id, created: false };
          let g = await trx.selectFrom('holding_groups').select('id').where('buyer_id', '=', i.buyerId).where('seller_id', '=', i.sellerId).where('status', '=', 'holding').forUpdate().executeTakeFirst();
          if (!g) {
            g = await trx.insertInto('holding_groups').values({
              buyer_id: i.buyerId, seller_id: i.sellerId, shipping_fee: i.shippingFee != null && i.shippingFee > 0 ? String(i.shippingFee) : null,
              expires_at: new Date(Date.now() + HOLD.days * DAY), reminded_at: null, negotiating_at: null, closed_at: null,
            }).returning('id').executeTakeFirstOrThrow();
          }
          await trx.insertInto('holding_items').values({ group_id: g.id, listing_id: i.listingId, price: String(i.price), source: i.source, source_ref: i.sourceRef ?? null, released_at: null }).execute();
          const data = { groupId: g.id, listingId: i.listingId, price: i.price, source: i.source };
          pushes.push(await this.notifications.insert(trx, i.buyerId, i.source === 'auction' ? 'auction_won' : 'purchase_ok', data, `hold:${i.listingId}:buyer`));
          pushes.push(await this.notifications.insert(trx, i.sellerId, i.source === 'auction' ? 'auction_sold' : 'item_purchased', data, `hold:${i.listingId}:seller`));
          return { groupId: g.id, created: true };
        });
        await this.notifications.push(pushes);
        return out;
      } catch (e: any) {
        if (e?.code === '23505') continue; // thua cuộc đua tạo nhóm/thêm thẻ: thử lại (lần sau sẽ thấy nhóm/thẻ đã có)
        throw e;
      }
    }
    throw new AppError(409, 'holding_conflict', 'Không thể thêm thẻ vào holding, thử lại');
  }

  /** Mua thường: giữ chỗ thẻ (active -> reserved, kênh fixed) rồi đưa vào holding. Người bán không mua được hàng của mình. */
  async buy(buyerId: string, listingId: string) {
    const l = await this.listings.basic(listingId);
    if (!l || l.status !== 'active' || l.channel !== 'fixed') throw new AppError(409, 'listing_unavailable', 'Tin không còn bán');
    if (l.sellerId === buyerId) throw new AppError(403, 'seller_cannot_buy', 'Bạn không thể mua hàng của chính mình');
    const seller = await this.db.selectFrom('users').select('status').where('id', '=', l.sellerId).executeTakeFirst();
    if (!seller || seller.status !== 'active') throw new AppError(409, 'listing_unavailable', 'Người bán không khả dụng');
    if (!(await this.listings.reserve(listingId, 'fixed'))) throw new AppError(409, 'listing_unavailable', 'Thẻ vừa được người khác mua'); // chỉ MỘT người giữ được
    try {
      return await this.addItem({ buyerId, sellerId: l.sellerId, listingId, price: l.price, source: 'fixed' });
    } catch (e) {
      await this.listings.release(listingId); // hoàn tác giữ chỗ nếu không vào được holding
      throw e;
    }
  }

  async list(userId: string, opts: { role?: 'buyer' | 'seller'; status?: string }) {
    let q = this.db.selectFrom('holding_groups as g').innerJoin('users as b', 'b.id', 'g.buyer_id').innerJoin('users as s', 's.id', 'g.seller_id')
      .select(['g.id', 'g.status', 'g.shipping_fee', 'g.expires_at', 'g.created_at', 'b.username as buyer', 's.username as seller', 'g.buyer_id', 'g.seller_id'])
      .orderBy('g.created_at', 'desc').limit(50);
    q = opts.role === 'buyer' ? q.where('g.buyer_id', '=', userId) : opts.role === 'seller' ? q.where('g.seller_id', '=', userId)
      : q.where((eb) => eb.or([eb('g.buyer_id', '=', userId), eb('g.seller_id', '=', userId)]));
    if (opts.status) q = q.where('g.status', '=', opts.status as any);
    const rows = await q.execute();
    const sums = rows.length ? await sql<{ group_id: string; n: string; total: string }>`SELECT group_id, count(*) AS n, sum(price) AS total FROM holding_items WHERE group_id = ANY(${rows.map((r) => r.id)}::uuid[]) AND released_at IS NULL GROUP BY group_id`.execute(this.db) : { rows: [] };
    return rows.map((r) => {
      const s = sums.rows.find((x) => x.group_id === r.id);
      return { id: r.id, status: r.status, role: r.buyer_id === userId ? 'buyer' : 'seller', buyer: r.buyer, seller: r.seller, itemCount: Number(s?.n ?? 0), itemsTotal: Number(s?.total ?? 0), shippingFee: r.shipping_fee === null ? null : Number(r.shipping_fee), expiresAt: r.expires_at };
    });
  }

  /** Chi tiết holding kèm ảnh/giá từng thẻ và tổng tiền. Chỉ hai bên xem được; người khác nhận 404. */
  async view(userId: string, groupId: string) {
    const g = await this.mustParticipate(userId, groupId);
    const items = await sql<any>`
      SELECT hi.id, hi.listing_id, hi.price, hi.source, li.condition, COALESCE(NULLIF(li.title, ''), c.name_en) AS name_en,
             (SELECT lm.media_id FROM listing_media lm WHERE lm.item_id = li.id AND lm.position = 0) AS photo_id
      FROM holding_items hi JOIN listing_items li ON li.id = hi.listing_id LEFT JOIN cards c ON c.id = li.card_id
      WHERE hi.group_id = ${groupId}::uuid AND hi.released_at IS NULL ORDER BY hi.created_at`.execute(this.db);
    const thumbs = await this.media.thumbUrls(items.rows.map((x: any) => x.photo_id).filter(Boolean));
    const itemsTotal = items.rows.reduce((s: number, x: any) => s + Number(x.price), 0);
    const deal = await this.db.selectFrom('deals').select(['id', 'status']).where('group_id', '=', groupId).executeTakeFirst();
    const names = await this.db.selectFrom('users').select(['id', 'username']).where('id', 'in', [g.buyer_id, g.seller_id]).execute();
    const fee = g.shipping_fee === null ? null : Number(g.shipping_fee);
    return {
      id: g.id, status: g.status, role: g.buyer_id === userId ? 'buyer' : 'seller',
      buyer: names.find((n) => n.id === g.buyer_id)!.username, seller: names.find((n) => n.id === g.seller_id)!.username,
      items: items.rows.map((x: any) => ({ id: x.id, listingId: x.listing_id, card: x.name_en, condition: x.condition, price: Number(x.price), source: x.source, thumbUrl: x.photo_id ? thumbs.get(x.photo_id) ?? null : null })),
      itemsTotal, shippingFee: fee, shippingNegotiable: fee === null, total: itemsTotal + (fee ?? 0),
      expiresAt: g.expires_at, deal: deal ? { id: deal.id, status: deal.status } : null,
    };
  }

  /** "Chốt kèo": người mua chuyển holding sang thương lượng và tạo deal + hội thoại giữa hai bên. Gọi lại trả về deal đã tạo. */
  async negotiate(buyerId: string, groupId: string) {
    const pushes: (Notification | null)[] = [];
    const out = await this.db.transaction().execute(async (trx) => {
      const g = await trx.selectFrom('holding_groups').selectAll().where('id', '=', groupId).forUpdate().executeTakeFirst();
      if (!g || g.buyer_id !== buyerId) throw new AppError(404, 'not_found', 'Không tìm thấy holding');
      if (g.status === 'negotiating') {
        const d = await trx.selectFrom('deals').select('id').where('group_id', '=', groupId).executeTakeFirstOrThrow();
        return { dealId: d.id, sellerId: g.seller_id, created: false };
      }
      if (g.status !== 'holding') throw new AppError(409, 'invalid_state', 'Holding không còn ở trạng thái giữ hàng');
      if (g.expires_at <= new Date()) throw new AppError(409, 'holding_expired', 'Holding đã hết hạn');
      const items = await trx.selectFrom('holding_items').select('price').where('group_id', '=', groupId).where('released_at', 'is', null).execute();
      if (!items.length) throw new AppError(409, 'empty_holding', 'Holding không còn thẻ nào');
      await trx.updateTable('holding_groups').set({ status: 'negotiating', negotiating_at: new Date() }).where('id', '=', groupId).execute();
      const amount = items.reduce((s, x) => s + Number(x.price), 0);
      const d = await trx.insertInto('deals').values({
        group_id: groupId, buyer_id: g.buyer_id, seller_id: g.seller_id, amount: String(amount), shipping_fee: g.shipping_fee,
        buyer_confirmed_at: null, seller_confirmed_at: null, first_confirmed_at: null, reminded_day2_at: null, reminded_day5_at: null, completed_at: null,
        reported_by: null, reported_at: null, report_reason: null, contest_until: null, response_text: null, bom_against: null, resolution_note: null, resolved_by: null, voided_at: null,
      }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('deal_events').values({ deal_id: d.id, actor_id: buyerId, type: 'started', meta: JSON.stringify({ amount }) }).execute();
      pushes.push(await this.notifications.insert(trx, g.seller_id, 'deal_started', { dealId: d.id, groupId, amount }, `deal_started:${d.id}`));
      return { dealId: d.id, sellerId: g.seller_id, created: true };
    });
    await this.notifications.push(pushes);
    const conversationId = await this.chat.ensureConversation(buyerId, out.sellerId);
    return { dealId: out.dealId, conversationId, created: out.created };
  }

  /** Người bán giải phóng thẻ khi holding đã hết hạn: thẻ trở lại bán. */
  async release(sellerId: string, groupId: string) {
    const pushes: (Notification | null)[] = [];
    const released = await this.db.transaction().execute(async (trx) => {
      const g = await trx.selectFrom('holding_groups').selectAll().where('id', '=', groupId).forUpdate().executeTakeFirst();
      if (!g || g.seller_id !== sellerId) throw new AppError(404, 'not_found', 'Không tìm thấy holding');
      const expired = g.status === 'expired' || (g.status === 'holding' && g.expires_at <= new Date());
      if (!expired) throw new AppError(409, 'not_expired', 'Chỉ giải phóng được holding đã hết hạn');
      const items = await trx.updateTable('holding_items').set({ released_at: new Date() }).where('group_id', '=', groupId).where('released_at', 'is', null).returning('listing_id').execute();
      await trx.updateTable('holding_groups').set({ status: 'cancelled', closed_at: new Date() }).where('id', '=', groupId).execute();
      pushes.push(await this.notifications.insert(trx, g.buyer_id, 'holding_released', { groupId, count: items.length }, `released:${groupId}`));
      return items.map((x) => x.listing_id);
    });
    for (const id of released) await this.listings.release(id);
    await this.notifications.push(pushes);
    return { released: released.length };
  }

  /** Nhịp của worker: hết hạn holding + nhắc trước khi hết hạn. */
  async tick(): Promise<{ expired: number; reminded: number }> {
    const now = new Date();
    const pushes: (Notification | null)[] = [];
    const expired = await this.db.updateTable('holding_groups').set({ status: 'expired', closed_at: now }).where('status', '=', 'holding').where('expires_at', '<=', now).returning(['id', 'buyer_id', 'seller_id']).execute();
    for (const g of expired) {
      pushes.push(await this.notifications.insert(undefined, g.buyer_id, 'holding_expired', { groupId: g.id }, `hexp:${g.id}:b`));
      pushes.push(await this.notifications.insert(undefined, g.seller_id, 'holding_expired', { groupId: g.id }, `hexp:${g.id}:s`));
    }
    const soon = await this.db.updateTable('holding_groups').set({ reminded_at: now }).where('status', '=', 'holding').where('reminded_at', 'is', null)
      .where('expires_at', '<=', new Date(now.getTime() + HOLD.remindBeforeDays * DAY)).where('expires_at', '>', now).returning(['id', 'buyer_id', 'expires_at']).execute();
    for (const g of soon) pushes.push(await this.notifications.insert(undefined, g.buyer_id, 'holding_expiring', { groupId: g.id, expiresAt: g.expires_at }, `hsoon:${g.id}`));
    await this.notifications.push(pushes);
    return { expired: expired.length, reminded: soon.length };
  }

  private async mustParticipate(userId: string, groupId: string) {
    const g = await this.db.selectFrom('holding_groups').selectAll().where('id', '=', groupId).executeTakeFirst();
    if (!g || (g.buyer_id !== userId && g.seller_id !== userId)) throw new AppError(404, 'not_found', 'Không tìm thấy holding'); // người ngoài nhận 404
    return g;
  }
}
