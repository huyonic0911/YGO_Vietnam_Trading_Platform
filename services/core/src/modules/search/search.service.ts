import { Inject, Injectable } from '@nestjs/common';
import { Kysely, RawBuilder, sql } from 'kysely';
import { AppError } from '../../common/app-error';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { MediaService } from '../media/media.service';

export type Sort = 'new' | 'price_asc' | 'price_desc';
export interface ListingQuery {
  q?: string; type?: string; attribute?: string; level?: number; rarity?: string; condition?: string;
  minPrice?: number; maxPrice?: number; seller?: string; sort: Sort; limit: number; cursor?: string;
}

/** Escape ký tự đặc biệt của LIKE để dữ liệu người dùng không thành wildcard. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Điều kiện khớp tên card (không phân biệt hoa thường/dấu; chứa chuỗi con HOẶC gần giống để chịu lỗi gõ). */
const nameMatches = (cardIdExpr: RawBuilder<unknown>, q: string) => sql<boolean>`EXISTS (
  SELECT 1 FROM card_texts ct WHERE ct.card_id = ${cardIdExpr}
    AND (ygo_norm(ct.name) LIKE ${'%' + likeEscape(q) + '%'} ESCAPE '\\' OR ygo_norm(ct.name) % ygo_norm(${q})))`;

/**
 * Phía đọc: truy vấn chỉ-đọc xuyên bảng catalog và tin đăng (đây là mục đích của module search). Không ghi dữ liệu.
 */
@Injectable()
export class SearchService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>, private readonly media: MediaService) {}

  /** Tìm card trong catalog (để chọn card khi đăng bán). Xếp theo độ giống tên. */
  async cards(q: string, limit: number) {
    const norm = q.trim();
    const r = await sql<{ id: string; name_en: string; card_type: string; attribute: string | null; level: number | null; score: number }>`
      SELECT c.id, c.name_en, c.card_type, c.attribute, c.level, max(similarity(ygo_norm(ct.name), ygo_norm(${norm}))) AS score
      FROM cards c JOIN card_texts ct ON ct.card_id = c.id
      WHERE ygo_norm(ct.name) LIKE ${'%' + likeEscape(norm) + '%'} ESCAPE '\\' OR ygo_norm(ct.name) % ygo_norm(${norm})
      GROUP BY c.id ORDER BY score DESC, c.name_en LIMIT ${limit}`.execute(this.db);
    return r.rows.map(({ score, ...c }) => c);
  }

  async printings(cardId: string) {
    const r = await sql<{ entry_id: string; locale: string; edition: string; set_code: string | null; rarity: string | null; set_name: string | null }>`
      SELECT p.entry_id, p.locale, p.edition, p.set_code, p.rarity, s.name_en AS set_name
      FROM printings p JOIN sets s ON s.id = p.set_id WHERE p.card_id = ${cardId}::uuid
      ORDER BY s.date NULLS LAST, p.set_code NULLS LAST LIMIT 500`.execute(this.db);
    return r.rows.map((p) => ({ entryId: p.entry_id, locale: p.locale, edition: p.edition, setCode: p.set_code, rarity: p.rarity, setName: p.set_name }));
  }

  /** Tìm tin đang bán, phân trang keyset (ổn định khi dữ liệu đổi, không dùng OFFSET). */
  async listings(p: ListingQuery) {
    const cur = this.decodeCursor(p.cursor, p.sort);
    const where: RawBuilder<unknown>[] = [sql`li.status = 'active'`, sql`li.channel = 'fixed'`]; // tin trong phiên đấu giá không hiện ở Chợ
    if (p.q) where.push(sql`(${nameMatches(sql`li.card_id`, p.q)} OR ygo_norm(li.title) LIKE ${'%' + likeEscape(p.q) + '%'} ESCAPE '\\')`);
    if (p.type) where.push(sql`c.card_type = ${p.type}`);
    if (p.attribute) where.push(sql`c.attribute = ${p.attribute}`);
    if (p.level !== undefined) where.push(sql`c.level = ${p.level}`);
    if (p.rarity) where.push(sql`pr.rarity = ${p.rarity}`);
    if (p.condition) where.push(sql`li.condition = ${p.condition}`);
    if (p.minPrice !== undefined) where.push(sql`li.price >= ${p.minPrice}`);
    if (p.maxPrice !== undefined) where.push(sql`li.price <= ${p.maxPrice}`);
    if (p.seller) where.push(sql`u.username = ${p.seller.toLowerCase()}`);
    if (cur) {
      where.push(
        p.sort === 'new' ? sql`(li.published_at, li.id) < (${cur.v}::timestamptz, ${cur.id}::uuid)`
        : p.sort === 'price_asc' ? sql`(li.price, li.id) > (${cur.v}::bigint, ${cur.id}::uuid)`
        : sql`(li.price, li.id) < (${cur.v}::bigint, ${cur.id}::uuid)`,
      );
    }
    const order = p.sort === 'new' ? sql`li.published_at DESC, li.id DESC` : p.sort === 'price_asc' ? sql`li.price ASC, li.id ASC` : sql`li.price DESC, li.id DESC`;

    const r = await sql<any>`
      SELECT li.id, li.price, li.condition, li.origin, li.published_at, c.id AS card_id, li.title, li.note, c.name_en, c.card_type, c.attribute, c.level,
             pr.set_code, pr.rarity, u.username,
             (SELECT lm.media_id FROM listing_media lm WHERE lm.item_id = li.id AND lm.position = 0) AS photo_id
      FROM listing_items li
      LEFT JOIN cards c ON c.id = li.card_id
      JOIN users u ON u.id = li.seller_id AND u.status = 'active'
      LEFT JOIN printings pr ON pr.entry_id = li.printing_entry_id AND pr.locale = li.printing_locale AND pr.edition = li.printing_edition
      WHERE ${sql.join(where, sql` AND `)}
      ORDER BY ${order} LIMIT ${p.limit + 1}`.execute(this.db);

    const page = r.rows.slice(0, p.limit);
    const thumbs = await this.media.thumbUrls(page.map((x: any) => x.photo_id).filter(Boolean));
    const last = page.at(-1);
    return {
      items: page.map((x: any) => ({
        id: x.id, price: Number(x.price), condition: x.condition, origin: x.origin, publishedAt: x.published_at,
        title: x.title || x.name_en || '',
        card: x.card_id ? { id: x.card_id, name: x.name_en, type: x.card_type, attribute: x.attribute, level: x.level } : null,
        printing: x.set_code || x.rarity ? { setCode: x.set_code, rarity: x.rarity } : null,
        seller: { username: x.username },
        thumbUrl: x.photo_id ? thumbs.get(x.photo_id) ?? null : null,
      })),
      nextCursor: r.rows.length > p.limit && last ? this.encodeCursor(p.sort, p.sort === 'new' ? new Date(last.published_at).toISOString() : String(last.price), last.id) : null,
    };
  }

  private encodeCursor(sort: Sort, v: string, id: string) {
    return Buffer.from(JSON.stringify({ s: sort, v, id })).toString('base64url');
  }

  private decodeCursor(raw: string | undefined, sort: Sort): { v: string; id: string } | null {
    if (!raw) return null;
    try {
      const c = JSON.parse(Buffer.from(raw, 'base64url').toString());
      const okId = typeof c.id === 'string' && /^[0-9a-f-]{36}$/i.test(c.id);
      const okV = typeof c.v === 'string' && (sort === 'new' ? !Number.isNaN(Date.parse(c.v)) : /^\d{1,12}$/.test(c.v));
      if (c.s === sort && okId && okV) return { v: c.v, id: c.id };
    } catch { /* rơi xuống lỗi bên dưới */ }
    throw new AppError(422, 'invalid_cursor', 'Con trỏ phân trang không hợp lệ hoặc không khớp kiểu sắp xếp');
  }
}
