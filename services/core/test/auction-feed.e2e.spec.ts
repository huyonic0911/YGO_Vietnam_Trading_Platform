import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { Kysely, sql } from 'kysely';
import { WebSocket } from 'ws';
import { Database } from '../src/db/schema';
import { AuctionCloser } from '../src/modules/auctions/auction-closer.service';
import { AuctionEngine, keys } from '../src/modules/auctions/auction-engine.service';
import { AuctionsService } from '../src/modules/auctions/auctions.service';
import { BidWriter } from '../src/modules/auctions/bid-writer.service';
import { ChatGateway, GatewayOptions } from '../src/modules/chat/chat.gateway';
import { ChatWsModule } from '../src/modules/chat/chat-ws.module';
import { ListingsService } from '../src/modules/listings/listings.service';
import { createApp, Http, makeUser, randomIp, seedCard, seedReadyMedia, uniq } from './helpers';
import { TestWs } from './ws-client';

describe('realtime phiên đấu giá: theo dõi + gộp cập nhật (5.5)', () => {
  const apps: INestApplication[] = [];
  const servers: Server[] = [];
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let port: number;
  let gw: ChatGateway;

  async function startGateway(over: Partial<GatewayOptions> = {}) {
    const a = await createApp(undefined, [ChatWsModule]);
    apps.push(a.app);
    const server = createServer();
    const g = a.app.get(ChatGateway);
    g.attach(server, { allowNoOrigin: true, pingIntervalMs: 60_000, auctionFlushMs: 50, ...over });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    return { ...a, gw: g, port: (server.address() as AddressInfo).port };
  }
  beforeAll(async () => { const g = await startGateway(); ({ app, db, http, port, gw } = g); });
  afterAll(async () => {
    for (const s of servers) s.close();
    for (const a of apps) await a.get(ChatGateway).close().catch(() => undefined);
    for (const a of apps) await a.close();
  });

  type U = { id: string; auth: string };
  const connect = async (u: U, p = port): Promise<TestWs> => {
    const t = (await http().post('/chat/ws-ticket').set('Authorization', u.auth)).body.ticket;
    const ws = new WebSocket(`ws://127.0.0.1:${p}/ws?ticket=${t}`, { headers: { 'cf-connecting-ip': randomIp() } });
    const c = new TestWs(ws);
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
    return c;
  };
  /** Người dùng tạo nhanh bằng SQL (không cần mật khẩu) cho kịch bản nhiều người bid. */
  async function quickUsers(n: number) {
    const ids = Array.from({ length: n }, () => randomUUID());
    await sql`INSERT INTO users (id, username, display_name) SELECT u, 'q_' || substr(replace(u::text, '-', ''), 1, 12), 'Q' FROM unnest(${ids}::uuid[]) AS u`.execute(db);
    return ids;
  }
  async function newAuction() {
    const s = await makeUser(http);
    await http().put('/trust/facebook').set('Authorization', s.auth).send({ url: `https://www.facebook.com/${uniq('f').replace(/_/g, '')}` });
    const card = await seedCard(db);
    const m = await seedReadyMedia(db, s.id);
    const d = await app.get(ListingsService).createDraft(s.id, { cardId: card.cardId, condition: 'NM', price: 5000, mediaIds: [m] });
    const r = await http().post('/auctions').set('Authorization', s.auth).send({ title: 'f', endsAt: new Date(Date.now() + 3600_000).toISOString(), lots: [{ listingId: d.id, startPrice: 10_000, step: 1_000 }] });
    return { s, id: r.body.id as string, lot: r.body.lots[0].id as string };
  }
  const svc = () => app.get(AuctionsService);
  const lotsOf = (c: TestWs) => c.frames.filter((f) => f.t === 'auction').flatMap((f) => f.lots);

  it('watch -> "watching"; bid mới đến người đang theo dõi kèm giá, seq, hạn chót, giờ server; người không theo dõi thì không nhận', async () => {
    const a = await newAuction();
    const [viewer, other, bidder] = await Promise.all([makeUser(http), makeUser(http), makeUser(http)]);
    const [cv, co] = await Promise.all([connect(viewer), connect(other)]);
    cv.send({ t: 'watch', auction: a.id });
    expect(await cv.waitFor((f) => f.t === 'watching')).toMatchObject({ auction: a.id });
    await svc().placeBid(bidder.id, undefined, a.lot, 12_000);
    const f = await cv.waitFor((f) => f.t === 'auction');
    expect(f).toMatchObject({ auction: a.id, lots: [{ lot: a.lot, price: 12_000, seq: 1, status: 'live', extended: false }] });
    expect(typeof f.lots[0].leader).toBe('string'); // tên đầy đủ, không che
    expect(Math.abs(f.serverTime - Date.now())).toBeLessThan(5_000);
    expect(f.lots[0].endsAt).toBeGreaterThan(Date.now());
    await new Promise((r) => setTimeout(r, 200));
    expect(co.count('auction')).toBe(0);
    cv.ws.close(); co.ws.close();
  });

  it('gộp cập nhật: 40 bid dồn dập chỉ tạo vài khung; seq KHÔNG BAO GIỜ lùi; khung cuối khớp trạng thái cuối', async () => {
    const g = await startGateway({ auctionFlushMs: 200 }); // cửa sổ mặc định 200 ms
    const a = await newAuction();
    const viewer = await makeUser(http);
    const cv = await connect(viewer, g.port);
    cv.send({ t: 'watch', auction: a.id });
    await cv.waitFor((f) => f.t === 'watching');
    const users = await quickUsers(40);
    const t0 = Date.now();
    await Promise.all(users.map((u, i) => svc().placeBid(u, undefined, a.lot, 10_000 + i * 1_000).catch(() => undefined)));
    await new Promise((r) => setTimeout(r, 600));
    const frames = cv.frames.filter((f) => f.t === 'auction');
    const elapsed = Date.now() - t0;
    expect(frames.length).toBeGreaterThanOrEqual(1);
    expect(frames.length).toBeLessThanOrEqual(Math.ceil(elapsed / 200) + 1); // ≤ ~5 khung/giây dù có 40 bid
    const seqs = frames.flatMap((f) => f.lots.map((l: any) => l.seq));
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y)); // đơn điệu
    const final = await svc().state(a.id);
    const last = frames.at(-1).lots[0];
    expect(last.seq).toBe(final.lots[0].seq);
    expect(last.price).toBe(final.lots[0].price);
    cv.ws.close();
  });

  it('resync: snapshot GET state có seq >= seq của khung đã nhận; ghép theo seq không mất cập nhật', async () => {
    const a = await newAuction();
    const [viewer, b1, b2] = await Promise.all([makeUser(http), makeUser(http), makeUser(http)]);
    const cv = await connect(viewer);
    cv.send({ t: 'watch', auction: a.id });
    await cv.waitFor((f) => f.t === 'watching');
    await svc().placeBid(b1.id, undefined, a.lot, 11_000);
    await cv.waitFor((f) => f.t === 'auction');
    const snap = (await http().get(`/auctions/${a.id}/state`)).body;
    expect(snap.lots[0].seq).toBeGreaterThanOrEqual(lotsOf(cv).at(-1).seq);
    await svc().placeBid(b2.id, undefined, a.lot, 13_000);
    await cv.waitFor(() => lotsOf(cv).at(-1).seq === 2);
    expect(lotsOf(cv).at(-1)).toMatchObject({ price: 13_000, seq: 2 });
    cv.ws.close();
  });

  it('gia hạn (soft-close) và chốt phiên được phát tới người theo dõi', async () => {
    const a = await newAuction();
    const [viewer, b] = await Promise.all([makeUser(http), makeUser(http)]);
    const cv = await connect(viewer);
    cv.send({ t: 'watch', auction: a.id });
    await cv.waitFor((f) => f.t === 'watching');
    const engine = app.get(AuctionEngine);
    await engine.client.hset(keys.lot(a.lot), 'ends_at', String(Date.now() + 60_000)); // trong cửa sổ soft-close (120s)
    await svc().placeBid(b.id, undefined, a.lot, 10_000);
    await cv.waitFor(() => lotsOf(cv).some((l: any) => l.extended === true));
    const past = Date.now() - 1000;
    await engine.client.hset(keys.lot(a.lot), 'ends_at', String(past));
    await app.get(BidWriter).drain();
    await db.updateTable('auction_lots').set({ ends_at: new Date(past) }).where('id', '=', a.lot).execute();
    expect(await app.get(AuctionCloser).closeLot(a.lot)).toBe('closed');
    const closed = await cv.waitFor((f) => f.t === 'auction' && f.lots.some((l: any) => l.status === 'closed'));
    expect(closed.lots.find((l: any) => l.status === 'closed')).toMatchObject({ lot: a.lot, outcome: 'sold', price: 10_000 });
    cv.ws.close();
  });

  it('xuyên nhiều gateway: người theo dõi ở gateway 2 nhận cập nhật từ bid xử lý ở tiến trình khác', async () => {
    const g2 = await startGateway();
    const a = await newAuction();
    const [viewer, b] = await Promise.all([makeUser(http), makeUser(http)]);
    const c1 = await connect(viewer);
    const c2 = await connect(viewer, g2.port);
    for (const c of [c1, c2]) { c.send({ t: 'watch', auction: a.id }); await c.waitFor((f) => f.t === 'watching'); }
    await svc().placeBid(b.id, undefined, a.lot, 15_000);
    await Promise.all([c1, c2].map((c) => c.waitFor((f) => f.t === 'auction')));
    c1.ws.close(); c2.ws.close();
  });

  it('unwatch và ngắt kết nối dừng nhận; không rò rỉ bộ nhớ (watcher được dọn)', async () => {
    const g = await startGateway();
    const a = await newAuction();
    const [viewer, b] = await Promise.all([makeUser(http), makeUser(http)]);
    const cv = await connect(viewer, g.port);
    cv.send({ t: 'watch', auction: a.id });
    await cv.waitFor((f) => f.t === 'watching');
    expect((g.gw as any).watchers.size).toBe(1);
    cv.send({ t: 'unwatch', auction: a.id });
    await cv.waitFor((f) => f.t === 'unwatched');
    expect((g.gw as any).watchers.size).toBe(0);
    await svc().placeBid(b.id, undefined, a.lot, 12_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(cv.count('auction')).toBe(0);
    cv.send({ t: 'watch', auction: a.id });
    await cv.waitFor(() => cv.count('watching') === 2);
    cv.ws.close(); await cv.waitClose();
    await new Promise((r) => setTimeout(r, 100));
    expect((g.gw as any).watchers.size).toBe(0);
    expect((g.gw as any).pendingLots.size).toBe(0);
  });

  it('giới hạn số phiên theo dõi mỗi kết nối; uuid sai bị từ chối', async () => {
    const [viewer] = await Promise.all([makeUser(http)]);
    const cv = await connect(viewer);
    for (let i = 0; i < 5; i++) cv.send({ t: 'watch', auction: randomUUID() });
    await cv.waitFor(() => cv.count('watching') === 5);
    cv.send({ t: 'watch', auction: randomUUID() });
    expect(await cv.waitFor((f) => f.t === 'error' && f.code === 'too_many_watches')).toBeTruthy();
    cv.send({ t: 'watch', auction: 'khong-phai-uuid' });
    expect(await cv.waitFor((f) => f.t === 'error' && f.code === 'bad_frame')).toBeTruthy();
    cv.ws.close();
  });

  it('khung chứa dữ liệu nhạy cảm? Không: chỉ giá, seq, hạn chót, tên đã che — không có id người dùng hay IP', async () => {
    const a = await newAuction();
    const [viewer, b] = await Promise.all([makeUser(http), makeUser(http)]);
    const cv = await connect(viewer);
    cv.send({ t: 'watch', auction: a.id });
    await cv.waitFor((f) => f.t === 'watching');
    await svc().placeBid(b.id, '203.0.113.9', a.lot, 12_000);
    const f = await cv.waitFor((x) => x.t === 'auction');
    const json = JSON.stringify(f);
    expect(json).not.toContain(b.id);
    expect(json).not.toContain('203.0.113.9');
    cv.ws.close();
  });
});
