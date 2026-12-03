export interface WsLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
}

export type Status = 'connecting' | 'open' | 'reconnecting' | 'revoked' | 'closed';
export type Frame = { t: string; [k: string]: any };

export interface ChatSocketDeps {
  getTicket(): Promise<string>;
  url: string;
  createWs(url: string): WsLike;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export const OPEN = 1;
/** Mã đóng do server thu hồi quyền (khóa tài khoản, đăng xuất mọi thiết bị): KHÔNG kết nối lại. */
export const CLOSE_REVOKED = 4001;

/** Trễ trước lần thử thứ `attempt` (0-based): exponential có trần, cộng jitter ngẫu nhiên để không đồng loạt kết nối lại. */
export function backoffDelay(attempt: number, base: number, max: number, rand: number): number {
  const ceiling = Math.min(max, base * 2 ** attempt);
  return Math.round(ceiling / 2 + (ceiling / 2) * rand); // trong [ceiling/2, ceiling]
}

/**
 * Kết nối WebSocket bền: tự kết nối lại với backoff + jitter, tôn trọng `bye.retryAfterMs` của server khi triển khai,
 * dừng hẳn khi bị thu hồi quyền, và gửi lại các tin chưa được ack (server idempotent theo cid nên gửi lại là an toàn).
 */
export class ChatSocket {
  private ws: WsLike | null = null;
  private attempt = 0;
  private timer: unknown = null;
  private stopped = false;
  private hintedDelay: number | null = null;
  private readonly pending = new Map<string, Frame>();
  status: Status = 'closed';
  onFrame: (f: Frame) => void = () => undefined;
  onStatus: (s: Status) => void = () => undefined;
  /** Gọi mỗi khi (kết nối lại) mở thành công: nơi để bù tin bằng `sync`. */
  onOpen: () => void = () => undefined;

  constructor(private readonly d: ChatSocketDeps) {}

  private set(s: Status) { if (this.status !== s) { this.status = s; this.onStatus(s); } }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) (this.d.clearTimer ?? clearTimeout)(this.timer as any);
    this.timer = null;
    this.ws?.close(1000, 'client');
    this.set('closed');
  }

  /** Gửi một khung `send`; giữ lại tới khi nhận ack. Trả về false nếu hiện chưa có kết nối (sẽ gửi khi kết nối lại). */
  sendMessage(frame: Frame & { cid: string }): boolean {
    this.pending.set(frame.cid, frame);
    return this.raw(frame);
  }

  raw(frame: Frame): boolean {
    if (this.ws && this.ws.readyState === OPEN) { this.ws.send(JSON.stringify(frame)); return true; }
    return false;
  }

  get pendingCount() { return this.pending.size; }
  cancelPending(cid: string) { this.pending.delete(cid); }

  private async connect() {
    if (this.stopped) return;
    this.set(this.attempt === 0 && this.status !== 'reconnecting' ? 'connecting' : 'reconnecting');
    let ticket: string;
    try {
      ticket = await this.d.getTicket();
    } catch {
      return this.schedule(); // chưa lấy được vé (mất mạng/hết phiên): thử lại sau
    }
    if (this.stopped) return;
    const ws = this.d.createWs(`${this.d.url}?ticket=${encodeURIComponent(ticket)}`);
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.set('open');
      for (const f of this.pending.values()) ws.send(JSON.stringify(f)); // gửi lại tin chưa ack
      this.onOpen();
    };
    ws.onmessage = (ev) => {
      let f: Frame;
      try { f = JSON.parse(ev.data); } catch { return; }
      if (f.t === 'ack' && typeof f.cid === 'string') this.pending.delete(f.cid);
      if (f.t === 'error' && typeof f.cid === 'string' && f.code !== 'rate_limited') this.pending.delete(f.cid); // lỗi vĩnh viễn: không gửi lại
      if (f.t === 'bye' && typeof f.retryAfterMs === 'number') this.hintedDelay = f.retryAfterMs;
      this.onFrame(f);
    };
    ws.onclose = (ev) => {
      if (this.ws === ws) this.ws = null;
      if (this.stopped) return;
      if (ev.code === CLOSE_REVOKED) { this.stopped = true; this.set('revoked'); return; }
      this.schedule();
    };
    ws.onerror = () => undefined; // onclose sẽ xử lý
  }

  private schedule() {
    if (this.stopped) return;
    this.set('reconnecting');
    const rand = (this.d.random ?? Math.random)();
    const delay = this.hintedDelay ?? backoffDelay(this.attempt, this.d.baseDelayMs ?? 1000, this.d.maxDelayMs ?? 30_000, rand);
    this.hintedDelay = null;
    this.attempt++;
    this.timer = (this.d.setTimer ?? setTimeout)(() => { this.timer = null; this.connect(); }, delay);
  }
}
