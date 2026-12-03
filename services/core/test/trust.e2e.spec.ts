// eslint-disable-next-line @typescript-eslint/no-require-imports
const http_ = require('http');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const https_ = require('https');
import { Controller, Get, INestApplication, Module } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { RequireTrust } from '../src/modules/trust/trust.guard';
import { TrustModule } from '../src/modules/trust/trust.module';
import { TrustService } from '../src/modules/trust/trust.service';
import { createApp, Http, registerUser, uniq } from './helpers';

// Endpoint giả lập các hàng rào của các bước sau: chat/bid (L1+), đăng bán (L2).
@Controller('_probe')
class ProbeController {
  @Get('open') open() { return { ok: true }; }
  @Get('chat') @RequireTrust(1) chat() { return { ok: true }; }
  @Get('sell') @RequireTrust(2) sell() { return { ok: true }; }
}
@Module({ imports: [TrustModule], controllers: [ProbeController] })
class ProbeModule {}

describe('Trust & Legit (2.5)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  let trust: TrustService;
  beforeAll(async () => {
    ({ app, db, http } = await createApp(undefined, [ProbeModule]));
    trust = app.get(TrustService);
  });
  afterAll(() => app.close());

  const fb = () => `https://www.facebook.com/${uniq('fb').replace(/_/g, '.')}`;
  const auth = async () => {
    const { body } = await registerUser(http);
    return { id: body.user.id as string, token: `Bearer ${body.accessToken}` };
  };
  const declare = (token: string, url: string) => http().put('/trust/facebook').set('Authorization', token).send({ url });

  it('người mới đăng ký ở L1 và chưa có link', async () => {
    const u = await auth();
    const res = await http().get('/trust/me').set('Authorization', u.token);
    expect(res.body).toEqual({ level: 1, facebook: null, ownerVerified: false });
  });

  it('khai Facebook hợp lệ thì lên L2 ngay, kèm nhãn "tự khai"', async () => {
    const u = await auth();
    const url = fb();
    const res = await declare(u.token, url);
    expect(res.status).toBe(200);
    expect(res.body.level).toBe(2);
    expect(res.body.facebook).toMatchObject({ url, selfDeclared: true });
    expect((await http().get('/trust/me').set('Authorization', u.token)).body.level).toBe(2);
  });

  it('hai tài khoản không dùng chung link, kể cả m.facebook.com hay có tham số', async () => {
    const a = await auth();
    const b = await auth();
    const handle = uniq('dup').replace(/_/g, '');
    expect((await declare(a.token, `https://www.facebook.com/${handle}`)).status).toBe(200);
    for (const variant of [
      `https://m.facebook.com/${handle}`,
      `http://facebook.com/${handle.toUpperCase()}/?ref=bookmarks&fref=ts`,
      `https://mbasic.facebook.com/${handle}#about`,
      `facebook.com/${handle}`,
      `https://web.facebook.com/${handle.slice(0, 4)}.${handle.slice(4)}`, // dấu chấm bị Facebook bỏ qua
    ]) {
      const res = await declare(b.token, variant);
      expect([variant, res.status, res.body.error?.code]).toEqual([variant, 409, 'facebook_taken']);
    }
    expect((await http().get('/trust/me').set('Authorization', b.token)).body.level).toBe(1);
  });

  it('trùng link dạng id số (profile.php?id=)', async () => {
    const a = await auth();
    const b = await auth();
    const id = String(Date.now()) + Math.floor(Math.random() * 1000);
    expect((await declare(a.token, `https://www.facebook.com/profile.php?id=${id}`)).status).toBe(200);
    expect((await declare(b.token, `https://m.facebook.com/profile.php?id=${id}&ref=x`)).status).toBe(409);
    expect((await declare(b.token, `https://facebook.com/${id}`)).status).toBe(409);
  });

  it('khai đồng thời cùng một link: chỉ một tài khoản thành công', async () => {
    const users = await Promise.all(Array.from({ length: 6 }, auth));
    const url = fb();
    const rs = await Promise.all(users.map((u) => declare(u.token, url)));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(5);
  });

  it('khai lại chính link của mình thì idempotent; đổi sang link khác thì giải phóng link cũ', async () => {
    const a = await auth();
    const b = await auth();
    const u1 = fb();
    await declare(a.token, u1);
    expect((await declare(a.token, u1)).status).toBe(200);
    await declare(a.token, fb());
    expect((await declare(b.token, u1)).status).toBe(200);
  });

  it('link trong blocklist bị từ chối, và chặn link sẽ gỡ nó khỏi người đang giữ', async () => {
    const a = await auth();
    const b = await auth();
    const url = fb();
    await declare(a.token, url);
    const r = await trust.blockFacebook(url.replace('www.', 'm.'), 'lừa đảo', null);
    expect(r.detachedUserId).toBe(a.id);
    expect((await http().get('/trust/me').set('Authorization', a.token)).body.level).toBe(1);
    const res = await declare(b.token, url);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('facebook_blocked');
    await trust.unblockFacebook(url);
    expect((await declare(b.token, url)).status).toBe(200);
  });

  it.each([
    ['https://evil.com/johndoe', 'invalid_facebook_url'],
    ['https://www.facebook.com/groups/12345', 'invalid_facebook_url'],
    ['javascript:alert(1)', 'invalid_facebook_url'],
  ])('từ chối link không hợp lệ %s', async (url, code) => {
    const u = await auth();
    const res = await declare(u.token, url);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe(code);
    expect((await http().get('/trust/me').set('Authorization', u.token)).body.level).toBe(1);
  });

  it('người dùng tự gỡ link thì về L1 và link được giải phóng', async () => {
    const a = await auth();
    const b = await auth();
    const url = fb();
    await declare(a.token, url);
    const res = await http().delete('/trust/facebook').set('Authorization', a.token);
    expect(res.body).toEqual({ level: 1, facebook: null, ownerVerified: false });
    expect((await declare(b.token, url)).status).toBe(200);
  });

  it('/trust/* cần đăng nhập', async () => {
    expect((await http().get('/trust/me')).status).toBe(401);
    expect((await http().put('/trust/facebook').send({ url: fb() })).status).toBe(401);
  });

  it('server KHÔNG gọi ra Facebook khi khai/xác nhận link', async () => {
    // supertest cũng dùng http.request để gọi server nên chỉ kiểm tra đích của lời gọi.
    const target = (a: any) => (typeof a === 'string' ? a : (a?.href ?? a?.hostname ?? a?.host ?? ''));
    const spies = [jest.spyOn(globalThis, 'fetch'), jest.spyOn(http_, 'request'), jest.spyOn(https_, 'request')];
    const u = await auth();
    spies.forEach((s) => s.mockClear());
    expect((await declare(u.token, fb())).status).toBe(200);
    expect((await declare(u.token, 'https://evil.com/x')).status).toBe(422);
    const dests = spies.flatMap((s) => s.mock.calls.map((c: any[]) => String(target(c[0]))));
    expect(dests.filter((d) => /facebook|fb\.com|evil\.com/i.test(d))).toEqual([]);
    spies.forEach((s) => s.mockRestore());
  });

  describe('hàng rào theo cấp (L0/L1/L2)', () => {
    it('L0 (khách) không vào được endpoint chat/bid, bị 401', async () => {
      expect((await http().get('/_probe/chat')).status).toBe(401);
      expect((await http().get('/_probe/sell')).status).toBe(401);
      expect((await http().get('/_probe/open')).status).toBe(200);
    });

    it('L1 chat được nhưng không đăng bán được (403)', async () => {
      const u = await auth();
      expect((await http().get('/_probe/chat').set('Authorization', u.token)).status).toBe(200);
      const sell = await http().get('/_probe/sell').set('Authorization', u.token);
      expect(sell.status).toBe(403);
      expect(sell.body.error.code).toBe('trust_level_required');
    });

    it('L2 đăng bán được; gỡ link thì mất quyền ngay', async () => {
      const u = await auth();
      await declare(u.token, fb());
      expect((await http().get('/_probe/sell').set('Authorization', u.token)).status).toBe(200);
      await http().delete('/trust/facebook').set('Authorization', u.token);
      expect((await http().get('/_probe/sell').set('Authorization', u.token)).status).toBe(403);
    });

    it('bị chặn link thì mất quyền đăng bán ngay cả khi access token còn hạn', async () => {
      const u = await auth();
      const url = fb();
      await declare(u.token, url);
      await trust.blockFacebook(url, 'vi phạm', null);
      expect((await http().get('/_probe/sell').set('Authorization', u.token)).status).toBe(403);
    });
  });

  it('DB đảm bảo unique ngay cả khi bỏ qua tầng ứng dụng', async () => {
    const a = await auth();
    const b = await auth();
    const key = `u:${uniq('raw').replace(/_/g, '')}`;
    await db.insertInto('trust_profiles').values({ user_id: a.id, facebook_key: key, facebook_url: 'x', facebook_declared_at: new Date() }).execute();
    await expect(
      db.insertInto('trust_profiles').values({ user_id: b.id, facebook_key: key, facebook_url: 'x', facebook_declared_at: new Date() }).execute(),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
