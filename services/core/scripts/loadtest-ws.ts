/**
 * Test tải ws-gateway (tiêu chí nghiệm thu Bước 4): N kết nối, RATE tin/giây, đo độ trễ gửi -> nhận.
 *   LT_URL=ws://ws:3002/ws LT_USERS=2000 LT_RATE=50 LT_SECONDS=20 pnpm exec ts-node scripts/loadtest-ws.ts
 * Nạp dữ liệu và vé thẳng vào PG/Redis (bỏ qua API) vì đăng ký 2.000 tài khoản qua API bị rate limit và tốn CPU argon2.
 * Gateway cần: TRUST_CF_HEADER=true (để mỗi kết nối có IP riêng), WS_ALLOW_NO_ORIGIN=true, WS_MAX_SOCKETS_PER_IP / WS_UPGRADES_PER_MIN_PER_IP đủ lớn.
 */
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { Client } from 'pg';
import { WebSocket } from 'ws';

const N = Number(process.env.LT_USERS ?? 2000) & ~1; // số chẵn: ghép cặp
const RATE = Number(process.env.LT_RATE ?? 50);
const SECONDS = Number(process.env.LT_SECONDS ?? 20);
const URL_ = process.env.LT_URL ?? 'ws://ws:3002/ws';
const P95_LIMIT_MS = Number(process.env.LT_P95_MS ?? 1000);
const run = randomUUID().slice(0, 8);

const pct = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : NaN);
const ipFor = (i: number) => `10.${(i >> 8) & 255}.${i & 255}.1`;

async function main() {
  const pg = new Client({ connectionString: process.env.DATABASE_URL });
  const redis = new Redis(process.env.REDIS_B_URL!);
  await pg.connect();

  // --- nạp dữ liệu ---
  const ids = Array.from({ length: N }, () => randomUUID());
  await pg.query(
    `INSERT INTO users (id, username, display_name) SELECT u, 'lt_' || $2 || '_' || row_number() OVER (), 'Load ' || $2 FROM unnest($1::uuid[]) AS u`,
    [ids, run],
  );
  const pairs: { conv: string; a: string; b: string }[] = [];
  for (let i = 0; i < N; i += 2) {
    const [a, b] = ids[i] < ids[i + 1] ? [ids[i], ids[i + 1]] : [ids[i + 1], ids[i]];
    pairs.push({ conv: randomUUID(), a, b });
  }
  await pg.query(
    `INSERT INTO conversations (id, user_a, user_b, created_by) SELECT c, a, b, a FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS t(c, a, b)`,
    [pairs.map((p) => p.conv), pairs.map((p) => p.a), pairs.map((p) => p.b)],
  );
  const convOf = new Map<string, { conv: string; peer: string }>();
  for (const p of pairs) { convOf.set(p.a, { conv: p.conv, peer: p.b }); convOf.set(p.b, { conv: p.conv, peer: p.a }); }

  // --- kết nối ---
  const socks = new Map<string, WebSocket>();
  const sentAt = new Map<string, number>();
  const ackLat: number[] = [];
  const e2eLat: number[] = [];
  let errors = 0, sent = 0, delivered = 0, unexpectedClose = 0, connectFail = 0;

  const connectOne = (uid: string, i: number) => new Promise<void>(async (resolve) => {
    const t = Buffer.from(randomUUID() + randomUUID()).toString('base64url').slice(0, 43);
    await redis.set(`ws_ticket:${t}`, JSON.stringify({ userId: uid }), 'EX', 30);
    const ws = new WebSocket(`${URL_}?ticket=${t}`, { headers: { 'cf-connecting-ip': ipFor(i) } });
    const timer = setTimeout(() => { connectFail++; ws.terminate(); resolve(); }, 15_000);
    ws.on('message', (d) => {
      const f = JSON.parse(d.toString());
      const now = performance.now();
      if (f.t === 'hello') { clearTimeout(timer); socks.set(uid, ws); resolve(); }
      else if (f.t === 'ack') { const t0 = sentAt.get(f.cid); if (t0) ackLat.push(now - t0); }
      else if (f.t === 'msg' && f.from !== uid) { const t0 = sentAt.get(f.cid); if (t0) { e2eLat.push(now - t0); delivered++; } }
      else if (f.t === 'error') errors++;
    });
    ws.on('unexpected-response', () => { connectFail++; clearTimeout(timer); resolve(); });
    ws.on('error', () => undefined);
    ws.on('close', () => { if (running) unexpectedClose++; });
  });

  let running = true;
  const t0c = performance.now();
  const BATCH = 100;
  for (let i = 0; i < N; i += BATCH) await Promise.all(ids.slice(i, i + BATCH).map((u, k) => connectOne(u, i + k)));
  const connectMs = performance.now() - t0c;
  console.log(`đã kết nối ${socks.size}/${N} trong ${(connectMs / 1000).toFixed(1)}s (lỗi kết nối: ${connectFail})`);

  // --- phát tải ---
  const online = [...socks.keys()].filter((u) => socks.has(convOf.get(u)!.peer));
  const t0 = performance.now();
  const timer = setInterval(() => {
    const uid = online[Math.floor(Math.random() * online.length)];
    const { conv } = convOf.get(uid)!;
    const cid = randomUUID();
    sentAt.set(cid, performance.now());
    socks.get(uid)!.send(JSON.stringify({ t: 'send', conv, cid, body: `tải ${sent}` }));
    sent++;
  }, 1000 / RATE);
  await new Promise((r) => setTimeout(r, SECONDS * 1000));
  clearInterval(timer);
  await new Promise((r) => setTimeout(r, 3000)); // chờ tin còn trên đường
  running = false;

  const rss = process.memoryUsage().rss / 1024 / 1024;
  const result = {
    users: N, connected: socks.size, seconds: SECONDS, targetRate: RATE, sent,
    acked: ackLat.length, delivered, errors, unexpectedClose,
    ackMs: { p50: pct(ackLat, 50), p95: pct(ackLat, 95), p99: pct(ackLat, 99) },
    e2eMs: { p50: pct(e2eLat, 50), p95: pct(e2eLat, 95), p99: pct(e2eLat, 99), max: Math.max(...e2eLat) },
    loadgenRssMb: Math.round(rss),
  };
  console.log(JSON.stringify(result, null, 2));

  // --- dọn ---
  for (const ws of socks.values()) ws.close();
  await pg.query('DELETE FROM messages WHERE conversation_id = ANY($1::uuid[])', [pairs.map((p) => p.conv)]);
  await pg.query('DELETE FROM message_dedup WHERE conversation_id = ANY($1::uuid[])', [pairs.map((p) => p.conv)]);
  await pg.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids]); // cascade: conversations, reads
  await pg.end(); redis.disconnect();

  const ok = socks.size === N && ackLat.length === sent && delivered === sent && errors === 0 && unexpectedClose === 0 && result.e2eMs.p95 <= P95_LIMIT_MS;
  console.log(ok ? `ĐẠT: p95 ${result.e2eMs.p95.toFixed(0)}ms ≤ ${P95_LIMIT_MS}ms, ${delivered}/${sent} tin đến nơi` : 'KHÔNG ĐẠT');
  process.exit(ok ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
