import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { MediaService } from '../media/media.service';

export type Origin = 'US' | 'UK' | 'JP' | 'JK' | 'AE' | 'KR';
export type Condition = 'MT' | 'NM' | 'EX' | 'GD' | 'LP' | 'PL' | 'PO';
export type Channel = 'fixed' | 'auction';
export type Status = 'draft' | 'active' | 'reserved' | 'sold';
export const MAX_PHOTOS = 4; // mỗi sản phẩm (tin) tối đa 4 ảnh; một bài đăng có thể gồm tối đa 50 sản phẩm

export interface PrintingRef { entryId: string; locale: string; edition: string }
export interface DraftInput { cardId?: string; printing?: PrintingRef; condition: Condition; origin?: Origin; price: number; note?: string; mediaIds?: string[] }
export interface UpdateInput { printing?: PrintingRef | null; condition?: Condition; origin?: Origin; price?: number; note?: string; mediaIds?: string[] }

/** Tin không gắn card: tên hiển thị lấy từ dòng đầu của mô tả. */
export const titleFromNote = (note: string) => note.trim().split(/\r?\n/)[0].trim().slice(0, 100);

const invalidState = (status: string) => new AppError(409, 'invalid_listing_state', `Không thể thực hiện khi tin đang ở trạng thái "${status}"`);
const notFound = () => new AppError(404, 'not_found', 'Không tìm thấy tin đăng');

/**
 * Chủ sở hữu `listing_items` và `listing_media`.
 * Chống bán trùng: mọi chuyển trạng thái là UPDATE ... WHERE status = <trạng thái mong đợi> (và kênh), nên với N yêu cầu
 * đồng thời chỉ một yêu cầu thắng; CHECK ở DB bảo đảm một tin không thể ở hai kênh cùng lúc.
 */
@Injectable()
export class ListingsService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly media: MediaService) {}

  async createDraft(sellerId: string, input: DraftInput) {
    const title = input.cardId ? '' : titleFromNote(input.note ?? '');
    if (!input.cardId && !title) throw new AppError(422, 'description_required', 'Hãy viết mô tả cho tin đăng');
    if (input.cardId) await this.assertCardAndPrinting(input.cardId, input.printing);
    else if (input.printing) throw new AppError(422, 'printing_mismatch', 'Không chọn phiên bản khi chưa gắn card');
    if (input.mediaIds?.length) await this.assertMedia(sellerId, input.mediaIds);
    const id = await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('listing_items')
        .values({
          seller_id: sellerId, card_id: input.cardId ?? null, title,
          printing_entry_id: input.printing?.entryId ?? null, printing_locale: input.printing?.locale ?? null, printing_edition: input.printing?.edition ?? null,
          condition: input.condition, origin: input.origin ?? 'UK', price: String(input.price), note: input.note ?? '', channel: null, published_at: null, sold_at: null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (input.mediaIds?.length) await this.setMedia(trx, row.id, input.mediaIds);
      return row.id;
    }).catch(this.mapMediaConflict);
    return this.getOwn(sellerId, id);
  }

  /** Draft sửa được mọi thứ; active chỉ sửa giá/tình trạng/ghi chú/ảnh; reserved/sold không sửa. */
  async update(sellerId: string, id: string, patch: UpdateInput) {
    const item = await this.mustOwn(sellerId, id);
    if (!['draft', 'active'].includes(item.status)) throw invalidState(item.status);
    if ((patch.printing !== undefined) && item.status !== 'draft') {
      throw new AppError(409, 'card_locked', 'Không đổi được phiên bản card khi tin đã đăng');
    }
    if (patch.printing) { if (!item.card_id) throw new AppError(422, 'printing_mismatch', 'Không chọn phiên bản khi chưa gắn card'); await this.assertCardAndPrinting(item.card_id, patch.printing); }
    if (patch.note !== undefined && !item.card_id && !titleFromNote(patch.note)) throw new AppError(422, 'description_required', 'Hãy viết mô tả cho tin đăng');
    if (patch.mediaIds) await this.assertMedia(sellerId, patch.mediaIds, id);

    const set: Record<string, unknown> = { updated_at: new Date() };
    if (patch.condition) set.condition = patch.condition;
    if (patch.origin) set.origin = patch.origin;
    if (patch.price !== undefined) set.price = String(patch.price);
    if (patch.note !== undefined) { set.note = patch.note; if (!item.card_id) set.title = titleFromNote(patch.note); }
    if (patch.printing !== undefined) {
      set.printing_entry_id = patch.printing?.entryId ?? null;
      set.printing_locale = patch.printing?.locale ?? null;
      set.printing_edition = patch.printing?.edition ?? null;
    }
    await this.db.transaction().execute(async (trx) => {
      // Điều kiện trạng thái trong chính câu UPDATE: nếu tin vừa bị đặt giữ/bán thì không sửa được nữa.
      const r = await trx.updateTable('listing_items').set(set as any).where('id', '=', id).where('seller_id', '=', sellerId).where('status', 'in', ['draft', 'active']).returning('id').executeTakeFirst();
      if (!r) throw notFound();
      if (patch.mediaIds) await this.setMedia(trx, id, patch.mediaIds);
    }).catch(this.mapMediaConflict);
    return this.getOwn(sellerId, id);
  }

  /**
   * Xóa tin của chính mình: nháp, tin đang bán (giá cố định) hoặc tin đã bán thủ công.
   * KHÔNG xóa được: tin đang giữ cho người mua, tin trong phiên đấu giá, tin đã bán qua giao dịch hoặc đã có lịch sử giao dịch (giữ để đối soát uy tín/giá).
   */
  async deleteListing(sellerId: string, id: string): Promise<void> {
    const item = await this.mustOwn(sellerId, id); // 404 nếu không phải của mình
    const deletable = item.status === 'draft' || ((item.status === 'active' || item.status === 'sold') && item.channel === 'fixed');
    if (!deletable) throw new AppError(409, 'invalid_listing_state', 'Không xóa được tin đang được giữ hoặc đang nằm trong phiên đấu giá');
    if (item.status === 'sold') {
      const viaDeal = await sql`
        SELECT 1 FROM holding_items WHERE listing_id = ${id}::uuid AND released_at IS NULL
        UNION ALL SELECT 1 FROM price_trades WHERE listing_id = ${id}::uuid LIMIT 1`.execute(this.db);
      if (viaDeal.rows.length) throw new AppError(409, 'sold_via_deal', 'Tin đã bán qua giao dịch trên nền tảng nên không xóa được');
    }
    try {
      await this.db.transaction().execute(async (trx) => {
        const media = await trx.selectFrom('listing_media').select('media_id').where('item_id', '=', id).execute();
        // Điều kiện trạng thái nằm ngay trong câu DELETE: nếu tin vừa bị đặt giữ/đổi trạng thái thì không xóa
        const r = await trx.deleteFrom('listing_items').where('id', '=', id).where('seller_id', '=', sellerId).where('status', '=', item.status).executeTakeFirst();
        if (!r.numDeletedRows) throw invalidState('đã đổi trạng thái');
        if (media.length) await trx.deleteFrom('media').where('id', 'in', media.map((m) => m.media_id)).execute();
      });
    } catch (e: any) {
      if (e?.code === '23503') throw new AppError(409, 'listing_has_history', 'Tin đã có lịch sử giao dịch nên không xóa được'); // còn dòng giữ hàng/giá tham chiếu tới tin
      throw e;
    }
  }

  /** draft -> active trên một kênh. Cần ≥ 1 ảnh. Quyền L2 do guard ở controller (và đấu giá ở Bước 5) kiểm tra. */
  async publish(sellerId: string, id: string, channel: Channel = 'fixed') {
    const item = await this.mustOwn(sellerId, id);
    if (item.status !== 'draft') throw invalidState(item.status);
    const { n } = await this.db.selectFrom('listing_media').select((eb) => eb.fn.countAll<string>().as('n')).where('item_id', '=', id).executeTakeFirstOrThrow();
    if (Number(n) < 1) throw new AppError(422, 'photo_required', 'Cần ít nhất một ảnh để đăng bán');
    const r = await this.transition(id, ['draft'], 'active', { channel, published_at: new Date() }, sellerId);
    if (!r) throw invalidState('đã đổi trạng thái');
    return this.getOwn(sellerId, id);
  }

  /** active -> draft (gỡ tin). Không gỡ được khi đã bị đặt giữ/bán. */
  async unpublish(sellerId: string, id: string) {
    const item = await this.mustOwn(sellerId, id);
    if (item.status !== 'active') throw invalidState(item.status);
    const r = await this.transition(id, ['active'], 'draft', { channel: null, published_at: null }, sellerId);
    if (!r) throw invalidState('đã đổi trạng thái');
    return this.getOwn(sellerId, id);
  }

  /** active (giá cố định) -> sold: người bán tự cập nhật "đã bán" (bán ngoài nền tảng hoặc hết hàng). */
  async markSoldBySeller(sellerId: string, id: string) {
    const item = await this.mustOwn(sellerId, id);
    if (item.status !== 'active' || item.channel !== 'fixed') throw invalidState(item.status);
    const r = await this.transition(id, ['active'], 'sold', { sold_at: new Date() }, sellerId, 'fixed');
    if (!r) throw invalidState('đã đổi trạng thái');
    return this.getOwn(sellerId, id);
  }

  /**
   * sold -> active: mở bán lại. KHÔNG mở lại được tin đã bán qua giao dịch trên nền tảng (đã có đơn giữ hàng chưa giải phóng hoặc có dữ liệu giá),
   * vì sẽ gây bán trùng và làm sai lịch sử uy tín/giá.
   */
  async reopen(sellerId: string, id: string) {
    const item = await this.mustOwn(sellerId, id);
    if (item.status !== 'sold' || item.channel !== 'fixed') throw invalidState(item.status);
    const viaDeal = await sql`
      SELECT 1 FROM holding_items WHERE listing_id = ${id}::uuid AND released_at IS NULL
      UNION ALL SELECT 1 FROM price_trades WHERE listing_id = ${id}::uuid LIMIT 1`.execute(this.db);
    if (viaDeal.rows.length) throw new AppError(409, 'sold_via_deal', 'Tin đã bán qua giao dịch trên nền tảng nên không mở lại được');
    const r = await this.transition(id, ['sold'], 'active', { sold_at: null, published_at: new Date() }, sellerId, 'fixed');
    if (!r) throw invalidState('đã đổi trạng thái');
    return this.getOwn(sellerId, id);
  }

  // ---- Các chuyển trạng thái dùng bởi đấu giá / giao dịch (Bước 5–6) ----

  /**
   * Đưa nhiều tin nháp của người bán vào kênh đấu giá trong transaction của phiên: hoặc tất cả cùng thành công hoặc không cái nào.
   * Trả về số tin đã chuyển; nếu khác số yêu cầu, người gọi phải hủy transaction (tin đã bán/đang ở kênh khác/không phải của mình).
   */
  async claimForAuction(sellerId: string, ids: string[], trx: Kysely<Database>): Promise<number> {
    const r = await trx.updateTable('listing_items')
      .set({ status: 'active', channel: 'auction', published_at: new Date(), updated_at: new Date() })
      .where('id', 'in', ids).where('seller_id', '=', sellerId).where('status', '=', 'draft').returning('id').execute();
    return r.length;
  }

  /** Thẻ không có người thắng (hoặc phiên bị hủy): trả về nháp để người bán quyết định. Chỉ áp dụng cho tin đang ở kênh đấu giá. */
  async releaseFromAuction(id: string): Promise<boolean> {
    const r = await this.db.updateTable('listing_items').set({ status: 'draft', channel: null, published_at: null, updated_at: new Date() })
      .where('id', '=', id).where('status', '=', 'active').where('channel', '=', 'auction').returning('id').executeTakeFirst();
    return !!r;
  }

  /** Thông tin nội bộ tối thiểu (người bán, giá, trạng thái, kênh) cho luồng mua/giao dịch. */
  async basic(id: string) {
    const r = await this.db.selectFrom('listing_items').select(['id', 'seller_id', 'price', 'status', 'channel']).where('id', '=', id).executeTakeFirst();
    return r ? { id: r.id, sellerId: r.seller_id, price: Number(r.price), status: r.status, channel: r.channel } : null;
  }

  async mediaCounts(ids: string[]): Promise<Map<string, number>> {
    if (!ids.length) return new Map();
    const rows = await this.db.selectFrom('listing_media').select(['item_id']).where('item_id', 'in', ids).execute();
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.item_id, (m.get(r.item_id) ?? 0) + 1);
    return m;
  }

  /** active -> reserved, chỉ khi item đang ở đúng kênh. Trả false nếu ai đó đã giữ/bán trước. */
  async reserve(id: string, channel: Channel): Promise<boolean> {
    return !!(await this.transition(id, ['active'], 'reserved', {}, undefined, channel));
  }

  async release(id: string): Promise<boolean> {
    return !!(await this.transition(id, ['reserved'], 'active', {}));
  }

  async markSold(id: string): Promise<boolean> {
    return !!(await this.transition(id, ['reserved'], 'sold', { sold_at: new Date() }));
  }

  async getPublic(id: string) {
    const item = await this.db.selectFrom('listing_items').selectAll().where('id', '=', id).where('status', 'in', ['active', 'reserved', 'sold']).executeTakeFirst();
    if (!item) throw notFound();
    return this.view(item);
  }

  async getOwn(sellerId: string, id: string) {
    return this.view(await this.mustOwn(sellerId, id));
  }

  async listOwn(sellerId: string, opts: { status?: Status[]; limit: number; cursor?: { t: string; id: string } }) {
    let q = this.db.selectFrom('listing_items').selectAll().where('seller_id', '=', sellerId).orderBy('created_at', 'desc').orderBy('id', 'desc').limit(opts.limit + 1);
    if (opts.status) q = q.where('status', 'in', opts.status);
    if (opts.cursor) q = q.where(sql<boolean>`(created_at, id) < (${opts.cursor.t}::timestamptz, ${opts.cursor.id}::uuid)`);
    const rows = await q.execute();
    const page = rows.slice(0, opts.limit);
    const items = await Promise.all(page.map((r) => this.view(r)));
    const last = page.at(-1);
    return { items, nextCursor: rows.length > opts.limit && last ? { t: last.created_at.toISOString(), id: last.id } : null };
  }

  // ---- nội bộ ----

  private async transition(id: string, from: Status[], to: Status, extra: Record<string, unknown>, sellerId?: string, channel?: Channel) {
    let q = this.db.updateTable('listing_items').set({ status: to, updated_at: new Date(), ...extra } as any).where('id', '=', id).where('status', 'in', from);
    if (sellerId) q = q.where('seller_id', '=', sellerId);
    if (channel) q = q.where('channel', '=', channel);
    return q.returning('id').executeTakeFirst();
  }

  private async mustOwn(sellerId: string, id: string) {
    const r = await this.db.selectFrom('listing_items').selectAll().where('id', '=', id).where('seller_id', '=', sellerId).executeTakeFirst();
    if (!r) throw notFound(); // người khác nhận 404, không lộ sự tồn tại
    return r;
  }

  private async assertCardAndPrinting(cardId: string, p?: PrintingRef | null) {
    const card = await sql<{ id: string }>`SELECT id FROM cards WHERE id = ${cardId}::uuid`.execute(this.db);
    if (!card.rows.length) throw new AppError(422, 'card_not_found', 'Không tìm thấy card');
    if (p) {
      const r = await sql`SELECT 1 FROM printings WHERE entry_id = ${p.entryId}::uuid AND locale = ${p.locale} AND edition = ${p.edition} AND card_id = ${cardId}::uuid`.execute(this.db);
      if (!r.rows.length) throw new AppError(422, 'printing_mismatch', 'Phiên bản này không thuộc card đã chọn');
    }
  }

  private async assertMedia(sellerId: string, ids: string[], exceptItem?: string) {
    if (ids.length > MAX_PHOTOS) throw new AppError(422, 'too_many_photos', `Tối đa ${MAX_PHOTOS} ảnh`);
    if (new Set(ids).size !== ids.length) throw new AppError(422, 'duplicate_photo', 'Ảnh bị trùng');
    for (const id of ids) await this.media.assertReady(sellerId, id, 'listing');
    const used = await this.db.selectFrom('listing_media').select(['media_id', 'item_id']).where('media_id', 'in', ids).execute();
    if (used.some((u) => u.item_id !== exceptItem)) throw new AppError(409, 'media_in_use', 'Ảnh đã được dùng cho tin khác');
  }

  private async setMedia(trx: Kysely<Database>, itemId: string, ids: string[]) {
    await trx.deleteFrom('listing_media').where('item_id', '=', itemId).execute();
    if (ids.length) await trx.insertInto('listing_media').values(ids.map((m, i) => ({ item_id: itemId, position: i, media_id: m }))).execute();
  }

  private mapMediaConflict = (e: any): never => {
    if (e?.code === '23505' && String(e.constraint).includes('media_id')) throw new AppError(409, 'media_in_use', 'Ảnh đã được dùng cho tin khác');
    throw e;
  };

  private async view(item: { id: string; seller_id: string; card_id: string | null; title: string; printing_entry_id: string | null; printing_locale: string | null; printing_edition: string | null; condition: string; origin: string; price: string; note: string; status: string; channel: string | null; created_at: Date; published_at: Date | null }) {
    const [card, printing, photos, seller] = await Promise.all([
      item.card_id
        ? sql<{ id: string; name_en: string; card_type: string; attribute: string | null; level: number | null }>`SELECT id, name_en, card_type, attribute, level FROM cards WHERE id = ${item.card_id}::uuid`.execute(this.db)
        : null,
      item.printing_entry_id
        ? sql<{ set_code: string | null; rarity: string | null }>`SELECT set_code, rarity FROM printings WHERE entry_id = ${item.printing_entry_id}::uuid AND locale = ${item.printing_locale} AND edition = ${item.printing_edition}`.execute(this.db)
        : null,
      this.db.selectFrom('listing_media').select(['media_id', 'position']).where('item_id', '=', item.id).orderBy('position').execute(),
      sql<{ username: string; display_name: string }>`SELECT username, display_name FROM users WHERE id = ${item.seller_id}::uuid`.execute(this.db),
    ]);
    const ids = photos.map((p) => p.media_id);
    const [urls, thumbs] = await Promise.all([this.media.publicUrls(ids), this.media.thumbUrls(ids)]);
    return {
      id: item.id,
      status: item.status,
      channel: item.channel,
      condition: item.condition,
      origin: item.origin,
      price: Number(item.price),
      note: item.note,
      title: item.title || card?.rows[0]?.name_en || '',
      card: card?.rows[0] ?? null,
      printing: item.printing_entry_id ? { entryId: item.printing_entry_id, locale: item.printing_locale, edition: item.printing_edition, setCode: printing?.rows[0]?.set_code ?? null, rarity: printing?.rows[0]?.rarity ?? null } : null,
      photos: photos.map((p) => ({ mediaId: p.media_id, url: urls.get(p.media_id) ?? null, thumbUrl: thumbs.get(p.media_id) ?? null })),
      seller: seller.rows[0] ? { username: seller.rows[0].username, displayName: seller.rows[0].display_name } : null,
      publishedAt: item.published_at,
      createdAt: item.created_at,
    };
  }
}
