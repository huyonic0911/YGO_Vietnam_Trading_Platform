import fc from 'fast-check';
import { DEFAULT_CAP_FACTOR, MAX_COMMENT_LENGTH, parseBidComment, tokenize } from '../src/modules/auctions/bid-parser';
import { all, CTX_A, CTX_B, handPositives, negatives, positives } from './fixtures/bid-comments.synthetic';

describe('Bid Parser tiếng Việt', () => {
  it(`corpus tổng hợp có ≥ 300 comment (positives ${positives.length + handPositives.length}, negatives ${negatives.length})`, () => {
    expect(all.length).toBeGreaterThanOrEqual(300);
  });

  describe('trên corpus tổng hợp', () => {
    it('KHÔNG có false positive: không comment nào thuộc nhóm "không phải giá" được tự động đặt giá (độ tin cậy cao)', () => {
      const bad = negatives.map((c) => ({ c, r: parseBidComment(c.text, CTX_B) })).filter(({ r }) => r.confidence === 'high');
      expect(bad.map(({ c, r }) => `${c.text} -> ${JSON.stringify(r)}`)).toEqual([]);
    });

    it('các comment "không phải giá" hiếm khi bị hỏi xác nhận oan (độ tin cậy trung bình), và không bao giờ tự động đặt', () => {
      for (const [name, ctx] of [['B (đắt)', CTX_B], ['A (rẻ)', CTX_A]] as const) {
        const rs = negatives.map((c) => ({ c, r: parseBidComment(c.text, ctx) }));
        for (const { c, r } of rs) expect([name, c.text, r.confidence === 'high']).toEqual([name, c.text, false]);
        const askedToConfirm = rs.filter(({ r }) => r.confidence === 'medium').length;
        expect([name, askedToConfirm / negatives.length < 0.05]).toEqual([name, true]); // < 5% bị hỏi xác nhận oan
      }
    });

    it('các comment đặt giá rõ ràng được hiểu đúng 100% (số tiền và độ tin cậy)', () => {
      const wrong: string[] = [];
      for (const c of [...positives, ...handPositives]) {
        const r = parseBidComment(c.text, CTX_B);
        const e = c.expect as Exclude<typeof c.expect, 'none'>;
        if (r.kind !== e.kind || r.confidence !== e.confidence || (e.amount !== undefined && r.amount !== e.amount)) wrong.push(`${c.text}: mong ${JSON.stringify(e)} nhận ${JSON.stringify(r)}`);
      }
      expect(wrong).toEqual([]);
    });

    it('thống kê (in ra để theo dõi)', () => {
      const pos = [...positives, ...handPositives];
      const high = pos.filter((c) => parseBidComment(c.text, CTX_B).confidence === 'high').length;
      const fpHigh = negatives.filter((c) => parseBidComment(c.text, CTX_B).confidence === 'high').length;
      // eslint-disable-next-line no-console
      console.log(`[bid-parser] corpus=${all.length} (tổng hợp) | tự động áp dụng: ${high}/${pos.length} comment đặt giá | false positive tự động: ${fpHigh}/${negatives.length}`);
      expect(fpHigh).toBe(0);
    });
  });

  describe('chữ số, đơn vị, định dạng', () => {
    const p = (t: string, ctx = CTX_B) => parseBidComment(t, ctx);
    it.each([
      ['25.000', 25_000], ['1.500.000', 1_500_000], ['25,000', 25_000], ['1,5tr', 1_500_000], ['2.5tr', 2_500_000], ['1tr25', 1_250_000], ['3 triệu', 3_000_000], ['500 nghìn', 500_000], ['0,5tr', 500_000],
    ])('%s -> %i', (t, v) => expect(p(t, CTX_A).amount).toBe(v));

    it('"hai lăm k" = 25.000 (cách đọc thân mật)', () => {
      expect(p('hai lăm k', CTX_A)).toMatchObject({ kind: 'bid', amount: 25_000, confidence: 'high' });
      expect(p('ba lăm k', CTX_A).amount).toBe(35_000);
    });

    it('"mười lăm nghìn", "hai mươi nghìn", "một trăm k"', () => {
      expect(p('mười lăm nghìn', CTX_A).amount).toBe(15_000);
      expect(p('hai mươi nghìn', CTX_A).amount).toBe(20_000);
      expect(p('một trăm k', CTX_A).amount).toBe(100_000);
    });

    it('"2 chục" = 20k nhưng cần xác nhận', () => {
      expect(p('2 chục', CTX_A)).toMatchObject({ kind: 'bid', amount: 20_000, confidence: 'medium' });
      expect(p('2 chục k', CTX_A)).toMatchObject({ amount: 20_000 });
    });

    it('bỏ dấu và chữ hoa/thường không ảnh hưởng', () => {
      expect(p('LEN 250 NGHIN', CTX_B).amount).toBe(250_000);
      expect(p('Lên 250 Nghìn', CTX_B).amount).toBe(250_000);
      expect(p('lên 250 nghìn', CTX_B).amount).toBe(250_000);
    });

    it('số lot được tách khỏi giá, kèm lotRef', () => {
      expect(p('card 3 giá 200k')).toMatchObject({ amount: 200_000, lotRef: 3 });
      expect(p('#2')).toMatchObject({ kind: 'none', lotRef: 2 });
    });

    it('dưới giá tối thiểu: độ tin cậy thấp, không bao giờ tự động đặt', () => {
      expect(p('100k')).toMatchObject({ kind: 'bid', confidence: 'low', reason: 'below_min' });
    });

    it('vượt CAP_FACTOR × giá hiện tại: cần xác nhận', () => {
      expect(p('460k')).toMatchObject({ confidence: 'medium', reason: 'exceeds_cap' });
      expect(p('450k').confidence).toBe('high');
      expect(DEFAULT_CAP_FACTOR).toBe(3);
      expect(parseBidComment('460k', { ...CTX_B, capFactor: 4 }).confidence).toBe('high'); // ngưỡng cấu hình được
    });

    it('nhiều mức giá khác nhau trong một comment: mơ hồ, trả về các ứng viên', () => {
      expect(p('200k hay 250k')).toMatchObject({ kind: 'ambiguous', confidence: 'low', candidates: [200_000, 250_000] });
      expect(p('200k 200k').kind).toBe('bid'); // cùng một mức lặp lại không mơ hồ
    });

    it('số trần ≥ 1.000: chỉ tự động khi có từ đặt giá hoặc chỉ gồm con số', () => {
      expect(p('250000').confidence).toBe('high');
      expect(p('bid 250000').confidence).toBe('high');
      expect(p('chốt 250000').confidence).toBe('high');
      expect(p('mã số 250000').confidence).toBe('medium');
    });

    it('năm (1900–2100) không bao giờ được coi là giá chắc chắn', () => {
      for (const y of [1999, 2020, 2024, 2100]) expect(p(`${y}`, CTX_A).confidence).not.toBe('high');
    });

    it('số điện thoại, ngày tháng, số lượng, thời gian bị bỏ qua', () => {
      for (const t of ['0901234567', '090 123 4567', '+84 912 345 678', '12/11', '2 lá', 'x2', '3 ngày', '9h']) expect([t, p(t, CTX_A).kind]).toEqual([t, 'none']);
    });

    it('khi đã có người dẫn đầu, giá tối thiểu = giá hiện tại + bước', () => {
      expect(parseBidComment('200k', { startPrice: 100_000, step: 10_000, currentPrice: 200_000, hasLeader: true })).toMatchObject({ confidence: 'low', reason: 'below_min' });
      expect(parseBidComment('210k', { startPrice: 100_000, step: 10_000, currentPrice: 200_000, hasLeader: true }).confidence).toBe('high');
    });
  });

  describe('chống tấn công (ReDoS / đầu vào độc hại)', () => {
    const timed = (s: string) => { const t0 = performance.now(); const r = parseBidComment(s, CTX_B); return { ms: performance.now() - t0, r }; };

    it.each([
      ['dãy "1." lặp', '1.'.repeat(100)], ['dãy "1," lặp', '1,'.repeat(100)], ['chữ k lặp', 'k'.repeat(200)], ['toàn chữ số', '9'.repeat(200)],
      ['số rồi k lặp', '1' + 'k'.repeat(199)], ['dấu kết hợp Unicode', 'á'.repeat(100)], ['chữ số tiếng Việt lặp', 'hai muoi '.repeat(22)],
      ['"tr" và số xen kẽ', '1tr2'.repeat(50)], ['khoảng trắng', ' '.repeat(200)], ['emoji', '😀'.repeat(60)], ['ký tự điều khiển', '\u0000\u0001\u0002'.repeat(60)],
      ['nhiều số liền', '1 2 3 4 5 6 7 8 9 '.repeat(11)], ['số 12 chữ số có dấu', '1.234.567.890.123'],
    ])('%s: xử lý nhanh và không ném lỗi', (_n, input) => {
      const { ms } = timed(input);
      expect(ms).toBeLessThan(50);
    });

    it('hồi quy từ fuzz: "0,2đ" (đồng có phần thập phân) và "0k" không bao giờ thành giá', () => {
      for (const t of ['0,2đ', '0.5đ', '0k', '0 tr', '1,5đ', '0,2 vnd']) { const r = parseBidComment(t, CTX_B); expect([t, r.kind === 'bid' && r.confidence === 'high']).toEqual([t, false]); if (r.amount !== undefined) expect(Number.isInteger(r.amount)).toBe(true); }
    });

    it('đầu vào > 200 ký tự bị từ chối ngay, không phân tích', () => {
      expect(parseBidComment('1'.repeat(MAX_COMMENT_LENGTH + 1), CTX_B)).toMatchObject({ kind: 'none', reason: 'too_long' });
      expect(parseBidComment('x'.repeat(10_000_000), CTX_B).reason).toBe('too_long');
    });

    it('đầu vào không phải chuỗi: không ném lỗi', () => {
      for (const v of [null, undefined, 5, {}, [], Symbol.iterator] as unknown[]) expect(parseBidComment(v as string, CTX_B).kind).toBe('none');
    });

    it('fuzz: chuỗi ngẫu nhiên (kể cả Unicode lạ) không ném lỗi, không chậm, kết quả luôn hợp lệ', () => {
      fc.assert(fc.property(fc.oneof(fc.string({ maxLength: 200 }), fc.fullUnicodeString({ maxLength: 120 }), fc.stringOf(fc.constantFrom('0', '1', '2', '5', '.', ',', 'k', 't', 'r', ' ', 'đ', '/', '#', 'x', 'l', 'i', 'ê'), { maxLength: 200 })), (s) => {
        const t0 = performance.now();
        const r = parseBidComment(s, CTX_B);
        expect(performance.now() - t0).toBeLessThan(100);
        expect(['none', 'bid', 'ambiguous']).toContain(r.kind);
        if (r.amount !== undefined) { expect(Number.isInteger(r.amount)).toBe(true); expect(r.amount).toBeGreaterThan(0); expect(r.amount).toBeLessThanOrEqual(1_000_000_000); }
        if (r.confidence === 'high') { expect(r.kind).toBe('bid'); expect(r.amount!).toBeGreaterThanOrEqual(160_000); expect(r.amount!).toBeLessThanOrEqual(450_000); }
      }), { numRuns: 2000 });
    });

    it('bất biến an toàn: độ tin cậy cao luôn nằm trong [giá tối thiểu, trần] với MỌI ngữ cảnh', () => {
      fc.assert(fc.property(
        fc.string({ maxLength: 60 }), fc.integer({ min: 1000, max: 10_000_000 }), fc.integer({ min: 1000, max: 1_000_000 }), fc.boolean(), fc.integer({ min: 0, max: 5_000_000 }),
        (s, start, step, hasLeader, cur) => {
          const ctx = { startPrice: start, step, currentPrice: hasLeader ? Math.max(cur, start) : 0, hasLeader };
          const r = parseBidComment(s, ctx);
          if (r.confidence === 'high') {
            const minNext = hasLeader ? ctx.currentPrice + step : start;
            expect(r.amount!).toBeGreaterThanOrEqual(minNext);
            expect(r.amount!).toBeLessThanOrEqual(3 * Math.max(ctx.currentPrice, start));
          }
        }), { numRuns: 1500 });
    });

    it('tokenizer tuyến tính: thời gian tăng xấp xỉ tuyến tính theo độ dài', () => {
      const run = (n: number) => { const s = '1.5tr 2 lit '.repeat(n); const t0 = performance.now(); for (let i = 0; i < 200; i++) tokenize(s); return performance.now() - t0; };
      run(2); // làm nóng
      const small = run(5), big = run(50);
      expect(big / Math.max(small, 0.05)).toBeLessThan(40); // 10x dữ liệu không được chậm hơn ~40x (nếu bậc hai sẽ ~100x)
    });
  });

  it('kết quả xác định: cùng đầu vào, cùng kết quả', () => {
    for (const c of all.slice(0, 50)) expect(parseBidComment(c.text, CTX_B)).toEqual(parseBidComment(c.text, CTX_B));
  });
});
