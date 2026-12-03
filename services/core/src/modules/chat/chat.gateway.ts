import { Injectable, Logger } from '@nestjs/common';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import Redis from 'ioredis';
import { Inject } from '@nestjs/common';
import { RawData, WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { AppError } from '../../common/app-error';
import { loadEnv } from '../../config/env';
import { REDIS_B } from '../../redis/redis.module';
import { RateLimitService } from '../ratelimit/rate-limit.service';
import { EventsService, userChannel } from '../realtime/events.service';
import { UsersService } from '../users/users.service';
import { ChatService } from './chat.service';

export interface GatewayOptions {
  allowedOrigins: string[];
  /** Cho phép client không có header Origin (công cụ, load test). Trình duyệt luôn gửi Origin nên production để false. */
  allowNoOrigin: boolean;
  maxPayloadBytes: number;
  maxSocketsPerUser: number;
  maxSocketsPerIp: number;
  framesPerWindow: number;
  frameWindowMs: number;
  pingIntervalMs: number;
  upgradePerMinutePerIp: number;
  /** Cửa sổ gộp cập nhật phiên đấu giá (mặc định 200 ms ≈ 5 khung/giây/phiên). */
  auctionFlushMs: number;
  maxWatchesPerSocket: number;
}

export const defaultGatewayOptions = (): GatewayOptions => {
  const env = loadEnv();
  return {
    allowedOrigins: (process.env.WS_ALLOWED_ORIGINS ?? new URL(env.WEB_BASE_URL).origin).split(',').map((s) => s.trim()).filter(Boolean),
    allowNoOrigin: process.env.WS_ALLOW_NO_ORIGIN === 'true',
    maxPayloadBytes: 16 * 1024,
    maxSocketsPerUser: Number(process.env.WS_MAX_SOCKETS_PER_USER ?? 5),
    maxSocketsPerIp: Number(process.env.WS_MAX_SOCKETS_PER_IP ?? 50),
    framesPerWindow: 30,
    frameWindowMs: 10_000,
    pingIntervalMs: 25_000,
    upgradePerMinutePerIp: Number(process.env.WS_UPGRADES_PER_MIN_PER_IP ?? 60),
    auctionFlushMs: Number(process.env.WS_AUCTION_FLUSH_MS ?? 200),
    maxWatchesPerSocket: 5,
  };
};

const uuid = z.string().uuid();
const frameSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('ping') }),
  z.object({ t: z.literal('send'), conv: uuid, cid: uuid, body: z.string().max(2200).optional(), media: z.array(uuid).max(4).optional() }),
  z.object({ t: z.literal('sync'), conv: uuid, after: z.number().int().min(0), limit: z.number().int().min(1).max(100).optional() }),
  z.object({ t: z.literal('read'), conv: uuid, seq: z.number().int().min(0) }),
  z.object({ t: z.literal('typing'), conv: uuid }),
  z.object({ t: z.literal('watch'), auction: uuid }),
  z.object({ t: z.literal('unwatch'), auction: uuid }),
]);

interface Client { ws: WebSocket; userId: string; ip: string; alive: boolean; frames: number[]; badFrames: number; watching: Set<string> }

const REJECT: Record<number, string> = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 429: 'Too Many Requests', 503: 'Service Unavailable' };

/**
 * Gateway WebSocket tách thành tiến trình riêng (main.ws.ts). Bảo mật: kiểm tra Origin (chống CSWSH), xác thực bằng vé
 * dùng một lần (không đưa token vào URL), giới hạn kết nối theo người dùng/IP, giới hạn tần suất khung, payload tối đa.
 */
@Injectable()
export class ChatGateway {
  private readonly log = new Logger('ChatGateway');
  private opts: GatewayOptions = defaultGatewayOptions();
  private wss!: WebSocketServer;
  private server?: Server;
  private readonly byUser = new Map<string, Set<Client>>();
  private readonly ipCount = new Map<string, number>();
  private readonly peerCache = new Map<string, { peer: string; at: number }>();
  private readonly typingAt = new Map<string, number>();
  private sub?: Redis;
  private heartbeat?: NodeJS.Timeout;
  private flusher?: NodeJS.Timeout;
  private readonly watchers = new Map<string, Set<Client>>();
  /** Khung mới nhất chưa gửi của từng lot, theo phiên: gộp nhiều cập nhật trong một cửa sổ thành một. */
  private readonly pendingLots = new Map<string, Map<string, any>>();
  private draining = false;
  private readonly trustCf = loadEnv().TRUST_CF_HEADER;

  constructor(
    private readonly chat: ChatService,
    private readonly users: UsersService,
    private readonly limiter: RateLimitService,
    private readonly events: EventsService,
    @Inject(REDIS_B) private readonly redis: Redis,
  ) {}

  get connectionCount() { return [...this.byUser.values()].reduce((n, s) => n + s.size, 0); }

  attach(server: Server, overrides: Partial<GatewayOptions> = {}) {
    this.opts = { ...defaultGatewayOptions(), ...overrides };
    this.server = server;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: this.opts.maxPayloadBytes });
    this.sub = this.events.createSubscriber();
    this.sub.on('message', (channel, payload) => this.onRedis(channel, payload));
    server.on('upgrade', (req, socket, head) => { this.onUpgrade(req, socket, head).catch((e) => { this.log.error(e?.stack ?? e); this.reject(socket, 503); }); });
    this.heartbeat = setInterval(() => this.beat(), this.opts.pingIntervalMs);
    this.heartbeat.unref();
    this.flusher = setInterval(() => this.flushAuctions(), this.opts.auctionFlushMs);
    this.flusher.unref();
  }

  // ---- kết nối ----

  private reject(socket: Duplex, status: number) {
    if (socket.writable) socket.write(`HTTP/1.1 ${status} ${REJECT[status] ?? 'Error'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  private ipOf(req: IncomingMessage): string {
    const h = req.headers['cf-connecting-ip'];
    if (this.trustCf && typeof h === 'string' && h.length <= 45) return h;
    return req.socket.remoteAddress ?? 'unknown';
  }

  private async onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (this.draining) return this.reject(socket, 503);
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== '/ws') return this.reject(socket, 404);

    // 1) Origin trước mọi thứ khác: trang web lạ không thể mượn phiên của người dùng (CSWSH).
    const origin = req.headers.origin;
    if (origin ? !this.opts.allowedOrigins.includes(origin) : !this.opts.allowNoOrigin) return this.reject(socket, 403);

    // 2) giới hạn theo IP
    const ip = this.ipOf(req);
    if ((this.ipCount.get(ip) ?? 0) >= this.opts.maxSocketsPerIp) return this.reject(socket, 429);
    if (!(await this.limiter.hit(`ws_upgrade:${ip}`, this.opts.upgradePerMinutePerIp, 60)).allowed) return this.reject(socket, 429);

    // 3) vé dùng một lần
    const userId = await this.chat.consumeWsTicket(url.searchParams.get('ticket') ?? '');
    if (!userId) return this.reject(socket, 401);
    const user = await this.users.findById(userId);
    if (!user || user.status !== 'active') return this.reject(socket, 401);
    if ((this.byUser.get(userId)?.size ?? 0) >= this.opts.maxSocketsPerUser) return this.reject(socket, 429);

    this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, userId, ip));
  }

  private onConnection(ws: WebSocket, userId: string, ip: string) {
    const c: Client = { ws, userId, ip, alive: true, frames: [], badFrames: 0, watching: new Set() };
    this.ipCount.set(ip, (this.ipCount.get(ip) ?? 0) + 1);
    let set = this.byUser.get(userId);
    if (!set) {
      set = new Set();
      this.byUser.set(userId, set);
      this.sub!.subscribe(userChannel(userId)).catch((e) => this.log.error(`subscribe: ${e.message}`));
    }
    set.add(c);
    this.redis.set(`presence:${userId}`, '1', 'EX', 60).catch(() => undefined);

    ws.on('pong', () => { c.alive = true; });
    ws.on('message', (data) => { this.onFrame(c, data).catch((e) => this.log.error(e?.stack ?? e)); });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => this.onClose(c));
    this.send(c, { t: 'hello', userId, serverTime: new Date().toISOString() });
  }

  private onClose(c: Client) {
    for (const a of [...c.watching]) this.unwatch(c, a);
    const left = (this.ipCount.get(c.ip) ?? 1) - 1;
    if (left <= 0) this.ipCount.delete(c.ip); else this.ipCount.set(c.ip, left);
    const set = this.byUser.get(c.userId);
    set?.delete(c);
    if (set && set.size === 0) {
      this.byUser.delete(c.userId);
      this.sub?.unsubscribe(userChannel(c.userId)).catch(() => undefined);
      this.redis.del(`presence:${c.userId}`).catch(() => undefined);
    }
  }

  private beat() {
    for (const set of this.byUser.values()) {
      for (const c of set) {
        if (!c.alive) { c.ws.terminate(); continue; } // không trả lời ping từ lần trước
        c.alive = false;
        c.ws.ping();
      }
      const first = set.values().next().value;
      if (first) this.redis.set(`presence:${first.userId}`, '1', 'EX', 60).catch(() => undefined);
    }
  }

  // ---- khung từ client ----

  private send(c: Client, frame: object) {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(frame));
  }

  private async onFrame(c: Client, data: RawData) {
    const now = Date.now();
    c.frames = c.frames.filter((t) => now - t < this.opts.frameWindowMs);
    c.frames.push(now);
    if (c.frames.length > this.opts.framesPerWindow) return c.ws.close(1008, 'rate_limited');

    let parsed;
    try {
      parsed = frameSchema.safeParse(JSON.parse(data.toString()));
    } catch { parsed = null; }
    if (!parsed?.success) {
      if (++c.badFrames >= 5) return c.ws.close(1008, 'bad_frames');
      return this.send(c, { t: 'error', code: 'bad_frame' });
    }
    const f = parsed.data;
    try {
      switch (f.t) {
        case 'ping': return this.send(c, { t: 'pong' });
        case 'send': {
          const r = await this.chat.send(c.userId, { conversationId: f.conv, clientMsgId: f.cid, body: f.body, mediaIds: f.media });
          return this.send(c, { t: 'ack', cid: f.cid, conv: f.conv, id: r.id, seq: r.seq, at: r.createdAt, dup: r.duplicate });
        }
        case 'sync': {
          const msgs = await this.chat.history(c.userId, f.conv, { after: f.after, limit: (f.limit ?? 100) });
          return this.send(c, { t: 'sync', conv: f.conv, messages: msgs, hasMore: msgs.length === (f.limit ?? 100) });
        }
        case 'read': {
          const seq = await this.chat.markRead(c.userId, f.conv, f.seq);
          return this.send(c, { t: 'read_ok', conv: f.conv, seq });
        }
        case 'typing': return await this.typing(c, f.conv);
        case 'watch': return this.watch(c, f.auction);
        case 'unwatch': this.unwatch(c, f.auction); return this.send(c, { t: 'unwatched', auction: f.auction });
      }
    } catch (e) {
      if (e instanceof AppError) return this.send(c, { t: 'error', code: e.code, ...('cid' in f ? { cid: f.cid } : {}), conv: 'conv' in f ? f.conv : undefined });
      this.log.error((e as Error)?.stack ?? String(e));
      this.send(c, { t: 'error', code: 'internal', ...('cid' in f ? { cid: f.cid } : {}) });
    }
  }

  private async typing(c: Client, conv: string) {
    const key = `${c.userId}:${conv}`;
    const now = Date.now();
    if (now - (this.typingAt.get(key) ?? 0) < 2000) return; // tối đa một sự kiện typing / 2 giây / hội thoại
    this.typingAt.set(key, now);
    if (this.typingAt.size > 5000) for (const [k, t] of this.typingAt) if (now - t > 10_000) this.typingAt.delete(k);
    let hit = this.peerCache.get(key);
    if (!hit || now - hit.at > 300_000) {
      hit = { peer: await this.chat.peerOf(c.userId, conv), at: now }; // 404 nếu không phải thành viên (IDOR)
      this.peerCache.set(key, hit);
      if (this.peerCache.size > 5000) this.peerCache.clear();
    }
    await this.events.publishToUsers([hit.peer], { t: 'typing', conv, from: c.userId });
  }

  // ---- phiên đấu giá: theo dõi + gộp cập nhật ----

  /** Đăng ký TRƯỚC khi client lấy snapshot (GET state) nên không bị hụt cập nhật xen giữa; client dùng `seq` để ghép. */
  private watch(c: Client, auction: string) {
    if (!c.watching.has(auction) && c.watching.size >= this.opts.maxWatchesPerSocket) {
      return this.send(c, { t: 'error', code: 'too_many_watches', auction });
    }
    c.watching.add(auction);
    let set = this.watchers.get(auction);
    if (!set) {
      set = new Set();
      this.watchers.set(auction, set);
      this.sub!.subscribe(`auction:${auction}`).catch((e) => this.log.error(`subscribe: ${e.message}`));
    }
    set.add(c);
    this.send(c, { t: 'watching', auction });
  }

  private unwatch(c: Client, auction: string) {
    c.watching.delete(auction);
    const set = this.watchers.get(auction);
    set?.delete(c);
    if (set && set.size === 0) {
      this.watchers.delete(auction);
      this.pendingLots.delete(auction);
      this.sub?.unsubscribe(`auction:${auction}`).catch(() => undefined);
    }
  }

  private bufferAuction(auction: string, frame: any) {
    if (!this.watchers.has(auction) || typeof frame?.lot !== 'string') return;
    let lots = this.pendingLots.get(auction);
    if (!lots) { lots = new Map(); this.pendingLots.set(auction, lots); }
    const cur = lots.get(frame.lot);
    // Giữ khung mới nhất theo seq; khung trạng thái (đóng/tính lại) không có seq mới nên luôn được giữ.
    const keep = !cur || frame.status === 'closed' || frame.recalculated || (typeof frame.seq === 'number' && frame.seq >= (cur.seq ?? 0));
    if (keep) lots.set(frame.lot, frame);
  }

  private flushAuctions() {
    for (const [auction, lots] of this.pendingLots) {
      const set = this.watchers.get(auction);
      this.pendingLots.delete(auction);
      if (!set || !lots.size) continue;
      const payload = JSON.stringify({ t: 'auction', auction, serverTime: Date.now(), lots: [...lots.values()].map(({ t, ...rest }) => rest) });
      for (const c of set) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(payload);
    }
  }

  // ---- khung từ Redis -> thiết bị ----

  private onRedis(channel: string, payload: string) {
    if (channel.startsWith('auction:')) {
      try { this.bufferAuction(channel.slice('auction:'.length), JSON.parse(payload)); } catch { /* khung hỏng: bỏ qua */ }
      return;
    }
    const userId = channel.slice('rt:user:'.length);
    const set = this.byUser.get(userId);
    if (!set) return;
    if (payload.startsWith('{"t":"__kick"')) {
      for (const c of [...set]) c.ws.close(4001, 'revoked');
      return;
    }
    for (const c of set) if (c.ws.readyState === WebSocket.OPEN) c.ws.send(payload);
  }

  // ---- tắt êm khi triển khai ----

  /**
   * Báo "bye" kèm thời gian chờ ngẫu nhiên rồi đóng (1012) rải đều trong `windowMs`, để hàng nghìn client không kết nối
   * lại cùng một lúc (reconnect storm). Tin đã ack đã nằm trong PG nên không mất.
   */
  async drain(windowMs: number): Promise<void> {
    this.draining = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.flushAuctions();
    const all = [...this.byUser.values()].flatMap((s) => [...s]);
    await Promise.all(all.map((c) => new Promise<void>((resolve) => {
      c.ws.once('close', () => resolve());
      setTimeout(() => {
        this.send(c, { t: 'bye', retryAfterMs: 1000 + Math.floor(Math.random() * 9000) });
        c.ws.close(1012, 'restarting');
        setTimeout(() => { c.ws.terminate(); resolve(); }, 2000).unref();
      }, Math.random() * windowMs);
    })));
  }

  async close() {
    this.draining = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.flusher) clearInterval(this.flusher);
    for (const set of this.byUser.values()) for (const c of set) c.ws.terminate();
    this.wss?.close();
    await this.sub?.quit().catch(() => undefined);
  }
}
