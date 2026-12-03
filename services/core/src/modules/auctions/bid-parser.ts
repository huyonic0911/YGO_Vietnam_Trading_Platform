/**
 * Bộ hiểu comment đặt giá tiếng Việt (rule-based, chạy ở server).
 *
 * An toàn trước hết: đầu vào ≤ 200 ký tự, tokenizer quét tuyến tính từng ký tự (KHÔNG regex có thể backtrack nên không có ReDoS),
 * và chỉ độ tin cậy "cao" mới được tự động đặt giá. Mọi ca mơ hồ đều phải qua bước người dùng xác nhận.
 */
export const MAX_COMMENT_LENGTH = 200;

export type Confidence = 'high' | 'medium' | 'low';
export interface ParseContext { startPrice: number; step: number; currentPrice: number; hasLeader: boolean; capFactor?: number }
export interface ParseResult {
  kind: 'none' | 'bid' | 'ambiguous';
  amount?: number;
  confidence?: Confidence;
  reason: string;
  /** Số thứ tự lot nếu comment nhắc tới ("card 3", "#2"). */
  lotRef?: number;
  candidates?: number[];
}

export const DEFAULT_CAP_FACTOR = 3;

type Tok =
  | { t: 'num'; groups: string[]; start: number; end: number; kind: 'int' | 'dec' | 'grouped' | 'bad'; value: number }
  | { t: 'word'; w: string; start: number; end: number }
  | { t: 'sym'; c: string; start: number; end: number };

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'd').toLowerCase();
const isDigit = (c: string) => c >= '0' && c <= '9';
const isLetter = (c: string) => (c >= 'a' && c <= 'z');

function numberInfo(groups: string[]): { kind: 'int' | 'dec' | 'grouped' | 'bad'; value: number } {
  const digits = groups.join('').length;
  if (digits > 12) return { kind: 'bad', value: 0 };
  if (groups.length === 1) return { kind: 'int', value: Number(groups[0]) };
  if (groups[0].length <= 3 && groups.slice(1).every((g) => g.length === 3)) return { kind: 'grouped', value: Number(groups.join('')) }; // 25.000, 1.500.000
  if (groups.length === 2 && groups[1].length !== 3) return { kind: 'dec', value: Number(`${groups[0]}.${groups[1]}`) };                // 1,5 / 2.5
  return { kind: 'bad', value: 0 };
}

/** Tách token bằng MỘT lượt quét; mỗi ký tự được xét tối đa vài lần nên thời gian O(n). */
export function tokenize(raw: string): Tok[] {
  const s = fold(raw);
  const toks: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (isDigit(c)) {
      const start = i;
      const groups: string[] = [];
      let g = i;
      while (i < s.length && isDigit(s[i])) i++;
      groups.push(s.slice(g, i));
      while (i + 1 < s.length && (s[i] === '.' || s[i] === ',') && isDigit(s[i + 1])) {
        i++; g = i;
        while (i < s.length && isDigit(s[i])) i++;
        groups.push(s.slice(g, i));
      }
      const info = numberInfo(groups);
      toks.push({ t: 'num', groups, start, end: i, ...info });
    } else if (isLetter(c)) {
      const start = i;
      while (i < s.length && isLetter(s[i])) i++;
      toks.push({ t: 'word', w: s.slice(start, i), start, end: i });
    } else {
      if (c === '/' || c === '#' || c === ':') toks.push({ t: 'sym', c, start: i, end: i + 1 });
      i++;
    }
  }
  return toks;
}

const UNIT: Record<string, { factor: number; risky?: boolean }> = {
  k: { factor: 1e3 }, nghin: { factor: 1e3 }, ngan: { factor: 1e3 }, tr: { factor: 1e6 }, trieu: { factor: 1e6 }, cu: { factor: 1e6 }, lit: { factor: 1e5 },
  ca: { factor: 1e3, risky: true }, m: { factor: 1e6, risky: true },
};
const CURRENCY = new Set(['d', 'dong', 'vnd']);
const LOT_WORDS = new Set(['card', 'la', 'mon', 'so', 'lot', 'item', 'bai', 'cai', 'con']);
const QTY_AFTER = new Set(['la', 'cai', 'con', 'tam', 'ban', 'bo', 'bao', 'thung', 'hop', 'chiec', 'lan', 'phut', 'gio', 'h', 'ngay', 'tuan', 'thang', 'tuoi', 'sao', 'kg', 'g', 'cm', 'mm', 'x', 'lieu', 'pack', 'box']);
/** Từ thể hiện ý định đặt giá; số trần (không đơn vị) chỉ được tự động đặt giá khi có từ này hoặc comment chỉ có con số. */
const INTENT = new Set(['bid', 'dau', 'len', 'lay', 'chot', 'mua', 'tra', 'gia', 'ok', 'okay', 'deal', 'xin', 'chap']);
const NUMWORD: Record<string, number> = { mot: 1, hai: 2, ba: 3, bon: 4, tu: 4, nam: 5, lam: 5, sau: 6, bay: 7, tam: 8, chin: 9 };

interface Cand { amount: number; explicit: boolean; risky: boolean; why: string; year?: boolean }

/** Đọc cụm "hai muoi lam nghin" (chữ số tiếng Việt) thành số; trả null nếu không phải. */
function parseNumberWords(words: string[]): { value: number; magnitude: boolean } | null {
  let total = 0, cur = 0, pend = 0, mag = false, seenTens = false, any = false;
  for (const w of words) {
    if (w in NUMWORD && w !== 'lam' && w !== 'tu') { if (pend) return null; pend = NUMWORD[w]; any = true; }
    else if (w === 'muoi') { if (pend >= 2) { cur += pend * 10; pend = 0; } else { cur += 10; pend = 0; } seenTens = true; any = true; }
    else if (w === 'tram') { cur += (pend || 1) * 100; pend = 0; any = true; }
    else if (w === 'lam') { if (pend && !seenTens) { cur += pend * 10 + 5; pend = 0; seenTens = true; } else { if (pend) return null; pend = 5; } any = true; } // "hai lam" = 25
    else if (w === 'tu') { if (!seenTens) return null; pend = 4; }
    else if (w === 'linh' || w === 'le') { /* "mot tram linh nam" */ }
    else if (w === 'nghin' || w === 'ngan') { total += (cur + pend || 1) * 1e3; cur = 0; pend = 0; mag = true; }
    else if (w === 'trieu') { total += (cur + pend || 1) * 1e6; cur = 0; pend = 0; mag = true; }
    else return null;
  }
  if (!any && !mag) return null;
  return { value: total + cur + pend, magnitude: mag };
}

export function parseBidComment(text: string, ctx: ParseContext): ParseResult {
  if (typeof text !== 'string') return { kind: 'none', reason: 'invalid_input' };
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'none', reason: 'empty' };
  if (trimmed.length > MAX_COMMENT_LENGTH) return { kind: 'none', reason: 'too_long' };

  const toks = tokenize(trimmed);
  const cands: Cand[] = [];
  let lotRef: number | undefined;
  const used = new Set<number>(); // token đã được dùng (đơn vị, tiền tệ, ...)
  const minNext = ctx.hasLeader ? ctx.currentPrice + ctx.step : ctx.startPrice;
  const cap = (ctx.capFactor ?? DEFAULT_CAP_FACTOR) * Math.max(ctx.currentPrice, ctx.startPrice);
  const nextW = (i: number) => (toks[i + 1]?.t === 'word' ? (toks[i + 1] as any).w as string : null);

  // Dãy số bị tách bằng khoảng trắng (số điện thoại "090 123 4567"): bỏ qua hết
  const phoneIdx = new Set<number>();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== 'num') continue;
    let j = i, digits = 0;
    while (j < toks.length && toks[j].t === 'num' && (j === i || (toks[j] as any).start - (toks[j - 1] as any).end <= 1)) { digits += (toks[j] as any).groups.join('').length; j++; }
    const first = t.groups.join('');
    if ((digits >= 9 && j - i >= 2) || (t.groups.join('').length >= 9 && (first.startsWith('0') || first.startsWith('84')))) for (let k = i; k < j; k++) phoneIdx.add(k);
    i = Math.max(i, j - 1);
  }

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== 'num' || used.has(i) || phoneIdx.has(i)) continue;
    const prev = toks[i - 1], next = toks[i + 1];
    // ngày/tháng "10/11", tỉ lệ
    if ((prev?.t === 'sym' && (prev as any).c === '/' && prev.end === t.start) || (next?.t === 'sym' && (next as any).c === '/' && next.start === t.end)) continue;
    if (t.kind === 'bad') continue;

    // đơn vị đứng ngay sau số
    const nw = next?.t === 'word' ? (next as any).w as string : null;
    const unit = nw ? UNIT[nw] : undefined;
    if (nw === 'chuc' && t.kind !== 'dec') {                                  // "2 chục" = 20
      used.add(i + 1);
      const after = toks[i + 2]?.t === 'word' ? UNIT[(toks[i + 2] as any).w] : undefined;
      if (after) { used.add(i + 2); cands.push({ amount: Math.round(t.value * 10 * after.factor), explicit: true, risky: !!after.risky, why: 'chuc_unit' }); }
      else cands.push({ amount: t.value * 10 * 1000, explicit: false, risky: false, why: 'chuc_bare' }); // "2 chục" ≈ 20k: chỉ là phỏng đoán nên cần xác nhận
      continue;
    }
    if (unit) {
      used.add(i + 1);
      let amount = t.value * unit!.factor;
      // "1tr2" = 1,2 triệu; "2 lít rưỡi"; "1 triệu rưỡi"
      const frac = toks[i + 2];
      if (frac?.t === 'num' && frac.start === (next as any).end && frac.kind === 'int' && frac.groups[0].length <= 3) { amount += Number(`0.${frac.groups[0]}`) * unit!.factor; used.add(i + 2); }
      else if (toks[i + 2]?.t === 'word' && (toks[i + 2] as any).w === 'ruoi') { amount += 0.5 * unit!.factor; used.add(i + 2); }
      cands.push({ amount: Math.round(amount), explicit: true, risky: !!unit!.risky, why: `unit_${nw}` });
      continue;
    }
    if (nw && CURRENCY.has(nw)) { used.add(i + 1); if (t.kind !== 'dec') cands.push({ amount: t.value, explicit: true, risky: false, why: 'currency' }); continue; } // đồng không có phần thập phân
    if (t.kind === 'dec') continue; // "1,5" không có đơn vị: không đoán

    // số lượng / thời gian đi sau: "2 lá", "3 ngày"
    if (nw && QTY_AFTER.has(nw)) { used.add(i + 1); continue; }
    // "x2"
    if (prev?.t === 'word' && (prev as any).w === 'x' && prev.end === t.start) continue;
    // số thứ tự lot: "card 3", "la so 2", "#2"
    const pw = prev?.t === 'word' ? (prev as any).w as string : null;
    if (t.kind === 'int' && t.value >= 1 && t.value <= 20 && ((pw && LOT_WORDS.has(pw)) || (prev?.t === 'sym' && (prev as any).c === '#'))) { lotRef ??= t.value; continue; }

    if (t.kind === 'grouped') { cands.push({ amount: t.value, explicit: true, risky: false, why: 'grouped' }); continue; }   // 25.000, 1.500.000
    if (t.kind === 'int') {
      if (t.value >= 1000) cands.push({ amount: t.value, explicit: true, risky: false, why: 'plain', year: t.value >= 1900 && t.value <= 2100 && t.groups[0].length === 4 });
      else if (t.value > 0) cands.push({ amount: t.value * 1000, explicit: false, risky: false, why: 'bare_small' });          // "25" => 25.000 (cần xác nhận)
    }
  }

  // Chữ số tiếng Việt: "hai muoi lam nghin", "mot lit ruoi"
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].t !== 'word') continue;
    const words: string[] = [];
    let j = i;
    while (j < toks.length && toks[j].t === 'word' && !used.has(j) && (((toks[j] as any).w in NUMWORD) || ['muoi', 'tram', 'linh', 'le', 'nghin', 'ngan', 'trieu'].includes((toks[j] as any).w))) { words.push((toks[j] as any).w); j++; }
    if (!words.length) continue;
    const parsed = parseNumberWords(words);
    const unitTok = toks[j]?.t === 'word' ? UNIT[(toks[j] as any).w] : undefined;
    if (parsed && (parsed.magnitude || unitTok)) {
      let amount = parsed.value * (parsed.magnitude ? 1 : unitTok!.factor);
      if (unitTok && !parsed.magnitude) { used.add(j); if (toks[j + 1]?.t === 'word' && (toks[j + 1] as any).w === 'ruoi') { amount += 0.5 * unitTok.factor; } }
      cands.push({ amount: Math.round(amount), explicit: true, risky: !!unitTok?.risky, why: 'words' });
    }
    for (let k = i; k < j; k++) used.add(k);
    i = j - 1;
  }

  // Số tiền không dương ("0k", "0 tr") không phải là giá: loại bỏ trước khi phân loại
  // và số không nguyên (VND luôn là số nguyên): không còn đường nào để một số lẻ thành giá
  for (let i = cands.length - 1; i >= 0; i--) if (!(cands[i].amount > 0) || !Number.isInteger(cands[i].amount)) cands.splice(i, 1);
  const unique = [...new Set(cands.map((c) => c.amount))];
  if (!cands.length) return { kind: 'none', reason: 'no_amount', ...(lotRef ? { lotRef } : {}) };
  if (unique.length > 1) return { kind: 'ambiguous', confidence: 'low', reason: 'multiple_amounts', candidates: unique.sort((a, b) => a - b), ...(lotRef ? { lotRef } : {}) };

  const c = cands[0];
  const hasIntent = toks.some((t) => t.t === 'word' && INTENT.has(t.w));
  const otherWords = toks.filter((t, i) => t.t === 'word' && !used.has(i)).length;
  const base = { amount: c.amount, ...(lotRef ? { lotRef } : {}) };
  if (c.amount > 1_000_000_000) return { kind: 'none', reason: 'out_of_range' };
  if (c.amount < minNext) return { kind: 'bid', ...base, confidence: 'low', reason: 'below_min' };
  if (!c.explicit) return { kind: 'bid', ...base, confidence: c.amount <= cap ? 'medium' : 'low', reason: c.amount <= cap ? 'assumed_thousands' : 'bare_number_exceeds_cap' };
  if (c.year) return { kind: 'bid', ...base, confidence: 'low', reason: 'looks_like_year' };
  if (c.amount > cap) return { kind: 'bid', ...base, confidence: 'medium', reason: 'exceeds_cap' };
  if (c.why === 'plain' && !hasIntent && otherWords > 0) return { kind: 'bid', ...base, confidence: 'medium', reason: 'plain_number_without_intent' };
  if (c.risky) return { kind: 'bid', ...base, confidence: 'medium', reason: 'ambiguous_unit' };
  return { kind: 'bid', ...base, confidence: 'high', reason: c.why };
}
