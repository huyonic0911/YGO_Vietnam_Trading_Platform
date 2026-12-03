import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { Kysely, sql } from 'kysely';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { REDIS_B } from '../../redis/redis.module';

export const PRICE = { outlierFactor: 10, outlierMinTrades: 5, lowDataTrades: 5, cacheSec: 60 };
export interface KeyParts { cardId: string; entryId?: string | null; locale?: string | null; edition?: string | null; condition: string }

/** Khóa chuỗi giá: card + phiên bản in (nếu biết) + tình trạng. KHÔNG phải riêng tên card (xem catalog_setup.md). */
export const priceKey = (k: KeyParts) => [k.cardId, k.entryId ?? '-', k.locale ?? '-', k.edition ?? '-', k.condition].join('|');

/**
 * Giá giao dịch: CHỈ deal `completed` (đủ hai xác nhận) mới có `price_trades`. Giao dịch bị void/tranh chấp bị loại (`excluded`),
 * giao dịch lệch bất thường so với trung vị cũng bị loại tự động. Nến ngày được dựng lại từ các trade chưa bị loại nên luôn nhất quán.
 */
@Injectable()
export class PricesService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>, @Inject(REDIS_B) private readonly redis: Redis) {}

  /** Ghi các trade của một deal đã hoàn tất (idempotent: chạy lại không tạo trùng). */
  async recordDeal(dealId: string): Promise<number> {
    const d = await this.db.selectFrom('deals').select(['id', 'status', 'completed_at', 'group_id']).where('id', '=', dealId).executeTakeFirst();
    if (!d || d.status !== 'completed' || !d.completed_at) return 0;
    const items = await sql<any>`
      SELECT hi.listing_id, hi.price, li.card_id, li.condition, li.printing_entry_id, li.printing_locale, li.printing_edition
      FROM holding_items hi JOIN listing_items li ON li.id = hi.listing_id WHERE hi.group_id = ${d.group_id}::uuid AND hi.released_at IS NULL`.execute(this.db);
    let n = 0;
    for (const it of items.rows) {
      if (!it.card_id) continue; // tin đăng tự do (không gắn card) không có giá tham chiếu
      const key = priceKey({ cardId: it.card_id, entryId: it.printing_entry_id, locale: it.printing_locale, edition: it.printing_edition, condition: it.condition });
      const reason = await this.outlierReason(key, Number(it.price));
      const ins = await this.db.insertInto('price_trades').values({
        deal_id: dealId, listing_id: it.listing_id, price_key: key, card_id: it.card_id, condition: it.condition, price: String(it.price), traded_at: d.completed_at,
        excluded: !!reason, excluded_reason: reason,
      }).onConflict((oc) => oc.columns(['deal_id', 'listing_id']).doNothing()).returning('id').executeTakeFirst();
      if (ins) { n++; await this.rebuildCandle(key, d.completed_at); }
    }
    return n;
  }

  /** Loại giao dịch lệch hơn `outlierFactor` lần so với trung vị của các trade gần nhất (cần đủ dữ liệu mới áp dụng). */
  private async outlierReason(key: string, price: number): Promise<string | null> {
    const r = await sql<{ med: string | null; n: string }>`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY price) AS med, count(*) AS n
      FROM (SELECT price FROM price_trades WHERE price_key = ${key} AND excluded = false ORDER BY traded_at DESC LIMIT 10) t`.execute(this.db);
    const row = r.rows[0];
    if (!row?.med || Number(row.n) < PRICE.outlierMinTrades) return null;
    const med = Number(row.med);
    return price > med * PRICE.outlierFactor || price < med / PRICE.outlierFactor ? 'outlier' : null;
  }

  /** Dựng lại nến một ngày từ các trade chưa bị loại; không còn trade nào thì xóa nến. */
  async rebuildCandle(key: string, when: Date): Promise<void> {
    const day = when.toISOString().slice(0, 10);
    const r = await sql<{ o: string; h: string; l: string; c: string; v: string }>`
      SELECT (array_agg(price ORDER BY traded_at ASC, id ASC))[1] AS o, max(price) AS h, min(price) AS l,
             (array_agg(price ORDER BY traded_at DESC, id DESC))[1] AS c, count(*) AS v
      FROM price_trades WHERE price_key = ${key} AND excluded = false AND (traded_at AT TIME ZONE 'UTC')::date = ${day}::date`.execute(this.db);
    const x = r.rows[0];
    if (!x || Number(x.v) === 0) await this.db.deleteFrom('price_candles_daily').where('price_key', '=', key).where('day', '=', day as any).execute();
    else await sql`INSERT INTO price_candles_daily (price_key, day, open, high, low, close, volume) VALUES (${key}, ${day}::date, ${x.o}, ${x.h}, ${x.l}, ${x.c}, ${Number(x.v)})
      ON CONFLICT (price_key, day) DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close, volume = EXCLUDED.volume`.execute(this.db);
    // Vô hiệu cache bằng cách tăng phiên bản của khóa (mọi cache theo `days` khác nhau đều mất hiệu lực, không cần SCAN).
    await this.redis.incr(`price:ver:${key}`).catch(() => undefined);
  }

  /** Loại mọi trade của deal khỏi giá (void/tranh chấp) và dựng lại các nến bị ảnh hưởng. */
  async excludeDeal(dealId: string, reason: string): Promise<void> {
    const rows = await this.db.updateTable('price_trades').set({ excluded: true, excluded_reason: reason }).where('deal_id', '=', dealId).where('excluded', '=', false).returning(['price_key', 'traded_at']).execute();
    for (const r of rows) await this.rebuildCandle(r.price_key, r.traded_at);
  }

  /** Nến ngày + số trade trong cửa sổ; `lowData` khi ít hơn 5 trade (frontend gắn nhãn "dữ liệu ít"). Cache ngắn hạn ở Redis-B. */
  async candles(key: string, days: number) {
    const ver = (await this.redis.get(`price:ver:${key}`).catch(() => null)) ?? '0';
    const ck = `price:${key}:v${ver}:${days}`;
    const hit = await this.redis.get(ck).catch(() => null);
    if (hit) return JSON.parse(hit);
    const rows = await this.db.selectFrom('price_candles_daily').select(['day', 'open', 'high', 'low', 'close', 'volume']).where('price_key', '=', key)
      .where('day', '>=', sql<any>`current_date - ${days}::int`).orderBy('day').execute();
    const trades = rows.reduce((n, r) => n + r.volume, 0);
    const out = { key, days, lowData: trades < PRICE.lowDataTrades, trades, candles: rows.map((r) => ({ day: typeof r.day === 'string' ? r.day : (r.day as unknown as Date).toISOString().slice(0, 10), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), volume: r.volume })) };
    await this.redis.set(ck, JSON.stringify(out), 'EX', PRICE.cacheSec).catch(() => undefined);
    return out;
  }
}
