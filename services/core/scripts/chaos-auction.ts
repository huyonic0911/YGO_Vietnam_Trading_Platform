/**
 * Kịch bản hỗn loạn cho engine đấu giá (task 5.10). Chạy trong container; BÊN NGOÀI sẽ `docker kill -s KILL ygo_redis_a` giữa chừng.
 *   CH_USERS=100 CH_SECONDS=35 CH_PAUSE_WRITER_AT=12 CH_PAUSE_WRITER_FOR=6 pnpm exec ts-node scripts/chaos-auction.ts
 *
 * Bất biến được kiểm tra sau khi hệ thống phục hồi:
 *  1) mọi bid đã được ack cho client đều có trong PG (không mất bid đã ack);
 *  2) seq trong PG liên tục 1..K, không trùng;
 *  3) bid_count Redis = số dòng PG; giá/người dẫn đầu Redis = bid hợp lệ cao nhất trong PG;
 *  4) chốt phiên cho đúng MỘT kết quả, winner khớp PG.
 * Mỗi bid dùng bid_id riêng và được gửi lại (cùng bid_id) khi lỗi kết nối => kiểm tra luôn idempotency xuyên sự cố.
 */
import { NestFactory } from '@nestjs/core';
import { randomUUID } from 'crypto';
import { sql } from 'kysely';
import { AppModule } from '../src/app.module';
import { DB } from '../src/db/db.module';
import { AuctionCloser } from '../src/modules/auctions/auction-closer.service';
import { AuctionEngine, keys } from '../src/modules/auctions/auction-engine.service';
import { AuctionsService } from '../src/modules/auctions/auctions.service';
import { BidWriter } from '../src/modules/auctions/bid-writer.service';
import { ListingsService } from '../src/modules/listings/listings.service';

const USERS = Number(process.env.CH_USERS ?? 100);
const SECONDS = Number(process.env.CH_SECONDS ?? 35);
const PAUSE_AT = Number(process.env.CH_PAUSE_WRITER_AT ?? 12);
const PAUSE_FOR = Number(process.env.CH_PAUSE_WRITER_FOR ?? 6);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const db = app.get<any>(DB);
  const engine = app.get(AuctionEngine), writer = app.get(BidWriter), closer = app.get(AuctionCloser), auctions = app.get(AuctionsService), listings = app.get(ListingsService);

  // --- dữ liệu ---
  const run = randomUUID().slice(0, 8);
  const seller = randomUUID();
  const bidders = Array.from({ length: USERS }, () => randomUUID());
  await sql`INSERT INTO users (id, username, display_name) SELECT u, 'ch_' || ${run} || '_' || row_number() OVER (), 'Chaos' FROM unnest(${[seller, ...bidders]}::uuid[]) AS u`.execute(db);
  const card = randomUUID();
  await sql`INSERT INTO cards (id, card_type, name_en) VALUES (${card}::uuid, 'monster', ${'Chaos ' + run})`.execute(db);
  const media = randomUUID();
  await db.insertInto('media').values({ id: media, owner_id: seller, purpose: 'listing', status: 'ready', declared_type: 'image/jpeg', declared_size: '1', quarantine_key: 'q', public_key: `listing/${media}.webp`, thumb_key: `listing/${media}_t.webp`, width: 1, height: 1, size: '1', expires_at: new Date(Date.now() + 3.6e6) }).execute();
  const draft = await listings.createDraft(seller, { cardId: card, condition: 'NM', price: 5000, mediaIds: [media] });
  const a = await auctions.create(seller, { title: 'chaos', endsAt: new Date(Date.now() + 3 * 3600_000), softClose: { windowSec: 0, extSec: 0, maxExt: 0 }, lots: [{ listingId: draft.id, startPrice: 10_000, step: 1_000 }] });
  const lotId: string = a.lots[0].id;
  console.log(`lot=${lotId} người bid=${USERS} thời lượng=${SECONDS}s`);

  // --- phát tải ---
  const acked = new Map<string, { seq: number; price: number }>();
  const stats = { attempts: 0, ok: 0, tooLow: 0, leading: 0, connErrors: 0, retriesExhausted: 0 };
  let stop = false;
  let writerPaused = false;

  const bidder = async (uid: string) => {
    let known = 10_000;
    while (!stop) {
      const bidId = randomUUID();
      const amount = known + 1_000 * (1 + Math.floor(Math.random() * 3));
      stats.attempts++;
      let result: any = null;
      for (let attempt = 0; attempt < 120 && result === null; attempt++) { // gửi lại CÙNG bid_id khi lỗi kết nối
        try { result = await engine.placeBid({ lotId, userId: uid, amount, bidId }); }
        catch { stats.connErrors++; await sleep(250); }
      }
      if (result === null) { stats.retriesExhausted++; continue; }
      if (result.ok) { acked.set(bidId, { seq: result.seq, price: result.price }); stats.ok++; known = result.price; }
      else if (result.err === 'bid_too_low') { stats.tooLow++; known = Math.max(known, result.currentPrice ?? known); }
      else if (result.err === 'already_leading') stats.leading++;
      await sleep(Math.floor(Math.random() * 8));
    }
  };

  const writerLoop = async () => {
    while (!stop) {
      if (writerPaused) { await sleep(100); continue; }
      try { await writer.processBatch({ blockMs: 200, minIdleMs: 0 }); } catch { await sleep(250); }
    }
  };

  const t0 = Date.now();
  const at = () => `[${((Date.now() - t0) / 1000).toFixed(0)}s]`;
  const bidders$ = bidders.map(bidder);
  const writer$ = writerLoop();
  setTimeout(() => {
    writerPaused = true;
    console.log(`${at()} ⛔ giả lập worker chết trong ${PAUSE_FOR}s (Stream tích bid chưa ghi PG)`);
    setTimeout(() => { writerPaused = false; console.log(`${at()} ✅ worker sống lại`); }, PAUSE_FOR * 1000);
  }, PAUSE_AT * 1000);
  const tick = setInterval(() => console.log(`${at()} ack=${stats.ok} tooLow=${stats.tooLow} lỗiKếtNối=${stats.connErrors}`), 5000);

  await sleep(SECONDS * 1000);
  stop = true;
  await Promise.all(bidders$);
  clearInterval(tick);
  await writer$;

  // --- phục hồi & kiểm tra ---
  for (let i = 0; i < 100; i++) {
    await writer.drain(5000).catch(() => 0);
    const st0 = await engine.state(lotId);
    const n = Number((await db.selectFrom('bids').select((eb: any) => eb.fn.countAll().as('n')).where('lot_id', '=', lotId).executeTakeFirst()).n);
    if (st0 && n >= st0.bidCount) break;
    await sleep(200);
  }
  const rows: { bid_id: string; seq: number; amount: string; user_id: string }[] = await db.selectFrom('bids').select(['bid_id', 'seq', 'amount', 'user_id']).where('lot_id', '=', lotId).orderBy('seq').execute();
  const inPg = new Set(rows.map((r) => r.bid_id));
  const lost = [...acked.keys()].filter((id) => !inPg.has(id));
  const contiguous = rows.map((r) => r.seq).every((s, i) => s === i + 1);
  const st = await engine.state(lotId);
  const top = [...rows].sort((x, y) => Number(y.amount) - Number(x.amount) || x.seq - y.seq)[0];
  const redisMatches = !!st && st.bidCount === rows.length && !!top && st.price === Number(top.amount) && st.leaderId === top.user_id;

  await engine.client.hset(keys.lot(lotId), 'ends_at', String(Date.now() - 1000));
  await db.updateTable('auction_lots').set({ ends_at: new Date(Date.now() - 1000) }).where('id', '=', lotId).execute();
  const outcomes = await Promise.all(Array.from({ length: 5 }, () => closer.closeLot(lotId)));
  const results = await db.selectFrom('auction_results').select(['winner_id', 'price', 'outcome']).where('lot_id', '=', lotId).execute();
  const closedOnce = outcomes.filter((o) => o === 'closed').length === 1 && results.length === 1 && results[0].winner_id === top?.user_id && Number(results[0].price) === Number(top?.amount);

  const report = { ...stats, ackedUnique: acked.size, pgRows: rows.length, lostAckedBids: lost.length, seqContiguous: contiguous, redisBidCount: st?.bidCount, redisMatchesPg: redisMatches, closedExactlyOnce: closedOnce, finalPrice: top && Number(top.amount) };
  console.log(JSON.stringify(report, null, 2));

  // --- dọn dữ liệu của kịch bản ---
  await db.deleteFrom('auction_results').where('lot_id', '=', lotId).execute();
  await db.deleteFrom('bids').where('lot_id', '=', lotId).execute();
  await db.deleteFrom('auctions').where('seller_id', '=', seller).execute();
  await db.deleteFrom('users').where('id', 'in', [seller, ...bidders]).execute();
  await app.close();
  const ok = lost.length === 0 && contiguous && redisMatches && closedOnce && stats.ok > 0;
  console.log(ok ? 'ĐẠT: không mất bid đã ack, seq liên tục, Redis khớp PG, chốt đúng một lần' : 'KHÔNG ĐẠT');
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
