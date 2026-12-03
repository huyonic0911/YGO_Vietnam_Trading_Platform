import { INestApplication } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { createApp, Http, makeUser, seedCard, seedDeal, seedListingSold } from './helpers';

/** Kiểm tra bảo mật tự động (7.1, phần chạy được không cần hạ tầng ngoài): IDOR, truy cập không đăng nhập, đầu vào độc hại. */
describe('bảo mật (Bước 7.1)', () => {
  let app: INestApplication; let db: Kysely<Database>; let http: Http;
  beforeAll(async () => { ({ app, db, http } = await createApp()); });
  afterAll(() => app.close());
  const H = (u: { auth: string }) => ({ Authorization: u.auth });

  it('IDOR: người ngoài không đọc/thao tác được deal, holding, thông báo của người khác (404/403, không rò dữ liệu)', async () => {
    const [a, b, evil] = [await makeUser(http), await makeUser(http), await makeUser(http)];
    const card = await seedCard(db);
    const l = await seedListingSold(db, a.id, { cardId: card.cardId, price: 50_000, printing: card.printing });
    const dealId = await seedDeal(db, { buyer: b.id, seller: a.id, status: 'open', items: [{ listingId: l, price: 50_000 }] });
    const groupId = (await db.selectFrom('deals').select('group_id').where('id', '=', dealId).executeTakeFirstOrThrow()).group_id;

    expect((await http().get(`/deals/${dealId}`).set(H(a))).status).toBe(200);
    for (const [m, url, body] of [
      ['get', `/deals/${dealId}`], ['post', `/deals/${dealId}/confirm`], ['post', `/deals/${dealId}/report`, { reason: 'lừa đảo nghiêm trọng' }],
      ['post', `/deals/${dealId}/respond`, { text: 'phản hồi dài đủ' }], ['post', `/deals/${dealId}/cancel`], ['get', `/deals/${dealId}/ratings`],
      ['post', `/deals/${dealId}/ratings`, { score: 5 }],
      ['get', `/holdings/${groupId}`], ['post', `/holdings/${groupId}/negotiate`], ['post', `/holdings/${groupId}/release`],
    ] as [string, string, object?][]) {
      const r = await (http() as any)[m](url).set(H(evil)).send(body ?? {});
      expect([403, 404]).toContain(r.status);
      expect(JSON.stringify(r.body)).not.toMatch(new RegExp(`${a.username}|${b.username}|lừa đảo nghiêm trọng`));
    }
    // trạng thái không bị đổi bởi kẻ tấn công
    const d = await db.selectFrom('deals').select(['status', 'buyer_confirmed_at', 'seller_confirmed_at']).where('id', '=', dealId).executeTakeFirstOrThrow();
    expect(d).toEqual({ status: 'open', buyer_confirmed_at: null, seller_confirmed_at: null });
    // danh sách của kẻ tấn công không chứa dữ liệu người khác
    expect((await http().get('/holdings').set(H(evil))).body).toEqual([]);
  });

  it('endpoint cần đăng nhập đều trả 401 khi thiếu/ sai token', async () => {
    const routes: [string, string][] = [['get', '/holdings'], ['get', '/notifications'], ['get', '/notifications/unread-count'], ['post', '/notifications/read'], ['get', '/deals/00000000-0000-4000-8000-000000000000'],
      ['post', '/reports'], ['get', '/admin/deals'], ['get', '/admin/reports'], ['get', '/admin/deals-flagged'], ['post', '/listings/00000000-0000-4000-8000-000000000000/buy']];
    for (const [m, url] of routes) {
      for (const hdr of [{}, { Authorization: 'Bearer abc.def.ghi' }, { Authorization: 'Basic xxx' }]) {
        const r = await (http() as any)[m](url).set(hdr).send({});
        expect(r.status).toBe(401);
      }
    }
  });

  it('quyền thường không vào được /admin/* (403)', async () => {
    const u = await makeUser(http);
    for (const url of ['/admin/deals', '/admin/reports', '/admin/deals-flagged']) expect((await http().get(url).set(H(u))).status).toBe(403);
  });

  it('tham số/ thân độc hại không bao giờ gây 500', async () => {
    const u = await makeUser(http);
    const evil = ["' OR 1=1 --", '1; DROP TABLE users', '../../etc/passwd', '%00', '\u0000x', '<script>alert(1)</script>', 'a'.repeat(5000), '{"$ne":null}', '${7*7}'];
    for (const s of evil) {
      const enc = encodeURIComponent(s);
      for (const url of [`/deals/${enc}`, `/holdings/${enc}`, `/listings/${enc}`, `/prices/${enc}`, `/search?q=${enc}`, `/search?q=x&cursor=${enc}`, `/notifications?cursor=${enc}`, `/users/${enc}`, `/auctions/${enc}`]) {
        const r = await http().get(url).set(H(u));
        expect(r.status).toBeLessThan(500);
      }
      for (const [url, body] of [['/reports', { targetType: 'user', targetId: s, reason: s }], ['/notifications/read', { ids: [s] }], ['/auth/login', { username: s, password: s }], ['/auth/register', { username: s, password: s, displayName: s }]] as [string, object][]) {
        const r = await http().post(url).set(H(u)).send(body);
        expect(r.status).toBeLessThan(500);
      }
    }
    // sau đó DB còn nguyên
    expect((await db.selectFrom('users').select('id').where('id', '=', u.id).executeTakeFirst())?.id).toBe(u.id);
  });

  it('thân sai kiểu/JSON hỏng/quá lớn: 4xx, không 500', async () => {
    const u = await makeUser(http);
    for (const body of ['[]', '"str"', '123', 'null', '{"ids":"x"}', '{"ids":{"a":1}}', '{"__proto__":{"admin":true}}']) {
      const r = await http().post('/notifications/read').set(H(u)).set('Content-Type', 'application/json').send(body);
      expect(r.status).toBeLessThan(500);
    }
    const bad = await http().post('/reports').set(H(u)).set('Content-Type', 'application/json').send('{"a":');
    expect(bad.status).toBe(400);
    const big = await http().post('/reports').set(H(u)).send({ targetType: 'user', targetId: 'x', reason: 'x'.repeat(2_000_000) });
    expect([400, 413]).toContain(big.status);
  });

  it('không rò thông tin kỹ thuật trong lỗi (stack, SQL, đường dẫn)', async () => {
    const u = await makeUser(http);
    const rs = [await http().get('/deals/not-a-uuid').set(H(u)), await http().get('/nope-nope'), await http().post('/auth/login').send({})];
    for (const r of rs) expect(r.headers['x-powered-by']).toBeUndefined();
    for (const r of rs) expect(JSON.stringify(r.body) + JSON.stringify(r.headers)).not.toMatch(/at \w+.*\.ts|node_modules|select .* from|pg_|x-powered-by|express/i);
  });

  it('JWT: sai typ/ chữ ký/ alg=none bị từ chối', async () => {
    const u = await makeUser(http);
    const [h, p, s] = u.auth.slice(7).split('.');
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
    const tampered = `${h}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), role: 'admin', mfa: true })).toString('base64url')}.${s}`;
    for (const t of [none, tampered, `${h}.${p}.AAAA`]) expect((await http().get('/admin/deals').set('Authorization', `Bearer ${t}`)).status).toBe(401);
  });
});
