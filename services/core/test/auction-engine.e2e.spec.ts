import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import fc from 'fast-check';
import Redis from 'ioredis';
import { AuctionEngine, BidResult, keys, LotConfig } from '../src/modules/auctions/auction-engine.service';
import { REDIS_A } from '../src/redis/redis.module';
import { createApp } from './helpers';

describe('auction engine (Lua trên Redis-A)', () => {
  let app: INestApplication;
  let engine: AuctionEngine;
  let redis: Redis;
  beforeAll(async () => { ({ app } = await createApp()); engine = app.get(AuctionEngine); redis = app.get(REDIS_A); });
  afterAll(() => app.close());

  const SELLER = randomUUID();
  const lot = async (over: Partial<LotConfig> = {}) => {
    const id = randomUUID();
    await engine.openLot({ id, sellerId: SELLER, startPrice: 10_000, step: 1_000, endsAtMs: Date.now() + 3_600_000, windowMs: 0, extMs: 0, maxExt: 0, ...over });
    return id;
  };
  const bid = (lotId: string, userId: string, amount: number, bidId: string = randomUUID(), ip?: string) => engine.placeBid({ lotId, userId, amount, bidId, ip });
  const u = () => randomUUID();
  const ok = (r: BidResult) => { if (!r.ok) throw new Error(`lẽ ra thành công: ${JSON.stringify(r)}`); return r; };
  const streamLen = async (lotId: string) => (await redis.xrange(keys.stream, '-', '+')).filter(([, f]) => f[1] === lotId).length;

  describe('luật đặt giá', () => {
    it('bid đầu >= giá khởi điểm; các bid sau >= giá hiện tại + bước; seq tăng dần', async () => {
      const id = await lot();
      const a = u(), b = u();
      expect(await bid(id, a, 9_999)).toMatchObject({ ok: false, err: 'bid_too_low', minBid: 10_000 });
      expect(ok(await bid(id, a, 10_000))).toMatchObject({ price: 10_000, seq: 1 });
      expect(await bid(id, b, 10_999)).toMatchObject({ ok: false, err: 'bid_too_low', minBid: 11_000, currentPrice: 10_000 });
      expect(ok(await bid(id, b, 11_000))).toMatchObject({ price: 11_000, seq: 2 });
      expect(ok(await bid(id, a, 50_000))).toMatchObject({ price: 50_000, seq: 3 }); // có thể nhảy giá
      expect(await engine.state(id)).toMatchObject({ price: 50_000, leaderId: a, bidCount: 3, status: 'live' });
    });

    it('hai bid cùng giá không thể cùng hợp lệ: bid đến trước thắng', async () => {
      const id = await lot();
      const [r1, r2] = [await bid(id, u(), 20_000), await bid(id, u(), 20_000)];
      expect([r1.ok, r2.ok]).toEqual([true, false]);
      expect(r2).toMatchObject({ err: 'bid_too_low', minBid: 21_000 });
    });

    it('người đang dẫn đầu không đặt giá tiếp được; người bán không bid được phiên của mình', async () => {
      const id = await lot();
      const a = u();
      ok(await bid(id, a, 10_000));
      expect(await bid(id, a, 12_000)).toMatchObject({ ok: false, err: 'already_leading' });
      expect(await bid(id, SELLER, 99_000)).toMatchObject({ ok: false, err: 'seller_cannot_bid' });
    });

    it.each([[0], [-5000], [1500.5], [999], [1_000_000_001], [NaN], [Infinity]])('số tiền không hợp lệ %p bị từ chối', async (amount) => {
      const id = await lot();
      const r = await bid(id, u(), amount as number);
      expect(r).toMatchObject({ ok: false });
      expect(['invalid_amount', 'bid_too_low']).toContain((r as any).err);
      expect((await engine.state(id))!.bidCount).toBe(0);
    });

    it('lot không tồn tại / không còn live / đã hết giờ', async () => {
      expect(await bid(randomUUID(), u(), 20_000)).toMatchObject({ ok: false, err: 'no_lot' });
      const closing = await lot();
      await redis.hset(keys.lot(closing), 'status', 'closing');
      expect(await bid(closing, u(), 20_000)).toMatchObject({ ok: false, err: 'not_live', status: 'closing' });
      const soon = await lot({ endsAtMs: Date.now() + 250 });
      ok(await bid(soon, u(), 10_000));
      await new Promise((r) => setTimeout(r, 400));
      expect(await bid(soon, u(), 20_000)).toMatchObject({ ok: false, err: 'ended' });
    });

    it('dùng giờ server: tham số thời gian của client không có tác dụng (không có đường nào để truyền)', async () => {
      const id = await lot({ endsAtMs: Date.now() - 1 });
      expect(await bid(id, u(), 20_000)).toMatchObject({ ok: false, err: 'ended' });
    });
  });

  describe('idempotency theo bid_id', () => {
    it('gửi lại cùng bid_id trả đúng kết quả cũ, không tạo bid mới, không tăng seq, không thêm vào Stream', async () => {
      const id = await lot();
      const bidId = randomUUID();
      const a = u();
      const r1 = ok(await bid(id, a, 10_000, bidId));
      const before = await streamLen(id);
      const r2 = await bid(id, a, 10_000, bidId);
      expect(r2).toMatchObject({ ok: true, seq: 1, price: 10_000, dup: true });
      expect(r1.dup).toBeUndefined();
      expect(await streamLen(id)).toBe(before);
      expect((await engine.state(id))!.bidCount).toBe(1);
    });

    it('kết quả bị từ chối cũng được phát lại nhất quán (kể cả khi giá đã đổi)', async () => {
      const id = await lot();
      const bidId = randomUUID();
      const low = u();
      expect(await bid(id, low, 5_000, bidId)).toMatchObject({ ok: false, err: 'bid_too_low' });
      ok(await bid(id, u(), 10_000)); // giá thay đổi sau đó
      expect(await bid(id, low, 5_000, bidId)).toMatchObject({ ok: false, err: 'bid_too_low', minBid: 10_000, dup: true }); // vẫn là kết quả cũ, không tính lại
    });

    it('gửi đồng thời cùng một bid_id 20 lần: đúng một bid được tạo', async () => {
      const id = await lot();
      const bidId = randomUUID();
      const a = u();
      const rs = await Promise.all(Array.from({ length: 20 }, () => bid(id, a, 15_000, bidId)));
      expect(rs.every((r) => r.ok && r.seq === 1)).toBe(true);
      expect(rs.filter((r) => !r.dup)).toHaveLength(1);
      expect((await engine.state(id))!.bidCount).toBe(1);
      expect(await streamLen(id)).toBe(1);
    });
  });

  describe('soft-close', () => {
    it('bid trong cửa sổ cuối thì gia hạn; bid ngoài cửa sổ thì không; hạn chót chỉ tăng', async () => {
      const id = await lot({ endsAtMs: Date.now() + 1_500, windowMs: 2_000, extMs: 5_000, maxExt: 3 });
      const a = u(), b = u();
      const r1 = ok(await bid(id, a, 10_000)); // còn 1,5s <= cửa sổ 2s -> gia hạn
      expect(r1.extended).toBe(true);
      const afterFirst = (await engine.state(id))!;
      expect(afterFirst.extCount).toBe(1);
      expect(afterFirst.endsAt).toBeGreaterThan(Date.now() + 5_000);
      const r2 = ok(await bid(id, b, 11_000)); // còn ~6,5s > cửa sổ -> không gia hạn
      expect(r2.extended).toBe(false);
      expect((await engine.state(id))!.endsAt).toBe(afterFirst.endsAt);
      expect(await redis.zscore(keys.deadlines, id)).toBe(String(afterFirst.endsAt)); // ZSET hạn chót được cập nhật
    });

    it('gia hạn dừng ở MAX_EXT (không bao giờ vô hạn)', async () => {
      const id = await lot({ endsAtMs: Date.now() + 1_000, windowMs: 60_000, extMs: 1_000, maxExt: 3 }); // luôn nằm trong cửa sổ
      let price = 10_000;
      const extended: boolean[] = [];
      for (let i = 0; i < 8; i++) { extended.push(ok(await bid(id, u(), price)).extended); price += 1_000; }
      expect(extended).toEqual([true, true, true, false, false, false, false, false]);
      const st = (await engine.state(id))!;
      expect(st.extCount).toBe(3);
      expect(st.endsAt).toBeLessThanOrEqual(Date.now() + 1_000 + 3 * 1_000 + 500); // hạn ban đầu + 3 lần gia hạn
    });

    it('cửa sổ = 0 thì tắt soft-close', async () => {
      const id = await lot({ endsAtMs: Date.now() + 500, windowMs: 0, extMs: 5_000, maxExt: 10 });
      expect(ok(await bid(id, u(), 10_000)).extended).toBe(false);
    });
  });

  describe('đồng thời', () => {
    it('100 bid đồng thời giá tăng dần từ 100 người: seq 1..k không trùng/hở, giá cuối = bid hợp lệ cao nhất', async () => {
      const id = await lot();
      const users = Array.from({ length: 100 }, u);
      const rs = await Promise.all(users.map((uid, i) => bid(id, uid, 10_000 + i * 1_000)));
      const accepted = rs.filter((r) => r.ok) as Extract<BidResult, { ok: true }>[];
      expect(accepted.length).toBeGreaterThan(0);
      expect(accepted.map((r) => r.seq).sort((x, y) => x - y)).toEqual(Array.from({ length: accepted.length }, (_, i) => i + 1));
      expect(new Set(accepted.map((r) => r.price)).size).toBe(accepted.length); // không có hai bid hợp lệ cùng giá
      const bySeq = [...accepted].sort((x, y) => x.seq - y.seq);
      for (let i = 1; i < bySeq.length; i++) expect(bySeq[i].price).toBeGreaterThanOrEqual(bySeq[i - 1].price + 1_000); // mỗi bid sau cao hơn bid trước ít nhất 1 bước
      const st = (await engine.state(id))!;
      expect(st.bidCount).toBe(accepted.length);
      expect(st.price).toBe(Math.max(...accepted.map((r) => r.price)));
      expect(await streamLen(id)).toBe(accepted.length);
    });

    it('200 người cùng bid MỘT mức giá: đúng một người thắng', async () => {
      const id = await lot();
      const rs = await Promise.all(Array.from({ length: 200 }, () => bid(id, u(), 25_000)));
      expect(rs.filter((r) => r.ok)).toHaveLength(1);
      expect((await engine.state(id))!.bidCount).toBe(1);
    });
  });

  describe('khóa void/tính lại', () => {
    it('lot đang bị khóa: bid nhận "busy" (không lưu), mở khóa rồi gửi lại CÙNG bid_id vẫn thành công', async () => {
      const id = await lot();
      expect(await engine.lock(id, 5_000)).toBe(true);
      expect(await engine.lock(id, 5_000)).toBe(false);
      const bidId = randomUUID();
      const a = u();
      expect(await bid(id, a, 10_000, bidId)).toMatchObject({ ok: false, err: 'busy' });
      await engine.unlock(id);
      expect(await bid(id, a, 10_000, bidId)).toMatchObject({ ok: true, seq: 1 });
    });
  });

  describe('thuộc tính: khớp mô hình tham chiếu', () => {
    // Mô hình tham chiếu của luật (không soft-close, hạn chót xa).
    type M = { price: number; leader: string | null; count: number };
    const model = (m: M, user: string, amount: number, seller: string, start: number, step: number) => {
      if (user === seller) return 'seller_cannot_bid';
      if (!Number.isInteger(amount) || amount < 1000 || amount > 1_000_000_000) return 'invalid_amount';
      const min = m.leader ? m.price + step : start;
      if (amount < min) return 'bid_too_low';
      if (m.leader === user) return 'already_leading';
      m.price = amount; m.leader = user; m.count++;
      return 'ok';
    };

    it('chuỗi bid ngẫu nhiên cho kết quả giống hệt mô hình; bất biến: giá chỉ tăng, bid_count = số bid hợp lệ', async () => {
      const users = [u(), u(), u(), u(), SELLER];
      await fc.assert(fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }).map((n) => n * 1_000),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 4 }), fc.oneof(fc.integer({ min: 0, max: 80 }).map((n) => n * 1_000), fc.integer({ min: -5, max: 100_000 }))), { minLength: 1, maxLength: 40 }),
        async (step, ops) => {
          const id = await lot({ step });
          const m: M = { price: 0, leader: null, count: 0 };
          let last = 0;
          for (const [ui, amount] of ops) {
            const expected = model(m, users[ui], amount, SELLER, 10_000, step);
            const r = await bid(id, users[ui], amount);
            const actual = r.ok ? 'ok' : (r as any).err;
            if (actual !== expected) throw new Error(`lệch mô hình: ${JSON.stringify({ ui, amount, expected, actual })}`);
            const st = (await engine.state(id))!;
            if (st.price < last || st.bidCount !== m.count || st.price !== m.price) throw new Error(`bất biến bị phá: ${JSON.stringify({ st, m })}`);
            last = st.price;
          }
        },
      ), { numRuns: 40 });
    }, 60_000);
  });

  describe('dựng lại & chốt', () => {
    it('openLot idempotent: mở lại không ghi đè trạng thái đang chạy', async () => {
      const id = await lot();
      ok(await bid(id, u(), 10_000));
      expect(await engine.openLot({ id, sellerId: SELLER, startPrice: 99_000, step: 5_000, endsAtMs: 1, windowMs: 0, extMs: 0, maxExt: 0 })).toBe(false);
      expect(await engine.state(id)).toMatchObject({ price: 10_000, bidCount: 1, step: 1_000 });
    });

    it('beginClose: chưa tới hạn -> not_due; tới hạn -> closing (từ chối bid mới); gọi lại vẫn nhất quán', async () => {
      const id = await lot({ endsAtMs: Date.now() + 60_000 });
      expect((await engine.beginClose(id)).s).toBe('not_due');
      const due = await lot({ endsAtMs: Date.now() + 300 });
      const a = u();
      ok(await bid(due, a, 10_000));
      await new Promise((r) => setTimeout(r, 450));
      expect(await engine.beginClose(due)).toMatchObject({ s: 'closing', price: 10_000, leader: a, bidCount: 1 });
      expect(await engine.beginClose(due)).toMatchObject({ s: 'closing', bidCount: 1 });
      expect(await bid(due, u(), 20_000)).toMatchObject({ ok: false, err: 'not_live' });
      await engine.markClosed(due);
      expect((await engine.beginClose(due)).s).toBe('closed');
      expect(await engine.dueLots(Date.now() + 1_000_000)).not.toContain(due);
      expect((await engine.beginClose(randomUUID())).s).toBe('missing');
    });

    it('dueLots trả các lot đã tới hạn theo ZSET', async () => {
      const id = await lot({ endsAtMs: Date.now() + 100 });
      await new Promise((r) => setTimeout(r, 200));
      expect(await engine.dueLots(Date.now())).toContain(id);
    });
  });
});
