import { INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { randomUUID } from 'crypto';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { AdminController } from '../src/modules/admin/admin.controller';
import { TrustService } from '../src/modules/trust/trust.service';
import { base32Decode, hotp, stepAt } from '../src/modules/auth/totp';
import { createApp, Http, registerUser, uniq } from './helpers';

describe('RBAC, 2FA, audit (2.7)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  beforeAll(async () => ({ app, db, http } = await createApp()));
  afterAll(() => app.close());

  const bearer = (t: string) => `Bearer ${t}`;
  const code = (secretB32: string, stepOffset = 0) => hotp(base32Decode(secretB32), stepAt(Date.now()) + stepOffset);
  const resetStep = (id: string) => db.updateTable('user_totp').set({ last_step: '0' }).where('user_id', '=', id).execute();

  async function plainUser() {
    const { body, username, password } = await registerUser(http);
    return { id: body.user.id as string, username, password, token: bearer(body.accessToken) };
  }

  /** Tạo moderator/admin đã bật 2FA, trả về phiên có cờ mfa. */
  async function staff(role: 'moderator' | 'admin') {
    const u = await plainUser();
    await db.updateTable('users').set({ role }).where('id', '=', u.id).execute();
    const setup = await http().post('/auth/mfa/setup').set('Authorization', u.token);
    const enable = await http().post('/auth/mfa/enable').set('Authorization', u.token).send({ code: code(setup.body.secret) });
    expect(enable.status).toBe(200);
    return { ...u, secret: setup.body.secret as string, token: bearer(enable.body.accessToken) as string };
  }

  describe('phân quyền /admin (tự động trên mọi route)', () => {
    // Quét metadata của controller: route nào thêm sau này mà thiếu @Roles sẽ làm test này fail.
    const routes = () => {
      const out: { method: string; path: string; roles: string[] | undefined }[] = [];
      const verbs = ['get', 'post', 'put', 'delete', 'patch'];
      for (const mod of app.get(ModulesContainer).values()) {
        for (const w of mod.controllers.values()) {
          if (w.metatype !== AdminController) continue;
          const base = Reflect.getMetadata(PATH_METADATA, w.metatype);
          for (const name of Object.getOwnPropertyNames(w.metatype.prototype)) {
            const h = w.metatype.prototype[name];
            const m = Reflect.getMetadata(METHOD_METADATA, h);
            if (m === undefined) continue;
            const sub = Reflect.getMetadata(PATH_METADATA, h);
            out.push({
              method: verbs[m],
              path: `/${base}/${sub}`.replace(/\/+/g, '/').replace(/:\w+/g, () => randomUUID()),
              roles: Reflect.getMetadata('allowed_roles', h),
            });
          }
        }
      }
      return out;
    };
    const call = (r: { method: string; path: string }, token?: string) => {
      const req = (http() as any)[r.method === 'patch' ? 'put' : r.method](r.path);
      return (token ? req.set('Authorization', token) : req).send({});
    };

    it('mọi route /admin đều khai báo vai trò', () => {
      const rs = routes();
      expect(rs.length).toBeGreaterThanOrEqual(7);
      for (const r of rs) expect([r.method, r.path, !!r.roles?.length]).toEqual([r.method, r.path, true]);
    });

    it('khách -> 401, người dùng thường -> 403, moderator chưa 2FA -> 403 mfa_required', async () => {
      const user = await plainUser();
      const modNoMfa = await plainUser();
      await db.updateTable('users').set({ role: 'moderator' }).where('id', '=', modNoMfa.id).execute();
      for (const r of routes()) {
        expect([r.path, (await call(r)).status]).toEqual([r.path, 401]);
        const asUser = await call(r, user.token);
        expect([r.path, asUser.status, asUser.body.error.code]).toEqual([r.path, 403, 'forbidden']);
        const noMfa = await call(r, modNoMfa.token);
        // Route admin-only: moderator bị chặn vì vai trò; route chung: bị chặn vì thiếu 2FA.
        const expected = r.roles!.includes('moderator') ? 'mfa_required' : 'forbidden';
        expect([r.path, noMfa.status, noMfa.body.error.code]).toEqual([r.path, 403, expected]);
      }
    });

    it('route chỉ dành admin thì moderator (có 2FA) vẫn bị 403', async () => {
      const mod = await staff('moderator');
      for (const r of routes().filter((x) => x.roles!.length === 1 && x.roles![0] === 'admin')) {
        const res = await call(r, mod.token);
        expect([r.path, res.status, res.body.error.code]).toEqual([r.path, 403, 'forbidden']);
      }
    });
  });

  describe('2FA TOTP', () => {
    it('setup trả secret + otpauth URI; secret lưu mã hóa, không lộ bản rõ', async () => {
      const u = await plainUser();
      const res = await http().post('/auth/mfa/setup').set('Authorization', u.token);
      expect(res.status).toBe(200);
      expect(res.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/.+secret=[A-Z2-7]+/);
      const row = await db.selectFrom('user_totp').selectAll().where('user_id', '=', u.id).executeTakeFirstOrThrow();
      expect(row.enabled_at).toBeNull();
      expect(row.secret_enc).not.toContain(res.body.secret);
      expect(Buffer.from(row.secret_enc, 'base64').includes(base32Decode(res.body.secret))).toBe(false);
    });

    it('mã sai không bật được 2FA; mã đúng thì bật và cấp phiên mfa, thu hồi phiên cũ', async () => {
      const u = await plainUser();
      const setup = await http().post('/auth/mfa/setup').set('Authorization', u.token);
      expect((await http().post('/auth/mfa/enable').set('Authorization', u.token).send({ code: '000000' })).status).toBe(401);
      const ok = await http().post('/auth/mfa/enable').set('Authorization', u.token).send({ code: code(setup.body.secret) });
      expect(ok.status).toBe(200);
      expect(ok.body.mfa).toBe(true);
      expect((await http().get('/auth/me').set('Authorization', u.token)).status).toBe(401); // phiên cũ bị thu hồi
      expect((await http().get('/auth/me').set('Authorization', bearer(ok.body.accessToken))).body.mfa).toBe(true);
      expect((await http().post('/auth/mfa/setup').set('Authorization', bearer(ok.body.accessToken))).status).toBe(409);
    });

    it('đăng nhập: có 2FA thì trả challenge (không có access token), verify đúng mới vào được', async () => {
      const s = await staff('moderator');
      await resetStep(s.id);
      const login = await http().post('/auth/login').send({ username: s.username, password: s.password });
      expect(login.status).toBe(200);
      expect(login.body).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });
      expect(login.body.accessToken).toBeUndefined();
      const v = await http().post('/auth/mfa/verify').send({ mfaToken: login.body.mfaToken, code: code(s.secret) });
      expect(v.status).toBe(200);
      expect(v.body.mfa).toBe(true);
      expect((await http().get('/admin/users').set('Authorization', bearer(v.body.accessToken))).status).toBe(200);
    });

    it('mfaToken không dùng làm access token, access token không dùng làm mfaToken', async () => {
      const s = await staff('moderator');
      await resetStep(s.id);
      const login = await http().post('/auth/login').send({ username: s.username, password: s.password });
      expect((await http().get('/admin/users').set('Authorization', bearer(login.body.mfaToken))).status).toBe(401);
      expect((await http().get('/auth/me').set('Authorization', bearer(login.body.mfaToken))).status).toBe(401);
      const access = s.token.replace('Bearer ', '');
      const bad = await http().post('/auth/mfa/verify').send({ mfaToken: access, code: code(s.secret, 1) });
      expect(bad.status).toBe(401);
      expect(bad.body.error.code).toBe('invalid_mfa_token');
    });

    it('mã đã dùng không dùng lại được (replay)', async () => {
      const s = await staff('moderator');
      await resetStep(s.id);
      const l1 = await http().post('/auth/login').send({ username: s.username, password: s.password });
      const c = code(s.secret);
      expect((await http().post('/auth/mfa/verify').send({ mfaToken: l1.body.mfaToken, code: c })).status).toBe(200);
      const l2 = await http().post('/auth/login').send({ username: s.username, password: s.password });
      const replay = await http().post('/auth/mfa/verify').send({ mfaToken: l2.body.mfaToken, code: c });
      expect(replay.status).toBe(401);
    });

    it('gửi đồng thời cùng một mã: chỉ một request thành công', async () => {
      const s = await staff('moderator');
      await resetStep(s.id);
      const logins = await Promise.all(Array.from({ length: 5 }, () => http().post('/auth/login').send({ username: s.username, password: s.password })));
      const c = code(s.secret);
      const rs = await Promise.all(logins.map((l) => http().post('/auth/mfa/verify').send({ mfaToken: l.body.mfaToken, code: c })));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    });

    it('brute-force mã 6 số bị khóa sau 5 lần sai, kể cả khi sau đó nhập đúng', async () => {
      const s = await staff('moderator');
      await resetStep(s.id);
      const login = await http().post('/auth/login').send({ username: s.username, password: s.password });
      for (let i = 0; i < 5; i++) {
        expect((await http().post('/auth/mfa/verify').send({ mfaToken: login.body.mfaToken, code: '000000' })).status).toBe(401);
      }
      const locked = await http().post('/auth/mfa/verify').send({ mfaToken: login.body.mfaToken, code: code(s.secret) });
      expect(locked.status).toBe(429);
      expect(locked.body.error.code).toBe('mfa_locked');
    });

    it('refresh giữ nguyên mức xác thực: phiên mfa vẫn mfa, phiên không mfa không tự nâng lên', async () => {
      const s = await staff('moderator');
      await resetStep(s.id);
      const login = await http().post('/auth/login').send({ username: s.username, password: s.password });
      const v = await http().post('/auth/mfa/verify').send({ mfaToken: login.body.mfaToken, code: code(s.secret) });
      const r = await http().post('/auth/refresh').send({ refreshToken: v.body.refreshToken });
      expect(r.body.mfa).toBe(true);
      const plain = await registerUser(http);
      const r2 = await http().post('/auth/refresh').send({ refreshToken: plain.body.refreshToken });
      expect(r2.body.mfa).toBe(false);
    });
  });

  describe('thao tác quản trị + audit log', () => {
    const lastAudit = (action: string, targetId: string) =>
      db.selectFrom('audit_logs').selectAll().where('action', '=', action).where('target_id', '=', targetId).orderBy('id', 'desc').executeTakeFirst();

    it('moderator khóa người dùng: có hiệu lực ngay, thu hồi phiên, ghi audit đủ thông tin', async () => {
      const mod = await staff('moderator');
      const victim = await plainUser();
      const res = await http().post(`/admin/users/${victim.id}/status`).set('Authorization', mod.token).send({ status: 'banned', reason: 'bom hàng nhiều lần' });
      expect(res.status).toBe(200);
      expect((await http().get('/auth/me').set('Authorization', victim.token)).status).toBe(401);
      expect((await http().post('/auth/login').send({ username: victim.username, password: victim.password })).status).toBe(403);
      const a = await lastAudit('user.status_changed', victim.id);
      expect(a).toMatchObject({ actor_id: mod.id, target_type: 'user' });
      expect(a!.metadata).toEqual({ from: 'active', to: 'banned', reason: 'bom hàng nhiều lần' });
    });

    it('bắt buộc nêu lý do; id không phải uuid -> 400; user không tồn tại -> 404', async () => {
      const mod = await staff('moderator');
      const v = await plainUser();
      expect((await http().post(`/admin/users/${v.id}/status`).set('Authorization', mod.token).send({ status: 'locked' })).status).toBe(422);
      expect((await http().post('/admin/users/khong-phai-uuid/status').set('Authorization', mod.token).send({ status: 'locked', reason: 'abc' })).status).toBe(400);
      expect((await http().post(`/admin/users/${randomUUID()}/status`).set('Authorization', mod.token).send({ status: 'locked', reason: 'abc' })).status).toBe(404);
    });

    it('moderator không thao tác được với moderator/admin khác và với chính mình', async () => {
      const mod = await staff('moderator');
      const other = await staff('moderator');
      const admin = await staff('admin');
      for (const t of [other, admin, mod]) {
        const res = await http().post(`/admin/users/${t.id}/status`).set('Authorization', mod.token).send({ status: 'banned', reason: 'thử quyền' });
        expect([t.id, res.status]).toEqual([t.id, 403]);
      }
    });

    it('chỉ admin đổi vai trò; phiên của người bị đổi vai trò bị thu hồi; không tự đổi mình', async () => {
      const admin = await staff('admin');
      const user = await plainUser();
      const res = await http().post(`/admin/users/${user.id}/role`).set('Authorization', admin.token).send({ role: 'moderator' });
      expect(res.status).toBe(200);
      expect((await http().get('/auth/me').set('Authorization', user.token)).status).toBe(401);
      expect((await lastAudit('user.role_changed', user.id))!.metadata).toEqual({ from: 'user', to: 'moderator' });
      const self = await http().post(`/admin/users/${admin.id}/role`).set('Authorization', admin.token).send({ role: 'user' });
      expect(self.status).toBe(403);
    });

    it('moderator lên quyền xong vẫn phải bật 2FA mới dùng được /admin', async () => {
      const admin = await staff('admin');
      const user = await plainUser();
      await http().post(`/admin/users/${user.id}/role`).set('Authorization', admin.token).send({ role: 'moderator' });
      const login = await http().post('/auth/login').send({ username: user.username, password: user.password });
      const res = await http().get('/admin/users').set('Authorization', bearer(login.body.accessToken));
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('mfa_required');
    });

    it('admin đặt lại 2FA: người dùng đăng nhập lại không còn bị hỏi mã', async () => {
      const admin = await staff('admin');
      const mod = await staff('moderator');
      expect((await http().post(`/admin/users/${mod.id}/mfa-reset`).set('Authorization', admin.token).send({ reason: 'mất điện thoại' })).status).toBe(200);
      const login = await http().post('/auth/login').send({ username: mod.username, password: mod.password });
      expect(login.body.accessToken).toEqual(expect.any(String));
      expect(login.body.mfa).toBe(false);
      expect(await lastAudit('user.mfa_reset', mod.id)).toBeTruthy();
    });

    it('blocklist Facebook qua admin: gỡ link người giữ, ghi audit kèm người bị gỡ', async () => {
      const mod = await staff('moderator');
      const holder = await plainUser();
      const url = `https://www.facebook.com/${uniq('blk').replace(/_/g, '')}`;
      await http().put('/trust/facebook').set('Authorization', holder.token).send({ url });
      const res = await http().post('/admin/facebook-blocklist').set('Authorization', mod.token).send({ url: url.replace('www.', 'm.'), reason: 'mạo danh' });
      expect(res.body.detachedUserId).toBe(holder.id);
      expect((await app.get(TrustService).getTrust(holder.id)).level).toBe(1);
      const a = await db.selectFrom('audit_logs').selectAll().where('action', '=', 'facebook.blocked').where('actor_id', '=', mod.id).orderBy('id', 'desc').executeTakeFirst();
      expect(a!.metadata).toMatchObject({ reason: 'mạo danh', detachedUserId: holder.id });
      expect((await http().post('/admin/facebook-blocklist/remove').set('Authorization', mod.token).send({ url })).status).toBe(204);
    });

    it('tìm người dùng: ký tự % và _ không bị coi là wildcard', async () => {
      const mod = await staff('moderator');
      const res = await http().get('/admin/users').query({ q: '%' }).set('Authorization', mod.token);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([]);
      const u = await plainUser();
      const found = await http().get('/admin/users').query({ q: u.username.toUpperCase() }).set('Authorization', mod.token);
      expect(found.body.map((x: any) => x.id)).toContain(u.id);
      expect(JSON.stringify(found.body)).not.toMatch(/password|hash/i);
    });

    it('admin xem audit có phân trang; moderator thì không', async () => {
      const admin = await staff('admin');
      const mod = await staff('moderator');
      const page1 = await http().get('/admin/audit').query({ limit: 2 }).set('Authorization', admin.token);
      expect(page1.status).toBe(200);
      expect(page1.body).toHaveLength(2);
      const page2 = await http().get('/admin/audit').query({ limit: 2, before: page1.body[1].id }).set('Authorization', admin.token);
      expect(Number(page2.body[0].id)).toBeLessThan(Number(page1.body[1].id));
      expect((await http().get('/admin/audit').set('Authorization', mod.token)).status).toBe(403);
    });
  });

  describe('audit_logs là append-only', () => {
    it('UPDATE, DELETE, TRUNCATE đều bị DB từ chối', async () => {
      const admin = await staff('admin');
      await db.insertInto('audit_logs').values({ actor_id: admin.id, action: 'test.row', metadata: '{}' }).execute();
      await expect(db.updateTable('audit_logs').set({ action: 'x' }).where('action', '=', 'test.row').execute()).rejects.toThrow(/append-only/);
      await expect(db.deleteFrom('audit_logs').where('action', '=', 'test.row').execute()).rejects.toThrow(/append-only/);
      await expect(db.executeQuery({ sql: 'TRUNCATE audit_logs', parameters: [], query: {} as any })).rejects.toThrow(/append-only/);
    });
  });
});
