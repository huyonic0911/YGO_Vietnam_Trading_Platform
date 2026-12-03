import { Inject, Injectable, Logger } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { DB } from '../../db/db.module';
import { Database } from '../../db/schema';
import { HoldingService } from '../deals/holding.service';
import { ListingsService } from '../listings/listings.service';
import { EventsService } from '../realtime/events.service';
import { AuctionEngine, keys } from './auction-engine.service';
import { AuctionsService } from './auctions.service';
import { BidWriter } from './bid-writer.service';

export type CloseOutcome = 'closed' | 'already_closed' | 'not_due' | 'waiting_drain' | 'mismatch' | 'missing';

/**
 * Chốt lot. Mọi bước idempotent nên gọi lại bao nhiêu lần (kể cả sau khi worker chết giữa chừng) cũng an toàn:
 *  1) đọc lại `ends_at` từ Redis (soft-close có thể đã dời hạn), 2) chuyển `closing` (từ chối bid mới),
 *  3) chờ Stream drain về PG, 4) winner tính TỪ PG rồi đối chiếu Redis, 5) ghi kết quả + chuyển trạng thái thẻ.
 */
@Injectable()
export class AuctionCloser {
  private readonly log = new Logger('AuctionCloser');
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    private readonly engine: AuctionEngine,
    private readonly writer: BidWriter,
    private readonly auctions: AuctionsService,
    private readonly listings: ListingsService,
    private readonly events: EventsService,
    private readonly holding: HoldingService,
  ) {}

  /** Một nhịp của worker: mở phiên tới giờ, chốt các lot tới hạn. Gọi mỗi ~500 ms. */
  async tick(): Promise<{ opened: number; closed: number }> {
    const opened = await this.auctions.openDue();
    let closed = 0;
    for (const id of await this.engine.dueLots(await this.engine.serverTimeMs())) {
      if ((await this.closeLot(id)) === 'closed') closed++;
    }
    return { opened, closed };
  }

  /**
   * Lưới an toàn (chạy mỗi 30 giây): không bao giờ để kẹt phiên dù Redis mất dữ liệu hay worker chết.
   * Lot live/closing quá hạn trong PG -> dựng lại Redis nếu thiếu rồi chốt; lot đã đóng trong PG mà Redis chưa đóng -> đồng bộ.
   */
  async reconcile(graceMs = 5_000): Promise<{ checked: number; closed: number }> {
    await this.auctions.openDue();
    const lots = await this.db.selectFrom('auction_lots').select(['id', 'status']).where('status', 'in', ['live', 'closing'])
      .where('ends_at', '<', new Date(Date.now() - graceMs)).limit(200).execute();
    let closed = 0;
    for (const l of lots) {
      if ((await this.closeLot(l.id)) === 'closed') closed++;
    }
    // Lot live còn hạn nhưng thiếu trong Redis (mất dữ liệu): dựng lại để bid vẫn nhận được
    const live = await this.db.selectFrom('auction_lots').select('id').where('status', '=', 'live').limit(500).execute();
    for (const l of live) await this.auctions.ensureInRedis(l.id);
    // Hạn chót phải có trong ZSET (mất ZSET thì lot không bao giờ được chốt đúng giờ)
    const pipeline = this.engine.client.pipeline();
    for (const l of live) {
      const st = await this.engine.state(l.id);
      if (st?.status === 'live') pipeline.zadd(keys.deadlines, 'NX', st.endsAt, l.id);
    }
    await pipeline.exec();
    return { checked: lots.length, closed };
  }

  async closeLot(lotId: string): Promise<CloseOutcome> {
    const lockKey = `lotclose:${lotId}`;
    if ((await this.engine.client.set(lockKey, '1', 'PX', 60_000, 'NX')) !== 'OK') return 'not_due'; // worker khác đang chốt
    try {
      return await this.doClose(lotId);
    } finally {
      await this.engine.client.del(lockKey);
    }
  }

  private async doClose(lotId: string): Promise<CloseOutcome> {
    const lot = await this.db.selectFrom('auction_lots').selectAll().where('id', '=', lotId).executeTakeFirst();
    if (!lot) return 'missing';
    if (lot.status === 'closed') { await this.engine.markClosed(lotId); await this.settleListing(lotId); return 'already_closed'; }
    if (lot.status === 'cancelled' || lot.status === 'scheduled') return 'missing';

    await this.auctions.ensureInRedis(lotId); // Redis mất dữ liệu: dựng lại trước khi chốt
    const snap = await this.engine.beginClose(lotId);
    if (snap.s === 'not_due') return 'not_due';
    if (snap.s === 'missing') return 'missing';
    if (snap.s === 'closed' || snap.s === 'cancelled') { await this.finalizeFromPg(lotId); return 'already_closed'; }

    await this.db.updateTable('auction_lots').set({ status: 'closing' }).where('id', '=', lotId).where('status', '=', 'live').execute();
    if (!(await this.auctions.drainAndWait(lotId))) return 'waiting_drain'; // lot ở lại trạng thái closing, nhịp sau thử lại

    const win = await this.db.selectFrom('bids').select(['bid_id', 'user_id', 'amount']).where('lot_id', '=', lotId).where('voided_at', 'is', null)
      .orderBy('amount', 'desc').orderBy('seq', 'asc').limit(1).executeTakeFirst();
    const redisHasLeader = !!snap.leader;
    const agrees = win ? snap.leader === win.user_id && snap.price === Number(win.amount) : !redisHasLeader;
    if (!agrees) {
      const reason = `Redis(leader=${snap.leader || '-'}, price=${snap.price}) lệch PG(winner=${win?.user_id ?? '-'}, price=${win?.amount ?? '-'})`;
      this.log.error(`LỆCH lot ${lotId}: ${reason}`);
      await this.db.updateTable('auction_lots').set({ needs_review: true, review_reason: reason }).where('id', '=', lotId).execute();
      return 'mismatch'; // dừng để xử lý tay, không chốt
    }

    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto('auction_results').values({ lot_id: lotId, outcome: win ? 'sold' : 'no_bids', winner_id: win?.user_id ?? null, price: win?.amount ?? null, bid_id: win?.bid_id ?? null })
        .onConflict((oc) => oc.column('lot_id').doNothing()).execute();
      await trx.updateTable('auction_lots').set({ status: 'closed' }).where('id', '=', lotId).execute();
    });
    await this.finalizeFromPg(lotId);
    return 'closed';
  }

  /** Phần sau khi PG đã ghi kết quả: trạng thái thẻ, Redis, trạng thái phiên, thông báo realtime. Idempotent. */
  private async finalizeFromPg(lotId: string) {
    await this.engine.markClosed(lotId);
    await this.settleListing(lotId);
    const lot = await this.db.selectFrom('auction_lots').select(['auction_id']).where('id', '=', lotId).executeTakeFirstOrThrow();
    const open = await this.db.selectFrom('auction_lots').select('id').where('auction_id', '=', lot.auction_id).where('status', 'not in', ['closed', 'cancelled']).executeTakeFirst();
    if (!open) await this.db.updateTable('auctions').set({ status: 'closed', closed_at: new Date() }).where('id', '=', lot.auction_id).where('status', '=', 'live').execute();
    const res = await this.db.selectFrom('auction_results').select(['outcome', 'price']).where('lot_id', '=', lotId).executeTakeFirst();
    await this.events.publishChannel(`auction:${lot.auction_id}`, { t: 'lot', lot: lotId, status: 'closed', outcome: res?.outcome, price: res?.price ? Number(res.price) : 0 });
  }

  /** Có người thắng: thẻ chuyển sang reserved (giữ chỗ cho giao dịch ở Bước 6). Không có: thẻ về nháp. */
  private async settleListing(lotId: string) {
    const r = await sql<{ listing_id: string; outcome: string }>`SELECT l.listing_id, r.outcome FROM auction_lots l JOIN auction_results r ON r.lot_id = l.id WHERE l.id = ${lotId}::uuid`.execute(this.db);
    const row = r.rows[0];
    if (!row) return;
    if (row.outcome === 'sold') {
      await this.listings.reserve(row.listing_id, 'auction');
      // Thẻ thắng vào holding của cặp (người thắng, người bán): gom tổng tiền + phí ship, thông báo cho cả hai. Idempotent theo thẻ.
      const w = await sql<any>`SELECT r.winner_id, r.price, a.seller_id, a.shipping_fee, l.id AS lot_id FROM auction_results r JOIN auction_lots l ON l.id = r.lot_id JOIN auctions a ON a.id = l.auction_id WHERE r.lot_id = ${lotId}::uuid`.execute(this.db);
      const x = w.rows[0];
      if (x) await this.holding.addItem({ buyerId: x.winner_id, sellerId: x.seller_id, listingId: row.listing_id, price: Number(x.price), source: 'auction', sourceRef: x.lot_id, shippingFee: Number(x.shipping_fee) });
    }
    else await this.listings.releaseFromAuction(row.listing_id);
  }
}
