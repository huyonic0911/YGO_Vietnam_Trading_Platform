import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { userChannel } from '../src/modules/realtime/events.service';
import { REDIS_B } from '../src/redis/redis.module';
import { createApp, Http, makeUser } from './helpers';

describe('thông báo (6.7)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let n: NotificationsService;
  beforeAll(async () => { ({ app, db, http } = await createApp()); n = app.get(NotificationsService); });
  afterAll(() => app.close());

  it('ghi thông báo, idempotent theo dedupeKey (worker thử lại không tạo trùng); khác người dùng thì độc lập', async () => {
    const [a, b] = await Promise.all([makeUser(http), makeUser(http)]);
    const r1 = await n.insert(undefined, a.id, 'deal_started', { dealId: 'x' }, 'k1');
    const r2 = await n.insert(undefined, a.id, 'deal_started', { dealId: 'x' }, 'k1');
    const r3 = await n.insert(undefined, b.id, 'deal_started', { dealId: 'x' }, 'k1');
    expect([!!r1, r2, !!r3]).toEqual([true, null, true]);
    expect((await db.selectFrom('notifications').select('id').where('user_id', '=', a.id).execute())).toHaveLength(1);
    await n.insert(undefined, a.id, 'x'); await n.insert(undefined, a.id, 'x'); // không có dedupeKey => luôn tạo mới
    expect((await db.selectFrom('notifications').select('id').where('user_id', '=', a.id).execute())).toHaveLength(3);
  });

  it('nằm cùng transaction với thay đổi nghiệp vụ: hủy transaction thì không còn thông báo (kiểu outbox)', async () => {
    const [a] = await Promise.all([makeUser(http)]);
    await expect(db.transaction().execute(async (trx) => { await n.insert(trx, a.id, 'will_rollback', {}, 'rb'); throw new Error('hủy'); })).rejects.toThrow('hủy');
    expect((await db.selectFrom('notifications').select('id').where('user_id', '=', a.id).execute())).toHaveLength(0);
  });

  it('đẩy realtime tới kênh của người nhận (và chỉ người nhận)', async () => {
    const [a, b] = await Promise.all([makeUser(http), makeUser(http)]);
    const sub = new Redis(process.env.REDIS_B_URL!);
    const got: Record<string, any[]> = { [a.id]: [], [b.id]: [] };
    sub.on('message', (ch, msg) => { const uid = ch.replace('rt:user:', ''); got[uid]?.push(JSON.parse(msg)); });
    await sub.subscribe(userChannel(a.id), userChannel(b.id));
    await n.notify(a.id, 'auction_won', { price: 1000 }, 'w1');
    await n.notify(a.id, 'auction_won', { price: 1000 }, 'w1'); // trùng: không đẩy lần hai
    await new Promise((r) => setTimeout(r, 150));
    await sub.quit();
    expect(got[a.id]).toHaveLength(1);
    expect(got[a.id][0]).toMatchObject({ t: 'notify', type: 'auction_won', data: { price: 1000 } });
    expect(got[b.id]).toHaveLength(0);
  });

  describe('API', () => {
    const auth = (u: { auth: string }) => ({ Authorization: u.auth });
    it('liệt kê mới nhất trước, phân trang bằng con trỏ không trùng/sót, đếm chưa đọc', async () => {
      const u = await makeUser(http);
      for (let i = 0; i < 7; i++) { await n.insert(undefined, u.id, 't', { i }); await new Promise((r) => setTimeout(r, 3)); }
      const seen: number[] = [];
      let cursor: string | null = null;
      do {
        const r: any = await http().get('/notifications').query({ limit: 3, ...(cursor ? { cursor } : {}) }).set(auth(u));
        expect(r.status).toBe(200);
        seen.push(...r.body.items.map((x: any) => x.data.i));
        cursor = r.body.nextCursor;
      } while (cursor);
      expect(seen).toEqual([6, 5, 4, 3, 2, 1, 0]);
      expect((await http().get('/notifications/unread-count').set(auth(u))).body).toEqual({ count: 7 });
    });

    it('đánh dấu đã đọc: theo id hoặc tất cả; id của người khác bị bỏ qua', async () => {
      const [a, b] = await Promise.all([makeUser(http), makeUser(http)]);
      const mine = await n.insert(undefined, a.id, 't'); const theirs = await n.insert(undefined, b.id, 't');
      await n.insert(undefined, a.id, 't');
      expect((await http().post('/notifications/read').set(auth(a)).send({ ids: [theirs!.id] })).body.updated).toBe(0); // không đọc hộ người khác
      expect((await db.selectFrom('notifications').select('read_at').where('id', '=', theirs!.id).executeTakeFirstOrThrow()).read_at).toBeNull();
      expect((await http().post('/notifications/read').set(auth(a)).send({ ids: [mine!.id] })).body.updated).toBe(1);
      expect((await http().get('/notifications/unread-count').set(auth(a))).body.count).toBe(1);
      expect((await http().post('/notifications/read').set(auth(a)).send({})).body.updated).toBe(1);
      expect((await http().get('/notifications/unread-count').set(auth(a))).body.count).toBe(0);
      expect((await http().get('/notifications').query({ unread: 'true' }).set(auth(a))).body.items).toEqual([]);
    });

    it('không đọc được thông báo của người khác; cần đăng nhập; tham số sai bị từ chối', async () => {
      const [a, b] = await Promise.all([makeUser(http), makeUser(http)]);
      await n.insert(undefined, b.id, 'secret', { v: 1 });
      expect((await http().get('/notifications').set(auth(a))).body.items).toEqual([]);
      expect((await http().get('/notifications')).status).toBe(401);
      expect((await http().get('/notifications').query({ cursor: 'rac' }).set(auth(a))).body.error.code).toBe('invalid_cursor');
      expect((await http().get('/notifications').query({ limit: 500 }).set(auth(a))).status).toBe(422);
      expect((await http().post('/notifications/read').set(auth(a)).send({ ids: ['khong-uuid'] })).status).toBe(422);
      expect((await http().post('/notifications/read').set(auth(a)).send({ ids: [randomUUID()], extra: 1 })).status).toBe(422);
    });
  });
});
