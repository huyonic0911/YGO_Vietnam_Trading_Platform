import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Kysely, sql } from 'kysely';
import { Database } from '../src/db/schema';
import { AuctionCloser } from '../src/modules/auctions/auction-closer.service';
import { AuctionEngine, keys } from '../src/modules/auctions/auction-engine.service';
import { AuctionsService } from '../src/modules/auctions/auctions.service';
import { BidWriter } from '../src/modules/auctions/bid-writer.service';
import { DealsService } from '../src/modules/deals/deals.service';
import { HoldingService } from '../src/modules/deals/holding.service';
import { ListingsService } from '../src/modules/listings/listings.service';
import { StatsService } from '../src/modules/stats/stats.service';
import { createApp, Http, makeStaff, makeUser, seedCard, seedReadyMedia, uniq } from './helpers';

const DAY = 86_400_000;

describe('holding, deal, uy tín (Bước 6)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let listings: ListingsService;
  let deals: DealsService;
  let holding: HoldingService;
  let stats: StatsService;
  beforeAll(async () => {
    ({ app, db, http } = await createApp());
    [listings, deals, holding, stats] = [app.get(ListingsService), app.get(DealsService), app.get(HoldingService), app.get(StatsService)];
  });
  afterAll(() => app.close());

  type U = { id: string; username: string; auth: string };
  const H = (u: { auth: string }) => ({ Authorization: u.auth });
  const seller = async () => { const u = await makeUser(http); await http().put('/trust/facebook').set(H(u)).send({ url: `https://www.facebook.com/${uniq('s').replace(/_/g, '')}` }); return u; };
  async function listed(s: U, price = 100_000, condition = 'NM') {
    const card = await seedCard(db);
    const m = await seedReadyMedia(db, s.id);
    const d = await listings.createDraft(s.id, { cardId: card.cardId, printing: card.printing, condition: condition as any, price, mediaIds: [m] });
    await listings.publish(s.id, d.id, 'fixed');
    return { id: d.id as string, cardId: card.cardId, printing: card.printing };
  }
  const buy = (u: U, id: string) => http().post(`/listings/${id}/buy`).set(H(u));
  const status = async (id: string) => (await db.selectFrom('listing_items').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;
  const notifs = (u: U) => db.selectFrom('notifications').select(['type', 'data']).where('user_id', '=', u.id).orderBy('created_at').execute();

  /** seller + buyer + một thẻ đã mua + đã "chốt kèo". */
  async function started(price = 100_000) {
    const [s, b] = [await seller(), await makeUser(http)];
    const l = await listed(s, price);
    const group = (await buy(b, l.id)).body.groupId as string;
    const nego = await http().post(`/holdings/${group}/negotiate`).set(H(b));
    return { s, b, l, group, dealId: nego.body.dealId as string, nego };
  }
  const confirm = (u: U, dealId: string) => http().post(`/deals/${dealId}/confirm`).set(H(u));
  async function completed(price = 100_000) { const d = await started(price); await confirm(d.b, d.dealId); await confirm(d.s, d.dealId); return d; }
  const dealRow = (id: string) => db.selectFrom('deals').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

  describe('mua thường -> holding (6.1)', () => {
    it('mua: thẻ chuyển reserved, vào holding với tổng tiền đúng, phí ship "thương lượng sau"; hai bên được thông báo', async () => {
      const [s, b] = [await seller(), await makeUser(http)];
      const l = await listed(s, 150_000);
      const r = await buy(b, l.id);
      expect(r.status).toBe(200);
      expect(await status(l.id)).toBe('reserved');
      const v = await http().get(`/holdings/${r.body.groupId}`).set(H(b));
      expect(v.body).toMatchObject({ status: 'holding', role: 'buyer', itemsTotal: 150_000, shippingFee: null, shippingNegotiable: true, total: 150_000, deal: null });
      expect(v.body.items).toHaveLength(1);
      expect(v.body.items[0]).toMatchObject({ price: 150_000, condition: 'NM', source: 'fixed' });
      expect(v.body.items[0].thumbUrl).toContain('_thumb');
      expect((await notifs(b)).map((n) => n.type)).toContain('purchase_ok');
      expect((await notifs(s)).map((n) => n.type)).toContain('item_purchased');
    });

    it('nhiều thẻ của cùng một shop gom vào MỘT holding (tổng tiền cộng dồn); người mua khác có holding riêng', async () => {
      const [s, b, c] = [await seller(), await makeUser(http), await makeUser(http)];
      const [l1, l2, l3] = [await listed(s, 100_000), await listed(s, 250_000), await listed(s, 40_000)];
      const g1 = (await buy(b, l1.id)).body.groupId;
      const g2 = (await buy(b, l2.id)).body.groupId;
      const g3 = (await buy(c, l3.id)).body.groupId;
      expect(g2).toBe(g1);
      expect(g3).not.toBe(g1);
      expect((await http().get(`/holdings/${g1}`).set(H(b))).body).toMatchObject({ itemsTotal: 350_000, total: 350_000 });
      expect((await http().get('/holdings').query({ role: 'buyer' }).set(H(b))).body[0]).toMatchObject({ itemCount: 2, itemsTotal: 350_000 });
      expect((await http().get('/holdings').query({ role: 'seller' }).set(H(s))).body).toHaveLength(2);
    });

    it('mua đồng thời cùng một thẻ: đúng MỘT người thành công (cấm bán trùng)', async () => {
      const s = await seller();
      const l = await listed(s);
      const buyers = await Promise.all(Array.from({ length: 10 }, () => makeUser(http)));
      const rs = await Promise.all(buyers.map((b) => buy(b, l.id)));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(9);
      expect((await db.selectFrom('holding_items').select('id').where('listing_id', '=', l.id).execute())).toHaveLength(1);
    });

    it('cùng người mua mua nhiều thẻ của một shop đồng thời: chỉ một holding, đủ thẻ', async () => {
      const [s, b] = [await seller(), await makeUser(http)];
      const ls = await Promise.all(Array.from({ length: 5 }, () => listed(s, 20_000)));
      const rs = await Promise.all(ls.map((l) => buy(b, l.id)));
      expect(rs.every((r) => r.status === 200)).toBe(true);
      expect(new Set(rs.map((r) => r.body.groupId)).size).toBe(1);
      expect((await http().get(`/holdings/${rs[0].body.groupId}`).set(H(b))).body.items).toHaveLength(5);
    });

    it('người bán không mua hàng của mình; tin không còn bán/đã nằm kênh đấu giá -> 409; khách 401', async () => {
      const [s, b] = [await seller(), await makeUser(http)];
      const l = await listed(s);
      expect((await buy(s, l.id)).body.error.code).toBe('seller_cannot_buy');
      await listings.unpublish(s.id, l.id);
      expect((await buy(b, l.id)).body.error.code).toBe('listing_unavailable');
      expect((await http().post(`/listings/${l.id}/buy`)).status).toBe(401);
      expect((await buy(b, randomUUID())).body.error.code).toBe('listing_unavailable');
    });

    it('người ngoài không xem được holding (404)', async () => {
      const [s, b, x] = [await seller(), await makeUser(http), await makeUser(http)];
      const g = (await buy(b, (await listed(s)).id)).body.groupId;
      expect((await http().get(`/holdings/${g}`).set(H(x))).status).toBe(404);
      expect((await http().post(`/holdings/${g}/negotiate`).set(H(x))).status).toBe(404);
      expect((await http().get(`/holdings/${g}`).set(H(s))).body.role).toBe('seller');
    });
  });

  describe('đấu giá -> holding', () => {
    it('thắng nhiều lot của một shop => MỘT holding đúng tổng tiền + phí ship của phiên; thông báo thắng; chốt lại không nhân đôi', async () => {
      const s = await seller();
      const buyer = await makeUser(http);
      const ids = await Promise.all([1, 2].map(async () => { const card = await seedCard(db); const m = await seedReadyMedia(db, s.id); return (await listings.createDraft(s.id, { cardId: card.cardId, condition: 'NM', price: 5000, mediaIds: [m] })).id; }));
      const a = await http().post('/auctions').set(H(s)).send({ title: 'x', endsAt: new Date(Date.now() + 3600_000).toISOString(), shippingFee: 30_000, lots: ids.map((listingId) => ({ listingId, startPrice: 10_000, step: 1_000 })) });
      expect(a.status).toBe(201);
      const [engine, writer, closer] = [app.get(AuctionEngine), app.get(BidWriter), app.get(AuctionCloser)];
      const prices = [120_000, 80_000];
      for (let i = 0; i < 2; i++) await app.get(AuctionsService).placeBid(buyer.id, undefined, a.body.lots[i].id, prices[i]);
      for (const lot of a.body.lots) {
        const past = Date.now() - 1000;
        await engine.client.hset(keys.lot(lot.id), 'ends_at', String(past));
        await db.updateTable('auction_lots').set({ ends_at: new Date(past) }).where('id', '=', lot.id).execute();
        await writer.drain();
        expect(await closer.closeLot(lot.id)).toBe('closed');
        expect(await closer.closeLot(lot.id)).toBe('already_closed'); // chốt lại không nhân đôi holding
      }
      const groups = await holding.list(buyer.id, { role: 'buyer' });
      expect(groups).toHaveLength(1);
      const v = await http().get(`/holdings/${groups[0].id}`).set(H(buyer));
      expect(v.body).toMatchObject({ itemsTotal: 200_000, shippingFee: 30_000, total: 230_000, shippingNegotiable: false });
      expect(v.body.items.map((i: any) => i.source)).toEqual(['auction', 'auction']);
      expect((await notifs(buyer)).filter((n) => n.type === 'auction_won')).toHaveLength(2);
      expect((await notifs(s)).filter((n) => n.type === 'auction_sold')).toHaveLength(2);
    });
  });

  describe('chốt kèo (negotiate)', () => {
    it('tạo deal + hội thoại hai bên + thông báo người bán; gọi lại (kể cả đồng thời) chỉ có MỘT deal', async () => {
      const [s, b] = [await seller(), await makeUser(http)];
      const g = (await buy(b, (await listed(s, 60_000)).id)).body.groupId;
      const rs = await Promise.all(Array.from({ length: 5 }, () => http().post(`/holdings/${g}/negotiate`).set(H(b))));
      expect(rs.every((r) => r.status === 200)).toBe(true);
      expect(new Set(rs.map((r) => r.body.dealId)).size).toBe(1);
      expect(rs.filter((r) => r.body.created)).toHaveLength(1);
      const d = await dealRow(rs[0].body.dealId);
      expect(d).toMatchObject({ status: 'open', amount: '60000', buyer_id: b.id, seller_id: s.id });
      expect((await http().get('/chat/conversations/' + rs[0].body.conversationId + '/messages').set(H(b))).status).toBe(200); // hội thoại tồn tại cho cả hai
      expect((await http().get('/chat/conversations/' + rs[0].body.conversationId + '/messages').set(H(s))).status).toBe(200);
      expect((await notifs(s)).filter((n) => n.type === 'deal_started')).toHaveLength(1);
      expect((await db.selectFrom('holding_groups').select('status').where('id', '=', g).executeTakeFirstOrThrow()).status).toBe('negotiating');
    });

    it('chỉ người mua chốt kèo; holding đã hết hạn thì không chốt được', async () => {
      const [s, b] = [await seller(), await makeUser(http)];
      const g = (await buy(b, (await listed(s)).id)).body.groupId;
      expect((await http().post(`/holdings/${g}/negotiate`).set(H(s))).status).toBe(404);
      await db.updateTable('holding_groups').set({ expires_at: new Date(Date.now() - 1000) }).where('id', '=', g).execute();
      expect((await http().post(`/holdings/${g}/negotiate`).set(H(b))).body.error.code).toBe('holding_expired');
    });

    it('thẻ mới mua sau khi đã chốt kèo vào holding MỚI (không đổi tổng tiền của deal đang chạy)', async () => {
      const d = await started(100_000);
      const l2 = await listed(d.s, 50_000);
      const g2 = (await buy(d.b, l2.id)).body.groupId;
      expect(g2).not.toBe(d.group);
      expect(Number((await dealRow(d.dealId)).amount)).toBe(100_000);
    });
  });

  describe('hai bên xác nhận (6.2)', () => {
    it('một bên xác nhận thì CHƯA hoàn tất; đủ cả hai mới completed; thẻ sold; ghi giá; thống kê; thông báo', async () => {
      const d = await started(120_000);
      expect((await confirm(d.b, d.dealId)).body.status).toBe('open');
      expect((await dealRow(d.dealId)).status).toBe('open');
      expect(await status(d.l.id)).toBe('reserved');
      expect((await notifs(d.s)).map((n) => n.type)).toContain('deal_confirm_requested');
      expect((await confirm(d.s, d.dealId)).body.status).toBe('completed');
      const row = await dealRow(d.dealId);
      expect(row.status).toBe('completed');
      expect(row.completed_at).toBeInstanceOf(Date);
      expect(await status(d.l.id)).toBe('sold');
      expect((await db.selectFrom('price_trades').select(['price', 'excluded']).where('deal_id', '=', d.dealId).execute())).toEqual([{ price: '120000', excluded: false }]);
      expect((await stats.get(d.b.id)).buyer.completed).toBe(1);
      expect((await stats.get(d.s.id)).seller.completed).toBe(1);
      for (const u of [d.b, d.s]) expect((await notifs(u)).map((n) => n.type)).toContain('deal_completed');
    });

    it('xác nhận lặp lại là idempotent (không đổi mốc, không lỗi); xác nhận sau khi hoàn tất vẫn trả completed', async () => {
      const d = await started();
      const first = (await dealRow(d.dealId));
      await confirm(d.b, d.dealId);
      const t1 = (await dealRow(d.dealId)).buyer_confirmed_at;
      await new Promise((r) => setTimeout(r, 20));
      expect((await confirm(d.b, d.dealId)).status).toBe(200);
      expect((await dealRow(d.dealId)).buyer_confirmed_at).toEqual(t1);
      expect(first.buyer_confirmed_at).toBeNull();
      await confirm(d.s, d.dealId);
      expect((await confirm(d.b, d.dealId)).body.status).toBe('completed');
    });

    it('hai bên xác nhận ĐỒNG THỜI: hoàn tất đúng một lần (một price_trade, một lần thông báo)', async () => {
      const d = await started(90_000);
      const rs = await Promise.all([confirm(d.b, d.dealId), confirm(d.s, d.dealId), confirm(d.b, d.dealId), confirm(d.s, d.dealId)]);
      expect(rs.every((r) => r.status === 200)).toBe(true);
      expect((await dealRow(d.dealId)).status).toBe('completed');
      expect((await db.selectFrom('price_trades').select('id').where('deal_id', '=', d.dealId).execute())).toHaveLength(1);
      expect((await notifs(d.b)).filter((n) => n.type === 'deal_completed')).toHaveLength(1);
      expect((await stats.get(d.b.id)).buyer.completed).toBe(1);
    });

    it('người ngoài không xác nhận được (404); deal không còn mở thì 409', async () => {
      const d = await started();
      const x = await makeUser(http);
      expect((await confirm(x, d.dealId)).status).toBe(404);
      await db.updateTable('deals').set({ status: 'cancelled' }).where('id', '=', d.dealId).execute();
      expect((await confirm(d.b, d.dealId)).body.error.code).toBe('invalid_state');
    });

    it('chi tiết deal: hai bên xem được, người ngoài 404; có dòng thời gian và hạn xác nhận 7 ngày', async () => {
      const d = await started();
      await confirm(d.b, d.dealId);
      const v = (await http().get(`/deals/${d.dealId}`).set(H(d.s))).body;
      expect(v).toMatchObject({ status: 'open', role: 'seller', amount: 100_000 });
      expect(new Date(v.confirmDeadline).getTime() - Date.now()).toBeGreaterThan(6.9 * DAY);
      expect(v.events.map((e: any) => e.type)).toEqual(['started', 'buyer_confirmed']);
      expect((await http().get(`/deals/${d.dealId}`).set(H(await makeUser(http)))).status).toBe(404);
    });
  });

  describe('nhắc, chưa xác nhận, hết hạn (worker)', () => {
    const backdate = (dealId: string, days: number) => db.updateTable('deals').set({ first_confirmed_at: new Date(Date.now() - days * DAY) }).where('id', '=', dealId).execute();

    it('nhắc ngày 2 và ngày 5 tới bên CHƯA xác nhận, mỗi mốc đúng một lần dù tick nhiều lần', async () => {
      const d = await started();
      await confirm(d.b, d.dealId);
      await backdate(d.dealId, 2.1);
      await deals.tick(); await deals.tick();
      expect((await notifs(d.s)).filter((n) => n.type === 'deal_confirm_reminder')).toHaveLength(1);
      expect((await notifs(d.b)).filter((n) => n.type === 'deal_confirm_reminder')).toHaveLength(0);
      await backdate(d.dealId, 5.1);
      await deals.tick(); await deals.tick();
      expect((await notifs(d.s)).filter((n) => n.type === 'deal_confirm_reminder').map((n: any) => n.data.day)).toEqual([2, 5]);
    });

    it('sau 7 ngày chỉ một bên xác nhận => unconfirmed: không tính thành công/bom, không vào biểu đồ giá, hiển thị riêng', async () => {
      const d = await started();
      await confirm(d.s, d.dealId);
      await backdate(d.dealId, 7.1);
      const r = await deals.tick();
      expect(r.unconfirmed).toBeGreaterThanOrEqual(1);
      expect((await dealRow(d.dealId)).status).toBe('unconfirmed');
      expect(await status(d.l.id)).toBe('sold');
      expect((await db.selectFrom('price_trades').select('id').where('deal_id', '=', d.dealId).execute())).toHaveLength(0);
      const [sb, ss] = [await stats.get(d.b.id), await stats.get(d.s.id)];
      expect([sb.buyer.completed, sb.buyer.bom, sb.buyer.unconfirmed]).toEqual([0, 0, 1]);
      expect([ss.seller.completed, ss.seller.bom, ss.seller.unconfirmed]).toEqual([0, 0, 1]);
      expect((await notifs(d.b)).map((n) => n.type)).toContain('deal_unconfirmed');
      expect((await confirm(d.b, d.dealId)).body.error.code).toBe('invalid_state'); // hết hạn: không xác nhận muộn được
    });

    it('deal chưa ai xác nhận không bao giờ tự thành unconfirmed', async () => {
      const d = await started();
      await db.updateTable('deals').set({ created_at: new Date(Date.now() - 30 * DAY) }).where('id', '=', d.dealId).execute();
      await deals.tick();
      expect((await dealRow(d.dealId)).status).toBe('open');
    });
  });

  describe('báo bom hai chiều (6.3)', () => {
    const report = (u: U, id: string, reason = 'Người kia không thực hiện giao dịch') => http().post(`/deals/${id}/report`).set(H(u)).send({ reason });
    const respond = (u: U, id: string, text = 'Tôi đã chuyển tiền, đây là bằng chứng') => http().post(`/deals/${id}/respond`).set(H(u)).send({ text });
    const strikesOf = async (u: U) => (await db.selectFrom('user_strikes').select(['reason', 'source_type']).where('user_id', '=', u.id).execute());

    it('người bán báo người mua (và ngược lại): có hạn phản hồi 48 giờ, bên kia được thông báo', async () => {
      const d = await started();
      const r = await report(d.s, d.dealId);
      expect(r.body).toMatchObject({ status: 'bom_reported' });
      const hours = (new Date(r.body.respondBy).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(47.9); expect(hours).toBeLessThanOrEqual(48);
      expect((await notifs(d.b)).map((n) => n.type)).toContain('bom_reported');
      const d2 = await started();
      expect((await report(d2.b, d2.dealId)).body.status).toBe('bom_reported'); // người mua báo người bán
    });

    it('chỉ hai bên báo được, lý do tối thiểu 10 ký tự, chỉ khi deal còn mở, không báo hai lần', async () => {
      const d = await started();
      expect((await report(await makeUser(http), d.dealId)).status).toBe(404);
      expect((await report(d.s, d.dealId, 'ngắn')).status).toBe(422);
      expect((await report(d.s, d.dealId)).status).toBe(200);
      expect((await report(d.s, d.dealId)).body.error.code).toBe('invalid_state');
      const done = await completed();
      expect((await report(done.s, done.dealId)).body.error.code).toBe('invalid_state');
    });

    it('bên bị báo phản hồi đúng hạn => disputed (chờ moderator); người báo không tự phản hồi được; quá hạn thì không phản hồi được', async () => {
      const d = await started();
      await report(d.s, d.dealId);
      expect((await respond(d.s, d.dealId)).status).toBe(403);
      expect((await respond(await makeUser(http), d.dealId)).status).toBe(404);
      expect((await respond(d.b, d.dealId)).body.status).toBe('disputed');
      expect((await notifs(d.s)).map((n) => n.type)).toContain('bom_responded');
      const late = await started();
      await report(late.s, late.dealId);
      await db.updateTable('deals').set({ contest_until: new Date(Date.now() - 1000) }).where('id', '=', late.dealId).execute();
      expect((await respond(late.b, late.dealId)).body.error.code).toBe('contest_closed');
    });

    it('không phản hồi sau 48 giờ => bom_confirmed: strike bên bị báo, thẻ trả về bán, thống kê bom đúng vai trò', async () => {
      const d = await started();
      await report(d.s, d.dealId);
      await db.updateTable('deals').set({ contest_until: new Date(Date.now() - 1000) }).where('id', '=', d.dealId).execute();
      expect((await deals.tick()).bomConfirmed).toBeGreaterThanOrEqual(1);
      const row = await dealRow(d.dealId);
      expect([row.status, row.bom_against]).toEqual(['bom_confirmed', d.b.id]);
      expect(await strikesOf(d.b)).toEqual([{ reason: expect.stringContaining('Bom hàng'), source_type: 'deal' }]);
      expect(await strikesOf(d.s)).toEqual([]);
      expect(await status(d.l.id)).toBe('active'); // thẻ được nhả để bán lại
      expect((await stats.get(d.b.id)).buyer.bom).toBe(1);
      expect((await stats.get(d.s.id)).seller.bom).toBe(0);
      await deals.tick();
      expect((await strikesOf(d.b))).toHaveLength(1); // tick lại không nhân đôi strike
    });

    it('người mua báo người bán không giao => bom tính cho NGƯỜI BÁN (vai trò bán)', async () => {
      const d = await started();
      await report(d.b, d.dealId, 'Người bán nhận tiền nhưng không giao hàng');
      await db.updateTable('deals').set({ contest_until: new Date(Date.now() - 1000) }).where('id', '=', d.dealId).execute();
      await deals.tick();
      expect((await stats.get(d.s.id)).seller.bom).toBe(1);
      expect((await stats.get(d.b.id)).buyer.bom).toBe(0);
      expect((await db.selectFrom('user_strikes').select('id').where('user_id', '=', d.s.id).execute())).toHaveLength(1);
    });

    describe('moderator quyết định tranh chấp', () => {
      async function disputed() { const d = await started(); await report(d.s, d.dealId); await respond(d.b, d.dealId); return d; }
      const resolve = (mod: { auth: string }, id: string, outcome: string, note = 'đã xem bằng chứng') => http().post(`/admin/deals/${id}/resolve`).set(H(mod)).send({ outcome, note });

      it('reporter_right: bom_confirmed + strike bên bị báo + nhả thẻ + audit', async () => {
        const [d, mod] = [await disputed(), await makeStaff(http, 'moderator', db)];
        expect((await resolve(mod, d.dealId, 'reporter_right')).status).toBe(200);
        expect((await dealRow(d.dealId)).status).toBe('bom_confirmed');
        expect(await strikesOf(d.b)).toHaveLength(1);
        expect(await status(d.l.id)).toBe('active');
        expect((await db.selectFrom('audit_logs').select('actor_id').where('action', '=', 'deal.resolved').where('target_id', '=', d.dealId).executeTakeFirstOrThrow()).actor_id).toBe(mod.id);
      });

      it('reporter_wrong: hủy deal + strike NGƯỜI BÁO SAI, bên bị báo không bị gì', async () => {
        const [d, mod] = [await disputed(), await makeStaff(http, 'moderator', db)];
        await resolve(mod, d.dealId, 'reporter_wrong');
        expect((await dealRow(d.dealId)).status).toBe('cancelled');
        expect(await strikesOf(d.s)).toEqual([{ reason: expect.stringContaining('Báo bom sai'), source_type: 'deal' }]);
        expect(await strikesOf(d.b)).toEqual([]);
        expect((await stats.get(d.b.id)).buyer.bom).toBe(0);
      });

      it('no_fault: hủy, không strike; completed: xác nhận giao dịch đã diễn ra => tính thành công + ghi giá', async () => {
        const [a, b, mod] = [await disputed(), await disputed(), await makeStaff(http, 'moderator', db)];
        await resolve(mod, a.dealId, 'no_fault');
        expect([(await dealRow(a.dealId)).status, (await strikesOf(a.s)).length, (await strikesOf(a.b)).length]).toEqual(['cancelled', 0, 0]);
        await resolve(mod, b.dealId, 'completed');
        expect((await dealRow(b.dealId)).status).toBe('completed');
        expect(await status(b.l.id)).toBe('sold');
        expect((await db.selectFrom('price_trades').select('id').where('deal_id', '=', b.dealId).execute())).toHaveLength(1);
      });

      it('chỉ xử lý được deal đang tranh chấp; xử lý lại/đồng thời chỉ một lần; cần lý do; người thường 403', async () => {
        const [d, mod, mod2] = [await disputed(), await makeStaff(http, 'moderator', db), await makeStaff(http, 'moderator', db)];
        expect((await resolve(d.b, d.dealId, 'reporter_right')).status).toBe(403);
        expect((await http().post(`/admin/deals/${d.dealId}/resolve`).set(H(mod)).send({ outcome: 'reporter_right' })).status).toBe(422);
        const rs = await Promise.all([resolve(mod, d.dealId, 'reporter_right'), resolve(mod2, d.dealId, 'reporter_wrong'), resolve(mod, d.dealId, 'no_fault')]);
        expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
        expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
        const fresh = await started();
        expect((await resolve(mod, fresh.dealId, 'no_fault')).body.error.code).toBe('invalid_state');
      });

      it('hàng đợi moderator liệt kê deal tranh chấp kèm lý do và phản hồi', async () => {
        const [d, mod] = [await disputed(), await makeStaff(http, 'moderator', db)];
        const q = (await http().get('/admin/deals').query({ status: 'disputed', limit: 100 }).set(H(mod))).body;
        expect(q.find((x: any) => x.id === d.dealId)).toMatchObject({ buyer: d.b.username, seller: d.s.username, reportedBy: d.s.username, reason: expect.any(String), response: expect.any(String) });
      });
    });
  });

  describe('hủy theo thỏa thuận', () => {
    it('một bên đề nghị, bên kia đồng ý => hủy và nhả thẻ; đề nghị lặp không tạo trùng', async () => {
      const d = await started();
      const c = (u: U) => http().post(`/deals/${d.dealId}/cancel`).set(H(u));
      expect((await c(d.b)).body).toMatchObject({ status: 'open', cancelRequested: true });
      await c(d.b);
      expect((await db.selectFrom('deal_events').select('id').where('deal_id', '=', d.dealId).where('type', '=', 'cancel_requested').execute())).toHaveLength(1);
      expect((await notifs(d.s)).filter((n) => n.type === 'deal_cancel_requested')).toHaveLength(1);
      expect((await c(d.s)).body.status).toBe('cancelled');
      expect(await status(d.l.id)).toBe('active');
      expect((await stats.get(d.b.id)).buyer).toMatchObject({ completed: 0, bom: 0, unconfirmed: 0 });
    });
  });

  describe('holding hết hạn (6.1)', () => {
    it('nhắc trước khi hết hạn đúng một lần; hết hạn => expired; người bán giải phóng thẻ; người mua không giải phóng được', async () => {
      const [s, b] = [await seller(), await makeUser(http)];
      const l = await listed(s);
      const g = (await buy(b, l.id)).body.groupId;
      await db.updateTable('holding_groups').set({ expires_at: new Date(Date.now() + 2 * DAY) }).where('id', '=', g).execute();
      await holding.tick(); await holding.tick();
      expect((await notifs(b)).filter((n) => n.type === 'holding_expiring')).toHaveLength(1);
      expect((await http().post(`/holdings/${g}/release`).set(H(s))).body.error.code).toBe('not_expired');
      await db.updateTable('holding_groups').set({ expires_at: new Date(Date.now() - 1000) }).where('id', '=', g).execute();
      expect((await holding.tick()).expired).toBeGreaterThanOrEqual(1);
      expect((await db.selectFrom('holding_groups').select('status').where('id', '=', g).executeTakeFirstOrThrow()).status).toBe('expired');
      for (const u of [b, s]) expect((await notifs(u)).map((n) => n.type)).toContain('holding_expired');
      expect((await http().post(`/holdings/${g}/release`).set(H(b))).status).toBe(404);
      expect((await http().post(`/holdings/${g}/release`).set(H(s))).body).toEqual({ released: 1 });
      expect(await status(l.id)).toBe('active');
      expect((await http().post(`/holdings/${g}/release`).set(H(s))).status).toBe(409); // đã giải phóng
      const again = await buy(await makeUser(http), l.id); // thẻ bán lại được cho người khác
      expect(again.status).toBe(200);
    });
  });

  describe('moderator void + cờ nghi làm giả (6.5)', () => {
    it('void deal đã hoàn tất: loại khỏi thống kê VÀ biểu đồ giá, có audit; void lại 409', async () => {
      const d = await completed(200_000);
      const mod = await makeStaff(http, 'moderator', db);
      expect((await stats.get(d.s.id)).seller.completed).toBe(1);
      const key = (await db.selectFrom('price_trades').select('price_key').where('deal_id', '=', d.dealId).executeTakeFirstOrThrow()).price_key;
      expect((await db.selectFrom('price_candles_daily').select('volume').where('price_key', '=', key).execute())).toHaveLength(1);
      const r = await http().post(`/admin/deals/${d.dealId}/void`).set(H(mod)).send({ reason: 'hai nick tự xác nhận cho nhau' });
      expect(r.status).toBe(200);
      expect((await dealRow(d.dealId)).status).toBe('void');
      expect((await stats.get(d.s.id)).seller.completed).toBe(0);
      expect((await db.selectFrom('price_trades').select(['excluded', 'excluded_reason']).where('deal_id', '=', d.dealId).executeTakeFirstOrThrow())).toEqual({ excluded: true, excluded_reason: 'void' });
      expect((await db.selectFrom('price_candles_daily').select('volume').where('price_key', '=', key).execute())).toHaveLength(0);
      expect((await db.selectFrom('audit_logs').select('metadata').where('action', '=', 'deal.voided').where('target_id', '=', d.dealId).executeTakeFirstOrThrow()).metadata).toMatchObject({ reason: 'hai nick tự xác nhận cho nhau', from: 'completed' });
      expect((await http().post(`/admin/deals/${d.dealId}/void`).set(H(mod)).send({ reason: 'lần hai nè' })).body.error.code).toBe('already_voided');
      expect((await http().post(`/admin/deals/${d.dealId}/void`).set(H(d.s)).send({ reason: 'tôi thử xem' })).status).toBe(403);
    });

    it('void deal đang mở: nhả thẻ về bán', async () => {
      const d = await started();
      const mod = await makeStaff(http, 'moderator', db);
      await http().post(`/admin/deals/${d.dealId}/void`).set(H(mod)).send({ reason: 'gian lận rõ ràng' });
      expect(await status(d.l.id)).toBe('active');
    });

    it('gắn cờ: cặp giao dịch lặp ≥ 3, cặp trùng IP, tài khoản mới có nhiều giao dịch dồn dập', async () => {
      const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(() => makeUser(http)));
      const { seedDeal } = await import('./helpers');
      for (let i = 0; i < 3; i++) await seedDeal(db, { buyer: a.id, seller: b.id });
      await db.updateTable('refresh_tokens').set({ ip: '198.51.100.9' }).where('user_id', 'in', [c.id, d.id]).execute();
      await seedDeal(db, { buyer: c.id, seller: d.id });
      const mod = await makeStaff(http, 'moderator', db);
      const f = (await http().get('/admin/deals-flagged').set(H(mod))).body;
      expect(f.repeatedPairs.some((p: any) => [p.a, p.b].sort().join() === [a.username, b.username].sort().join() && p.deals >= 3)).toBe(true);
      expect(f.sharedIp.some((x: any) => [x.buyer, x.seller].sort().join() === [c.username, d.username].sort().join())).toBe(true);
      expect(f.newAccountBursts.some((x: any) => x.username === a.username && x.deals >= 3)).toBe(true);
      expect((await http().get('/admin/deals-flagged').set(H(a))).status).toBe(403);
    });
  });

  describe('đánh giá hai chiều (6.6)', () => {
    const rate = (u: U, id: string, body: object) => http().post(`/deals/${id}/ratings`).set(H(u)).send(body);

    it('sau khi hoàn tất mỗi bên đánh giá bên kia đúng một lần; điểm trung bình theo vai trò; thông báo', async () => {
      const d = await completed();
      expect((await rate(d.b, d.dealId, { score: 5, comment: 'Giao nhanh, đóng gói kỹ' })).status).toBe(201);
      expect((await rate(d.s, d.dealId, { score: 4 })).status).toBe(201);
      expect((await rate(d.b, d.dealId, { score: 1 })).body.error.code).toBe('already_rated');
      expect((await stats.get(d.s.id)).seller.rating).toEqual({ avg: 5, count: 1 });
      expect((await stats.get(d.b.id)).buyer.rating).toEqual({ avg: 4, count: 1 });
      expect((await notifs(d.s)).map((n) => n.type)).toContain('rating_received');
      const list = (await http().get(`/deals/${d.dealId}/ratings`).set(H(d.s))).body;
      expect(list).toHaveLength(2);
      expect(list.find((r: any) => r.byMe)).toMatchObject({ ratedRole: 'buyer', score: 4 });
    });

    it('chỉ đánh giá được deal đã hoàn tất, trong 30 ngày, bởi hai bên; điểm 1–5', async () => {
      const open = await started();
      expect((await rate(open.b, open.dealId, { score: 5 })).body.error.code).toBe('not_completed');
      const d = await completed();
      expect((await rate(await makeUser(http), d.dealId, { score: 5 })).status).toBe(404);
      for (const bad of [{ score: 0 }, { score: 6 }, { score: 2.5 }, { score: '5' }, { score: 5, extra: 1 }, { score: 5, comment: 'x'.repeat(501) }]) expect([JSON.stringify(bad), (await rate(d.b, d.dealId, bad)).status]).toEqual([JSON.stringify(bad), 422]);
      await db.updateTable('deals').set({ completed_at: new Date(Date.now() - 31 * DAY) }).where('id', '=', d.dealId).execute();
      expect((await rate(d.b, d.dealId, { score: 5 })).body.error.code).toBe('rating_closed');
    });

    it('deal bị void thì đánh giá không còn tính vào điểm trung bình', async () => {
      const d = await completed();
      const mod = await makeStaff(http, 'moderator', db);
      await rate(d.b, d.dealId, { score: 5 });
      await http().post(`/admin/deals/${d.dealId}/void`).set(H(mod)).send({ reason: 'đánh giá ảo' });
      expect((await stats.get(d.s.id)).seller.rating.count).toBe(0);
    });
  });

  describe('chỉ số uy tín công khai', () => {
    it('GET /users/:username/reputation: theo vai trò, "chưa đủ dữ liệu" khi < 5; không lộ dữ liệu nhạy cảm', async () => {
      const d = await completed();
      const r = await http().get(`/users/${d.s.username}/reputation`);
      expect(r.status).toBe(200);
      expect(r.body.seller).toMatchObject({ completed: 1, insufficient: true, bomRate: null, partners: 1 });
      expect(r.body.buyer.completed).toBe(0);
      expect(JSON.stringify(r.body)).not.toMatch(/email|password|id"/);
      expect((await http().get('/users/khong_ton_tai_xyz/reputation')).status).toBe(404);
    });

    it('hồ sơ công khai có chỉ số uy tín nhúng sẵn', async () => {
      const d = await completed();
      const p = await http().get(`/users/${d.s.username}`);
      expect(p.body.reputation?.seller).toMatchObject({ completed: 1, insufficient: true });
    });
  });
});
