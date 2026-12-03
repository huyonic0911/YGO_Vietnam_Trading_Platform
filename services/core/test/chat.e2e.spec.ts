import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Kysely, sql } from 'kysely';
import { Database } from '../src/db/schema';
import { ChatService } from '../src/modules/chat/chat.service';
import { createApp, Http, makeUser, seedReadyMedia } from './helpers';

describe('chat: REST + dữ liệu (Bước 4)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let chat: ChatService;
  beforeAll(async () => { ({ app, db, http } = await createApp()); chat = app.get(ChatService); });
  afterAll(() => app.close());

  type U = { id: string; username: string; auth: string };
  const open = (u: U, other: string) => http().post('/chat/conversations').set('Authorization', u.auth).send({ username: other });
  const sendRest = (u: U, conv: string, body: object) => http().post(`/chat/conversations/${conv}/messages`).set('Authorization', u.auth).send({ clientMsgId: randomUUID(), ...body });
  const history = (u: U, conv: string, q: object = {}) => http().get(`/chat/conversations/${conv}/messages`).query(q).set('Authorization', u.auth);
  async function pair() {
    const [a, b] = await Promise.all([makeUser(http), makeUser(http)]);
    const conv = (await open(a, b.username)).body.id as string;
    return { a, b, conv };
  }
  const l2 = async (u: U) => http().put('/trust/facebook').set('Authorization', u.auth).send({ url: `https://www.facebook.com/${randomUUID().replace(/-/g, '')}` });

  describe('hội thoại', () => {
    it('mở hội thoại là idempotent và đối xứng; lưu theo thứ tự chuẩn user_a < user_b', async () => {
      const [a, b] = await Promise.all([makeUser(http), makeUser(http)]);
      const r1 = await open(a, b.username);
      const r2 = await open(b, a.username);
      const r3 = await open(a, b.username);
      expect(r1.body).toMatchObject({ created: true });
      expect([r2.body.id, r3.body.id]).toEqual([r1.body.id, r1.body.id]);
      expect([r2.body.created, r3.body.created]).toEqual([false, false]);
      const row = await db.selectFrom('conversations').selectAll().where('id', '=', r1.body.id).executeTakeFirstOrThrow();
      expect(row.user_a < row.user_b).toBe(true);
    });

    it('mở đồng thời từ hai phía: chỉ một hội thoại', async () => {
      const [a, b] = await Promise.all([makeUser(http), makeUser(http)]);
      const rs = await Promise.all([open(a, b.username), open(b, a.username), open(a, b.username), open(b, a.username)]);
      expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
    });

    it('từ chối: chính mình, không tồn tại, bị khóa, bị chặn (hai chiều)', async () => {
      const [a, b, c] = await Promise.all([makeUser(http), makeUser(http), makeUser(http)]);
      expect((await open(a, a.username)).body.error.code).toBe('cannot_chat_self');
      expect((await open(a, 'khong_ton_tai_xyz')).status).toBe(404);
      await db.updateTable('users').set({ status: 'banned' }).where('id', '=', c.id).execute();
      expect((await open(a, c.username)).status).toBe(404);
      await http().post('/chat/blocks').set('Authorization', b.auth).send({ username: a.username });
      for (const [from, to] of [[a, b], [b, a]] as const) expect([(await open(from, to.username)).status, (await open(from, to.username)).body.error.code]).toEqual([403, 'blocked']);
    });

    it('hạn mức hội thoại MỚI/24h: L1 tối đa 10, L2 cao hơn; hội thoại đã có không tính', async () => {
      const a = await makeUser(http);
      const others = await Promise.all(Array.from({ length: 11 }, () => makeUser(http)));
      for (let i = 0; i < 10; i++) expect((await open(a, others[i].username)).status).toBe(200);
      const blocked = await open(a, others[10].username);
      expect([blocked.status, blocked.body.error.code]).toEqual([429, 'new_conversation_limit']);
      expect((await open(a, others[0].username)).status).toBe(200); // đã có -> không tính
      expect((await l2(a)).status).toBe(200);
      expect((await open(a, others[10].username)).status).toBe(200); // L2 có hạn mức cao hơn
    });

    it('cần đăng nhập (L0 không dùng được chat)', async () => {
      for (const [m, p] of [['post', '/chat/conversations'], ['get', '/chat/conversations'], ['post', '/chat/ws-ticket'], ['get', '/chat/presence']] as const) {
        expect([p, (await (http() as any)[m](p)).status]).toEqual([p, 401]);
      }
    });
  });

  describe('gửi tin', () => {
    it('seq bắt đầu từ 1 và tăng dần; lịch sử theo thứ tự tăng; người nhận có tin chưa đọc, người gửi thì không', async () => {
      const { a, b, conv } = await pair();
      for (let i = 1; i <= 3; i++) expect((await sendRest(a, conv, { body: `tin ${i}` })).body).toMatchObject({ seq: i, duplicate: false });
      const h = await history(b, conv);
      expect(h.body.map((m: any) => [m.seq, m.body])).toEqual([[1, 'tin 1'], [2, 'tin 2'], [3, 'tin 3']]);
      expect((await http().get('/chat/conversations').set('Authorization', b.auth)).body[0]).toMatchObject({ unread: 3, lastSeq: 3, preview: 'tin 3', peer: { username: a.username } });
      expect((await http().get('/chat/conversations').set('Authorization', a.auth)).body[0].unread).toBe(0);
    });

    it('20 tin gửi đồng thời: seq đúng 1..20, không trùng, không hở', async () => {
      const { a, b, conv } = await pair();
      const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => sendRest(i % 2 ? a : b, conv, { body: `x${i}` })));
      expect(rs.every((r) => r.status === 201)).toBe(true);
      expect(rs.map((r) => r.body.seq).sort((x: number, y: number) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      expect(await history(a, conv, { limit: 100 }).then((r) => r.body.map((m: any) => m.seq))).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    });

    it('idempotent theo clientMsgId: gửi lại (kể cả đồng thời) chỉ tạo một tin và trả cùng id/seq', async () => {
      const { a, conv } = await pair();
      const cid = randomUUID();
      const rs = await Promise.all(Array.from({ length: 6 }, () => http().post(`/chat/conversations/${conv}/messages`).set('Authorization', a.auth).send({ clientMsgId: cid, body: 'một lần' })));
      expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
      expect(rs.filter((r) => r.body.duplicate === false)).toHaveLength(1);
      expect(rs.every((r) => r.body.seq === 1)).toBe(true);
      expect((await db.selectFrom('messages').select('id').where('conversation_id', '=', conv).execute())).toHaveLength(1);
      const next = await sendRest(a, conv, { body: 'tin kế' });
      expect(next.body.seq).toBe(2); // seq không bị tiêu hao bởi các lần gửi lặp
    });

    it('cùng clientMsgId nhưng người gửi khác thì là tin khác', async () => {
      const { a, b, conv } = await pair();
      const cid = randomUUID();
      const r1 = await http().post(`/chat/conversations/${conv}/messages`).set('Authorization', a.auth).send({ clientMsgId: cid, body: 'a' });
      const r2 = await http().post(`/chat/conversations/${conv}/messages`).set('Authorization', b.auth).send({ clientMsgId: cid, body: 'b' });
      expect([r1.body.seq, r2.body.seq]).toEqual([1, 2]);
    });

    it.each([
      ['rỗng', { body: '' }], ['chỉ khoảng trắng', { body: '   ' }], ['quá 2000 ký tự', { body: 'x'.repeat(2001) }],
      ['ký tự điều khiển', { body: 'a\u0000b' }], ['clientMsgId sai', { clientMsgId: 'abc', body: 'x' }], ['trường lạ', { body: 'x', senderId: 'y' }],
      ['quá 4 ảnh', { mediaIds: Array.from({ length: 5 }, () => randomUUID()) }],
    ])('422 khi tin %s', async (_n, over) => {
      const { a, conv } = await pair();
      const r = await http().post(`/chat/conversations/${conv}/messages`).set('Authorization', a.auth).send({ clientMsgId: randomUUID(), ...over });
      expect([_n, r.status]).toEqual([_n, 422]);
    });

    it('nội dung được lưu và trả nguyên văn dạng chữ (không sinh HTML)', async () => {
      const { a, b, conv } = await pair();
      const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
      await sendRest(a, conv, { body: evil });
      const h = await history(b, conv);
      expect(h.headers['content-type']).toMatch(/application\/json/);
      expect(h.body[0].body).toBe(evil);
    });

    it('đính kèm ảnh: phải của mình, đã ready, đúng loại chat', async () => {
      const { a, b, conv } = await pair();
      const mine = await seedReadyMedia(db, a.id, 'listing' as any); // sai loại
      expect((await sendRest(a, conv, { mediaIds: [mine] })).status).toBe(422);
      const chatMedia = randomUUID();
      await db.insertInto('media').values({ id: chatMedia, owner_id: a.id, purpose: 'chat', status: 'ready', declared_type: 'image/jpeg', declared_size: '1', quarantine_key: 'q', public_key: `chat/${chatMedia}.webp`, thumb_key: `chat/${chatMedia}_thumb.webp`, width: 1, height: 1, size: '1', expires_at: new Date(Date.now() + 1e6) }).execute();
      expect((await sendRest(b, conv, { mediaIds: [chatMedia] })).status).toBe(422); // ảnh của người khác
      const ok = await sendRest(a, conv, { mediaIds: [chatMedia] });
      expect(ok.status).toBe(201);
      expect((await history(b, conv)).body[0].media[0]).toMatchObject({ id: chatMedia, thumbUrl: expect.stringContaining('_thumb') });
    });

    it('IDOR: người ngoài không gửi/đọc/đánh dấu đọc/báo cáo được hội thoại của người khác (404)', async () => {
      const { a, conv } = await pair();
      const c = await makeUser(http);
      expect((await sendRest(c, conv, { body: 'chen ngang' })).status).toBe(404);
      expect((await history(c, conv)).status).toBe(404);
      expect((await http().post(`/chat/conversations/${conv}/read`).set('Authorization', c.auth).send({ seq: 1 })).status).toBe(404);
      expect((await http().post('/chat/reports').set('Authorization', c.auth).send({ conversationId: conv, reason: 'báo cáo giả mạo' })).status).toBe(404);
      expect((await db.selectFrom('messages').select('id').where('conversation_id', '=', conv).execute())).toHaveLength(0);
      expect((await history(a, conv)).status).toBe(200);
    });

    it('giới hạn tần suất gửi: tối đa 20 tin / 10 giây', async () => {
      const { a, conv } = await pair();
      const rs = await Promise.all(Array.from({ length: 24 }, () => sendRest(a, conv, { body: 'spam' })));
      expect(rs.filter((r) => r.status === 201)).toHaveLength(20);
      const limited = rs.filter((r) => r.status === 429);
      expect(limited.length).toBe(4);
      expect(Number(limited[0].headers['retry-after'])).toBeGreaterThan(0);
    });

    it('người nhận bị khóa thì không nhận được tin', async () => {
      const { a, b, conv } = await pair();
      await db.updateTable('users').set({ status: 'locked' }).where('id', '=', b.id).execute();
      expect((await sendRest(a, conv, { body: 'x' })).body.error.code).toBe('peer_unavailable');
    });
  });

  describe('lịch sử, đã đọc, chặn, báo cáo', () => {
    it('lịch sử phân trang theo seq (after / before / limit)', async () => {
      const { a, conv } = await pair();
      for (let i = 1; i <= 7; i++) await sendRest(a, conv, { body: `m${i}` });
      expect((await history(a, conv, { limit: 3 })).body.map((m: any) => m.seq)).toEqual([5, 6, 7]);       // mới nhất, tăng dần
      expect((await history(a, conv, { before: 5, limit: 3 })).body.map((m: any) => m.seq)).toEqual([2, 3, 4]);
      expect((await history(a, conv, { after: 5 })).body.map((m: any) => m.seq)).toEqual([6, 7]);          // bù tin
      expect((await history(a, conv, { after: 7 })).body).toEqual([]);
      expect((await history(a, conv, { limit: 101 })).status).toBe(422);
    });

    it('đánh dấu đã đọc: không vượt quá tin hiện có, không lùi lại', async () => {
      const { a, b, conv } = await pair();
      for (let i = 0; i < 4; i++) await sendRest(a, conv, { body: `m${i}` });
      const read = (seq: number) => http().post(`/chat/conversations/${conv}/read`).set('Authorization', b.auth).send({ seq });
      expect((await read(2)).body.seq).toBe(2);
      expect((await read(1)).body.seq).toBe(2);       // không lùi
      expect((await read(999)).body.seq).toBe(4);     // bị kẹp ở last_seq
      expect((await http().get('/chat/conversations').set('Authorization', b.auth)).body[0].unread).toBe(0);
    });

    it('danh sách hội thoại xếp theo tin mới nhất; hội thoại chưa có tin thì ẩn', async () => {
      const [a, b, c, d] = await Promise.all([makeUser(http), makeUser(http), makeUser(http), makeUser(http)]);
      const ab = (await open(a, b.username)).body.id;
      const ac = (await open(a, c.username)).body.id;
      await open(a, d.username); // chưa có tin
      await sendRest(a, ab, { body: 'cũ' });
      await new Promise((r) => setTimeout(r, 20));
      await sendRest(a, ac, { body: 'mới' });
      const l = (await http().get('/chat/conversations').set('Authorization', a.auth)).body;
      expect(l.map((x: any) => x.id)).toEqual([ac, ab]);
    });

    it('chặn: hai chiều đều không gửi được; bỏ chặn thì gửi lại được; danh sách chặn', async () => {
      const { a, b, conv } = await pair();
      expect((await http().post('/chat/blocks').set('Authorization', a.auth).send({ username: b.username })).status).toBe(204);
      expect((await http().get('/chat/blocks').set('Authorization', a.auth)).body).toEqual([b.username]);
      expect((await sendRest(b, conv, { body: 'x' })).body.error.code).toBe('blocked');
      expect((await sendRest(a, conv, { body: 'x' })).body.error.code).toBe('blocked');
      expect((await http().delete(`/chat/blocks/${b.username}`).set('Authorization', a.auth)).status).toBe(204);
      expect((await sendRest(b, conv, { body: 'x' })).status).toBe(201);
      expect((await http().post('/chat/blocks').set('Authorization', a.auth).send({ username: a.username })).status).toBe(422);
    });

    it('báo cáo: ghi nhận cho moderator; lý do quá ngắn bị từ chối', async () => {
      const { a, b, conv } = await pair();
      expect((await http().post('/chat/reports').set('Authorization', a.auth).send({ conversationId: conv, reason: 'ngắn' })).status).toBe(422);
      expect((await http().post('/chat/reports').set('Authorization', a.auth).send({ conversationId: conv, reason: 'Gửi link lừa đảo' })).status).toBe(204);
      const row = await db.selectFrom('chat_reports').selectAll().where('conversation_id', '=', conv).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ reporter_id: a.id, target_user_id: b.id, status: 'open' });
    });

    it('hiện diện (presence) theo Redis', async () => {
      const { a } = await pair();
      const ids = [a.id, randomUUID()];
      const r = await http().get('/chat/presence').query({ ids: ids.join(',') }).set('Authorization', a.auth);
      expect(r.body).toEqual({ [ids[0]]: false, [ids[1]]: false });
      expect((await http().get('/chat/presence').query({ ids: 'abc' }).set('Authorization', a.auth)).status).toBe(422);
    });
  });

  describe('partition theo tháng', () => {
    it('tin có thời điểm ngoài các partition đã tạo vẫn ghi được (vào partition mặc định), không lỗi', async () => {
      const { a, conv } = await pair();
      await db.insertInto('messages').values({ conversation_id: conv, seq: '1', sender_id: a.id, body: 'xa', created_at: new Date('2031-05-15T00:00:00Z') }).execute();
      const r = await sql<{ p: string }>`SELECT tableoid::regclass::text AS p FROM messages WHERE conversation_id = ${conv}::uuid`.execute(db);
      expect(r.rows[0].p).toBe('messages_default');
    });

    it('tin hiện tại nằm đúng partition của tháng; ensurePartitions idempotent', async () => {
      const { a, conv } = await pair();
      await sendRest(a, conv, { body: 'nay' });
      const month = new Date().toISOString().slice(0, 7).replace('-', '_');
      const r = await sql<{ p: string }>`SELECT tableoid::regclass::text AS p FROM messages WHERE conversation_id = ${conv}::uuid`.execute(db);
      expect(r.rows[0].p).toBe(`messages_${month}`);
      expect(await chat.ensurePartitions(3)).toBe(0);
      expect(await chat.ensurePartitions(12)).toBeGreaterThan(0); // tạo thêm các tháng xa hơn
      expect(await chat.ensurePartitions(12)).toBe(0);
    });
  });
});
