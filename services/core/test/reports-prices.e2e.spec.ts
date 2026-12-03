import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { AuctionEngine, keys } from '../src/modules/auctions/auction-engine.service';
import { AuctionsService } from '../src/modules/auctions/auctions.service';
import { BidWriter } from '../src/modules/auctions/bid-writer.service';
import { ListingsService } from '../src/modules/listings/listings.service';
import { PricesService, priceKey } from '../src/modules/prices/prices.service';
import { createApp, Http, makeStaff, makeUser, quickUsers, seedCard, seedDeal, seedListingSold, seedReadyMedia, uniq } from './helpers';

const DAY = 86_400_000;
const H = (u: { auth: string }) => ({ Authorization: u.auth });

describe('báo cáo / tranh chấp (6.8)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  beforeAll(async () => { ({ app, db, http } = await createApp()); });
  afterAll(() => app.close());

  const report = (u: { auth: string }, targetType: string, targetId: string, reason = 'Nội dung này vi phạm quy định cộng đồng') => http().post('/reports').set(H(u)).send({ targetType, targetId, reason });
  async function sellerWithListing() {
    const s = await makeUser(http);
    await http().put('/trust/facebook').set(H(s)).send({ url: `https://www.facebook.com/${uniq('r').replace(/_/g, '')}` });
    const card = await seedCard(db); const m = await seedReadyMedia(db, s.id);
    const l = await app.get(ListingsService).createDraft(s.id, { cardId: card.cardId, condition: 'NM', price: 50_000, mediaIds: [m] });
    await app.get(ListingsService).publish(s.id, l.id, 'fixed');
    return { s, listingId: l.id };
  }
  const row = (id: string) => db.selectFrom('reports').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  const strikes = async (userId: string) => (await db.selectFrom('user_strikes').select('id').where('user_id', '=', userId).execute()).length;

  it('báo cáo người dùng / tin đăng / phiên / giao dịch / tin nhắn: gắn đúng người bị báo cáo', async () => {
    const [x, y] = await Promise.all([makeUser(http), makeUser(http)]);
    const { s, listingId } = await sellerWithListing();
    expect((await report(x, 'user', y.username.toUpperCase())).status).toBe(201);
    expect((await db.selectFrom('reports').select('target_user_id').where('reporter_id', '=', x.id).executeTakeFirstOrThrow()).target_user_id).toBe(y.id);
    const lr = await report(x, 'listing', listingId);
    expect((await row(lr.body.id)).target_user_id).toBe(s.id);
    const dealId = await seedDeal(db, { buyer: x.id, seller: y.id });
    const dr = await report(x, 'deal', dealId);
    expect((await row(dr.body.id)).target_user_id).toBe(y.id);
    // tin nhắn: người báo phải là thành viên hội thoại
    const conv = (await http().post('/chat/conversations').set(H(x)).send({ username: y.username })).body.id;
    const msg = (await http().post(`/chat/conversations/${conv}/messages`).set(H(y)).send({ clientMsgId: randomUUID(), body: 'link lừa đảo' })).body;
    const mr = await report(x, 'message', msg.id);
    expect(mr.status).toBe(201);
    expect((await row(mr.body.id)).target_user_id).toBe(y.id);
    const stranger = await makeUser(http);
    expect((await report(stranger, 'message', msg.id)).status).toBe(404);   // người ngoài không báo cáo được tin nhắn riêng tư
    expect((await report(stranger, 'deal', dealId)).status).toBe(404);      // và không báo cáo được deal không liên quan
  });

  it('từ chối: tự báo cáo, đối tượng không tồn tại, trùng báo cáo đang mở, lý do ngắn/trường lạ; cần đăng nhập', async () => {
    const [x, y] = await Promise.all([makeUser(http), makeUser(http)]);
    expect((await report(x, 'user', x.username)).body.error.code).toBe('cannot_report_self');
    expect((await report(x, 'user', 'khong_ton_tai_xyz')).status).toBe(404);
    expect((await report(x, 'listing', randomUUID())).status).toBe(404);
    expect((await report(x, 'listing', 'khong-phai-uuid')).status).toBe(404);
    expect((await report(x, 'user', y.username)).status).toBe(201);
    expect((await report(x, 'user', y.username)).body.error.code).toBe('report_exists');
    expect((await report(x, 'user', y.username, 'ngắn')).status).toBe(422);
    expect((await http().post('/reports').set(H(x)).send({ targetType: 'user', targetId: y.username, reason: 'đủ dài rồi nhé', admin: true })).status).toBe(422);
    expect((await http().post('/reports').send({})).status).toBe(401);
  });

  describe('hàng đợi moderator', () => {
    const resolve = (mod: { auth: string }, id: string, body: object) => http().post(`/admin/reports/${id}/resolve`).set(H(mod)).send({ note: 'đã xem xét kỹ', ...body });

    it('hàng đợi liệt kê báo cáo mở kèm số strike hiện có; người thường không xem được', async () => {
      const [x, y, mod] = [await makeUser(http), await makeUser(http), await makeStaff(http, 'moderator', db)];
      const r = await report(x, 'user', y.username);
      const q = (await http().get('/admin/reports').query({ limit: 100 }).set(H(mod))).body;
      expect(q.find((i: any) => i.id === r.body.id)).toMatchObject({ targetType: 'user', reporter: x.username, targetUser: y.username, targetStrikes: 0 });
      expect((await http().get('/admin/reports').set(H(x))).status).toBe(403);
    });

    it('dismiss / warn / strike: cập nhật trạng thái, strike thật, thông báo cho người bị nhắc và người báo cáo, có audit', async () => {
      const [x, y, mod] = [await makeUser(http), await makeUser(http), await makeStaff(http, 'moderator', db)];
      const a = (await report(x, 'user', y.username)).body.id;
      expect((await resolve(mod, a, { action: 'dismiss' })).status).toBe(200);
      expect((await row(a))).toMatchObject({ status: 'dismissed', action: 'dismiss', handled_by: mod.id });
      const [z] = [await makeUser(http)];
      const w = (await report(z, 'user', y.username)).body.id;
      await resolve(mod, w, { action: 'warn' });
      expect((await db.selectFrom('notifications').select('type').where('user_id', '=', y.id).execute()).map((n) => n.type)).toContain('moderator_warning');
      const [z2] = [await makeUser(http)];
      const st = (await report(z2, 'user', y.username)).body.id;
      expect(await strikes(y.id)).toBe(0);
      await resolve(mod, st, { action: 'strike' });
      expect(await strikes(y.id)).toBe(1);
      expect((await db.selectFrom('user_strikes').select(['source_type', 'created_by']).where('user_id', '=', y.id).executeTakeFirstOrThrow())).toEqual({ source_type: 'report', created_by: mod.id });
      expect((await db.selectFrom('notifications').select('type').where('user_id', '=', z2.id).execute()).map((n) => n.type)).toContain('report_resolved');
      expect((await db.selectFrom('audit_logs').select('metadata').where('action', '=', 'report.resolved').where('target_id', '=', st).executeTakeFirstOrThrow()).metadata).toMatchObject({ action: 'strike', targetUser: y.id });
    });

    it('xử lý đồng thời / xử lý lại: chỉ một moderator thắng, strike không nhân đôi', async () => {
      const [x, y, m1, m2] = [await makeUser(http), await makeUser(http), await makeStaff(http, 'moderator', db), await makeStaff(http, 'moderator', db)];
      const r = (await report(x, 'user', y.username)).body.id;
      const rs = await Promise.all([resolve(m1, r, { action: 'strike' }), resolve(m2, r, { action: 'strike' }), resolve(m1, r, { action: 'dismiss' })]);
      expect(rs.filter((o) => o.status === 200)).toHaveLength(1);
      expect(rs.filter((o) => o.status === 409)).toHaveLength(2);
      expect(await strikes(y.id)).toBeLessThanOrEqual(1);
    });

    it('cần lý do; void_bid cần chỉ rõ bid; strike/warn cần có người bị báo cáo; id lạ 404', async () => {
      const [x, y, mod] = [await makeUser(http), await makeUser(http), await makeStaff(http, 'moderator', db)];
      const r = (await report(x, 'user', y.username)).body.id;
      expect((await http().post(`/admin/reports/${r}/resolve`).set(H(mod)).send({ action: 'dismiss' })).status).toBe(422);
      expect((await resolve(mod, r, { action: 'void_bid' })).body.error.code).toBe('bid_required');
      expect((await resolve(mod, randomUUID(), { action: 'dismiss' })).status).toBe(404);
      expect((await row(r)).status).toBe('open'); // các lỗi trên không làm báo cáo bị đóng
    });

    it('void_bid: hủy bid liên quan (tính lại người dẫn đầu); nếu hành động phụ thất bại thì báo cáo QUAY LẠI hàng đợi', async () => {
      const [x, mod] = [await makeUser(http), await makeStaff(http, 'moderator', db)];
      const { s, listingId } = await sellerWithListing();
      await listingsUnpub(s.id, listingId);
      const card = await seedCard(db); const m = await seedReadyMedia(db, s.id);
      const d = await app.get(ListingsService).createDraft(s.id, { cardId: card.cardId, condition: 'NM', price: 5000, mediaIds: [m] });
      const a = await app.get(AuctionsService).create(s.id, { title: 't', endsAt: new Date(Date.now() + 3600_000), lots: [{ listingId: d.id, startPrice: 10_000, step: 1_000 }] });
      const lot = a.lots[0].id;
      const bidder = await makeUser(http);
      await app.get(AuctionsService).placeBid(bidder.id, undefined, lot, 30_000);
      await app.get(BidWriter).drain();
      const bid = await db.selectFrom('bids').select('id').where('lot_id', '=', lot).executeTakeFirstOrThrow();
      const rep = (await report(x, 'user', bidder.username)).body.id;
      expect((await resolve(mod, rep, { action: 'void_bid', bidId: '999999999' })).status).toBe(404); // bid không tồn tại
      expect((await row(rep)).status).toBe('open');                                                     // quay lại hàng đợi
      expect((await resolve(mod, rep, { action: 'void_bid', bidId: bid.id })).status).toBe(200);
      expect((await db.selectFrom('bids').select('voided_at').where('id', '=', bid.id).executeTakeFirstOrThrow()).voided_at).toBeInstanceOf(Date);
      expect((await app.get(AuctionEngine).state(lot))!.leaderId).toBe('');
    });
  });
  async function listingsUnpub(sellerId: string, id: string) { await app.get(ListingsService).unpublish(sellerId, id); }
});

describe('biểu đồ giá (6.9)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let prices: PricesService;
  beforeAll(async () => { ({ app, db, http } = await createApp()); prices = app.get(PricesService); });
  afterAll(() => app.close());

  /** Một deal đã hoàn tất có một thẻ (card/printing/tình trạng cho trước) với giá và thời điểm cho trước. */
  async function trade(o: { cardId: string; printing?: { entryId: string; locale: string; edition: string }; condition?: string; price: number; at: Date; status?: 'completed' | 'open' }) {
    const [buyer, seller] = await quickUsers(db, 2);
    const lid = await seedListingSold(db, seller, { cardId: o.cardId, price: o.price, condition: o.condition, printing: o.printing });
    const dealId = await seedDeal(db, { buyer, seller, status: o.status ?? 'completed', completedAt: o.at, items: [{ listingId: lid, price: o.price }] });
    const n = await prices.recordDeal(dealId);
    return { dealId, n };
  }
  const at = (h: number, daysAgo = 0) => { const d = new Date(Date.now() - daysAgo * DAY); d.setUTCHours(h, 0, 0, 0); return d; };
  const key = (c: { cardId: string; printing: any }, condition = 'NM') => priceKey({ cardId: c.cardId, entryId: c.printing.entryId, locale: c.printing.locale, edition: c.printing.edition, condition });

  it('chỉ deal HOÀN TẤT mới có giá; deal chưa hoàn tất không tạo trade', async () => {
    const c = await seedCard(db);
    expect((await trade({ ...c, price: 100_000, at: at(10), status: 'open' })).n).toBe(0);
    expect((await trade({ ...c, price: 100_000, at: at(10) })).n).toBe(1);
  });

  it('ghi giá idempotent: chạy lại không tạo trade/nến trùng', async () => {
    const c = await seedCard(db);
    const t = await trade({ ...c, price: 100_000, at: at(9) });
    expect(await prices.recordDeal(t.dealId)).toBe(0);
    expect((await db.selectFrom('price_trades').select('id').where('deal_id', '=', t.dealId).execute())).toHaveLength(1);
  });

  it('nến ngày đúng OHLC + khối lượng từ nhiều giao dịch trong ngày (theo thời gian)', async () => {
    const c = await seedCard(db);
    for (const [h, p] of [[8, 100_000], [10, 130_000], [12, 90_000], [15, 110_000]] as const) await trade({ ...c, price: p, at: at(h) });
    const k = key(c);
    const day = (await db.selectFrom('price_candles_daily').selectAll().where('price_key', '=', k).executeTakeFirstOrThrow());
    expect([day.open, day.high, day.low, day.close, day.volume]).toEqual(['100000', '130000', '90000', '110000', 4]);
  });

  it('khóa giá phân biệt tình trạng và phiên bản in (không gộp các thẻ khác nhau)', async () => {
    const c = await seedCard(db);
    await trade({ ...c, price: 100_000, at: at(9), condition: 'NM' });
    await trade({ ...c, price: 40_000, at: at(10), condition: 'DMG' });
    const other = await seedCard(db);
    await trade({ ...other, price: 999_000, at: at(11) });
    expect((await prices.candles(key(c, 'NM'), 30)).candles[0]).toMatchObject({ close: 100_000, volume: 1 });
    expect((await prices.candles(key(c, 'DMG'), 30)).candles[0]).toMatchObject({ close: 40_000, volume: 1 });
    expect(key(c)).not.toBe(key(other));
  });

  it('giao dịch lệch bất thường (>10 lần trung vị, đủ ≥5 trade) bị loại tự động; không làm méo nến', async () => {
    const c = await seedCard(db);
    for (let i = 0; i < 5; i++) await trade({ ...c, price: 100_000 + i * 1_000, at: at(8 + i, 3) });
    const out = await trade({ ...c, price: 5_000_000, at: at(9, 1) });
    expect(out.n).toBe(1);
    expect((await db.selectFrom('price_trades').select(['excluded', 'excluded_reason']).where('deal_id', '=', out.dealId).executeTakeFirstOrThrow())).toEqual({ excluded: true, excluded_reason: 'outlier' });
    const cs = (await prices.candles(key(c), 30)).candles;
    expect(Math.max(...cs.map((x: any) => x.high))).toBeLessThan(200_000);
    const cheap = await trade({ ...c, price: 3_000, at: at(10, 1) });
    expect((await db.selectFrom('price_trades').select('excluded_reason').where('deal_id', '=', cheap.dealId).executeTakeFirstOrThrow()).excluded_reason).toBe('outlier');
  });

  it('chưa đủ 5 trade thì KHÔNG loại outlier (chưa có trung vị đáng tin)', async () => {
    const c = await seedCard(db);
    await trade({ ...c, price: 100_000, at: at(9, 2) });
    const t = await trade({ ...c, price: 5_000_000, at: at(10, 1) });
    expect((await db.selectFrom('price_trades').select('excluded').where('deal_id', '=', t.dealId).executeTakeFirstOrThrow()).excluded).toBe(false);
  });

  it('loại một deal (void/tranh chấp) dựng lại nến; hết trade thì xóa nến (nến rỗng)', async () => {
    const c = await seedCard(db);
    const a = await trade({ ...c, price: 100_000, at: at(9) });
    const b = await trade({ ...c, price: 300_000, at: at(10) });
    await prices.excludeDeal(b.dealId, 'void');
    expect((await db.selectFrom('price_candles_daily').selectAll().where('price_key', '=', key(c)).executeTakeFirstOrThrow())).toMatchObject({ high: '100000', volume: 1 });
    await prices.excludeDeal(a.dealId, 'dispute');
    expect((await db.selectFrom('price_candles_daily').select('day').where('price_key', '=', key(c)).execute())).toHaveLength(0);
  });

  describe('API', () => {
    it('trả nến theo (card, phiên bản, tình trạng); dưới 5 trade gắn "dữ liệu ít"; đủ 5 thì bỏ nhãn', async () => {
      const c = await seedCard(db);
      const q = { entry: c.printing.entryId, locale: c.printing.locale, edition: c.printing.edition, condition: 'NM', days: 90 };
      const empty = await http().get(`/prices/${c.cardId}`).query(q);
      expect(empty.body).toMatchObject({ lowData: true, trades: 0, candles: [] });
      for (let i = 0; i < 2; i++) await trade({ ...c, price: 100_000 + i, at: at(9 + i, 1) });
      await prices.rebuildCandle(key(c), at(9, 1)); // làm mới cache
      const few = (await http().get(`/prices/${c.cardId}`).query(q)).body;
      expect(few).toMatchObject({ lowData: true, trades: 2 });
      for (let i = 0; i < 3; i++) await trade({ ...c, price: 100_000 + i, at: at(12 + i, 2) });
      await prices.rebuildCandle(key(c), at(12, 2));
      const many = (await http().get(`/prices/${c.cardId}`).query(q)).body;
      expect(many).toMatchObject({ lowData: false, trades: 5 });
      expect(many.candles[0]).toEqual({ day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), open: expect.any(Number), high: expect.any(Number), low: expect.any(Number), close: expect.any(Number), volume: expect.any(Number) });
      expect(many.candles.map((x: any) => x.day)).toEqual([...many.candles.map((x: any) => x.day)].sort()); // theo thứ tự ngày
    });

    it('cửa sổ ngày: nến cũ hơn cửa sổ không xuất hiện', async () => {
      const c = await seedCard(db);
      await trade({ ...c, price: 100_000, at: at(9, 200) });
      const q = { entry: c.printing.entryId, locale: c.printing.locale, edition: c.printing.edition, condition: 'NM' };
      expect((await http().get(`/prices/${c.cardId}`).query({ ...q, days: 90 })).body.candles).toHaveLength(0);
      expect((await http().get(`/prices/${c.cardId}`).query({ ...q, days: 365 })).body.candles).toHaveLength(1);
    });

    it('cache ngắn hạn bị xóa khi dữ liệu đổi (không phục vụ giá cũ sau khi void)', async () => {
      const c = await seedCard(db);
      const t = await trade({ ...c, price: 100_000, at: at(9, 1) });
      const q = { entry: c.printing.entryId, locale: c.printing.locale, edition: c.printing.edition, condition: 'NM', days: 30 };
      expect((await http().get(`/prices/${c.cardId}`).query(q)).body.trades).toBe(1);
      await prices.excludeDeal(t.dealId, 'void');
      expect((await http().get(`/prices/${c.cardId}`).query(q)).body.trades).toBe(0);
    });

    it('tham số sai bị từ chối; công khai (không cần đăng nhập)', async () => {
      const c = await seedCard(db);
      expect((await http().get(`/prices/${c.cardId}`)).status).toBe(200);
      expect((await http().get('/prices/khong-phai-uuid')).status).toBe(400);
      for (const bad of [{ days: 3 }, { days: 5000 }, { condition: 'MINT' }, { entry: 'x' }]) expect([JSON.stringify(bad), (await http().get(`/prices/${c.cardId}`).query(bad)).status]).toEqual([JSON.stringify(bad), 422]);
    });
  });
});
