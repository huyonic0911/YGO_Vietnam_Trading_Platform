import { INestApplication } from '@nestjs/common';
import fc from 'fast-check';
import { randomUUID } from 'crypto';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { STATS, StatsService } from '../src/modules/stats/stats.service';
import { createApp, DealStatus, quickUsers, seedDeal } from './helpers';

const DAY = 86_400_000;

describe('user_stats: uy tín & chống làm giả (6.4, 6.5)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let stats: StatsService;
  beforeAll(async () => { ({ app, db } = await createApp()); stats = app.get(StatsService); });
  afterAll(() => app.close());

  const fresh = async (n = 2) => quickUsers(db, n);
  const deal = (buyer: string, seller: string, o: Parameters<typeof seedDeal>[1] extends infer T ? Omit<Partial<T & object>, 'buyer' | 'seller'> : never = {}) => seedDeal(db, { buyer, seller, ...o });
  const get = async (u: string) => { await stats.refresh(u); return stats.get(u); };

  it('chưa có giao dịch: số 0, "chưa đủ dữ liệu", không có tỉ lệ', async () => {
    const [a] = await fresh(1);
    const s = await get(a);
    expect(s.buyer).toMatchObject({ completed: 0, bom: 0, unconfirmed: 0, partners: 0, insufficient: true, bomRate: null });
    expect(s.seller.rating).toEqual({ avg: null, count: 0 });
  });

  it('đếm theo vai trò: người mua và người bán có số liệu riêng', async () => {
    const [a, b, c] = await fresh(3);
    await deal(a, b); await deal(a, c, {});                // a mua 2 lần (từ hai người khác nhau)
    await deal(c, a);                                       // a bán 1 lần
    const s = await get(a);
    expect([s.buyer.completed, s.buyer.partners, s.seller.completed, s.seller.partners]).toEqual([2, 2, 1, 1]);
    const sb = await get(b);
    expect([sb.buyer.completed, sb.seller.completed]).toEqual([0, 1]);
  });

  it('giá trị tối thiểu: deal dưới 10.000đ không tính, đúng 10.000đ thì tính', async () => {
    const [a, b, c] = await fresh(3);
    await deal(a, b, { amount: STATS.minDealValue - 1 });
    await deal(a, c, { amount: STATS.minDealValue });
    expect((await get(a)).buyer).toMatchObject({ completed: 1, partners: 1 });
  });

  it('mỗi cặp chỉ tính tối đa 3 deal (hai nick tự xác nhận cho nhau không nâng được uy tín)', async () => {
    const [a, b] = await fresh();
    for (let i = 0; i < 8; i++) await deal(a, b, { completedAt: new Date(Date.now() - (10 - i) * DAY) });
    const s = await get(a);
    expect(s.buyer.completed).toBe(3);
    expect(s.buyer.partners).toBe(1);
    expect((await get(b)).seller.completed).toBe(3);
  });

  it('giới hạn theo cặp KHÔNG phân biệt chiều mua/bán (đổi vai không né được giới hạn)', async () => {
    const [a, b] = await fresh();
    for (let i = 0; i < 2; i++) await deal(a, b, { completedAt: new Date(Date.now() - (10 - i) * DAY) });
    for (let i = 0; i < 4; i++) await deal(b, a, { completedAt: new Date(Date.now() - (5 - i) * DAY) });
    const [sa, sb] = [await get(a), await get(b)];
    expect(sa.buyer.completed + sa.seller.completed).toBe(3);
    expect(sb.buyer.completed + sb.seller.completed).toBe(3);
  });

  it('deal bị void, hủy, đang mở, đang tranh chấp không tính vào thành công', async () => {
    const [a, b, c, d, e, f] = await fresh(6);
    await deal(a, b, { status: 'void' }); await deal(a, c, { status: 'cancelled' }); await deal(a, d, { status: 'open' }); await deal(a, e, { status: 'disputed' }); await deal(a, f, { status: 'bom_reported' });
    expect((await get(a)).buyer).toMatchObject({ completed: 0, bom: 0, unconfirmed: 0 });
  });

  it('chưa xác nhận (unconfirmed) hiển thị riêng, không phải thành công cũng không phải bom', async () => {
    const [a, b] = await fresh();
    await deal(a, b, { status: 'unconfirmed' });
    expect((await get(a)).buyer).toMatchObject({ completed: 0, bom: 0, unconfirmed: 1 });
    expect((await get(b)).seller).toMatchObject({ completed: 0, bom: 0, unconfirmed: 1 });
  });

  it('bom chỉ tính cho BÊN CÓ LỖI và đúng vai trò của họ; bên kia không bị ảnh hưởng', async () => {
    const [buyer, seller] = await fresh();
    await deal(buyer, seller, { status: 'bom_confirmed', bomAgainst: buyer });
    const [sb, ss] = [await get(buyer), await get(seller)];
    expect(sb.buyer.bom).toBe(1);
    expect([sb.seller.bom, ss.buyer.bom, ss.seller.bom]).toEqual([0, 0, 0]);
    const other = (await fresh(1))[0];
    await deal(other, seller, { status: 'bom_confirmed', bomAgainst: seller });
    expect((await get(seller)).seller.bom).toBe(1);
  });

  it('tỉ lệ bom = bom / (thành công + bom); dưới 5 giao dịch có kết quả thì "chưa đủ dữ liệu" nhưng vẫn có số lượng', async () => {
    const [a, ...others] = await fresh(7);
    for (let i = 0; i < 3; i++) await deal(a, others[i]);
    await deal(a, others[3], { status: 'bom_confirmed', bomAgainst: a });
    let s = (await get(a)).buyer;
    expect(s).toMatchObject({ completed: 3, bom: 1, insufficient: true, bomRate: null }); // 4 kết quả < 5
    await deal(a, others[4]);
    s = (await get(a)).buyer;
    expect(s).toMatchObject({ completed: 4, bom: 1, insufficient: false, bomRate: 0.2 }); // 1/5
  });

  it('cửa sổ 90 ngày tách riêng với toàn thời gian', async () => {
    const [a, b, c] = await fresh(3);
    await deal(a, b, { completedAt: new Date(Date.now() - 200 * DAY) });
    await deal(a, c, { completedAt: new Date(Date.now() - 10 * DAY) });
    expect((await get(a)).buyer).toMatchObject({ completed: 2, completed90d: 1 });
  });

  it('điểm đánh giá trung bình theo vai trò, bỏ qua deal đã void', async () => {
    const [a, b, c] = await fresh(3);
    const d1 = await deal(a, b), d2 = await deal(a, c, { status: 'void' }), d3 = await deal(c, b);
    const rate = (dealId: string, rater: string, ratee: string, role: 'buyer' | 'seller', score: number) => db.insertInto('ratings').values({ deal_id: dealId, rater_id: rater, ratee_id: ratee, ratee_role: role, score, comment: '' }).execute();
    await rate(d1, a, b, 'seller', 5); await rate(d3, c, b, 'seller', 4); await rate(d2, a, c, 'seller', 1); await rate(d2, c, a, 'buyer', 1);
    await stats.refresh(b);
    expect((await stats.get(b)).seller.rating).toEqual({ avg: 4.5, count: 2 });
    expect((await stats.get(c)).seller.rating.count).toBe(0); // chỉ có đánh giá của deal void
  });

  it('refresh idempotent: chạy nhiều lần cho cùng kết quả', async () => {
    const [a, b] = await fresh();
    await deal(a, b);
    const s1 = await get(a); const s2 = await get(a);
    expect(s2).toEqual(s1);
  });

  describe('đối soát đêm (reconcile)', () => {
    /** Cài đặt ĐỘC LẬP của luật tính, viết thẳng từ mô tả, dùng làm đối chứng. */
    function expected(deals: any[], user: string) {
      const out = { buyer: { completed: 0, bom: 0, unconfirmed: 0, partners: new Set<string>() }, seller: { completed: 0, bom: 0, unconfirmed: 0, partners: new Set<string>() } };
      const byPair = new Map<string, any[]>();
      for (const d of deals.filter((x) => x.status === 'completed' && Number(x.amount) >= STATS.minDealValue)) {
        const k = [d.buyer_id, d.seller_id].sort().join('|');
        byPair.set(k, [...(byPair.get(k) ?? []), d]);
      }
      for (const list of byPair.values()) {
        list.sort((x, y) => x.completed_at - y.completed_at || (x.id < y.id ? -1 : 1));
        for (const d of list.slice(0, STATS.maxPerPair)) {
          if (d.buyer_id === user) { out.buyer.completed++; out.buyer.partners.add(d.seller_id); }
          if (d.seller_id === user) { out.seller.completed++; out.seller.partners.add(d.buyer_id); }
        }
      }
      for (const d of deals) {
        if (d.status === 'bom_confirmed' && d.bom_against === user) { if (d.buyer_id === user) out.buyer.bom++; if (d.seller_id === user) out.seller.bom++; }
        if (d.status === 'unconfirmed') { if (d.buyer_id === user) out.buyer.unconfirmed++; if (d.seller_id === user) out.seller.unconfirmed++; }
      }
      return { buyer: { ...out.buyer, partners: out.buyer.partners.size }, seller: { ...out.seller, partners: out.seller.partners.size } };
    }

    it('60 deal ngẫu nhiên giữa 6 người: user_stats khớp tuyệt đối với cài đặt độc lập', async () => {
      const users = await fresh(6);
      const statuses: DealStatus[] = ['completed', 'completed', 'completed', 'unconfirmed', 'bom_confirmed', 'void', 'open', 'cancelled'];
      await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.nat(5), fc.nat(5), fc.constantFrom(...statuses), fc.constantFrom(5_000, 10_000, 80_000), fc.nat(120), fc.boolean()), { minLength: 60, maxLength: 60 }), async (spec) => {
        await db.deleteFrom('deals').where('buyer_id', 'in', users).execute();
        for (const [bi, si, status, amount, daysAgo, faultBuyer] of spec) {
          if (bi === si) continue;
          await seedDeal(db, { buyer: users[bi], seller: users[si], status, amount, completedAt: new Date(Date.now() - daysAgo * DAY), bomAgainst: status === 'bom_confirmed' ? (faultBuyer ? users[bi] : users[si]) : undefined });
        }
        const all = await db.selectFrom('deals').selectAll().where('buyer_id', 'in', users).execute();
        const rows = all.map((d) => ({ ...d, completed_at: d.completed_at ? d.completed_at.getTime() : 0 }));
        await stats.reconcile();
        for (const u of users) {
          const got = await stats.get(u); const exp = expected(rows, u);
          for (const role of ['buyer', 'seller'] as const) {
            expect([u, role, got[role].completed, got[role].bom, got[role].unconfirmed, got[role].partners]).toEqual([u, role, exp[role].completed, exp[role].bom, exp[role].unconfirmed, exp[role].partners]);
          }
        }
      }), { numRuns: 6 });
    }, 120_000);

    it('đối soát phát hiện và sửa số liệu bị lệch; chạy lần hai không còn gì để sửa', async () => {
      const [a, b] = await fresh();
      await deal(a, b);
      await stats.refresh(a); await stats.refresh(b);
      await db.updateTable('user_stats').set({ completed: 99, bom: 7 }).where('user_id', '=', a).where('role', '=', 'buyer').execute(); // giả lập hỏng dữ liệu
      const r1 = await stats.reconcile();
      expect(r1.corrected).toBeGreaterThanOrEqual(1);
      expect((await stats.get(a)).buyer).toMatchObject({ completed: 1, bom: 0 });
      expect((await stats.reconcile()).corrected).toBe(0);
    });

    it('người dùng không có deal nhưng có hàng thống kê cũ cũng được dựng lại về 0', async () => {
      const [a] = await fresh(1);
      await db.insertInto('user_stats').values({ user_id: a, role: 'seller', completed: 5, bom: 0, unconfirmed: 0, partners: 5, completed_90d: 5, bom_90d: 0 }).execute();
      await stats.reconcile();
      expect((await stats.get(a)).seller.completed).toBe(0);
    });
  });
});
