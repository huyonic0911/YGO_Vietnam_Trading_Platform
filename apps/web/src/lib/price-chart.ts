export interface Candle { day: string; open: number; high: number; low: number; close: number; volume: number }
export interface DrawCandle extends Candle { empty: boolean }

const addDays = (d: string, n: number) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/**
 * Điền các ngày không có giao dịch bằng nến phẳng tại giá đóng cửa gần nhất (khối lượng 0, đánh dấu `empty`), để biểu đồ liền mạch
 * mà không bịa giá: nến rỗng không có thân và không có râu. Ngày trước giao dịch đầu tiên không được điền.
 */
export function fillEmptyDays(candles: Candle[], from: string, to: string): DrawCandle[] {
  const byDay = new Map(candles.map((c) => [c.day, c]));
  const out: DrawCandle[] = [];
  let last: number | null = null;
  const first = candles.length ? candles[0].day : null;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const c = byDay.get(d);
    if (c) { out.push({ ...c, empty: false }); last = c.close; }
    else if (last !== null && first !== null && d > first) out.push({ day: d, open: last, high: last, low: last, close: last, volume: 0, empty: true });
    else if (last === null && first !== null && d < first) continue;
    if (out.length > 800) break; // chặn dữ liệu bất thường
  }
  return out;
}
