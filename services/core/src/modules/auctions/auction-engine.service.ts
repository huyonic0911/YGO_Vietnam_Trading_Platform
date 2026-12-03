import { Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_A } from '../../redis/redis.module';

export const keys = {
  lot: (id: string) => `lot:${id}`,
  dedupe: (bidId: string) => `bid:${bidId}`,
  lock: (id: string) => `lot:${id}:lock`,
  stream: 'bids:stream',
  deadlines: 'lots:deadlines',
};

export type BidError = 'busy' | 'no_lot' | 'not_live' | 'ended' | 'seller_cannot_bid' | 'invalid_amount' | 'bid_too_low' | 'already_leading';
export type BidResult =
  | { ok: true; price: number; endsAt: number; seq: number; extended: boolean; bidId: string; dup?: boolean }
  | { ok: false; err: BidError; status?: string; minBid?: number; currentPrice?: number; dup?: boolean };

export interface LotConfig {
  id: string; sellerId: string; startPrice: number; step: number;
  endsAtMs: number; windowMs: number; extMs: number; maxExt: number; extCount?: number;
  /** Dựng lại từ PG: giá/người dẫn đầu/số bid hiện có. */
  price?: number; leaderId?: string; bidCount?: number; status?: 'live' | 'closing';
}

export interface LotState {
  status: string; price: number; leaderId: string; endsAt: number; bidCount: number; extCount: number; step: number; startPrice: number; sellerId: string;
}

/**
 * Đặt giá nguyên tử trong Redis-A. Mọi quyết định (giờ, dedupe, hợp lệ, gia hạn, phát vào Stream) nằm trong MỘT script Lua,
 * nên với N yêu cầu đồng thời kết quả luôn nhất quán và mỗi bid hợp lệ có seq riêng, tăng dần, không hở.
 * Giờ lấy từ `TIME` của Redis (không bao giờ dùng giờ client).
 */
const PLACE_BID = `
local function enc(t) return cjson.encode(t) end
local cached = redis.call('GET', KEYS[2])
if cached then
  local r = cjson.decode(cached); r.dup = true; return enc(r)
end
if redis.call('EXISTS', KEYS[5]) == 1 then return enc({ok = false, err = 'busy'}) end   -- đang void/tính lại: KHÔNG lưu, cho phép thử lại
if redis.call('EXISTS', KEYS[1]) == 0 then return enc({ok = false, err = 'no_lot'}) end

local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)

local function reject(code, extra)
  local r = extra or {}
  r.ok = false; r.err = code
  local s = enc(r)
  redis.call('SET', KEYS[2], s, 'EX', 604800)   -- gửi lại cùng bid_id sẽ nhận đúng kết quả cũ
  return s
end

local h = redis.call('HGETALL', KEYS[1])
local lot = {}
for i = 1, #h, 2 do lot[h[i]] = h[i + 1] end

local amount = tonumber(ARGV[3])
if lot.status ~= 'live' then return reject('not_live', {status = lot.status}) end
local ends_at = tonumber(lot.ends_at)
if now >= ends_at then return reject('ended') end
if ARGV[2] == lot.seller_id then return reject('seller_cannot_bid') end
if (not amount) or amount ~= math.floor(amount) or amount < 1000 or amount > 1000000000 then return reject('invalid_amount') end

local has_leader = lot.leader_id ~= nil and lot.leader_id ~= ''
local min_bid
if has_leader then min_bid = tonumber(lot.current_price) + tonumber(lot.step) else min_bid = tonumber(lot.start_price) end
if amount < min_bid then return reject('bid_too_low', {minBid = min_bid, currentPrice = tonumber(lot.current_price)}) end

local seq = tonumber(lot.bid_count) + 1
local ext_count = tonumber(lot.ext_count)
local window = tonumber(lot.window_ms)
local extended = 0
if window > 0 and (ends_at - now) <= window and ext_count < tonumber(lot.max_ext) then
  ends_at = ends_at + tonumber(lot.ext_ms)
  ext_count = ext_count + 1
  extended = 1
  redis.call('ZADD', KEYS[4], ends_at, ARGV[1])
end
redis.call('HSET', KEYS[1], 'current_price', amount, 'leader_id', ARGV[2], 'bid_count', seq, 'ends_at', ends_at, 'ext_count', ext_count)
redis.call('XADD', KEYS[3], '*', 'lot', ARGV[1], 'bid', ARGV[4], 'user', ARGV[2], 'amount', amount, 'ts', now,
  'ends_at', ends_at, 'ext', extended, 'ext_count', ext_count, 'seq', seq, 'ip', ARGV[5])
local ok = {ok = true, price = amount, endsAt = ends_at, seq = seq, extended = (extended == 1), bidId = ARGV[4]}
redis.call('SET', KEYS[2], enc(ok), 'EX', 604800)
return enc(ok)
`;

/** Tạo lot nếu chưa có (idempotent); đăng ký hạn chót vào ZSET để bộ chốt phiên biết lúc nào cần xử lý. */
const OPEN_LOT = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'status', ARGV[2], 'current_price', ARGV[3], 'leader_id', ARGV[4], 'bid_count', ARGV[5],
  'ends_at', ARGV[6], 'ext_count', ARGV[7], 'step', ARGV[8], 'start_price', ARGV[9], 'window_ms', ARGV[10], 'ext_ms', ARGV[11],
  'max_ext', ARGV[12], 'seller_id', ARGV[13])
if ARGV[2] == 'live' then redis.call('ZADD', KEYS[2], ARGV[6], ARGV[1]) end
return 1
`;

/** live -> closing khi đã tới hạn (từ chối mọi bid mới); idempotent. Nếu chưa tới hạn (do gia hạn) trả not_due. */
const BEGIN_CLOSE = `
local function enc(t) return cjson.encode(t) end
if redis.call('EXISTS', KEYS[1]) == 0 then return enc({s = 'missing'}) end
local st = redis.call('HGET', KEYS[1], 'status')
if st == 'closed' or st == 'cancelled' then return enc({s = st}) end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
if st == 'live' then
  local ends = tonumber(redis.call('HGET', KEYS[1], 'ends_at'))
  if now < ends then return enc({s = 'not_due', endsAt = ends}) end
  redis.call('HSET', KEYS[1], 'status', 'closing')
  redis.call('ZREM', KEYS[2], ARGV[1])
end
return enc({s = 'closing', price = tonumber(redis.call('HGET', KEYS[1], 'current_price')), leader = redis.call('HGET', KEYS[1], 'leader_id'), bidCount = tonumber(redis.call('HGET', KEYS[1], 'bid_count'))})
`;

@Injectable()
export class AuctionEngine {
  constructor(@Inject(REDIS_A) private readonly redis: Redis) {
    redis.defineCommand('auctionPlaceBid', { numberOfKeys: 5, lua: PLACE_BID });
    redis.defineCommand('auctionOpenLot', { numberOfKeys: 2, lua: OPEN_LOT });
    redis.defineCommand('auctionBeginClose', { numberOfKeys: 2, lua: BEGIN_CLOSE });
  }

  get client() { return this.redis; }

  async placeBid(i: { lotId: string; userId: string; amount: number; bidId: string; ip?: string }): Promise<BidResult> {
    const r = await (this.redis as any).auctionPlaceBid(keys.lot(i.lotId), keys.dedupe(i.bidId), keys.stream, keys.deadlines, keys.lock(i.lotId), i.lotId, i.userId, String(i.amount), i.bidId, i.ip ?? '');
    return JSON.parse(r) as BidResult;
  }

  /** Trả true nếu lot mới được tạo. */
  async openLot(c: LotConfig): Promise<boolean> {
    const r = await (this.redis as any).auctionOpenLot(keys.lot(c.id), keys.deadlines, c.id, c.status ?? 'live', String(c.price ?? 0), c.leaderId ?? '', String(c.bidCount ?? 0),
      String(c.endsAtMs), String(c.extCount ?? 0), String(c.step), String(c.startPrice), String(c.windowMs), String(c.extMs), String(c.maxExt), c.sellerId);
    return r === 1;
  }

  async beginClose(lotId: string): Promise<{ s: 'missing' | 'closed' | 'cancelled' | 'not_due' | 'closing'; endsAt?: number; price?: number; leader?: string; bidCount?: number }> {
    return JSON.parse(await (this.redis as any).auctionBeginClose(keys.lot(lotId), keys.deadlines, lotId));
  }

  async markClosed(lotId: string) {
    if (await this.redis.exists(keys.lot(lotId))) await this.redis.hset(keys.lot(lotId), 'status', 'closed');
    await this.redis.zrem(keys.deadlines, lotId);
  }

  async state(lotId: string): Promise<LotState | null> {
    const h = await this.redis.hgetall(keys.lot(lotId));
    if (!h.status) return null;
    return { status: h.status, price: Number(h.current_price), leaderId: h.leader_id ?? '', endsAt: Number(h.ends_at), bidCount: Number(h.bid_count), extCount: Number(h.ext_count), step: Number(h.step), startPrice: Number(h.start_price), sellerId: h.seller_id };
  }

  dueLots(nowMs: number, limit = 50): Promise<string[]> {
    return this.redis.zrangebyscore(keys.deadlines, '-inf', nowMs, 'LIMIT', 0, limit);
  }

  async serverTimeMs(): Promise<number> {
    const [s, us] = await this.redis.time();
    return Number(s) * 1000 + Math.floor(Number(us) / 1000);
  }

  /** Khóa ngắn để công cụ void/tính lại người dẫn đầu chạy không bị bid chen vào. Trả true nếu giành được khóa. */
  async lock(lotId: string, ttlMs = 10_000): Promise<boolean> {
    return (await this.redis.set(keys.lock(lotId), '1', 'PX', ttlMs, 'NX')) === 'OK';
  }
  unlock(lotId: string) { return this.redis.del(keys.lock(lotId)); }

  /** Dùng dưới khóa: đặt lại giá/người dẫn đầu sau khi void bid. */
  setLeader(lotId: string, price: number, leaderId: string) {
    return this.redis.hset(keys.lot(lotId), 'current_price', String(price), 'leader_id', leaderId);
  }
}
