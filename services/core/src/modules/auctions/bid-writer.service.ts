import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { Kysely, sql } from 'kysely';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { REDIS_A } from '../../redis/redis.module';
import { keys } from './auction-engine.service';

const GROUP = 'pg-writer';
export const DEAD_STREAM = 'bids:dead';
const MIN_IDLE_MS = 60_000;
const NEW_ACCOUNT_AMOUNT = 500_000;

type Entry = [id: string, fields: string[]];
const toObj = (f: string[]) => { const o: Record<string, string> = {}; for (let i = 0; i < f.length; i += 2) o[f[i]] = f[i + 1]; return o; };

/**
 * Consumer Stream -> PG. At-least-once: ghi `INSERT ... ON CONFLICT (bid_id) DO NOTHING` rồi mới XACK, nên mất worker giữa
 * chừng chỉ khiến entry được xử lý lại (idempotent). Entry bị bỏ dở của consumer đã chết được nhận lại bằng XAUTOCLAIM.
 */
@Injectable()
export class BidWriter {
  private readonly log = new Logger('BidWriter');
  private groupReady = false;
  readonly consumer = `w-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;

  constructor(@Inject(DB) private readonly db: Kysely<Database>, @Inject(REDIS_A) private readonly redis: Redis) {}

  async ensureGroup() {
    if (this.groupReady) return;
    try { await this.redis.xgroup('CREATE', keys.stream, GROUP, '0', 'MKSTREAM'); } catch (e: any) { if (!String(e.message).includes('BUSYGROUP')) throw e; }
    this.groupReady = true;
  }

  /** Xử lý một lô (entry mới + entry bị bỏ dở). Trả về số entry đã ghi. */
  async processBatch(opts: { blockMs?: number; count?: number; minIdleMs?: number } = {}): Promise<number> {
    await this.ensureGroup();
    const count = opts.count ?? 200;
    let entries: Entry[] = [];
    // 1) nhận lại entry của consumer đã chết (không ack quá lâu)
    const claimed = (await (this.redis as any).xautoclaim(keys.stream, GROUP, this.consumer, opts.minIdleMs ?? MIN_IDLE_MS, '0-0', 'COUNT', count)) as [string, Entry[]];
    entries = (claimed[1] ?? []).filter((e) => e && e[1]);
    // 2) entry mới
    if (entries.length < count) {
      const args: (string | number)[] = ['GROUP', GROUP, this.consumer, 'COUNT', count - entries.length];
      if (opts.blockMs) args.push('BLOCK', opts.blockMs);
      args.push('STREAMS', keys.stream, '>');
      const r = (await (this.redis as any).xreadgroup(...args)) as [string, Entry[]][] | null;
      if (r) entries.push(...r[0][1]);
    }
    if (!entries.length) return 0;
    await this.write(entries);
    const ids = entries.map((e) => e[0]);
    await this.redis.xack(keys.stream, GROUP, ...ids);
    await this.redis.xdel(keys.stream, ...ids); // giữ Stream nhỏ: entry đã bền trong PG
    return entries.length;
  }

  /** Xử lý cho tới khi hết (dùng khi chốt phiên và trong test). */
  async drain(maxMs = 10_000): Promise<number> {
    const t0 = Date.now();
    let total = 0;
    for (;;) {
      const n = await this.processBatch({ minIdleMs: 0 });
      total += n;
      if (n === 0 || Date.now() - t0 > maxMs) return total;
    }
  }

  /**
   * Ghi cả lô; nếu lỗi thì thử từng entry. Entry lỗi VĨNH VIỄN (vi phạm ràng buộc/dữ liệu sai, vd. lot không tồn tại) được chuyển
   * sang dead-letter để không chặn các bid khác; lỗi TẠM THỜI (mất kết nối PG) được ném lại để cả lô thử lại sau.
   */
  private async write(entries: Entry[]) {
    try { return await this.writeAll(entries); } catch (e) { if (entries.length === 1 && !this.permanent(e)) throw e; }
    for (const en of entries) {
      try { await this.writeAll([en]); } catch (e) {
        if (!this.permanent(e)) throw e;
        await this.deadLetter(en, e);
      }
    }
  }

  private permanent(e: any): boolean {
    const c = String(e?.code ?? '');
    return c.startsWith('22') || c.startsWith('23'); // 22: dữ liệu sai, 23: vi phạm ràng buộc toàn vẹn
  }

  private async deadLetter([id, fields]: Entry, e: any) {
    this.log.error(`bid không ghi được vào PG, chuyển dead-letter: entry=${id} lỗi=${e?.message}`);
    await this.redis.xadd(DEAD_STREAM, '*', 'entry', id, 'error', String(e?.message ?? e).slice(0, 300), ...fields);
  }

  /** Các bid đã nhận (ack) nhưng không ghi được vào PG: cần người xử lý. */
  async deadLetters(limit = 50): Promise<Record<string, string>[]> {
    return (await this.redis.xrange(DEAD_STREAM, '-', '+', 'COUNT', limit)).map(([id, f]) => ({ id, ...toObj(f) }));
  }

  private async writeAll(entries: Entry[]) {
    const rows = entries.map(([, f]) => toObj(f));
    await this.db.transaction().execute(async (trx) => {
      for (const r of rows) {
        const ins = await trx.insertInto('bids').values({
          bid_id: r.bid, lot_id: r.lot, user_id: r.user, amount: r.amount, seq: Number(r.seq), created_at: new Date(Number(r.ts)), ip: r.ip || null,
        }).onConflict((oc) => oc.column('bid_id').doNothing()).returning('id').executeTakeFirst();
        if (r.ext === '1' || Number(r.ext_count) > 0) {
          // ends_at/ext_count chỉ tăng: xử lý lại hoặc sai thứ tự cũng không làm lùi hạn chót
          await sql`UPDATE auction_lots SET ends_at = GREATEST(ends_at, to_timestamp(${Number(r.ends_at)} / 1000.0)), ext_count = GREATEST(ext_count, ${Number(r.ext_count)}) WHERE id = ${r.lot}::uuid`.execute(trx);
        }
        if (ins) await this.flag(trx, ins.id, r);
      }
    });
  }

  /** Cờ nghi shill bid; chỉ để moderator xem xét, không tự động chặn. */
  private async flag(trx: Kysely<Database>, bidRowId: string, r: Record<string, string>) {
    const flags: string[] = [];
    const u = await sql<{ age_h: number }>`SELECT extract(epoch FROM now() - created_at) / 3600 AS age_h FROM users WHERE id = ${r.user}::uuid`.execute(trx);
    if (u.rows[0] && Number(u.rows[0].age_h) < 48 && Number(r.amount) >= NEW_ACCOUNT_AMOUNT) flags.push('new_account_high_bid');
    if (r.ip) {
      const shared = await sql`SELECT 1 FROM bids WHERE lot_id = ${r.lot}::uuid AND ip = ${r.ip}::inet AND user_id <> ${r.user}::uuid LIMIT 1`.execute(trx);
      if (shared.rows.length) flags.push('shared_ip');
      const seller = await sql`SELECT 1 FROM auction_lots l JOIN auctions a ON a.id = l.auction_id JOIN refresh_tokens t ON t.user_id = a.seller_id
        WHERE l.id = ${r.lot}::uuid AND t.ip = ${r.ip}::inet AND t.created_at > now() - interval '30 days' LIMIT 1`.execute(trx);
      if (seller.rows.length) flags.push('seller_ip');
    }
    if (flags.length) await sql`UPDATE bids SET flags = ${flags}::text[] WHERE id = ${bidRowId}::bigint`.execute(trx);
  }
}
