import { INestApplication } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { createApp, Http, makeStaff, makeUser, uniq } from './helpers';

const fbProfile = () => `https://www.facebook.com/${uniq('v').replace(/_/g, '')}`;
const post = (n = 1) => `https://www.facebook.com/groups/muabanygo/posts/${Date.now()}${n}`;

describe('legit links & xác minh chủ sở hữu (2.6)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  beforeAll(async () => ({ app, db, http } = await createApp()));
  afterAll(() => app.close());

  const withFb = async () => {
    const u = await makeUser(http);
    const url = fbProfile();
    await http().put('/trust/facebook').set('Authorization', u.auth).send({ url });
    return { ...u, url };
  };

  describe('legit links', () => {
    it('thêm/liệt kê/xóa; link được chuẩn hóa; hiển thị ở hồ sơ công khai', async () => {
      const u = await makeUser(http);
      const url = post();
      const add = await http().post('/trust/legit-links').set('Authorization', u.auth).send({ url: `${url}?fbclid=abc#x`.replace('www.', 'm.') });
      expect(add.status).toBe(201);
      expect(add.body.url).toBe(url);
      const list = await http().get('/trust/legit-links').set('Authorization', u.auth);
      expect(list.body.map((l: any) => l.url)).toEqual([url]);
      const pub = await http().get(`/users/${u.username}`);
      expect(pub.body.trust.legitLinks).toEqual([{ url, selfDeclared: true }]);
      expect((await http().delete(`/trust/legit-links/${add.body.id}`).set('Authorization', u.auth)).status).toBe(204);
      expect((await http().get('/trust/legit-links').set('Authorization', u.auth)).body).toEqual([]);
    });

    it('trùng link (khác tham số theo dõi) bị từ chối; hai người được dùng chung một link', async () => {
      const a = await makeUser(http);
      const b = await makeUser(http);
      const url = post();
      await http().post('/trust/legit-links').set('Authorization', a.auth).send({ url });
      const dup = await http().post('/trust/legit-links').set('Authorization', a.auth).send({ url: `${url}/?utm_source=z` });
      expect([dup.status, dup.body.error.code]).toEqual([409, 'legit_duplicate']);
      expect((await http().post('/trust/legit-links').set('Authorization', b.auth).send({ url })).status).toBe(201);
    });

    it('tối đa 5 link, kể cả khi gửi đồng thời', async () => {
      const u = await makeUser(http);
      const rs = await Promise.all(Array.from({ length: 9 }, (_, i) => http().post('/trust/legit-links').set('Authorization', u.auth).send({ url: post(i) })));
      expect(rs.filter((r) => r.status === 201)).toHaveLength(5);
      expect(rs.filter((r) => r.status === 409 && r.body.error.code === 'legit_limit_reached')).toHaveLength(4);
      expect((await http().get('/trust/legit-links').set('Authorization', u.auth)).body).toHaveLength(5);
    });

    it('không xóa được link của người khác; link không hợp lệ bị 422; cần đăng nhập', async () => {
      const a = await makeUser(http);
      const b = await makeUser(http);
      const add = await http().post('/trust/legit-links').set('Authorization', a.auth).send({ url: post() });
      expect((await http().delete(`/trust/legit-links/${add.body.id}`).set('Authorization', b.auth)).status).toBe(404);
      expect((await http().get('/trust/legit-links').set('Authorization', a.auth)).body).toHaveLength(1);
      for (const url of ['https://evil.com/a/b', 'https://www.facebook.com/john.doe', 'https://www.facebook.com/l.php?u=x']) {
        expect([url, (await http().post('/trust/legit-links').set('Authorization', a.auth).send({ url })).status]).toEqual([url, 422]);
      }
      expect((await http().get('/trust/legit-links')).status).toBe(401);
    });
  });

  describe('xác minh chủ sở hữu', () => {
    const state = (u: { auth: string }) => http().get('/trust/me').set('Authorization', u.auth).then((r) => r.body);
    const issue = (u: { auth: string }) => http().post('/trust/verification').set('Authorization', u.auth);
    const submit = (u: { auth: string }, proofUrl = post()) => http().post('/trust/verification/submit').set('Authorization', u.auth).send({ proofUrl });
    const decide = (mod: { auth: string }, id: string, decision: string, note = 'đã đối chiếu') =>
      http().post(`/admin/verifications/${id}/decide`).set('Authorization', mod.auth).send({ decision, note });
    const pendingId = async (u: { id: string }) =>
      (await db.selectFrom('verification_requests').select('id').where('user_id', '=', u.id).where('status', '=', 'pending').executeTakeFirstOrThrow()).id;

    it('cần khai Facebook trước (403)', async () => {
      const u = await makeUser(http);
      const r = await issue(u);
      expect([r.status, r.body.error.code]).toEqual([403, 'facebook_required']);
    });

    it('cấp mã YGO-XXXXXX hết hạn 48h, gọi lại trả cùng mã', async () => {
      const u = await withFb();
      const r1 = await issue(u);
      expect(r1.status).toBe(200);
      expect(r1.body.code).toMatch(/^YGO-[A-HJ-NP-Z2-9]{6}$/);
      const hours = (new Date(r1.body.expiresAt).getTime() - Date.now()) / 3600e3;
      expect(hours).toBeGreaterThan(47.9);
      expect(hours).toBeLessThanOrEqual(48);
      expect((await issue(u)).body.code).toBe(r1.body.code);
    });

    it('luồng đầy đủ: nộp bằng chứng → chờ duyệt → moderator duyệt → có huy hiệu (me + công khai) + audit', async () => {
      const u = await withFb();
      const mod = await makeStaff(http, 'moderator', db);
      await issue(u);
      const proof = post();
      expect((await submit(u, proof)).body).toEqual({ status: 'pending' });
      expect((await issue(u)).body.error.code).toBe('verification_pending');
      const q = await http().get('/admin/verifications').query({ username: u.username }).set('Authorization', mod.auth);
      const item = q.body.find((x: any) => x.username === u.username);
      expect(item).toMatchObject({ proof_url: proof, facebook_url: u.url, status: 'pending' });
      expect(item.code).toMatch(/^YGO-/);
      expect((await decide(mod, item.id, 'approve')).body).toEqual({ id: item.id, status: 'approved' });
      expect((await state(u)).ownerVerified).toBe(true);
      expect((await http().get(`/users/${u.username}`)).body.trust.ownerVerified).toBe(true);
      const a = await db.selectFrom('audit_logs').selectAll().where('action', '=', 'verification.approved').where('target_id', '=', u.id).executeTakeFirst();
      expect(a).toMatchObject({ actor_id: mod.id });
      expect((await issue(u)).body.error.code).toBe('already_verified');
    });

    it('từ chối thì không có huy hiệu và được xin mã mới', async () => {
      const u = await withFb();
      const mod = await makeStaff(http, 'moderator', db);
      const c1 = (await issue(u)).body.code;
      await submit(u);
      await decide(mod, await pendingId(u), 'reject', 'không thấy mã trong bài');
      expect((await state(u)).ownerVerified).toBe(false);
      const c2 = (await issue(u)).body.code;
      expect(c2).not.toBe(c1);
    });

    it('đổi link Facebook thì mất huy hiệu; khai lại đúng link cũ thì giữ', async () => {
      const u = await withFb();
      const mod = await makeStaff(http, 'moderator', db);
      await issue(u);
      await submit(u);
      await decide(mod, await pendingId(u), 'approve');
      await http().put('/trust/facebook').set('Authorization', u.auth).send({ url: u.url.replace('www.', 'm.') });
      expect((await state(u)).ownerVerified).toBe(true);
      await http().put('/trust/facebook').set('Authorization', u.auth).send({ url: fbProfile() });
      expect((await state(u)).ownerVerified).toBe(false);
    });

    it('đổi link sau khi nộp bằng chứng: duyệt bị từ chối (facebook_changed), không cấp huy hiệu', async () => {
      const u = await withFb();
      const mod = await makeStaff(http, 'moderator', db);
      await issue(u);
      await submit(u);
      const id = await pendingId(u);
      await http().put('/trust/facebook').set('Authorization', u.auth).send({ url: fbProfile() });
      const r = await decide(mod, id, 'approve');
      expect([r.status, r.body.error.code]).toEqual([409, 'facebook_changed']);
      expect((await state(u)).ownerVerified).toBe(false);
    });

    it('mã hết hạn: nộp bị 410, xin lại ra mã mới', async () => {
      const u = await withFb();
      const c1 = (await issue(u)).body.code;
      await db.updateTable('verification_requests').set({ code_expires_at: new Date(Date.now() - 1000) }).where('user_id', '=', u.id).execute();
      expect((await http().get('/trust/verification').set('Authorization', u.auth)).body.status).toBe('expired');
      const r = await submit(u);
      expect([r.status, r.body.error.code]).toEqual([410, 'code_expired']);
      const again = await issue(u);
      expect(again.body.code).not.toBe(c1);
    });

    it('nộp khi chưa có mã -> 404; bằng chứng sai định dạng -> 422', async () => {
      const u = await withFb();
      expect((await submit(u)).status).toBe(404);
      await issue(u);
      expect((await submit(u, 'https://evil.com/a/b')).status).toBe(422);
      expect((await submit(u, 'https://www.facebook.com/john.doe')).status).toBe(422);
    });

    it('duyệt đồng thời hoặc duyệt lại: chỉ một lần có hiệu lực', async () => {
      const u = await withFb();
      const mod = await makeStaff(http, 'moderator', db);
      const mod2 = await makeStaff(http, 'moderator', db);
      await issue(u);
      await submit(u);
      const id = await pendingId(u);
      const rs = await Promise.all([decide(mod, id, 'approve'), decide(mod2, id, 'approve'), decide(mod, id, 'reject')]);
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
    });

    it('người dùng thường không dùng được hàng đợi duyệt; không thể tự duyệt', async () => {
      const u = await withFb();
      await issue(u);
      await submit(u);
      const id = await pendingId(u);
      expect((await decide(u, id, 'approve')).status).toBe(403);
      expect((await state(u)).ownerVerified).toBe(false);
    });

    it('server KHÔNG gọi ra Facebook trong toàn bộ luồng xác minh', async () => {
      const http_ = require('http');
      const https_ = require('https');
      const dest = (a: any) => String(typeof a === 'string' ? a : (a?.href ?? a?.hostname ?? a?.host ?? ''));
      const u = await withFb();
      const mod = await makeStaff(http, 'moderator', db);
      const spies = [jest.spyOn(globalThis, 'fetch'), jest.spyOn(http_, 'request'), jest.spyOn(https_, 'request')];
      await issue(u);
      await submit(u);
      await decide(mod, await pendingId(u), 'approve');
      await http().post('/trust/legit-links').set('Authorization', u.auth).send({ url: post() });
      const hits = spies.flatMap((s) => s.mock.calls.map((c: any[]) => dest(c[0]))).filter((d) => /facebook|fb\.com/i.test(d));
      spies.forEach((s) => s.mockRestore());
      expect(hits).toEqual([]);
    });
  });
});
