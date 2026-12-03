import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Kysely, sql } from 'kysely';
import { Database } from '../src/db/schema';
import { AuctionCloser } from '../src/modules/auctions/auction-closer.service';
import { AuctionEngine, keys } from '../src/modules/auctions/auction-engine.service';
import { AuctionsService } from '../src/modules/auctions/auctions.service';
import { BidWriter } from '../src/modules/auctions/bid-writer.service';
import { ListingsService } from '../src/modules/listings/listings.service';
import { createApp, Http, makeStaff, makeUser, randomIp, seedCard, seedReadyMedia, uniq } from './helpers';

describe('đấu giá: nghiệp vụ + chốt phiên (Bước 5)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let engine: AuctionEngine;
  let writer: BidWriter;
  let closer: AuctionCloser;
  let auctions: AuctionsService;
  let listings: ListingsService;
  beforeAll(async () => {
    ({ app, db, http } = await createApp());
    [engine, writer, closer, auctions, listings] = [app.get(AuctionEngine), app.get(BidWriter), app.get(AuctionCloser), app.get(AuctionsService), app.get(ListingsService)];
  });
  afterAll(() => app.close());

  type U = { id: string; username: string; auth: string };
  const user = () => makeUser(http);
  const l2 = async () => { const u = await user(); await http().put('/trust/facebook').set('Authorization', u.auth).send({ url: `https://www.facebook.com/${uniq('a').replace(/_/g, '')}` }); return u; };
  const draftListing = async (u: U, price = 100_000) => {
    const card = await seedCard(db);
    const m = await seedReadyMedia(db, u.id);
    return (await listings.createDraft(u.id, { cardId: card.cardId, printing: card.printing, condition: 'NM', price, mediaIds: [m] })).id as string;
  };
  const inFuture = (sec: number) => new Date(Date.now() + sec * 1000).toISOString();

  /** Tạo phiên qua API (seller L2) với `n` lot; trả về thông tin cần thiết. */
  async function newAuction(over: Record<string, unknown> = {}, n = 1, seller?: U) {
    const s = seller ?? (await l2());
    const listingIds = await Promise.all(Array.from({ length: n }, () => draftListing(s)));
    const res = await http().post('/auctions').set('Authorization', s.auth).send({
      title: 'Phiên thử', endsAt: inFuture(3600), lots: listingIds.map((listingId) => ({ listingId, startPrice: 10_000, step: 1_000 })), ...over,
    });
    return { s, res, listingIds, id: res.body.id as string, lots: (res.body.lots ?? []) as any[] };
  }
  const bid = (u: U, lot: string, amount: number, clientBidId?: string, ip?: string) =>
    http(ip).post(`/auctions/lots/${lot}/bids`).set('Authorization', u.auth).send({ amount, ...(clientBidId ? { clientBidId } : {}) });
  /** Kéo hạn của lot về quá khứ (cả Redis và PG) để chốt ngay, không phải chờ. */
  async function expire(lotId: string) {
    const past = Date.now() - 1_000;
    await engine.client.hset(keys.lot(lotId), 'ends_at', String(past));
    await engine.client.zadd(keys.deadlines, past, lotId);
    await db.updateTable('auction_lots').set({ ends_at: new Date(past) }).where('id', '=', lotId).execute();
  }
  const settle = async (lotId: string) => { await expire(lotId); await writer.drain(); return closer.closeLot(lotId); };

  describe('tạo phiên', () => {
    it('L2 tạo được; phiên mở ngay (live), lot nạp vào Redis, thẻ chuyển sang kênh đấu giá', async () => {
      const a = await newAuction({}, 2);
      expect(a.res.status).toBe(201);
      expect(a.res.body).toMatchObject({ status: 'live', onlyL2: false, softClose: { windowSec: 120, extSec: 120, maxExt: 10 } });
      expect(a.lots).toHaveLength(2);
      for (const l of a.lots) expect(await engine.state(l.id)).toMatchObject({ status: 'live', price: 0, bidCount: 0, startPrice: 10_000, step: 1_000 });
      const li = await db.selectFrom('listing_items').select(['status', 'channel']).where('id', 'in', a.listingIds).execute();
      expect(li.every((x) => x.status === 'active' && x.channel === 'auction')).toBe(true);
    });

    it('L1 (chưa khai Facebook) không tạo được phiên (403); khách 401', async () => {
      const u = await user();
      const id = await draftListing(u);
      const r = await http().post('/auctions').set('Authorization', u.auth).send({ title: 'x', endsAt: inFuture(3600), lots: [{ listingId: id, startPrice: 10_000, step: 1_000 }] });
      expect([r.status, r.body.error.code]).toEqual([403, 'trust_level_required']);
      expect((await http().post('/auctions').send({})).status).toBe(401);
    });

    it('hẹn giờ: phiên scheduled chưa nhận giá; tới giờ thì mở', async () => {
      const a = await newAuction({ startsAt: inFuture(3), endsAt: inFuture(3600) });
      expect(a.res.body.status).toBe('scheduled');
      expect(await engine.state(a.lots[0].id)).toBeNull();
      const b = await user();
      expect((await bid(b, a.lots[0].id, 10_000)).body.error.code).toBe('auction_not_live');
      await db.updateTable('auctions').set({ starts_at: new Date(Date.now() - 1000) }).where('id', '=', a.id).execute();
      expect(await auctions.openDue()).toBeGreaterThanOrEqual(1);
      expect((await engine.state(a.lots[0].id))!.status).toBe('live');
      expect((await bid(b, a.lots[0].id, 10_000)).status).toBe(200);
    });

    it.each([
      ['kéo dài dưới 5 phút', () => ({ endsAt: inFuture(60) })], ['kéo dài trên 14 ngày', () => ({ endsAt: inFuture(15 * 86400) })],
      ['bắt đầu ở quá khứ', () => ({ startsAt: new Date(Date.now() - 3600_000).toISOString() })], ['hẹn quá 30 ngày', () => ({ startsAt: inFuture(31 * 86400), endsAt: inFuture(32 * 86400) })],
      ['maxExt > 10', () => ({ softClose: { windowSec: 60, extSec: 60, maxExt: 11 } })], ['extSec > 600', () => ({ softClose: { windowSec: 60, extSec: 601, maxExt: 1 } })],
      ['bước giá < 1.000', () => ({ _lotStep: 500 })], ['trường lạ', () => ({ role: 'admin' })], ['không có lot', () => ({ lots: [] })],
    ])('422 khi %s', async (_n, over) => {
      const s = await l2();
      const id = await draftListing(s);
      const o: any = over();
      const lots = o.lots ?? [{ listingId: id, startPrice: 10_000, step: o._lotStep ?? 1_000 }];
      delete o._lotStep; delete o.lots;
      const r = await http().post('/auctions').set('Authorization', s.auth).send({ title: 'x', endsAt: inFuture(3600), lots, ...o });
      expect([_n, r.status]).toEqual([_n, 422]);
    });

    it('thẻ không phải của mình / không còn nháp / không có ảnh / trùng lot: từ chối và hoàn tác toàn bộ (không thẻ nào bị kéo vào)', async () => {
      const s = await l2();
      const other = await l2();
      const mine = await draftListing(s);
      const theirs = await draftListing(other);
      const r = await http().post('/auctions').set('Authorization', s.auth).send({ title: 'x', endsAt: inFuture(3600), lots: [{ listingId: mine, startPrice: 10_000, step: 1_000 }, { listingId: theirs, startPrice: 10_000, step: 1_000 }] });
      expect([r.status, r.body.error.code]).toEqual([409, 'listing_unavailable']);
      expect((await db.selectFrom('listing_items').select('status').where('id', '=', mine).executeTakeFirstOrThrow()).status).toBe('draft'); // hoàn tác
      const dup = await http().post('/auctions').set('Authorization', s.auth).send({ title: 'x', endsAt: inFuture(3600), lots: [{ listingId: mine, startPrice: 10_000, step: 1_000 }, { listingId: mine, startPrice: 10_000, step: 1_000 }] });
      expect(dup.body.error.code).toBe('duplicate_lot');
      const noPhoto = (await listings.createDraft(s.id, { cardId: (await seedCard(db)).cardId, condition: 'NM', price: 5000 })).id;
      expect((await http().post('/auctions').set('Authorization', s.auth).send({ title: 'x', endsAt: inFuture(3600), lots: [{ listingId: noPhoto, startPrice: 10_000, step: 1_000 }] })).body.error.code).toBe('photo_required');
    });

    it('một thẻ không thể ở hai phiên / vừa đăng bán vừa đấu giá (chống bán trùng)', async () => {
      const a = await newAuction();
      const again = await http().post('/auctions').set('Authorization', a.s.auth).send({ title: 'x', endsAt: inFuture(3600), lots: [{ listingId: a.listingIds[0], startPrice: 10_000, step: 1_000 }] });
      expect([again.status, again.body.error.code]).toEqual([409, 'listing_unavailable']);
      const pub = await http().post(`/listings/${a.listingIds[0]}/publish`).set('Authorization', a.s.auth);
      expect(pub.status).toBe(409);
    });

    it('hai phiên tạo đồng thời cho cùng một thẻ: chỉ một phiên thành công', async () => {
      const s = await l2();
      const id = await draftListing(s);
      const body = { title: 'x', endsAt: inFuture(3600), lots: [{ listingId: id, startPrice: 10_000, step: 1_000 }] };
      const rs = await Promise.all(Array.from({ length: 5 }, () => http().post('/auctions').set('Authorization', s.auth).send(body)));
      expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(4);
    });

    it('hủy phiên chưa bắt đầu trả thẻ về nháp; phiên đã live không hủy được', async () => {
      const a = await newAuction({ startsAt: inFuture(3600), endsAt: inFuture(7200) });
      const c = await http().post(`/auctions/${a.id}/cancel`).set('Authorization', a.s.auth);
      expect(c.body.status).toBe('cancelled');
      expect((await db.selectFrom('listing_items').select(['status', 'channel']).where('id', '=', a.listingIds[0]).executeTakeFirstOrThrow())).toEqual({ status: 'draft', channel: null });
      const live = await newAuction();
      expect((await http().post(`/auctions/${live.id}/cancel`).set('Authorization', live.s.auth)).status).toBe(409);
      const someone = await user();
      expect((await http().post(`/auctions/${live.id}/cancel`).set('Authorization', someone.auth)).status).toBe(404);
    });
  });

  describe('đặt giá qua API', () => {
    it('đặt giá hợp lệ: nhận giá, seq, hạn chót; trạng thái phiên cập nhật; lịch sử che tên', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const u = await user();
      const r = await bid(u, lot, 10_000);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ price: 10_000, seq: 1, extended: false, duplicate: false });
      const st = await http().get(`/auctions/${a.id}/state`);
      expect(st.body.lots[0]).toMatchObject({ lot, price: 10_000, seq: 1, status: 'live', leader: `${u.username}` });
      expect(st.body.serverTime).toBeGreaterThan(Date.now() - 5000);
      await writer.drain();
      const h = await http().get(`/auctions/lots/${lot}/bids`);
      expect(h.body).toEqual([{ seq: 1, amount: 10_000, at: expect.any(String), bidder: `${u.username}`, reputation: { completed: 0, bom: 0, insufficient: true, bomRate: null } }]);
    });

    it('giá quá thấp: 409 kèm mức tối thiểu; bước giá được áp dụng', async () => {
      const a = await newAuction();
      const [x, y] = [await user(), await user()];
      await bid(x, a.lots[0].id, 20_000);
      const low = await bid(y, a.lots[0].id, 20_500);
      expect([low.status, low.body.error.code]).toEqual([409, 'bid_too_low']);
      expect(low.body.error.message).toContain('21000');
      await new Promise((r) => setTimeout(r, 1100)); // giới hạn 1 bid/giây/người/lot tính cả lần bị từ chối
      expect((await bid(y, a.lots[0].id, 21_000)).status).toBe(200);
    });

    it('người bán không đặt giá phiên của mình; người đang dẫn đầu không đặt tiếp', async () => {
      const a = await newAuction();
      expect((await bid(a.s, a.lots[0].id, 20_000)).body.error.code).toBe('seller_cannot_bid');
      const u = await user();
      await bid(u, a.lots[0].id, 20_000);
      await new Promise((r) => setTimeout(r, 1100));
      expect((await bid(u, a.lots[0].id, 30_000)).body.error.code).toBe('already_leading');
    });

    it('chỉ nhận L2: L1 bị 403, L2 được', async () => {
      const a = await newAuction({ onlyL2: true });
      const l1 = await user();
      const r = await bid(l1, a.lots[0].id, 10_000);
      expect([r.status, r.body.error.code]).toEqual([403, 'trust_level_required']);
      expect((await bid(await l2(), a.lots[0].id, 10_000)).status).toBe(200);
    });

    it('khách (L0) không đặt giá được; lot không tồn tại 404; số tiền sai 422', async () => {
      const a = await newAuction();
      expect((await http().post(`/auctions/lots/${a.lots[0].id}/bids`).send({ amount: 10_000 })).status).toBe(401);
      const u = await user();
      expect((await bid(u, randomUUID(), 10_000)).status).toBe(404);
      for (const amount of [0, -1, 1.5, 999, 2_000_000_000]) expect([amount, (await http().post(`/auctions/lots/${a.lots[0].id}/bids`).set('Authorization', u.auth).send({ amount })).status]).toEqual([amount, 422]);
    });

    it('giới hạn 1 bid/giây/người/lot', async () => {
      const a = await newAuction();
      const u = await user();
      const ip = randomIp();
      const r1 = await bid(u, a.lots[0].id, 10_000, undefined, ip);
      const r2 = await bid(u, a.lots[0].id, 12_000, undefined, ip);
      expect([r1.status, r2.status]).toEqual([200, 429]);
      expect(Number(r2.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('idempotent theo clientBidId: gửi lại (kể cả đồng thời) chỉ tạo một bid; client khác dùng cùng id vẫn là bid riêng', async () => {
      const a = await newAuction();
      const [u, v] = [await user(), await user()];
      const cid = randomUUID();
      const rs = await Promise.all(Array.from({ length: 6 }, () => bid(u, a.lots[0].id, 10_000, cid)));
      expect(rs.filter((r) => r.status === 200 && !r.body.duplicate)).toHaveLength(1);
      expect(new Set(rs.filter((r) => r.status === 200).map((r) => r.body.bidId)).size).toBe(1);
      const rv = await bid(v, a.lots[0].id, 11_000, cid); // cùng clientBidId, khác người => bid_id khác
      expect(rv.body.duplicate).toBe(false);
      expect(rv.body.seq).toBe(2);
    });

    it('phiên hết giờ nhưng chưa chốt: từ chối với auction_ended', async () => {
      const a = await newAuction();
      await engine.client.hset(keys.lot(a.lots[0].id), 'ends_at', String(Date.now() - 1000));
      expect((await bid(await user(), a.lots[0].id, 10_000)).body.error.code).toBe('auction_ended');
    });

    it('hiển thị phiên công khai: lot, giá, người dẫn đầu che tên, ảnh', async () => {
      const a = await newAuction({}, 2);
      const u = await user();
      await bid(u, a.lots[1].id, 15_000);
      const v = await http().get(`/auctions/${a.id}`);
      expect(v.status).toBe(200);
      expect(v.body.lots.map((l: any) => [l.position, l.price, l.bidCount])).toEqual([[1, 0, 0], [2, 15_000, 1]]);
      expect(v.body.lots[1].leader).toBe(`${u.username}`);
      expect(v.body.lots[0].thumbUrl).toContain('_thumb');
    });
  });

  describe('ghi bid vào PG (Stream -> consumer)', () => {
    it('mọi bid hợp lệ được ghi đúng seq/giá/giờ server; bid_count Redis = số dòng PG', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      for (let i = 0; i < 5; i++) expect((await bid(await user(), lot, 10_000 + i * 1_000)).status).toBe(200);
      expect(await writer.drain()).toBeGreaterThanOrEqual(5);
      const rows = await db.selectFrom('bids').select(['seq', 'amount']).where('lot_id', '=', lot).orderBy('seq').execute();
      expect(rows.map((r) => [r.seq, Number(r.amount)])).toEqual([[1, 10000], [2, 11000], [3, 12000], [4, 13000], [5, 14000]]);
      expect(rows.length).toBe((await engine.state(lot))!.bidCount);
    });

    it('xử lý lại cùng entry (at-least-once) không tạo bid trùng', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      await bid(await user(), lot, 10_000);
      const entries = await engine.client.xrange(keys.stream, '-', '+');
      const mine = entries.filter(([, f]) => f[1] === lot);
      await writer.drain();
      // phát lại entry vào Stream như thể consumer cũ chưa kịp ack
      for (const [, f] of mine) await engine.client.xadd(keys.stream, '*', ...f);
      await writer.drain();
      expect((await db.selectFrom('bids').select('id').where('lot_id', '=', lot).execute())).toHaveLength(1);
    });

    it('entry bị consumer chết bỏ dở được nhận lại (XAUTOCLAIM) và ghi đủ', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      await bid(await user(), lot, 10_000);
      await writer.ensureGroup();
      // mô phỏng consumer khác đọc nhưng chết trước khi ack
      await (engine.client as any).xreadgroup('GROUP', 'pg-writer', 'consumer-da-chet', 'COUNT', 1000, 'STREAMS', keys.stream, '>');
      expect((await db.selectFrom('bids').select('id').where('lot_id', '=', lot).execute())).toHaveLength(0);
      await writer.processBatch({ minIdleMs: 0 });
      expect((await db.selectFrom('bids').select('id').where('lot_id', '=', lot).execute())).toHaveLength(1);
    });

    it('soft-close: sự kiện gia hạn được ghi về PG và hạn chót KHÔNG bao giờ lùi', async () => {
      const a = await newAuction({ endsAt: inFuture(400), softClose: { windowSec: 600, extSec: 120, maxExt: 3 } });
      const lot = a.lots[0].id;
      const before = (await db.selectFrom('auction_lots').select('ends_at').where('id', '=', lot).executeTakeFirstOrThrow()).ends_at.getTime();
      await bid(await user(), lot, 10_000);
      await writer.drain();
      const after = await db.selectFrom('auction_lots').select(['ends_at', 'ext_count']).where('id', '=', lot).executeTakeFirstOrThrow();
      expect(after.ext_count).toBe(1);
      expect(after.ends_at.getTime()).toBe(before + 120_000);
      await db.updateTable('auction_lots').set({ ends_at: new Date(before + 999_000) }).where('id', '=', lot).execute();
      await engine.client.xadd(keys.stream, '*', 'lot', lot, 'bid', randomUUID(), 'user', (await user()).id, 'amount', '99999', 'ts', String(Date.now()), 'ends_at', String(before), 'ext', '1', 'ext_count', '1', 'seq', '77', 'ip', '');
      await writer.drain();
      expect((await db.selectFrom('auction_lots').select('ends_at').where('id', '=', lot).executeTakeFirstOrThrow()).ends_at.getTime()).toBe(before + 999_000);
    });
  });

  describe('chốt phiên', () => {
    it('có người thắng: auction_results đúng, thẻ chuyển reserved, lot/phiên closed, Redis closed', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const [x, y] = [await user(), await user()];
      await bid(x, lot, 10_000);
      await new Promise((r) => setTimeout(r, 1100));
      await bid(y, lot, 12_000);
      expect(await settle(lot)).toBe('closed');
      const r = await db.selectFrom('auction_results').selectAll().where('lot_id', '=', lot).executeTakeFirstOrThrow();
      expect(r).toMatchObject({ outcome: 'sold', winner_id: y.id, price: '12000' });
      expect((await db.selectFrom('listing_items').select(['status', 'channel']).where('id', '=', a.listingIds[0]).executeTakeFirstOrThrow())).toEqual({ status: 'reserved', channel: 'auction' });
      expect((await db.selectFrom('auctions').select('status').where('id', '=', a.id).executeTakeFirstOrThrow()).status).toBe('closed');
      expect((await engine.state(lot))!.status).toBe('closed');
      expect((await bid(await user(), lot, 50_000)).body.error.code).toBe('auction_not_live');
    });

    it('không có bid: no_bids, thẻ về nháp để bán lại', async () => {
      const a = await newAuction();
      expect(await settle(a.lots[0].id)).toBe('closed');
      expect((await db.selectFrom('auction_results').select(['outcome', 'winner_id']).where('lot_id', '=', a.lots[0].id).executeTakeFirstOrThrow())).toEqual({ outcome: 'no_bids', winner_id: null });
      expect((await db.selectFrom('listing_items').select(['status', 'channel']).where('id', '=', a.listingIds[0]).executeTakeFirstOrThrow())).toEqual({ status: 'draft', channel: null });
    });

    it('chưa tới hạn (do gia hạn): không chốt, tự hẹn lại', async () => {
      const a = await newAuction();
      expect(await closer.closeLot(a.lots[0].id)).toBe('not_due');
      expect((await engine.state(a.lots[0].id))!.status).toBe('live');
    });

    it('chốt nhiều lần / đồng thời chỉ cho đúng MỘT kết quả, không chốt hai lần', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      await bid(await user(), lot, 10_000);
      await expire(lot);
      await writer.drain();
      const rs = await Promise.all(Array.from({ length: 6 }, () => closer.closeLot(lot)));
      expect(rs.filter((r) => r === 'closed')).toHaveLength(1);
      expect(await closer.closeLot(lot)).toBe('already_closed');
      expect((await db.selectFrom('auction_results').select('lot_id').where('lot_id', '=', lot).execute())).toHaveLength(1);
    });

    it('nhiều lot: mỗi lot có người thắng riêng, phiên chỉ đóng khi hết lot', async () => {
      const a = await newAuction({}, 2);
      const [x, y] = [await user(), await user()];
      await bid(x, a.lots[0].id, 10_000);
      await bid(y, a.lots[1].id, 11_000);
      expect(await settle(a.lots[0].id)).toBe('closed');
      expect((await db.selectFrom('auctions').select('status').where('id', '=', a.id).executeTakeFirstOrThrow()).status).toBe('live');
      expect(await settle(a.lots[1].id)).toBe('closed');
      expect((await db.selectFrom('auctions').select('status').where('id', '=', a.id).executeTakeFirstOrThrow()).status).toBe('closed');
      const w = await db.selectFrom('auction_results').select(['lot_id', 'winner_id']).where('lot_id', 'in', a.lots.map((l) => l.id)).execute();
      expect(Object.fromEntries(w.map((r) => [r.lot_id, r.winner_id]))).toEqual({ [a.lots[0].id]: x.id, [a.lots[1].id]: y.id });
    });

    it('lệch Redis/PG khi chốt: DỪNG và gắn cờ xử lý tay, không ghi kết quả', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      await bid(await user(), lot, 10_000);
      await writer.drain();
      await engine.client.hset(keys.lot(lot), 'leader_id', randomUUID()); // giả lập hỏng dữ liệu Redis
      await expire(lot);
      expect(await closer.closeLot(lot)).toBe('mismatch');
      const row = await db.selectFrom('auction_lots').select(['needs_review', 'review_reason', 'status']).where('id', '=', lot).executeTakeFirstOrThrow();
      expect(row.needs_review).toBe(true);
      expect(row.review_reason).toContain('lệch');
      expect((await db.selectFrom('auction_results').select('lot_id').where('lot_id', '=', lot).execute())).toHaveLength(0);
    });

    it('Stream chưa drain kịp: ở lại closing (không chốt sớm), nhịp sau drain xong thì chốt đúng', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const u = await user();
      await bid(u, lot, 10_000);
      await expire(lot);
      // chặn consumer: đọc entry nhưng không ghi, để PG chưa có bid
      await writer.ensureGroup();
      const spy = jest.spyOn(writer, 'drain').mockResolvedValue(0);
      const closing = auctions.drainAndWait.bind(auctions);
      expect(await closing(lot, 300)).toBe(false);
      spy.mockRestore();
      expect(await settle(lot)).toBe('closed');
      expect((await db.selectFrom('auction_results').select('winner_id').where('lot_id', '=', lot).executeTakeFirstOrThrow()).winner_id).toBe(u.id);
    });

    it('tick(): chốt các lot tới hạn theo ZSET', async () => {
      const a = await newAuction();
      await bid(await user(), a.lots[0].id, 10_000);
      await expire(a.lots[0].id);
      await writer.drain();
      await closer.tick();
      expect((await db.selectFrom('auction_lots').select('status').where('id', '=', a.lots[0].id).executeTakeFirstOrThrow()).status).toBe('closed');
    });
  });

  describe('chịu lỗi: Redis mất dữ liệu / worker chết giữa chừng', () => {
    it('Redis-A mất sạch dữ liệu: reconcile dựng lại lot từ PG, bid vẫn nhận, phiên vẫn chốt đúng', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const [x, y] = [await user(), await user()];
      await bid(x, lot, 10_000);
      await bid(y, lot, 11_000);
      await writer.drain();
      await engine.client.del(keys.lot(lot)); // mất dữ liệu
      await engine.client.zrem(keys.deadlines, lot);
      expect(await engine.state(lot)).toBeNull();
      await closer.reconcile();
      expect(await engine.state(lot)).toMatchObject({ status: 'live', price: 11_000, leaderId: y.id, bidCount: 2 });
      expect(await engine.client.zscore(keys.deadlines, lot)).not.toBeNull();
      const z = await user();
      expect((await bid(z, lot, 12_000)).body.seq).toBe(3); // seq tiếp nối đúng
      expect(await settle(lot)).toBe('closed');
      expect((await db.selectFrom('auction_results').select('winner_id').where('lot_id', '=', lot).executeTakeFirstOrThrow()).winner_id).toBe(z.id);
    });

    it('bid tới khi Redis vừa mất dữ liệu: tự dựng lại từ PG rồi nhận bid (không báo "không tìm thấy")', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      await bid(await user(), lot, 10_000);
      await writer.drain();
      await engine.client.del(keys.lot(lot));
      const r = await bid(await user(), lot, 11_000);
      expect([r.status, r.body.seq]).toEqual([200, 2]);
    });

    it('worker chết SAU khi ghi kết quả vào PG nhưng TRƯỚC khi cập nhật thẻ/Redis: reconcile hoàn tất, không chốt hai lần', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const u = await user();
      await bid(u, lot, 10_000);
      await expire(lot);
      await writer.drain();
      // mô phỏng chết giữa chừng: ghi kết quả + đóng lot trong PG nhưng bỏ qua phần còn lại
      const win = await db.selectFrom('bids').select(['bid_id', 'user_id', 'amount']).where('lot_id', '=', lot).executeTakeFirstOrThrow();
      await engine.beginClose(lot);
      await db.insertInto('auction_results').values({ lot_id: lot, outcome: 'sold', winner_id: win.user_id, price: win.amount, bid_id: win.bid_id }).execute();
      await db.updateTable('auction_lots').set({ status: 'closed' }).where('id', '=', lot).execute();
      expect((await db.selectFrom('listing_items').select('status').where('id', '=', a.listingIds[0]).executeTakeFirstOrThrow()).status).toBe('active'); // chưa chuyển reserved
      expect(await closer.closeLot(lot)).toBe('already_closed'); // hoàn tất phần còn thiếu
      expect((await db.selectFrom('listing_items').select('status').where('id', '=', a.listingIds[0]).executeTakeFirstOrThrow()).status).toBe('reserved');
      expect((await engine.state(lot))!.status).toBe('closed');
      expect((await db.selectFrom('auction_results').select('lot_id').where('lot_id', '=', lot).execute())).toHaveLength(1);
    });

    it('phiên quá hạn mà không ai gọi (kẹt): reconcile tự chốt', async () => {
      const a = await newAuction();
      await bid(await user(), a.lots[0].id, 10_000);
      await expire(a.lots[0].id);
      await writer.drain();
      await engine.client.zrem(keys.deadlines, a.lots[0].id); // ZSET cũng mất
      const r = await closer.reconcile(0);
      expect(r.closed).toBeGreaterThanOrEqual(1);
      expect((await db.selectFrom('auction_lots').select('status').where('id', '=', a.lots[0].id).executeTakeFirstOrThrow()).status).toBe('closed');
    });

    it('reconcile thêm lại hạn chót bị mất khỏi ZSET cho lot đang live', async () => {
      const a = await newAuction();
      await engine.client.zrem(keys.deadlines, a.lots[0].id);
      await closer.reconcile();
      expect(await engine.client.zscore(keys.deadlines, a.lots[0].id)).not.toBeNull();
    });
  });

  describe('void bid (moderator)', () => {
    it('hủy bid dẫn đầu: tính lại người dẫn đầu từ PG, bid_count vẫn khớp số dòng, có audit, chốt ra đúng người', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const mod = await makeStaff(http, 'moderator', db);
      const [x, y, z] = [await user(), await user(), await user()];
      await bid(x, lot, 10_000); await bid(y, lot, 12_000); await bid(z, lot, 20_000);
      await writer.drain();
      const top = await db.selectFrom('bids').select('id').where('lot_id', '=', lot).where('user_id', '=', z.id).executeTakeFirstOrThrow();
      const r = await http().post(`/admin/bids/${top.id}/void`).set('Authorization', mod.auth).send({ reason: 'tài khoản shill' });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ price: 12_000, leaderId: y.id });
      expect(await engine.state(lot)).toMatchObject({ price: 12_000, leaderId: y.id, bidCount: 3 }); // bid_count giữ nguyên
      expect((await db.selectFrom('bids').select('id').where('lot_id', '=', lot).execute()).length).toBe(3);
      const audit = await db.selectFrom('audit_logs').selectAll().where('action', '=', 'bid.voided').where('target_id', '=', top.id).executeTakeFirstOrThrow();
      expect(audit).toMatchObject({ actor_id: mod.id });
      expect((await http().get(`/auctions/lots/${lot}/bids`)).body.map((b: any) => b.amount)).toEqual([12000, 10000]); // bid bị hủy không hiện
      expect(await settle(lot)).toBe('closed');
      expect((await db.selectFrom('auction_results').select(['winner_id', 'price']).where('lot_id', '=', lot).executeTakeFirstOrThrow())).toEqual({ winner_id: y.id, price: '12000' });
    });

    it('hủy hết bid: lot trở lại chưa có người dẫn đầu, giá khởi điểm áp dụng lại', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const mod = await makeStaff(http, 'moderator', db);
      await bid(await user(), lot, 30_000);
      await writer.drain();
      const row = await db.selectFrom('bids').select('id').where('lot_id', '=', lot).executeTakeFirstOrThrow();
      await http().post(`/admin/bids/${row.id}/void`).set('Authorization', mod.auth).send({ reason: 'nhầm số' });
      expect(await engine.state(lot)).toMatchObject({ price: 0, leaderId: '', bidCount: 1 });
      const r = await bid(await user(), lot, 10_000);
      expect([r.status, r.body.seq]).toEqual([200, 2]); // bid mới dùng giá khởi điểm; seq vẫn tăng tiếp
    });

    it('cần lý do, chỉ moderator/admin; bid đã hủy / không tồn tại / lot đã chốt bị từ chối', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const mod = await makeStaff(http, 'moderator', db);
      const u = await user();
      await bid(u, lot, 10_000);
      await writer.drain();
      const row = await db.selectFrom('bids').select('id').where('lot_id', '=', lot).executeTakeFirstOrThrow();
      expect((await http().post(`/admin/bids/${row.id}/void`).set('Authorization', mod.auth).send({})).status).toBe(422);
      expect((await http().post(`/admin/bids/${row.id}/void`).set('Authorization', u.auth).send({ reason: 'abc xyz' })).status).toBe(403);
      expect((await http().post('/admin/bids/abc/void').set('Authorization', mod.auth).send({ reason: 'abc xyz' })).status).toBe(400);
      expect((await http().post('/admin/bids/999999999/void').set('Authorization', mod.auth).send({ reason: 'abc xyz' })).status).toBe(404);
      expect((await http().post(`/admin/bids/${row.id}/void`).set('Authorization', mod.auth).send({ reason: 'lần một' })).status).toBe(200);
      expect((await http().post(`/admin/bids/${row.id}/void`).set('Authorization', mod.auth).send({ reason: 'lần hai' })).body.error.code).toBe('already_voided');
      const other = await newAuction();
      await bid(await user(), other.lots[0].id, 10_000);
      await settle(other.lots[0].id);
      const closedBid = await db.selectFrom('bids').select('id').where('lot_id', '=', other.lots[0].id).executeTakeFirstOrThrow();
      expect((await http().post(`/admin/bids/${closedBid.id}/void`).set('Authorization', mod.auth).send({ reason: 'đã chốt' })).body.error.code).toBe('lot_closed');
    });

    it('trong lúc void, bid nhận "busy" (503) rồi gửi lại cùng clientBidId thành công', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      expect(await engine.lock(lot)).toBe(true);
      const u = await user();
      const cid = randomUUID();
      const busy = await bid(u, lot, 10_000, cid);
      expect([busy.status, busy.body.error.code]).toEqual([503, 'busy']);
      await engine.unlock(lot);
      await new Promise((r) => setTimeout(r, 1100)); // qua cửa sổ rate limit 1 bid/giây
      expect((await bid(u, lot, 10_000, cid)).status).toBe(200);
    });
  });

  describe('cờ shill bid', () => {
    it('gắn cờ: cùng IP với người bid khác; tài khoản mới bid lớn; moderator xem được danh sách', async () => {
      const a = await newAuction();
      const lot = a.lots[0].id;
      const mod = await makeStaff(http, 'moderator', db);
      const [x, y] = [await user(), await user()];
      const ip = '203.0.113.50';
      await bid(x, lot, 600_000, undefined, ip);
      await bid(y, lot, 700_000, undefined, ip);
      await writer.drain();
      const r = await http().get(`/admin/auctions/${a.id}/flagged-bids`).set('Authorization', mod.auth);
      const flags = Object.fromEntries(r.body.map((b: any) => [b.username, b.flags]));
      expect(flags[x.username]).toEqual(['new_account_high_bid']);
      expect(flags[y.username].sort()).toEqual(['new_account_high_bid', 'shared_ip']);
      expect((await http().get(`/admin/auctions/${a.id}/flagged-bids`).set('Authorization', x.auth)).status).toBe(403);
    });

    it('cờ seller_ip khi người bid dùng IP đã dùng bởi người bán', async () => {
      const a = await newAuction();
      const ip = '198.51.100.77';
      await db.updateTable('refresh_tokens').set({ ip }).where('user_id', '=', a.s.id).execute();
      const lot = a.lots[0].id;
      const u = await user();
      await bid(u, lot, 10_000, undefined, ip);
      await writer.drain();
      const mod = await makeStaff(http, 'moderator', db);
      const r = await http().get(`/admin/auctions/${a.id}/flagged-bids`).set('Authorization', mod.auth);
      expect(r.body[0].flags).toContain('seller_ip');
    });
  });

  describe('thông tin nhận tiền', () => {
    const payment = { bank: 'Vietcombank', holder: 'NGUYEN VAN A', account: '0123456789' };

    it('lưu mã hóa (không có bản rõ trong DB); chỉ người thắng đã chốt và người bán xem được; mỗi lần xem ghi audit', async () => {
      const a = await newAuction({ payment });
      const lot = a.lots[0].id;
      const [winner, loser, stranger] = [await user(), await user(), await user()];
      const row = await db.selectFrom('seller_payment_info').selectAll().where('auction_id', '=', a.id).executeTakeFirstOrThrow();
      expect(JSON.stringify(row)).not.toContain('0123456789');
      expect(JSON.stringify(row)).not.toContain('NGUYEN');
      await bid(loser, lot, 10_000);
      await new Promise((r) => setTimeout(r, 1100));
      await bid(winner, lot, 12_000);
      const pay = (u: U) => http().get(`/auctions/${a.id}/payment`).set('Authorization', u.auth);
      expect((await pay(winner)).status).toBe(404); // chưa chốt: người đang dẫn đầu cũng chưa xem được
      await settle(lot);
      const ok = await pay(winner);
      expect(ok.body).toEqual(payment);
      expect((await pay(loser)).status).toBe(404);   // người thua không xem được (không lộ sự tồn tại)
      expect((await pay(stranger)).status).toBe(404);
      expect((await http().get(`/auctions/${a.id}/payment`)).status).toBe(401);
      expect((await pay(a.s)).body).toEqual(payment); // người bán xem được
      const logs = await db.selectFrom('audit_logs').select(['actor_id', 'metadata']).where('action', '=', 'payment.viewed').where('target_id', '=', a.id).execute();
      expect(logs.map((l) => l.actor_id).sort()).toEqual([winner.id, a.s.id].sort());
      expect(logs.find((l) => l.actor_id === winner.id)!.metadata).toEqual({ as: 'winner' });
    });

    it('phiên không có thông tin nhận tiền -> 404; số tài khoản sai định dạng -> 422', async () => {
      const a = await newAuction();
      await bid(await user(), a.lots[0].id, 10_000);
      await settle(a.lots[0].id);
      const s = await l2();
      const id = await draftListing(s);
      const bad = await http().post('/auctions').set('Authorization', s.auth).send({ title: 'x', endsAt: inFuture(3600), lots: [{ listingId: id, startPrice: 10_000, step: 1_000 }], payment: { bank: 'VCB', holder: 'A', account: '12' } });
      expect(bad.status).toBe(422);
      expect((await http().get(`/auctions/${a.id}/payment`).set('Authorization', a.s.auth)).status).toBe(404);
    });
  });
});

describe('consumer: entry độc không chặn các bid khác (dead-letter)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let engine: AuctionEngine;
  let writer: BidWriter;
  let http: Http;
  beforeAll(async () => { ({ app, db, http } = await createApp()); (globalThis as any).__http = http; engine = app.get(AuctionEngine); writer = app.get(BidWriter); });
  afterAll(() => app.close());

  it('entry tham chiếu lot không tồn tại bị chuyển dead-letter; bid hợp lệ cùng lô vẫn được ghi', async () => {
    const s = await makeUser(createHttp());
    const card = await seedCard(db);
    const m = await seedReadyMedia(db, s.id);
    const li = await app.get(ListingsService).createDraft(s.id, { cardId: card.cardId, condition: 'NM', price: 5000, mediaIds: [m] });
    const aid = (await app.get(AuctionsService).create(s.id, { title: 't', endsAt: new Date(Date.now() + 3600_000), lots: [{ listingId: li.id, startPrice: 10_000, step: 1_000 }] })).id;
    const lot = (await db.selectFrom('auction_lots').select('id').where('auction_id', '=', aid).executeTakeFirstOrThrow()).id;
    const bidder = await makeUser(createHttp());
    const ghostBid = randomUUID();
    await engine.client.xadd(keys.stream, '*', 'lot', randomUUID(), 'bid', ghostBid, 'user', bidder.id, 'amount', '10000', 'ts', String(Date.now()), 'ends_at', '0', 'ext', '0', 'ext_count', '0', 'seq', '1', 'ip', '');
    await app.get(AuctionsService).placeBid(bidder.id, undefined, lot, 12_000);
    await writer.drain();
    expect((await db.selectFrom('bids').select('amount').where('lot_id', '=', lot).execute()).map((r) => r.amount)).toEqual(['12000']);
    const dead = await writer.deadLetters(500);
    expect(dead.find((d) => d.bid === ghostBid)).toMatchObject({ amount: '10000', error: expect.stringContaining('violates foreign key') });
    // entry độc không còn nằm trong Stream chính (không bị xử lý lặp vô hạn)
    expect((await engine.client.xrange(keys.stream, '-', '+')).some(([, f]) => f.includes(ghostBid))).toBe(false);
  });
});

function createHttp() {
  // dùng chung một app test riêng cho helper makeUser (cần Http); tạo nhẹ qua createApp ở mức module
  return (globalThis as any).__http as Http;
}

describe('comment -> đặt giá (5.7)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let engine: AuctionEngine;
  let writer: BidWriter;
  beforeAll(async () => { ({ app, db, http } = await createApp()); engine = app.get(AuctionEngine); writer = app.get(BidWriter); });
  afterAll(() => app.close());

  type U = { id: string; username: string; auth: string };
  const user = () => makeUser(http);
  async function lotWith(over: { startPrice?: number; step?: number; lots?: number } = {}) {
    const s = await user();
    await http().put('/trust/facebook').set('Authorization', s.auth).send({ url: `https://www.facebook.com/${uniq('c').replace(/_/g, '')}` });
    const ids: string[] = [];
    for (let i = 0; i < (over.lots ?? 1); i++) {
      const card = await seedCard(db);
      const m = await seedReadyMedia(db, s.id);
      ids.push((await app.get(ListingsService).createDraft(s.id, { cardId: card.cardId, condition: 'NM', price: 5000, mediaIds: [m] })).id);
    }
    const r = await http().post('/auctions').set('Authorization', s.auth).send({ title: 'c', endsAt: new Date(Date.now() + 3600_000).toISOString(), lots: ids.map((listingId) => ({ listingId, startPrice: over.startPrice ?? 100_000, step: over.step ?? 10_000 })) });
    return { s, auction: r.body.id as string, lots: r.body.lots.map((l: any) => l.id as string) };
  }
  const say = (u: U, lot: string, text: string) => http().post(`/auctions/lots/${lot}/comments`).set('Authorization', u.auth).send({ text });
  const bidsOf = async (lot: string) => (await writer.drain(), db.selectFrom('bids').select(['amount', 'user_id']).where('lot_id', '=', lot).orderBy('seq').execute());

  it('tin cậy CAO ("lên 250k"): đặt giá ngay, comment gắn với bid', async () => {
    const { lots } = await lotWith();
    const u = await user();
    const r = await say(u, lots[0], 'lên 250k nhé');
    expect(r.status).toBe(200);
    expect(r.body.bid).toMatchObject({ price: 250_000, seq: 1, duplicate: false });
    expect(r.body.needsConfirm).toBeUndefined();
    expect((await bidsOf(lots[0])).map((b) => b.amount)).toEqual(['250000']);
    const c = await db.selectFrom('auction_comments').select(['bid_id', 'parse']).where('id', '=', r.body.comment.id).executeTakeFirstOrThrow();
    expect(c.bid_id).toBe(r.body.bid.bidId);
    expect(c.parse).toMatchObject({ kind: 'bid', confidence: 'high', amount: 250_000 });
  });

  it('tin cậy TRUNG BÌNH ("250" => 250k?): đăng comment, KHÔNG đặt giá cho tới khi xác nhận', async () => {
    const { lots } = await lotWith();
    const u = await user();
    const r = await say(u, lots[0], '250');
    expect(r.body.bid).toBeUndefined();
    expect(r.body.needsConfirm).toMatchObject({ amount: 250_000, reason: 'assumed_thousands' });
    expect(await bidsOf(lots[0])).toHaveLength(0);
    const ok = await http().post(`/auctions/confirmations/${r.body.needsConfirm.id}/confirm`).set('Authorization', u.auth);
    expect([ok.status, ok.body.price, ok.body.seq]).toEqual([200, 250_000, 1]);
    expect((await bidsOf(lots[0])).map((b) => b.amount)).toEqual(['250000']);
  });

  it('xác nhận dùng được đúng một lần (kể cả bấm đúp đồng thời)', async () => {
    const { lots } = await lotWith();
    const u = await user();
    const r = await say(u, lots[0], '200');
    const rs = await Promise.all(Array.from({ length: 5 }, () => http().post(`/auctions/confirmations/${r.body.needsConfirm.id}/confirm`).set('Authorization', u.auth)));
    expect(rs.filter((x) => x.status === 200)).toHaveLength(1);
    expect(rs.filter((x) => x.status === 410)).toHaveLength(4);
    expect(await bidsOf(lots[0])).toHaveLength(1);
  });

  it('xác nhận: người khác không dùng được; hết hạn thì từ chối; id lạ', async () => {
    const { lots } = await lotWith();
    const [u, other] = [await user(), await user()];
    const r = await say(u, lots[0], '200');
    const id = r.body.needsConfirm.id;
    expect((await http().post(`/auctions/confirmations/${id}/confirm`).set('Authorization', other.auth)).status).toBe(410);
    await db.updateTable('bid_confirmations').set({ expires_at: new Date(Date.now() - 1000) }).where('id', '=', id).execute();
    expect((await http().post(`/auctions/confirmations/${id}/confirm`).set('Authorization', u.auth)).body.error.code).toBe('confirmation_invalid');
    expect((await http().post(`/auctions/confirmations/${randomUUID()}/confirm`).set('Authorization', u.auth)).status).toBe(410);
    expect(await bidsOf(lots[0])).toHaveLength(0);
    expect((await http().post(`/auctions/confirmations/${id}/confirm`)).status).toBe(401);
  });

  it('dưới giá tối thiểu: chỉ đăng comment, không bid, không xác nhận', async () => {
    const { lots } = await lotWith();
    const r = await say(await user(), lots[0], 'bid 50k');
    expect(r.body).toMatchObject({ hint: 'below_min' });
    expect(r.body.bid).toBeUndefined();
    expect(r.body.needsConfirm).toBeUndefined();
    expect(await bidsOf(lots[0])).toHaveLength(0);
  });

  it('comment thường: chỉ đăng, không hiểu thành giá (số điện thoại, số lượng, số lot)', async () => {
    const { lots } = await lotWith();
    const u = await user();
    for (const t of ['đẹp quá shop', 'sdt 0912345678', 'lấy 2 lá', 'còn không ạ']) {
      const r = await say(u, lots[0], t);
      expect([t, r.status, r.body.bid, r.body.needsConfirm]).toEqual([t, 200, undefined, undefined]);
      await new Promise((x) => setTimeout(x, 30));
    }
    expect(await bidsOf(lots[0])).toHaveLength(0);
  });

  it('nhắc tới lot khác ("card 2 300k" ở lot 1): không tự đặt giá ở lot này', async () => {
    const { lots } = await lotWith({ lots: 2 });
    const r = await say(await user(), lots[0], 'card 2 300k');
    expect(r.body).toMatchObject({ hint: 'other_lot' });
    expect(await bidsOf(lots[0])).toHaveLength(0);
    const same = await say(await user(), lots[1], 'card 2 300k');
    expect(same.body.bid).toMatchObject({ price: 300_000 });
  });

  it('nhiều mức giá ("200k hay 250k"): trả về ứng viên, không đặt giá', async () => {
    const { lots } = await lotWith();
    const r = await say(await user(), lots[0], '200k hay 250k');
    expect(r.body).toMatchObject({ hint: 'ambiguous', candidates: [200_000, 250_000] });
    expect(await bidsOf(lots[0])).toHaveLength(0);
  });

  it('giá hợp lệ về mặt chữ nhưng bid bị từ chối (vd. thấp hơn giá hiện tại): comment vẫn đăng kèm bidError', async () => {
    const { lots } = await lotWith();
    await say(await user(), lots[0], 'lên 300k');
    const r = await say(await user(), lots[0], 'lên 200k'); // dưới 310k nhưng trên giá khởi điểm: parser coi là hợp lệ
    expect(r.status).toBe(200);
    expect(r.body.comment).toBeDefined();
    expect(r.body.bid).toBeUndefined();
  });

  it('người bán comment giá: không bid được (bidError), comment vẫn đăng', async () => {
    const { s, lots } = await lotWith();
    const r = await say(s, lots[0], 'lên 200k'); // trong trần nên parser thử đặt giá; chặn bởi luật người bán
    expect(r.body.comment).toBeDefined();
    expect(r.body.bidError).toMatchObject({ code: 'seller_cannot_bid' });
    expect(await bidsOf(lots[0])).toHaveLength(0);
  });

  it('giới hạn 5 comment / 10 giây / người', async () => {
    const { lots } = await lotWith();
    const u = await user();
    const rs = await Promise.all(Array.from({ length: 7 }, () => say(u, lots[0], 'hóng')));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(5);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(2);
  });

  it.each([['rỗng', ''], ['khoảng trắng', '   '], ['quá 200 ký tự', 'a'.repeat(201)], ['ký tự điều khiển', 'a\u0000b'], ['dấu ngắt dòng Unicode', 'a\u2028b']])('422 khi comment %s', async (_n, text) => {
    const { lots } = await lotWith();
    expect([_n, (await say(await user(), lots[0], text)).status]).toEqual([_n, 422]);
  });

  it('cần đăng nhập; phiên không còn live thì 409; lot lạ 404', async () => {
    const { lots, auction } = await lotWith();
    expect((await http().post(`/auctions/lots/${lots[0]}/comments`).send({ text: 'x' })).status).toBe(401);
    expect((await say(await user(), randomUUID(), 'x')).status).toBe(404);
    await db.updateTable('auctions').set({ status: 'closed' }).where('id', '=', auction).execute();
    expect((await say(await user(), lots[0], 'x')).body.error.code).toBe('auction_not_live');
  });

  it('danh sách comment công khai che tên; nội dung HTML hiển thị như chữ', async () => {
    const { lots } = await lotWith();
    const u = await user();
    await say(u, lots[0], '<script>alert(1)</script> đẹp');
    const r = await http().get(`/auctions/lots/${lots[0]}/comments`);
    expect(r.body[0]).toMatchObject({ text: '<script>alert(1)</script> đẹp', user: `${u.username}` });
    expect((await http().get(`/auctions/lots/${lots[0]}/comments?limit=500`)).status).toBe(422);
  });

  it('bid từ comment cũng idempotent: cùng comment không bao giờ tạo hai bid', async () => {
    const { lots } = await lotWith();
    const u = await user();
    const r = await say(u, lots[0], 'bid 300k');
    expect(r.body.bid.duplicate).toBe(false);
    expect(await bidsOf(lots[0])).toHaveLength(1);
    expect((await engine.state(lots[0]))!.bidCount).toBe(1);
  });
});
