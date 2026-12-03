import { INestApplication } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { Database } from '../src/db/schema';
import { ListingsService } from '../src/modules/listings/listings.service';
import { createApp, Http, makeUser, randomIp, seedCard, seedReadyMedia, uniq } from './helpers';

describe('tìm kiếm (3.5, 3.7)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let svc: ListingsService;
  beforeAll(async () => { ({ app, db, http } = await createApp()); svc = app.get(ListingsService); });
  afterAll(() => app.close());

  /** Người bán với danh sách tin đang bán; mọi truy vấn lọc theo người bán để cô lập khỏi dữ liệu test khác. */
  async function seller(items: { card?: Parameters<typeof seedCard>[1]; condition?: any; price: number }[]) {
    const u = await makeUser(http);
    const username = (await db.selectFrom('users').select('username').where('id', '=', u.id).executeTakeFirstOrThrow()).username;
    await http().put('/trust/facebook').set('Authorization', u.auth).send({ url: `https://www.facebook.com/${uniq('s').replace(/_/g, '')}` });
    const out: { id: string; cardId: string; name: string; price: number }[] = [];
    for (const it of items) {
      const card = await seedCard(db, it.card);
      const m = await seedReadyMedia(db, u.id);
      const d = await svc.createDraft(u.id, { cardId: card.cardId, printing: card.printing, condition: it.condition ?? 'NM', price: it.price, mediaIds: [m] });
      await svc.publish(u.id, d.id, 'fixed');
      out.push({ id: d.id, cardId: card.cardId, name: card.name, price: it.price });
      await new Promise((r) => setTimeout(r, 5)); // published_at khác nhau để kiểm tra thứ tự
    }
    return { u, username, items: out };
  }
  const find = (q: Record<string, unknown>, ip?: string) => http(ip).get('/listings').query(q);

  describe('tìm card trong catalog', () => {
    it('khớp chứa chuỗi, không phân biệt hoa thường; xếp theo độ giống', async () => {
      const token = uniq('zq').replace(/_/g, '');
      const exact = await seedCard(db, { name: token });
      await seedCard(db, { name: `${token} Dragon` });
      const r = await http().get('/search/cards').query({ q: token.toUpperCase() });
      expect(r.status).toBe(200);
      expect(r.body.map((c: any) => c.name_en)).toEqual([token, `${token} Dragon`]);
      expect(r.body[0]).toMatchObject({ id: exact.cardId, card_type: 'monster' });
    });

    it('chịu lỗi gõ nhẹ (trigram)', async () => {
      const token = `Blueeyes${uniq('x').replace(/_/g, '')}`;
      await seedCard(db, { name: token });
      const r = await http().get('/search/cards').query({ q: token.slice(0, -1) + 'q' });
      expect(r.body.map((c: any) => c.name_en)).toContain(token);
    });

    it('% và _ không phải wildcard; chuỗi SQL injection được coi là chữ thường, bảng còn nguyên', async () => {
      await seedCard(db, { name: 'Normal Name' });
      for (const q of ['%%', '__', '\\\\', "'; DROP TABLE cards;--", "x' OR '1'='1"]) {
        const r = await http().get('/search/cards').query({ q });
        expect([q, r.status, r.body.length]).toEqual([q, 200, 0]);
      }
      expect(Number((await sql<{ n: string }>`SELECT count(*) AS n FROM cards`.execute(db)).rows[0].n)).toBeGreaterThan(0);
    });

    it('q quá ngắn/thiếu -> 422; giới hạn limit', async () => {
      expect((await http().get('/search/cards').query({ q: 'a' })).status).toBe(422);
      expect((await http().get('/search/cards')).status).toBe(422);
      expect((await http().get('/search/cards').query({ q: 'ab', limit: 51 })).status).toBe(422);
    });

    it('danh sách phiên bản của một card', async () => {
      const c = await seedCard(db, { setCode: 'ABC-EN007', rarity: 'Secret Rare' });
      const r = await http().get(`/cards/${c.cardId}/printings`);
      expect(r.body).toEqual([expect.objectContaining({ entryId: c.printing.entryId, setCode: 'ABC-EN007', rarity: 'Secret Rare', locale: 'en', edition: '1st' })]);
      expect((await http().get('/cards/khong-uuid/printings')).status).toBe(400);
    });
  });

  describe('tìm tin đang bán', () => {
    it('chỉ trả tin active: nháp, đã giữ, đã bán đều ẩn', async () => {
      const s = await seller([{ price: 10_000 }, { price: 20_000 }, { price: 30_000 }, { price: 40_000 }]);
      const card = await seedCard(db);
      await svc.createDraft(s.u.id, { cardId: card.cardId, condition: 'NM', price: 5000 }); // nháp
      await svc.reserve(s.items[1].id, 'fixed');
      await svc.reserve(s.items[2].id, 'fixed'); await svc.markSold(s.items[2].id);
      const r = await find({ seller: s.username });
      expect(r.body.items.map((x: any) => x.id).sort()).toEqual([s.items[0].id, s.items[3].id].sort());
    });

    it('lọc theo loại, thuộc tính, level, độ hiếm, tình trạng, khoảng giá', async () => {
      const s = await seller([
        { card: { type: 'monster', attribute: 'DARK', level: 8, rarity: 'Ultra Rare' }, condition: 'NM', price: 100_000 },
        { card: { type: 'monster', attribute: 'LIGHT', level: 4, rarity: 'Common' }, condition: 'LP', price: 20_000 },
        { card: { type: 'spell', attribute: null, level: null, rarity: 'Rare' }, condition: 'MP', price: 5_000 },
      ]);
      const ids = async (q: object) => (await find({ seller: s.username, ...q })).body.items.map((x: any) => x.id);
      expect(await ids({ type: 'spell' })).toEqual([s.items[2].id]);
      expect(await ids({ attribute: 'LIGHT' })).toEqual([s.items[1].id]);
      expect(await ids({ level: 8 })).toEqual([s.items[0].id]);
      expect(await ids({ rarity: 'Common' })).toEqual([s.items[1].id]);
      expect(await ids({ condition: 'MP' })).toEqual([s.items[2].id]);
      expect((await ids({ minPrice: 10_000, maxPrice: 50_000 }))).toEqual([s.items[1].id]);
      expect(await ids({ type: 'monster', minPrice: 50_000 })).toEqual([s.items[0].id]);
      expect(await ids({ type: 'trap' })).toEqual([]);
    });

    it('tìm theo tên card (chứa chuỗi, không phân biệt hoa thường) kết hợp lọc người bán', async () => {
      const token = uniq('nm').replace(/_/g, '');
      const s = await seller([{ card: { name: `Alpha ${token}` }, price: 10_000 }, { card: { name: 'Khác hẳn' }, price: 10_000 }]);
      const r = await find({ seller: s.username, q: token.toUpperCase() });
      expect(r.body.items.map((x: any) => x.id)).toEqual([s.items[0].id]);
      expect(r.body.items[0]).toMatchObject({ card: { name: `Alpha ${token}` }, printing: { setCode: 'TST-EN001', rarity: 'Ultra Rare' }, seller: { username: s.username }, condition: 'NM' });
      expect(r.body.items[0].thumbUrl).toContain('_thumb');
      expect(JSON.stringify(r.body)).not.toMatch(/seller_id|email|password/i);
    });

    it('sắp xếp: mới nhất, giá tăng, giá giảm (hòa giá thì ổn định theo id)', async () => {
      const s = await seller([{ price: 30_000 }, { price: 10_000 }, { price: 20_000 }, { price: 20_000 }]);
      const order = async (sort: string) => (await find({ seller: s.username, sort })).body.items.map((x: any) => x.price);
      expect(await order('price_asc')).toEqual([10000, 20000, 20000, 30000]);
      expect(await order('price_desc')).toEqual([30000, 20000, 20000, 10000]);
      expect((await find({ seller: s.username })).body.items.map((x: any) => x.id)).toEqual([...s.items].reverse().map((x) => x.id)); // mới nhất trước
    });

    it.each(['new', 'price_asc', 'price_desc'] as const)('phân trang keyset (%s): duyệt hết, không trùng, không sót', async (sort) => {
      const s = await seller(Array.from({ length: 8 }, (_, i) => ({ price: 10_000 + (i % 3) * 5_000 }))); // nhiều giá trùng nhau
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const r = await find({ seller: s.username, sort, limit: 3, ...(cursor ? { cursor } : {}) });
        expect(r.status).toBe(200);
        seen.push(...r.body.items.map((x: any) => x.id));
        cursor = r.body.nextCursor ?? undefined;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(new Set(seen).size).toBe(8);
      expect([...seen].sort()).toEqual(s.items.map((x) => x.id).sort());
    });

    it('thêm tin mới giữa các trang không làm trùng/mất tin đã duyệt (ổn định, khác OFFSET)', async () => {
      const s = await seller(Array.from({ length: 4 }, () => ({ price: 10_000 })));
      const p1 = await find({ seller: s.username, limit: 2 });
      const extra = await seller([]); // người bán khác chen vào không ảnh hưởng
      void extra;
      const card = await seedCard(db);
      const m = await seedReadyMedia(db, s.u.id);
      const d = await svc.createDraft(s.u.id, { cardId: card.cardId, condition: 'NM', price: 10_000, mediaIds: [m] });
      await svc.publish(s.u.id, d.id, 'fixed'); // tin mới nhất xuất hiện sau khi lấy trang 1
      const p2 = await find({ seller: s.username, limit: 5, cursor: p1.body.nextCursor });
      const ids = [...p1.body.items, ...p2.body.items].map((x: any) => x.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).not.toContain(d.id); // tin mới nằm ở trước con trỏ nên không chen vào trang sau
    });

    it('con trỏ giả, sai kiểu sắp xếp, hoặc tham số sai -> 422', async () => {
      const s = await seller([{ price: 10_000 }, { price: 20_000 }]);
      const r = await find({ seller: s.username, limit: 1, sort: 'price_asc' });
      expect((await find({ seller: s.username, sort: 'new', cursor: r.body.nextCursor })).body.error.code).toBe('invalid_cursor'); // cursor của kiểu khác
      for (const bad of [{ cursor: 'rac' }, { cursor: Buffer.from('{"s":"new","v":"x","id":"y"}').toString('base64url') }, { limit: 51 }, { limit: 0 }, { minPrice: 5, maxPrice: 1 }, { sort: 'random' }, { type: 'dragon' }, { level: 99 }, { q: 'a' }, { seller: "x' OR 1=1" }]) {
        expect([JSON.stringify(bad), (await find(bad)).status]).toEqual([JSON.stringify(bad), 422]);
      }
    });

    it('q chứa ký tự wildcard/SQL không làm hỏng truy vấn', async () => {
      for (const q of ['%%', '__', "'; DROP TABLE listing_items;--"]) expect([q, (await find({ q })).status]).toEqual([q, 200]);
      expect((await sql<{ n: string }>`SELECT count(*) AS n FROM listing_items`.execute(db)).rows).toHaveLength(1);
    });

    it('tin của người bán bị khóa/cấm không còn hiện', async () => {
      const s = await seller([{ price: 10_000 }]);
      expect((await find({ seller: s.username })).body.items).toHaveLength(1);
      await db.updateTable('users').set({ status: 'banned' }).where('id', '=', s.u.id).execute();
      expect((await find({ seller: s.username })).body.items).toHaveLength(0);
    });
  });

  describe('rate limit theo IP (L0)', () => {
    it('khách không đăng nhập tìm được; vượt 120 lượt/phút bị 429 kèm Retry-After; IP khác không bị ảnh hưởng', async () => {
      const ip = randomIp();
      for (let i = 0; i < 120; i++) {
        const r = await find({ q: 'zz' }, ip);
        if (r.status !== 200) throw new Error(`lượt ${i + 1}: ${r.status}`);
      }
      const blocked = await find({ q: 'zz' }, ip);
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect((await http(ip).get('/search/cards').query({ q: 'zz' })).status).toBe(429); // dùng chung hạn mức tìm kiếm
      expect((await find({ q: 'zz' }, randomIp())).status).toBe(200);
    });
  });
});
