import { WebSocket } from 'ws';

/** Client WS cho test: gom mọi khung nhận được và cho phép chờ theo điều kiện. */
export class TestWs {
  frames: any[] = [];
  closed?: { code: number; reason: string };
  private waiters: { match: (f: any) => boolean; resolve: (f: any) => void }[] = [];
  constructor(public ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(d.toString());
      this.frames.push(f);
      this.waiters = this.waiters.filter((w) => !(w.match(f) && (w.resolve(f), true)));
    });
    ws.on('close', (code, reason) => { this.closed = { code, reason: reason.toString() }; });
  }
  send(f: object) { this.ws.send(JSON.stringify(f)); }
  waitFor(match: (f: any) => boolean, ms = 3000): Promise<any> {
    const hit = this.frames.find(match);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`hết giờ chờ khung; đã nhận: ${JSON.stringify(this.frames).slice(0, 400)}`)), ms);
      this.waiters.push({ match, resolve: (f) => { clearTimeout(t); resolve(f); } });
    });
  }
  waitClose(ms = 3000): Promise<{ code: number; reason: string }> {
    if (this.closed) return Promise.resolve(this.closed);
    return new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('không đóng kịp')), ms); this.ws.on('close', () => { clearTimeout(t); resolve(this.closed!); }); });
  }
  count(t: string) { return this.frames.filter((f) => f.t === t).length; }
}
