import { describe, expect, it, vi } from 'vitest';
import { backoffDelay, ChatSocket, CLOSE_REVOKED, OPEN, type WsLike } from '@/lib/chat-socket';

class FakeWs implements WsLike {
  static all: FakeWs[] = [];
  readyState = 0;
  sent: any[] = [];
  onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null;
  closedWith?: { code?: number; reason?: string };
  constructor(public url: string) { FakeWs.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close(code?: number, reason?: string) { this.closedWith = { code, reason }; }
  open() { this.readyState = OPEN; this.onopen?.(); }
  recv(f: object) { this.onmessage?.({ data: JSON.stringify(f) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code, reason: '' }); }
}

function harness(over: Partial<ConstructorParameters<typeof ChatSocket>[0]> = {}) {
  FakeWs.all = [];
  const timers: { fn: () => void; ms: number }[] = [];
  let ticketN = 0;
  const sock = new ChatSocket({
    getTicket: async () => `T${++ticketN}`,
    url: 'ws://gw/ws',
    createWs: (u) => new FakeWs(u) as any,
    random: () => 0.5,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => undefined,
    baseDelayMs: 1000,
    maxDelayMs: 30_000,
    ...over,
  });
  const statuses: string[] = [];
  sock.onStatus = (s) => statuses.push(s);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const lastWs = () => FakeWs.all[FakeWs.all.length - 1];
  return { sock, timers, statuses, tick, lastWs, runTimer: async () => { timers.shift()!.fn(); await tick(); } };
}

describe('backoffDelay', () => {
  it('tăng gấp đôi mỗi lần, có trần, jitter nằm trong [trần/2, trần]', () => {
    for (const [attempt, ceiling] of [[0, 1000], [1, 2000], [2, 4000], [4, 16000], [5, 30000], [10, 30000]] as const) {
      expect(backoffDelay(attempt, 1000, 30000, 0)).toBe(ceiling / 2);
      expect(backoffDelay(attempt, 1000, 30000, 1)).toBe(ceiling);
      expect(backoffDelay(attempt, 1000, 30000, 0.5)).toBe(Math.round(ceiling * 0.75));
    }
  });

  it('jitter rải đều: 1000 client rớt cùng lúc không kết nối lại cùng thời điểm', () => {
    const delays = Array.from({ length: 1000 }, (_, i) => backoffDelay(3, 1000, 30000, i / 1000));
    expect(new Set(delays).size).toBeGreaterThan(900);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(4000);
    expect(Math.max(...delays)).toBeLessThanOrEqual(8000);
  });
});

describe('ChatSocket', () => {
  it('kết nối bằng vé mới mỗi lần: connecting -> open', async () => {
    const h = harness();
    h.sock.start();
    await h.tick();
    expect(h.lastWs().url).toBe('ws://gw/ws?ticket=T1');
    h.lastWs().open();
    expect(h.statuses).toEqual(['connecting', 'open']);
  });

  it('rớt kết nối: thử lại với backoff tăng dần, vé mới mỗi lần; kết nối lại thành công thì đặt lại bộ đếm', async () => {
    const h = harness();
    h.sock.start(); await h.tick(); h.lastWs().open();
    h.lastWs().drop();
    expect(h.timers[0].ms).toBe(750); // lần 0: trần 1000, jitter 0.5
    await h.runTimer();
    expect(h.lastWs().url).toContain('T2');
    h.lastWs().drop();                // thất bại, chưa open
    expect(h.timers[0].ms).toBe(1500); // lần 1: trần 2000
    await h.runTimer();
    h.lastWs().drop();
    expect(h.timers[0].ms).toBe(3000); // lần 2: trần 4000
    await h.runTimer();
    h.lastWs().open();                // thành công -> đặt lại
    h.lastWs().drop();
    expect(h.timers[0].ms).toBe(750);
    expect(h.statuses.at(-1)).toBe('reconnecting');
  });

  it('server báo "bye" khi triển khai: dùng retryAfterMs của server thay vì backoff mặc định', async () => {
    const h = harness();
    h.sock.start(); await h.tick(); h.lastWs().open();
    h.lastWs().recv({ t: 'bye', retryAfterMs: 7321 });
    h.lastWs().drop(1012);
    expect(h.timers[0].ms).toBe(7321);
  });

  it('bị thu hồi quyền (4001): dừng hẳn, không kết nối lại, trạng thái "revoked"', async () => {
    const h = harness();
    h.sock.start(); await h.tick(); h.lastWs().open();
    h.lastWs().drop(CLOSE_REVOKED);
    expect(h.statuses.at(-1)).toBe('revoked');
    expect(h.timers).toHaveLength(0);
  });

  it('không lấy được vé (mất mạng / hết phiên): thử lại với backoff, không tạo kết nối', async () => {
    let fail = true;
    const h = harness({ getTicket: async () => { if (fail) throw new Error('offline'); return 'T9'; } });
    h.sock.start(); await h.tick();
    expect(FakeWs.all).toHaveLength(0);
    expect(h.timers).toHaveLength(1);
    fail = false;
    await h.runTimer();
    expect(h.lastWs().url).toContain('T9');
  });

  it('tin chưa ack được gửi lại sau khi kết nối lại; ack thì ngừng gửi lại', async () => {
    const h = harness();
    h.sock.start(); await h.tick(); h.lastWs().open();
    const f = { t: 'send', conv: 'C', cid: 'cid-1', body: 'a' };
    const g = { t: 'send', conv: 'C', cid: 'cid-2', body: 'b' };
    h.sock.sendMessage(f); h.sock.sendMessage(g);
    expect(h.lastWs().sent).toEqual([f, g]);
    h.lastWs().recv({ t: 'ack', cid: 'cid-1', seq: 1 });
    expect(h.sock.pendingCount).toBe(1);
    h.lastWs().drop();
    await h.runTimer();
    h.lastWs().open();
    expect(h.lastWs().sent).toEqual([g]); // chỉ tin chưa ack
  });

  it('gửi khi đang offline: giữ trong hàng đợi và gửi khi mở lại', async () => {
    const h = harness();
    h.sock.start(); await h.tick();
    expect(h.sock.sendMessage({ t: 'send', conv: 'C', cid: 'x', body: 'offline' })).toBe(false);
    h.lastWs().open();
    expect(h.lastWs().sent).toEqual([{ t: 'send', conv: 'C', cid: 'x', body: 'offline' }]);
  });

  it('lỗi vĩnh viễn cho một tin (vd. bị chặn) thì bỏ khỏi hàng đợi; lỗi rate_limited thì giữ để gửi lại', async () => {
    const h = harness();
    h.sock.start(); await h.tick(); h.lastWs().open();
    h.sock.sendMessage({ t: 'send', conv: 'C', cid: 'a', body: '1' });
    h.sock.sendMessage({ t: 'send', conv: 'C', cid: 'b', body: '2' });
    h.lastWs().recv({ t: 'error', code: 'blocked', cid: 'a' });
    h.lastWs().recv({ t: 'error', code: 'rate_limited', cid: 'b' });
    expect(h.sock.pendingCount).toBe(1);
  });

  it('chuyển tiếp mọi khung tới onFrame; bỏ qua khung không phải JSON', async () => {
    const h = harness();
    const got: any[] = [];
    h.sock.onFrame = (f) => got.push(f);
    h.sock.start(); await h.tick(); h.lastWs().open();
    h.lastWs().onmessage({ data: 'rac' });
    h.lastWs().recv({ t: 'msg', seq: 1 });
    expect(got).toEqual([{ t: 'msg', seq: 1 }]);
  });

  it('onOpen được gọi ở mỗi lần mở (để bù tin bằng sync)', async () => {
    const h = harness();
    const onOpen = vi.fn();
    h.sock.onOpen = onOpen;
    h.sock.start(); await h.tick(); h.lastWs().open();
    h.lastWs().drop(); await h.runTimer(); h.lastWs().open();
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('stop(): đóng kết nối, hủy hẹn giờ, không kết nối lại', async () => {
    const h = harness();
    h.sock.start(); await h.tick(); h.lastWs().open();
    h.lastWs().drop();
    h.sock.stop();
    expect(h.statuses.at(-1)).toBe('closed');
    await h.runTimer(); // hẹn giờ cũ nếu còn chạy cũng không được tạo kết nối mới
    expect(FakeWs.all).toHaveLength(1);
  });
});
