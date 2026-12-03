import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import Redis from 'ioredis';
import { Kysely } from 'kysely';
import { WebSocket } from 'ws';
import { Database } from '../src/db/schema';
import { ChatGateway, GatewayOptions } from '../src/modules/chat/chat.gateway';
import { ChatWsModule } from '../src/modules/chat/chat-ws.module';
import { REDIS_B } from '../src/redis/redis.module';
import { createApp, Http, makeUser, randomIp } from './helpers';
import { TestWs } from './ws-client';

describe('ws-gateway (Bước 4)', () => {
  const apps: INestApplication[] = [];
  const servers: Server[] = [];
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let port: number;
  let gw: ChatGateway;
  let redis: Redis;

  /** Dựng một gateway (một "tiến trình") trên cổng ngẫu nhiên. */
  async function startGateway(over: Partial<GatewayOptions> = {}) {
    const a = await createApp(undefined, [ChatWsModule]);
    apps.push(a.app);
    const server = createServer();
    gw = a.app.get(ChatGateway);
    gw.attach(server, { allowNoOrigin: true, pingIntervalMs: 60_000, ...over });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    return { ...a, gw, port: (server.address() as AddressInfo).port, server };
  }

  beforeAll(async () => {
    const g = await startGateway();
    ({ app, db, http, port } = g);
    redis = app.get(REDIS_B);
  });
  afterAll(async () => {
    for (const s of servers) s.close();
    for (const a of apps) await a.get(ChatGateway).close().catch(() => undefined);
    for (const a of apps) await a.close();
  });

  type U = { id: string; username: string; auth: string };
  const ticket = async (u: U) => (await http().post('/chat/ws-ticket').set('Authorization', u.auth)).body.ticket as string;
  const open = (u: U, other: string) => http().post('/chat/conversations').set('Authorization', u.auth).send({ username: other });

  /** Kết nối; thất bại thì reject với mã HTTP của phản hồi từ chối. */
  function connect(u: U, o: { port?: number; ticket?: string; origin?: string; ip?: string; path?: string } = {}): Promise<TestWs> {
    return (async () => {
      const t = o.ticket ?? (await ticket(u));
      const headers: Record<string, string> = { 'cf-connecting-ip': o.ip ?? randomIp() };
      if (o.origin) headers.origin = o.origin;
      const ws = new WebSocket(`ws://127.0.0.1:${o.port ?? port}${o.path ?? '/ws'}?ticket=${t}`, { headers });
      const client = new TestWs(ws);
      return new Promise<TestWs>((resolve, reject) => {
        ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })));
        ws.once('error', (e) => reject(e));
        ws.once('open', () => resolve(client));
      });
    })();
  }
  const rejected = async (p: Promise<TestWs>) => p.then(() => { throw new Error('lẽ ra phải bị từ chối'); }, (e) => e.status as number);
  const users = (n: number) => Promise.all(Array.from({ length: n }, () => makeUser(http)));
  async function pair() {
    const [a, b] = await users(2);
    const conv = (await open(a, b.username)).body.id as string;
    return { a, b, conv };
  }

  describe('kết nối & xác thực', () => {
    it('kết nối bằng vé hợp lệ: nhận "hello"', async () => {
      const [u] = await users(1);
      const c = await connect(u);
      expect(await c.waitFor((f) => f.t === 'hello')).toMatchObject({ userId: u.id });
      c.ws.close();
    });

    it('vé chỉ dùng được một lần', async () => {
      const [u] = await users(1);
      const t = await ticket(u);
      (await connect(u, { ticket: t })).ws.close();
      expect(await rejected(connect(u, { ticket: t }))).toBe(401);
    });

    it.each([['vé giả', 'A'.repeat(43)], ['vé sai định dạng', 'abc'], ['vé rỗng', '']])('từ chối %s (401)', async (_n, t) => {
      const [u] = await users(1);
      expect(await rejected(connect(u, { ticket: t || 'x' }))).toBe(401);
    });

    it('khách (L0) không lấy được vé; tài khoản bị khóa cũng không', async () => {
      expect((await http().post('/chat/ws-ticket')).status).toBe(401);
      const [u] = await users(1);
      await db.updateTable('users').set({ status: 'banned' }).where('id', '=', u.id).execute();
      expect((await http().post('/chat/ws-ticket').set('Authorization', u.auth)).status).toBe(401);
    });

    it('vé của tài khoản bị khóa sau khi cấp: bị từ chối', async () => {
      const [u] = await users(1);
      const t = await ticket(u);
      await db.updateTable('users').set({ status: 'locked' }).where('id', '=', u.id).execute();
      expect(await rejected(connect(u, { ticket: t }))).toBe(401);
    });

    it('Origin lạ bị từ chối (chống CSWSH) dù vé hợp lệ; Origin của web được chấp nhận', async () => {
      const [u] = await users(1);
      expect(await rejected(connect(u, { origin: 'https://evil.example' }))).toBe(403);
      const ok = await connect(u, { origin: 'http://localhost:3001' });
      expect(ok.ws.readyState).toBe(WebSocket.OPEN);
      ok.ws.close();
    });

    it('Origin bị từ chối TRƯỚC khi tiêu thụ vé (vé còn dùng được cho client hợp lệ)', async () => {
      const [u] = await users(1);
      const t = await ticket(u);
      expect(await rejected(connect(u, { ticket: t, origin: 'https://evil.example' }))).toBe(403);
      (await connect(u, { ticket: t })).ws.close();
    });

    it('mặc định production: thiếu Origin bị từ chối', async () => {
      const g = await startGateway({ allowNoOrigin: false });
      const [u] = await users(1);
      expect(await rejected(connect(u, { port: g.port }))).toBe(403);
    });

    it('đường dẫn khác /ws -> 404', async () => {
      const [u] = await users(1);
      expect(await rejected(connect(u, { path: '/admin' }))).toBe(404);
    });

    it('giới hạn số kết nối mỗi người dùng', async () => {
      const g = await startGateway({ maxSocketsPerUser: 2 });
      const [u] = await users(1);
      const a = await connect(u, { port: g.port });
      const b = await connect(u, { port: g.port });
      expect(await rejected(connect(u, { port: g.port }))).toBe(429);
      a.ws.close(); b.ws.close();
    });

    it('giới hạn số kết nối mỗi IP', async () => {
      const g = await startGateway({ maxSocketsPerIp: 2 });
      const [x, y, z] = await users(3);
      const ip = randomIp();
      const a = await connect(x, { port: g.port, ip });
      const b = await connect(y, { port: g.port, ip });
      expect(await rejected(connect(z, { port: g.port, ip }))).toBe(429);
      expect((await connect(z, { port: g.port, ip: randomIp() })).ws.readyState).toBe(WebSocket.OPEN); // IP khác vẫn vào được
      a.ws.close(); b.ws.close();
    });

    it('giới hạn tần suất kết nối mới theo IP', async () => {
      const g = await startGateway({ upgradePerMinutePerIp: 3 });
      const us = await users(5);
      const ip = randomIp();
      const out: (number | string)[] = [];
      for (const u of us) out.push(await connect(u, { port: g.port, ip }).then((c) => { c.ws.close(); return 'ok'; }, (e) => e.status));
      expect(out.slice(0, 3)).toEqual(['ok', 'ok', 'ok']);
      expect(out.slice(3)).toEqual([429, 429]);
    });
  });

  describe('nhắn tin realtime', () => {
    it('A gửi: A nhận ack (seq), B nhận tin; tin đã lưu trong PG', async () => {
      const { a, b, conv } = await pair();
      const [ca, cb] = await Promise.all([connect(a), connect(b)]);
      const cid = randomUUID();
      ca.send({ t: 'send', conv, cid, body: 'xin chào' });
      const ack = await ca.waitFor((f) => f.t === 'ack');
      expect(ack).toMatchObject({ cid, conv, seq: 1, dup: false });
      const msg = await cb.waitFor((f) => f.t === 'msg');
      expect(msg).toMatchObject({ conv, seq: 1, from: a.id, body: 'xin chào', cid });
      const row = await db.selectFrom('messages').select(['body', 'seq']).where('id', '=', ack.id).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ body: 'xin chào', seq: '1' });
      ca.ws.close(); cb.ws.close();
    });

    it('gửi lại cùng cid (mất ack, thử lại): cùng seq, đánh dấu dup, người nhận chỉ nhận MỘT lần', async () => {
      const { a, b, conv } = await pair();
      const [ca, cb] = await Promise.all([connect(a), connect(b)]);
      const cid = randomUUID();
      for (let i = 0; i < 3; i++) ca.send({ t: 'send', conv, cid, body: 'một' });
      await ca.waitFor(() => ca.count('ack') === 3);
      expect(ca.frames.filter((f) => f.t === 'ack').map((f) => [f.seq, f.dup])).toEqual([[1, false], [1, true], [1, true]]);
      await new Promise((r) => setTimeout(r, 200));
      expect(cb.count('msg')).toBe(1);
      ca.ws.close(); cb.ws.close();
    });

    it('nhiều thiết bị: cả hai socket của người nhận đều nhận tin', async () => {
      const { a, b, conv } = await pair();
      const [ca, b1, b2] = await Promise.all([connect(a), connect(b), connect(b)]);
      ca.send({ t: 'send', conv, cid: randomUUID(), body: 'đa thiết bị' });
      await Promise.all([b1.waitFor((f) => f.t === 'msg'), b2.waitFor((f) => f.t === 'msg')]);
      ca.ws.close(); b1.ws.close(); b2.ws.close();
    });

    it('xuyên nhiều gateway: A ở gateway 1, B ở gateway 2 vẫn nhận được (Redis Pub/Sub)', async () => {
      const g2 = await startGateway();
      const { a, b, conv } = await pair();
      const ca = await connect(a);                    // gateway 1
      const cb = await connect(b, { port: g2.port }); // gateway 2
      ca.send({ t: 'send', conv, cid: randomUUID(), body: 'qua redis' });
      expect(await cb.waitFor((f) => f.t === 'msg')).toMatchObject({ body: 'qua redis' });
      cb.send({ t: 'send', conv, cid: randomUUID(), body: 'chiều ngược' });
      expect(await ca.waitFor((f) => f.t === 'msg' && f.body === 'chiều ngược')).toBeTruthy();
      ca.ws.close(); cb.ws.close();
    });

    it('bù tin khi kết nối lại: sync theo seq trả đúng các tin đã bỏ lỡ', async () => {
      const { a, b, conv } = await pair();
      const ca = await connect(a);
      let cb = await connect(b);
      ca.send({ t: 'send', conv, cid: randomUUID(), body: 'm1' });
      await cb.waitFor((f) => f.t === 'msg' && f.seq === 1);
      cb.ws.close(); await cb.waitClose();            // B rớt mạng
      for (const n of [2, 3, 4]) { ca.send({ t: 'send', conv, cid: randomUUID(), body: `m${n}` }); await ca.waitFor((f) => f.t === 'ack' && f.seq === n); }
      cb = await connect(b);                           // B kết nối lại
      cb.send({ t: 'sync', conv, after: 1 });
      const s = await cb.waitFor((f) => f.t === 'sync');
      expect(s.messages.map((m: any) => [m.seq, m.body])).toEqual([[2, 'm2'], [3, 'm3'], [4, 'm4']]);
      expect(s.hasMore).toBe(false);
      ca.ws.close(); cb.ws.close();
    });

    it('read: người gửi nhận thông báo đã đọc; typing chỉ tới đúng người kia', async () => {
      const { a, b, conv } = await pair();
      const [ca, cb] = await Promise.all([connect(a), connect(b)]);
      ca.send({ t: 'send', conv, cid: randomUUID(), body: 'x' });
      await cb.waitFor((f) => f.t === 'msg');
      cb.send({ t: 'read', conv, seq: 1 });
      expect(await ca.waitFor((f) => f.t === 'read')).toMatchObject({ conv, by: b.id, seq: 1 });
      cb.send({ t: 'typing', conv });
      expect(await ca.waitFor((f) => f.t === 'typing')).toMatchObject({ conv, from: b.id });
      expect(cb.count('typing')).toBe(0);
      ca.ws.close(); cb.ws.close();
    });

    it('typing bị giới hạn: gửi dồn dập chỉ chuyển một sự kiện', async () => {
      const { a, b, conv } = await pair();
      const [ca, cb] = await Promise.all([connect(a), connect(b)]);
      for (let i = 0; i < 6; i++) cb.send({ t: 'typing', conv });
      await ca.waitFor((f) => f.t === 'typing');
      await new Promise((r) => setTimeout(r, 300));
      expect(ca.count('typing')).toBe(1);
      ca.ws.close(); cb.ws.close();
    });

    it('IDOR: người ngoài gửi/sync/read/typing vào hội thoại của người khác bị từ chối, không rò rỉ', async () => {
      const { a, b, conv } = await pair();
      const [c] = await users(1);
      const [cc, ca, cb] = await Promise.all([connect(c), connect(a), connect(b)]);
      cc.send({ t: 'send', conv, cid: randomUUID(), body: 'chen' });
      cc.send({ t: 'sync', conv, after: 0 });
      cc.send({ t: 'read', conv, seq: 1 });
      cc.send({ t: 'typing', conv });
      await cc.waitFor(() => cc.count('error') >= 4);
      expect(cc.frames.filter((f) => f.t === 'error').map((f) => f.code)).toEqual(['not_found', 'not_found', 'not_found', 'not_found']);
      await new Promise((r) => setTimeout(r, 150));
      expect([ca.count('msg'), cb.count('msg'), ca.count('typing'), cb.count('typing')]).toEqual([0, 0, 0, 0]);
      expect((await db.selectFrom('messages').select('id').where('conversation_id', '=', conv).execute())).toHaveLength(0);
      [cc, ca, cb].forEach((x) => x.ws.close());
    });

    it('bị chặn: gửi qua WS nhận lỗi "blocked", người kia không nhận', async () => {
      const { a, b, conv } = await pair();
      await http().post('/chat/blocks').set('Authorization', b.auth).send({ username: a.username });
      const [ca, cb] = await Promise.all([connect(a), connect(b)]);
      ca.send({ t: 'send', conv, cid: randomUUID(), body: 'quấy rối' });
      expect(await ca.waitFor((f) => f.t === 'error')).toMatchObject({ code: 'blocked' });
      await new Promise((r) => setTimeout(r, 100));
      expect(cb.count('msg')).toBe(0);
      ca.ws.close(); cb.ws.close();
    });

    it('nội dung độc hại đi qua nguyên văn (chữ thuần), không bị thực thi/biến đổi', async () => {
      const { a, b, conv } = await pair();
      const [ca, cb] = await Promise.all([connect(a), connect(b)]);
      const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
      ca.send({ t: 'send', conv, cid: randomUUID(), body: evil });
      expect((await cb.waitFor((f) => f.t === 'msg')).body).toBe(evil);
      ca.ws.close(); cb.ws.close();
    });
  });

  describe('khung dữ liệu & chống lạm dụng', () => {
    it.each([['JSON hỏng', 'khong-phai-json'], ['loại lạ', JSON.stringify({ t: 'hack' })], ['thiếu trường', JSON.stringify({ t: 'send' })], ['uuid sai', JSON.stringify({ t: 'send', conv: 'x', cid: 'y', body: 'a' })]])('khung không hợp lệ (%s) -> lỗi bad_frame, kết nối vẫn sống', async (_n, raw) => {
      const [u] = await users(1);
      const c = await connect(u);
      c.ws.send(raw);
      expect(await c.waitFor((f) => f.t === 'error')).toMatchObject({ code: 'bad_frame' });
      expect(c.ws.readyState).toBe(WebSocket.OPEN);
      c.ws.close();
    });

    it('gửi khung hỏng liên tục 5 lần thì bị ngắt (1008)', async () => {
      const [u] = await users(1);
      const c = await connect(u);
      for (let i = 0; i < 5; i++) c.ws.send('rac');
      expect((await c.waitClose()).code).toBe(1008);
    });

    it('khung quá lớn (>16 KB) bị ngắt (1009)', async () => {
      const [u] = await users(1);
      const c = await connect(u);
      c.ws.send(JSON.stringify({ t: 'send', body: 'x'.repeat(20_000) }));
      expect((await c.waitClose()).code).toBe(1009);
    });

    it('flood khung bị ngắt (1008)', async () => {
      const g = await startGateway({ framesPerWindow: 10 });
      const [u] = await users(1);
      const c = await connect(u, { port: g.port });
      for (let i = 0; i < 25; i++) c.send({ t: 'ping' });
      expect((await c.waitClose()).code).toBe(1008);
    });

    it('ping/pong ứng dụng', async () => {
      const [u] = await users(1);
      const c = await connect(u);
      c.send({ t: 'ping' });
      expect(await c.waitFor((f) => f.t === 'pong')).toBeTruthy();
      c.ws.close();
    });

    it('heartbeat: client không trả lời ping bị ngắt kết nối', async () => {
      const g = await startGateway({ pingIntervalMs: 80 });
      const [u] = await users(1);
      const t = await ticket(u);
      const ws = new WebSocket(`ws://127.0.0.1:${g.port}/ws?ticket=${t}`, { headers: { 'cf-connecting-ip': randomIp() }, autoPong: false });
      const c = new TestWs(ws);
      await new Promise((r) => ws.once('open', r));
      await c.waitClose(2000);
      expect(c.closed).toBeDefined();
    });

    it('presence: online khi có kết nối, offline sau khi đóng hết', async () => {
      const [u, v] = await users(2);
      const q = async () => (await http().get('/chat/presence').query({ ids: u.id }).set('Authorization', v.auth)).body[u.id];
      expect(await q()).toBe(false);
      const c = await connect(u);
      await c.waitFor((f) => f.t === 'hello');
      expect(await q()).toBe(true);
      c.ws.close(); await c.waitClose();
      await new Promise((r) => setTimeout(r, 150));
      expect(await q()).toBe(false);
    });
  });

  describe('thu hồi quyền & triển khai', () => {
    it('khóa tài khoản / đăng xuất mọi thiết bị: mọi kết nối của người dùng bị ngắt ngay (4001)', async () => {
      const [u] = await users(1);
      const [c1, c2] = await Promise.all([connect(u), connect(u)]);
      expect((await http().post('/auth/logout-all').set('Authorization', u.auth)).status).toBe(204);
      expect((await c1.waitClose()).code).toBe(4001);
      expect((await c2.waitClose()).code).toBe(4001);
    });

    it('chỉ ngắt kết nối của đúng người bị thu hồi', async () => {
      const [u, v] = await users(2);
      const [cu, cv] = await Promise.all([connect(u), connect(v)]);
      await http().post('/auth/logout-all').set('Authorization', u.auth);
      await cu.waitClose();
      await new Promise((r) => setTimeout(r, 100));
      expect(cv.ws.readyState).toBe(WebSocket.OPEN);
      cv.ws.close();
    });

    it('drain khi triển khai: báo "bye" kèm thời gian chờ ngẫu nhiên, đóng 1012 rải đều, từ chối kết nối mới, không mất tin đã ack', async () => {
      const g = await startGateway();
      const { a, b, conv } = await pair();
      const [ca, cb] = await Promise.all([connect(a, { port: g.port }), connect(b, { port: g.port })]);
      ca.send({ t: 'send', conv, cid: randomUUID(), body: 'trước khi drain' });
      const ack = await ca.waitFor((f) => f.t === 'ack');
      const t0 = Date.now();
      const draining = g.gw.drain(600);
      expect(await rejected(connect(a, { port: g.port }))).toBe(503);
      const [r1, r2] = await Promise.all([ca.waitClose(), cb.waitClose()]);
      await draining;
      expect([r1.code, r2.code]).toEqual([1012, 1012]);
      expect(Date.now() - t0).toBeLessThan(3500);
      for (const c of [ca, cb]) {
        const bye = c.frames.find((f) => f.t === 'bye');
        expect(bye.retryAfterMs).toBeGreaterThanOrEqual(1000);
        expect(bye.retryAfterMs).toBeLessThan(10_000);
      }
      const saved = await db.selectFrom('messages').select('id').where('id', '=', ack.id).executeTakeFirst();
      expect(saved).toBeDefined();
      // client kết nối lại vào gateway khác và bù tin đầy đủ
      const cb2 = await connect(b);
      cb2.send({ t: 'sync', conv, after: 0 });
      expect((await cb2.waitFor((f) => f.t === 'sync')).messages.map((m: any) => m.body)).toEqual(['trước khi drain']);
      cb2.ws.close();
    });
  });
});
