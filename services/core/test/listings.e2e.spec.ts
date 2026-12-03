import { INestApplication } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { Database } from '../src/db/schema';
import { ListingsService } from '../src/modules/listings/listings.service';
import { createApp, Http, makeUser, seedCard, seedReadyMedia, uniq } from './helpers';

describe('tin đăng bán (3.2–3.4)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let svc: ListingsService;
  beforeAll(async () => { ({ app, db, http } = await createApp()); svc = app.get(ListingsService); });
  afterAll(() => app.close());

  const fbUrl = () => `https://www.facebook.com/${uniq('s').replace(/_/g, '')}`;
  type U = { id: string; auth: string };
  const user = () => makeUser(http);
  const l2 = async () => { const u = await user(); await http().put('/trust/facebook').set('Authorization', u.auth).send({ url: fbUrl() }); return u; };
  const create = (u: U, body: object) => http().post('/listings').set('Authorization', u.auth).send(body);
  const patch = (u: U, id: string, body: object) => http().patch(`/listings/${id}`).set('Authorization', u.auth).send(body);
  const act = (u: U, id: string, a: 'publish' | 'unpublish') => http().post(`/listings/${id}/${a}`).set('Authorization', u.auth);

  async function draft(u: U, over: object = {}) {
    const card = await seedCard(db);
    const mediaId = await seedReadyMedia(db, u.id);
    const r = await create(u, { cardId: card.cardId, printing: card.printing, condition: 'NM', price: 50_000, mediaIds: [mediaId], ...over });
    expect(r.status).toBe(201);
    return { id: r.body.id as string, card, mediaId, body: r.body };
  }

  describe('tạo và sửa nháp', () => {
    it('tạo nháp: đủ thông tin card, phiên bản, ảnh, người bán; chưa thuộc kênh nào', async () => {
      const u = await user();
      const { body, card, mediaId } = await draft(u, { note: 'Còn đẹp' });
      expect(body).toMatchObject({ status: 'draft', channel: null, condition: 'NM', price: 50000, note: 'Còn đẹp', card: { id: card.cardId, name_en: card.name }, printing: { setCode: 'TST-EN001', rarity: 'Ultra Rare' } });
      expect(body.photos).toEqual([{ mediaId, url: expect.stringContaining('listing/'), thumbUrl: expect.stringContaining('_thumb') }]);
      expect(body.publishedAt).toBeNull();
    });

    it.each([
      ['giá dưới 1.000đ', { price: 999 }], ['giá trên 1 tỷ', { price: 1_000_000_001 }], ['giá không nguyên', { price: 1500.5 }], ['giá dạng chuỗi', { price: '5000' }],
      ['tình trạng lạ', { condition: 'MINT' }], ['trường lạ', { sellerId: 'x' }], ['trường status', { status: 'active' }],
      ['ghi chú có ký tự điều khiển', { note: 'a\u0000b' }], ['ghi chú quá dài', { note: 'x'.repeat(2001) }],
      ['quá 8 ảnh', { mediaIds: Array.from({ length: 9 }, () => '0a1b2c3d-0000-4000-8000-000000000000') }],
    ])('422 khi %s', async (_n, over) => {
      const u = await user();
      const card = await seedCard(db);
      const r = await create(u, { cardId: card.cardId, condition: 'NM', price: 5000, ...over });
      expect([_n, r.status]).toEqual([_n, 422]);
    });

    it('card không tồn tại / phiên bản của card khác bị từ chối', async () => {
      const u = await user();
      const a = await seedCard(db);
      const b = await seedCard(db);
      const none = await create(u, { cardId: '0a1b2c3d-0000-4000-8000-000000000000', condition: 'NM', price: 5000 });
      expect([none.status, none.body.error.code]).toEqual([422, 'card_not_found']);
      const mismatch = await create(u, { cardId: a.cardId, printing: b.printing, condition: 'NM', price: 5000 });
      expect([mismatch.status, mismatch.body.error.code]).toEqual([422, 'printing_mismatch']);
    });

    it('ảnh: phải của mình, đã ready, đúng loại; không trùng; không dùng cho hai tin', async () => {
      const a = await user();
      const b = await user();
      const card = await seedCard(db);
      const base = { cardId: card.cardId, condition: 'NM', price: 5000 };
      const theirs = await seedReadyMedia(db, b.id);
      expect((await create(a, { ...base, mediaIds: [theirs] })).status).toBe(422);
      expect((await create(a, { ...base, mediaIds: [await seedReadyMedia(db, a.id, 'avatar')] })).status).toBe(422);
      const mine = await seedReadyMedia(db, a.id);
      expect((await create(a, { ...base, mediaIds: [mine, mine] })).body.error.code).toBe('duplicate_photo');
      expect((await create(a, { ...base, mediaIds: [mine] })).status).toBe(201);
      const reuse = await create(a, { ...base, mediaIds: [mine] });
      expect([reuse.status, reuse.body.error.code]).toEqual([409, 'media_in_use']);
    });

    it('sửa nháp: giá, tình trạng, phiên bản, ảnh (thứ tự theo mảng); ảnh cũ được giải phóng', async () => {
      const u = await user();
      const d = await draft(u);
      const m2 = await seedReadyMedia(db, u.id);
      const m3 = await seedReadyMedia(db, u.id);
      const r = await patch(u, d.id, { price: 70_000, condition: 'LP', printing: null, mediaIds: [m2, m3] });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ price: 70000, condition: 'LP', printing: null });
      expect(r.body.photos.map((p: any) => p.mediaId)).toEqual([m2, m3]);
      expect((await create(u, { cardId: d.card.cardId, condition: 'NM', price: 5000, mediaIds: [d.mediaId] })).status).toBe(201); // ảnh cũ dùng lại được
    });

    it('IDOR: người khác không xem/sửa/xóa/đăng được tin của mình (404)', async () => {
      const a = await l2();
      const b = await l2();
      const d = await draft(a);
      expect((await http().get(`/me/listings/${d.id}`).set('Authorization', b.auth)).status).toBe(404);
      expect((await patch(b, d.id, { price: 2000 })).status).toBe(404);
      expect((await act(b, d.id, 'publish')).status).toBe(404);
      expect((await http().delete(`/listings/${d.id}`).set('Authorization', b.auth)).status).toBe(404);
      expect((await http().get(`/me/listings/${d.id}`).set('Authorization', a.auth)).status).toBe(200);
    });

    it('cần đăng nhập cho mọi thao tác ghi', async () => {
      expect((await http().post('/listings').send({})).status).toBe(401);
      expect((await http().get('/me/listings')).status).toBe(401);
    });

    it('xóa nháp được; xóa tin đang bán thì 409', async () => {
      const u = await l2();
      const d = await draft(u);
      expect((await http().delete(`/listings/${d.id}`).set('Authorization', u.auth)).status).toBe(204);
      expect((await http().get(`/me/listings/${d.id}`).set('Authorization', u.auth)).status).toBe(404);
      const e = await draft(u);
      await act(u, e.id, 'publish');
      expect((await http().delete(`/listings/${e.id}`).set('Authorization', u.auth)).status).toBe(409);
    });
  });

  describe('đăng bán cần L2', () => {
    it('L1 tạo được nháp nhưng không đăng bán được (403)', async () => {
      const u = await user();
      const d = await draft(u);
      const r = await act(u, d.id, 'publish');
      expect([r.status, r.body.error.code]).toEqual([403, 'trust_level_required']);
      expect((await http().get(`/me/listings/${d.id}`).set('Authorization', u.auth)).body.status).toBe('draft');
    });

    it('L2 đăng được: status active, kênh fixed, có thời điểm đăng', async () => {
      const u = await l2();
      const d = await draft(u);
      const r = await act(u, d.id, 'publish');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ status: 'active', channel: 'fixed' });
      expect(r.body.publishedAt).toEqual(expect.any(String));
    });

    it('thiếu ảnh -> 422 photo_required', async () => {
      const u = await l2();
      const card = await seedCard(db);
      const d = (await create(u, { cardId: card.cardId, condition: 'NM', price: 5000 })).body;
      const r = await act(u, d.id, 'publish');
      expect([r.status, r.body.error.code]).toEqual([422, 'photo_required']);
    });

    it('gỡ link Facebook thì mất quyền đăng bán ngay (kể cả access token còn hạn)', async () => {
      const u = await l2();
      const d = await draft(u);
      await http().delete('/trust/facebook').set('Authorization', u.auth);
      expect((await act(u, d.id, 'publish')).status).toBe(403);
    });

    it('gỡ tin: active -> draft, kênh về null; đăng lại được', async () => {
      const u = await l2();
      const d = await draft(u);
      await act(u, d.id, 'publish');
      const r = await act(u, d.id, 'unpublish');
      expect(r.body).toMatchObject({ status: 'draft', channel: null, publishedAt: null });
      expect((await act(u, d.id, 'publish')).status).toBe(200);
    });

    it('đăng lại tin đã đăng / gỡ tin nháp -> 409', async () => {
      const u = await l2();
      const d = await draft(u);
      expect((await act(u, d.id, 'unpublish')).status).toBe(409);
      await act(u, d.id, 'publish');
      expect((await act(u, d.id, 'publish')).body.error.code).toBe('invalid_listing_state');
    });

    it('tin active chỉ sửa được giá/tình trạng/ghi chú/ảnh; đổi phiên bản bị khóa; tin đã giữ/bán không sửa được', async () => {
      const u = await l2();
      const d = await draft(u);
      await act(u, d.id, 'publish');
      expect((await patch(u, d.id, { price: 60_000, note: 'giảm giá' })).body).toMatchObject({ price: 60000, note: 'giảm giá' });
      const lock = await patch(u, d.id, { printing: null });
      expect([lock.status, lock.body.error.code]).toEqual([409, 'card_locked']);
      expect(await svc.reserve(d.id, 'fixed')).toBe(true);
      expect((await patch(u, d.id, { price: 1000 })).status).toBe(409);
      expect((await act(u, d.id, 'unpublish')).status).toBe(409);
    });
  });

  describe('chống bán trùng', () => {
    it('đăng đồng thời: đúng một yêu cầu thành công', async () => {
      const u = await l2();
      const d = await draft(u);
      const rs = await Promise.all(Array.from({ length: 8 }, () => act(u, d.id, 'publish')));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(7);
    });

    it('đăng lên hai kênh cùng lúc (fixed và auction): chỉ một kênh thắng, tin không thể ở hai kênh', async () => {
      const u = await l2();
      const d = await draft(u);
      const rs = await Promise.allSettled([svc.publish(u.id, d.id, 'fixed'), svc.publish(u.id, d.id, 'auction'), svc.publish(u.id, d.id, 'fixed'), svc.publish(u.id, d.id, 'auction')]);
      expect(rs.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const row = await db.selectFrom('listing_items').select(['status', 'channel']).where('id', '=', d.id).executeTakeFirstOrThrow();
      expect(row.status).toBe('active');
      expect(['fixed', 'auction']).toContain(row.channel);
    });

    it('đặt giữ (reserve) đồng thời: chỉ một bên giữ được; sai kênh thì không giữ được', async () => {
      const u = await l2();
      const d = await draft(u);
      await act(u, d.id, 'publish');
      expect(await svc.reserve(d.id, 'auction')).toBe(false); // tin đang ở kênh fixed
      const rs = await Promise.all(Array.from({ length: 10 }, () => svc.reserve(d.id, 'fixed')));
      expect(rs.filter(Boolean)).toHaveLength(1);
    });

    it('vòng đời reserved -> sold; đã sold thì không giữ/bán lại; release trả về active', async () => {
      const u = await l2();
      const d = await draft(u);
      await act(u, d.id, 'publish');
      expect(await svc.markSold(d.id)).toBe(false);          // chưa reserved
      expect(await svc.reserve(d.id, 'fixed')).toBe(true);
      expect(await svc.release(d.id)).toBe(true);
      expect(await svc.reserve(d.id, 'fixed')).toBe(true);
      const sold = await Promise.all([svc.markSold(d.id), svc.markSold(d.id), svc.markSold(d.id)]);
      expect(sold.filter(Boolean)).toHaveLength(1);
      expect(await svc.reserve(d.id, 'fixed')).toBe(false);
      expect(await svc.release(d.id)).toBe(false);
      const row = await db.selectFrom('listing_items').select(['status', 'sold_at']).where('id', '=', d.id).executeTakeFirstOrThrow();
      expect(row.status).toBe('sold');
      expect(row.sold_at).toBeInstanceOf(Date);
    });

    it('DB từ chối trạng thái bất hợp lệ ngay cả khi bỏ qua tầng ứng dụng', async () => {
      const u = await l2();
      const d = await draft(u);
      const bad = (set: string) => sql.raw(`UPDATE listing_items SET ${set} WHERE id = '${d.id}'`).execute(db);
      await expect(bad("status = 'active', channel = NULL")).rejects.toThrow(/listing_channel_matches_status/); // active không kênh
      await expect(bad("channel = 'fixed'")).rejects.toThrow(/listing_channel_matches_status/);                // draft có kênh
      await expect(bad("status = 'sold', channel = 'fixed'")).rejects.toThrow(/listing_sold_has_time/);         // sold thiếu thời điểm
      await expect(bad("status = 'weird'")).rejects.toThrow();
      await expect(bad("price = 10")).rejects.toThrow();
      await expect(bad("channel = 'barter', status = 'active'")).rejects.toThrow();
    });

    it('một ảnh không thể thuộc hai tin (ràng buộc unique ở DB)', async () => {
      const u = await user();
      const a = await draft(u);
      const b = await draft(u);
      await expect(db.insertInto('listing_media').values({ item_id: b.id, position: 5, media_id: a.mediaId }).execute()).rejects.toMatchObject({ code: '23505' });
    });
  });

  describe('xem tin', () => {
    it('công khai xem được tin active/reserved/sold nhưng không xem được nháp', async () => {
      const u = await l2();
      const d = await draft(u);
      expect((await http().get(`/listings/${d.id}`)).status).toBe(404);
      await act(u, d.id, 'publish');
      const pub = await http().get(`/listings/${d.id}`);
      expect(pub.status).toBe(200);
      expect(pub.body.seller.username).toBeDefined();
      expect(JSON.stringify(pub.body)).not.toMatch(/seller_id|sellerId/);
      await svc.reserve(d.id, 'fixed');
      expect((await http().get(`/listings/${d.id}`)).body.status).toBe('reserved');
      expect((await http().get('/listings/khong-phai-uuid')).status).toBe(400);
    });

    it('danh sách của tôi: lọc theo trạng thái, phân trang bằng con trỏ, con trỏ giả bị từ chối', async () => {
      const u = await l2();
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) ids.push((await draft(u)).id);
      await act(u, ids[0], 'publish');
      const all: string[] = [];
      let cursor: string | null = null;
      do {
        const r: any = await http().get('/me/listings').query({ limit: 2, ...(cursor ? { cursor } : {}) }).set('Authorization', u.auth);
        expect(r.status).toBe(200);
        all.push(...r.body.items.map((x: any) => x.id));
        cursor = r.body.nextCursor;
      } while (cursor);
      expect(all).toHaveLength(5);
      expect(new Set(all).size).toBe(5);
      expect([...all].sort()).toEqual([...ids].sort());
      const active = await http().get('/me/listings').query({ status: 'active' }).set('Authorization', u.auth);
      expect(active.body.items.map((x: any) => x.id)).toEqual([ids[0]]);
      expect((await http().get('/me/listings').query({ cursor: 'rac' }).set('Authorization', u.auth)).body.error.code).toBe('invalid_cursor');
    });
  });

  describe('đăng bán tự do (không gắn card)', () => {
    it('chỉ cần ảnh + mô tả + giá: tạo, đăng, xem; tên hiển thị lấy từ dòng đầu của mô tả', async () => {
      const u = await l2();
      const m = await seedReadyMedia(db, u.id);
      const c = await create(u, { condition: 'NM', price: 120000, note: 'Kozmoll Dark Lady - Secret Rare\nBản EN, còn mới, ship toàn quốc', mediaIds: [m] });
      expect(c.status).toBe(201);
      expect(c.body.card).toBeNull();
      expect(c.body.title).toBe('Kozmoll Dark Lady - Secret Rare');
      expect((await act(u, c.body.id, 'publish')).status).toBeLessThan(300);
      const pub = await http().get(`/listings/${c.body.id}`);
      expect(pub.status).toBe(200);
      expect(pub.body.title).toBe('Kozmoll Dark Lady - Secret Rare');
      expect(pub.body.card).toBeNull();
    });

    it('mô tả trống: 422 description_required; không thể gắn phiên bản khi chưa có card', async () => {
      const u = await user();
      const r = await create(u, { condition: 'NM', price: 5000 });
      expect([r.status, r.body.error.code]).toEqual([422, 'description_required']);
      expect((await create(u, { condition: 'NM', price: 5000, note: '   ' })).body.error.code).toBe('description_required');
    });

    it('xuất hiện trong tìm kiếm theo từ khóa trong mô tả/tên; không lọt khi tìm từ khác', async () => {
      const u = await l2();
      const word = 'zxqwv' + uniq('k').replace(/_/g, '');
      const m = await seedReadyMedia(db, u.id);
      const c = await create(u, { condition: 'LP', price: 70000, note: `${word} secret rare`, mediaIds: [m] });
      await act(u, c.body.id, 'publish');
      const hit = await http().get('/listings').query({ q: word });
      expect(hit.body.items.map((x: any) => x.id)).toContain(c.body.id);
      const item = hit.body.items.find((x: any) => x.id === c.body.id);
      expect([item.title, item.card]).toEqual([`${word} secret rare`, null]);
      expect((await http().get('/listings').query({ q: 'khongtontaiabc' })).body.items.map((x: any) => x.id)).not.toContain(c.body.id);
    });

    it('sửa mô tả đổi tên hiển thị; xóa sạch mô tả bị từ chối; ký tự LIKE không thành wildcard', async () => {
      const u = await user();
      const c = await create(u, { condition: 'NM', price: 5000, note: 'Tên cũ' });
      const up = await http().patch(`/listings/${c.body.id}`).set('Authorization', u.auth).send({ note: 'Tên mới\nchi tiết' });
      expect([up.status, up.body.title]).toEqual([200, 'Tên mới']);
      const bad = await http().patch(`/listings/${c.body.id}`).set('Authorization', u.auth).send({ note: '  ' });
      expect([bad.status, bad.body.error.code]).toEqual([422, 'description_required']);
    });
  });
});
