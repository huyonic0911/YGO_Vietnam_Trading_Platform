/** Trạng thái một lot phía client. `bidCount` chính là `seq` của Redis. */
export interface LotView {
  id: string; position: number; card: { id: string; name: string }; condition: string;
  startPrice: number; step: number; status: string; price: number; bidCount: number; endsAt: string | number;
  leader: string | null; winner: string | null; outcome: string | null; thumbUrl: string | null;
}

export interface LotFrame {
  lot: string; price?: number; seq?: number; endsAt?: number; extended?: boolean; leader?: string | null;
  status?: string; outcome?: string; recalculated?: boolean;
}

const ms = (v: string | number) => (typeof v === 'number' ? v : Date.parse(v));

/**
 * Áp một khung/snapshot lên danh sách lot. Pub/Sub chỉ là at-most-once và có thể đến sai thứ tự, nên:
 *  - khung có `seq` cũ hơn trạng thái hiện tại bị BỎ (không bao giờ làm giá lùi);
 *  - khung "đã chốt" hoặc "tính lại" (void bid) luôn được áp dụng vì không tăng seq;
 *  - lot đã `closed` không bao giờ quay lại `live`.
 */
export function applyFrame(lots: LotView[], f: LotFrame): LotView[] {
  return lots.map((l) => {
    if (l.id !== f.lot) return l;
    if (l.status === 'closed' && f.status !== 'closed') return l;
    const authoritative = f.status === 'closed' || f.recalculated === true;
    if (!authoritative && typeof f.seq === 'number' && f.seq < l.bidCount) return l;
    return {
      ...l,
      status: f.status ?? l.status,
      price: f.price ?? l.price,
      bidCount: typeof f.seq === 'number' ? Math.max(f.seq, authoritative ? f.seq : l.bidCount) : l.bidCount,
      endsAt: f.endsAt ?? l.endsAt,
      leader: f.leader !== undefined ? f.leader : l.leader,
      outcome: f.outcome ?? l.outcome,
    };
  });
}

export function applySnapshot(lots: LotView[], snap: { lots: { lot: string; status: string; price: number; seq: number; endsAt: number; leader: string | null }[] }): LotView[] {
  return snap.lots.reduce((acc, s) => applyFrame(acc, { lot: s.lot, status: s.status, price: s.price, seq: s.seq, endsAt: s.endsAt, leader: s.leader }), lots);
}

/** Độ lệch giữa đồng hồ server và client; dùng để đếm ngược theo giờ SERVER chứ không tin giờ máy người dùng. */
export const clockOffset = (serverTime: number, clientNow = Date.now()) => serverTime - clientNow;
export const remainingMs = (endsAt: string | number, offset: number, clientNow = Date.now()) => Math.max(0, ms(endsAt) - (clientNow + offset));

export function formatCountdown(remaining: number): string {
  if (remaining <= 0) return '00:00';
  const total = Math.floor(remaining / 1000);
  const d = Math.floor(total / 86400), h = Math.floor((total % 86400) / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d > 0 ? `${d} ngày ` : ''}${h > 0 || d > 0 ? `${p(h)}:` : ''}${p(m)}:${p(s)}`;
}

/** Giá tối thiểu cho bid tiếp theo: giá khởi điểm nếu chưa ai dẫn đầu, ngược lại giá hiện tại + bước. */
export const minNextBid = (l: Pick<LotView, 'startPrice' | 'step' | 'price' | 'leader'>) => (l.leader ? l.price + l.step : l.startPrice);
