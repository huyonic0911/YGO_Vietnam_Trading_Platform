import { INestApplication } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { createApp, Http, registerUser, uniq } from './helpers';

describe('auth (2.1)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;

  beforeAll(async () => ({ app, db, http } = await createApp()));
  afterAll(() => app.close());

  describe('register', () => {
    it('tạo tài khoản, trả token, lưu mật khẩu dạng argon2id', async () => {
      const { username, res } = await registerUser(http, { displayName: 'Người Dùng', email: `${uniq()}@Example.com` });
      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ username, displayName: 'Người Dùng', role: 'user' });
      const row = await db.selectFrom('users').selectAll().where('username', '=', username).executeTakeFirstOrThrow();
      expect(row.password_hash).toMatch(/^\$argon2id\$/);
      expect(row.email).toBe(row.email!.toLowerCase());
    });

    it('chuẩn hóa username về chữ thường và từ chối trùng (không phân biệt hoa thường)', async () => {
      const u = uniq();
      expect((await registerUser(http, { username: u.toUpperCase() })).res.status).toBe(201);
      const dup = await registerUser(http, { username: u });
      expect(dup.res.status).toBe(409);
      expect(dup.res.body.error.code).toBe('username_taken');
    });

    it('từ chối email trùng', async () => {
      const email = `${uniq()}@example.com`;
      await registerUser(http, { email });
      const dup = await registerUser(http, { email: email.toUpperCase() });
      expect(dup.res.status).toBe(409);
      expect(dup.res.body.error.code).toBe('email_taken');
    });

    it.each([
      ['username quá ngắn', { username: 'ab' }],
      ['username ký tự lạ', { username: 'a b!' }],
      ['mật khẩu < 8 ký tự', { password: 'short' }],
      ['mật khẩu quá dài', { password: 'x'.repeat(129) }],
      ['email sai định dạng', { email: 'khong-phai-email' }],
    ])('422 khi %s', async (_n, over) => {
      const { res } = await registerUser(http, over);
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('validation_failed');
    });

    it('không để lộ password_hash trong phản hồi', async () => {
      const { res } = await registerUser(http);
      expect(JSON.stringify(res.body)).not.toMatch(/argon2|password/i);
    });
  });

  describe('login', () => {
    it('đăng nhập đúng', async () => {
      const { username, password } = await registerUser(http);
      const res = await http().post('/auth/login').send({ username: username.toUpperCase(), password });
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toEqual(expect.any(String));
    });

    it('sai mật khẩu và user không tồn tại trả cùng một lỗi', async () => {
      const { username } = await registerUser(http);
      const a = await http().post('/auth/login').send({ username, password: 'sai-mat-khau-xyz' });
      const b = await http().post('/auth/login').send({ username: uniq('none'), password: 'sai-mat-khau-xyz' });
      expect(a.status).toBe(401);
      expect(b.status).toBe(401);
      expect(a.body).toEqual(b.body);
    });

    it.each(['locked', 'banned'] as const)('403 khi tài khoản %s', async (status) => {
      const { username, password } = await registerUser(http);
      await db.updateTable('users').set({ status }).where('username', '=', username).execute();
      const res = await http().post('/auth/login').send({ username, password });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe(`account_${status}`);
    });
  });

  describe('access token / me', () => {
    it('/auth/me cần token hợp lệ', async () => {
      const { body } = await registerUser(http);
      const ok = await http().get('/auth/me').set('Authorization', `Bearer ${body.accessToken}`);
      expect(ok.status).toBe(200);
      expect(ok.body.username).toBe(body.user.username);
      expect((await http().get('/auth/me')).status).toBe(401);
      expect((await http().get('/auth/me').set('Authorization', 'Bearer rac')).status).toBe(401);
    });

    it('từ chối token bị sửa chữ ký và token alg=none', async () => {
      const { body } = await registerUser(http);
      const [h, p, s] = body.accessToken.split('.');
      const tampered = `${h}.${p}.${s.slice(0, -2)}AA`;
      expect((await http().get('/auth/me').set('Authorization', `Bearer ${tampered}`)).status).toBe(401);
      const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const none = `${b64({ alg: 'none', typ: 'JWT' })}.${p}.`;
      expect((await http().get('/auth/me').set('Authorization', `Bearer ${none}`)).status).toBe(401);
    });

    it('khóa tài khoản có hiệu lực ngay với access token đang dùng', async () => {
      const { body } = await registerUser(http);
      await db.updateTable('users').set({ status: 'banned' }).where('id', '=', body.user.id).execute();
      expect((await http().get('/auth/me').set('Authorization', `Bearer ${body.accessToken}`)).status).toBe(401);
    });
  });

  describe('refresh token rotation', () => {
    it('đổi token: token mới dùng được, token cũ bị từ chối', async () => {
      const { body } = await registerUser(http);
      const r1 = await http().post('/auth/refresh').send({ refreshToken: body.refreshToken });
      expect(r1.status).toBe(200);
      expect(r1.body.refreshToken).not.toBe(body.refreshToken);
      const again = await http().post('/auth/refresh').send({ refreshToken: body.refreshToken });
      expect(again.status).toBe(401);
    });

    it('dùng lại token cũ thu hồi cả họ, kể cả token mới nhất', async () => {
      const { body } = await registerUser(http);
      const r1 = await http().post('/auth/refresh').send({ refreshToken: body.refreshToken });
      await http().post('/auth/refresh').send({ refreshToken: body.refreshToken }); // tái sử dụng => tấn công
      const newest = await http().post('/auth/refresh').send({ refreshToken: r1.body.refreshToken });
      expect(newest.status).toBe(401);
    });

    it('gửi đồng thời cùng một token: đúng một request thành công', async () => {
      const { body } = await registerUser(http);
      const rs = await Promise.all(
        Array.from({ length: 8 }, () => http().post('/auth/refresh').send({ refreshToken: body.refreshToken })),
      );
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    });

    it('token lạ hoặc hết hạn bị từ chối', async () => {
      expect((await http().post('/auth/refresh').send({ refreshToken: 'khong-ton-tai' })).status).toBe(401);
      const { body } = await registerUser(http);
      await db.updateTable('refresh_tokens').set({ expires_at: new Date(Date.now() - 1000) }).where('user_id', '=', body.user.id).execute();
      expect((await http().post('/auth/refresh').send({ refreshToken: body.refreshToken })).status).toBe(401);
    });

    it('không lưu refresh token thô trong DB', async () => {
      const { body } = await registerUser(http);
      const rows = await db.selectFrom('refresh_tokens').select('token_hash').where('user_id', '=', body.user.id).execute();
      expect(rows.map((r) => r.token_hash)).not.toContain(body.refreshToken);
    });

    it('user bị khóa không refresh được', async () => {
      const { body } = await registerUser(http);
      await db.updateTable('users').set({ status: 'locked' }).where('id', '=', body.user.id).execute();
      expect((await http().post('/auth/refresh').send({ refreshToken: body.refreshToken })).status).toBe(401);
    });
  });

  describe('revoke', () => {
    it('logout thu hồi phiên', async () => {
      const { body } = await registerUser(http);
      expect((await http().post('/auth/logout').send({ refreshToken: body.refreshToken })).status).toBe(204);
      expect((await http().post('/auth/refresh').send({ refreshToken: body.refreshToken })).status).toBe(401);
    });

    it('logout-all thu hồi mọi refresh token và vô hiệu access token', async () => {
      const { username, password, body } = await registerUser(http);
      const second = await http().post('/auth/login').send({ username, password });
      expect(
        (await http().post('/auth/logout-all').set('Authorization', `Bearer ${body.accessToken}`)).status,
      ).toBe(204);
      expect((await http().post('/auth/refresh').send({ refreshToken: body.refreshToken })).status).toBe(401);
      expect((await http().post('/auth/refresh').send({ refreshToken: second.body.refreshToken })).status).toBe(401);
      expect((await http().get('/auth/me').set('Authorization', `Bearer ${second.body.accessToken}`)).status).toBe(401);
    });

    it('logout-all cần đăng nhập', async () => {
      expect((await http().post('/auth/logout-all')).status).toBe(401);
    });
  });
});
