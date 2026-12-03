import { describe, expect, it } from 'vitest';
import { applyFrame, applySnapshot, clockOffset, formatCountdown, minNextBid, remainingMs, type LotView } from '@/lib/auction-state';

const lot = (over: Partial<LotView> = {}): LotView => ({ id: 'L1', position: 1, card: { id: 'c', name: 'Card' }, condition: 'NM', startPrice: 10_000, step: 1_000, status: 'live', price: 0, bidCount: 0, endsAt: 1_000_000, leader: null, winner: null, outcome: null, thumbUrl: null, ...over });

describe('applyFrame', () => {
  it('cập nhật giá, seq, hạn chót, người dẫn đầu', () => {
    const [l] = applyFrame([lot()], { lot: 'L1', price: 12_000, seq: 1, endsAt: 2_000_000, leader: 'ab***' });
    expect(l).toMatchObject({ price: 12_000, bidCount: 1, endsAt: 2_000_000, leader: 'ab***' });
  });

  it('BỎ khung cũ (seq nhỏ hơn): giá không bao giờ lùi dù khung đến sai thứ tự', () => {
    let ls = [lot()];
    ls = applyFrame(ls, { lot: 'L1', price: 15_000, seq: 5, leader: 'x' });
    ls = applyFrame(ls, { lot: 'L1', price: 12_000, seq: 2, leader: 'y' });  // đến muộn
    expect(ls[0]).toMatchObject({ price: 15_000, bidCount: 5, leader: 'x' });
  });

  it('nhận khung có seq bằng hoặc mới hơn', () => {
    let ls = applyFrame([lot()], { lot: 'L1', price: 15_000, seq: 5 });
    ls = applyFrame(ls, { lot: 'L1', price: 16_000, seq: 6 });
    expect(ls[0].price).toBe(16_000);
  });

  it('khung "đã chốt" luôn được áp dụng; lot đã đóng không quay lại live', () => {
    let ls = applyFrame([lot({ price: 15_000, bidCount: 5 })], { lot: 'L1', status: 'closed', outcome: 'sold', price: 15_000 });
    expect(ls[0]).toMatchObject({ status: 'closed', outcome: 'sold' });
    ls = applyFrame(ls, { lot: 'L1', status: 'live', price: 99_000, seq: 99 });
    expect(ls[0]).toMatchObject({ status: 'closed', price: 15_000 });
  });

  it('khung "tính lại" (void bid) được áp dụng kể cả khi giá giảm', () => {
    const ls = applyFrame([lot({ price: 20_000, bidCount: 3, leader: 'zz***' })], { lot: 'L1', price: 12_000, seq: 3, recalculated: true, leader: null });
    expect(ls[0]).toMatchObject({ price: 12_000, leader: null, bidCount: 3 });
  });

  it('không đụng tới lot khác; khung của lot lạ bị bỏ qua', () => {
    const a = lot(), b = lot({ id: 'L2', position: 2 });
    const out = applyFrame([a, b], { lot: 'L2', price: 11_000, seq: 1 });
    expect(out[0]).toBe(a);
    expect(out[1].price).toBe(11_000);
    expect(applyFrame([a], { lot: 'KHONG', price: 1, seq: 1 })[0]).toBe(a);
  });

  it('không có seq (khung trạng thái): chỉ đổi trường được cung cấp', () => {
    const ls = applyFrame([lot({ price: 15_000, bidCount: 3 })], { lot: 'L1', status: 'closing' });
    expect(ls[0]).toMatchObject({ status: 'closing', price: 15_000, bidCount: 3 });
  });
});

describe('applySnapshot / đồng hồ', () => {
  it('snapshot ghép theo seq: không ghi đè trạng thái mới hơn', () => {
    const ls = applyFrame([lot()], { lot: 'L1', price: 20_000, seq: 4, leader: 'n' });
    const out = applySnapshot(ls, { lots: [{ lot: 'L1', status: 'live', price: 15_000, seq: 2, endsAt: 5_000_000, leader: 'o' }] }); // snapshot cũ hơn
    expect(out[0]).toMatchObject({ price: 20_000, bidCount: 4 });
  });

  it('snapshot mới hơn thì áp dụng (resync sau khi mất kết nối)', () => {
    const out = applySnapshot([lot()], { lots: [{ lot: 'L1', status: 'live', price: 30_000, seq: 9, endsAt: 5_000_000, leader: 'm' }] });
    expect(out[0]).toMatchObject({ price: 30_000, bidCount: 9, endsAt: 5_000_000 });
  });

  it('đếm ngược theo giờ SERVER: đồng hồ máy người dùng lệch vẫn đúng', () => {
    const serverNow = 1_000_000;
    const clientNow = 1_000_000 + 3_600_000; // máy người dùng nhanh 1 giờ
    const off = clockOffset(serverNow, clientNow);
    expect(remainingMs(1_030_000, off, clientNow)).toBe(30_000);
    expect(remainingMs(1_030_000, off, clientNow + 10_000)).toBe(20_000);
  });

  it('remainingMs không âm; hỗ trợ endsAt dạng chuỗi ISO', () => {
    expect(remainingMs(1000, 0, 5000)).toBe(0);
    expect(remainingMs(new Date(10_000).toISOString(), 0, 4000)).toBe(6000);
  });

  it.each([[0, '00:00'], [-5, '00:00'], [999, '00:00'], [1000, '00:01'], [45_000, '00:45'], [61_000, '01:01'], [3_661_000, '01:01:01'], [86_400_000 + 3_661_000, '1 ngày 01:01:01'], [2 * 86_400_000, '2 ngày 00:00:00']])('formatCountdown(%i) = %s', (ms, s) => expect(formatCountdown(ms)).toBe(s));

  it('minNextBid: giá khởi điểm khi chưa có người dẫn đầu, ngược lại giá hiện tại + bước', () => {
    expect(minNextBid(lot())).toBe(10_000);
    expect(minNextBid(lot({ price: 15_000, leader: 'ab***' }))).toBe(16_000);
    expect(minNextBid(lot({ price: 0, leader: null }))).toBe(10_000); // sau khi void hết bid
  });
});
