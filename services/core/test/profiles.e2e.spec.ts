import { INestApplication } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { createApp, Http, registerUser, uniq } from './helpers';

describe('Hồ sơ & trang shop (2.4)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  beforeAll(async () => ({ app, db, http } = await createApp()));
  afterAll(() => app.close());

  const user = async () => {
    const { body, username } = await registerUser(http);
    return { id: body.user.id as string, username, auth: `Bearer ${body.accessToken}` };
  };
  const patch = (u: { auth: string }, body: unknown) => http().patch('/profile/me').set('Authorization', u.auth).send(body as object);
  const slug = () => uniq('shop').replace(/_/g, '-');

  it('hồ sơ mới có giá trị mặc định', async () => {
    const u = await user();
    const res = await http().get('/profile/me').set('Authorization', u.auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ bio: '', shipOnly: false, carriers: [], locations: [], shop: { name: null, slug: null, description: '' } });
  });

  it('cập nhật đầy đủ: tên, giới thiệu, địa điểm, vận chuyển, shop', async () => {
    const u = await user();
    const s = slug();
    const res = await patch(u, {
      displayName: 'Shop Yugi Hà Nội',
      bio: 'Chuyên card Blue-Eyes\nGiao dịch uy tín',
      shipOnly: false,
      carriers: ['ghn', 'ghtk', 'self', 'ghn'],
      locations: [{ province: 'Hà Nội', district: 'Cầu Giấy' }, { province: 'TP. Hồ Chí Minh' }],
      shop: { name: 'Yugi Corner', slug: s.toUpperCase(), description: 'Mô tả shop' },
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      displayName: 'Shop Yugi Hà Nội',
      bio: 'Chuyên card Blue-Eyes\nGiao dịch uy tín',
      carriers: ['ghn', 'ghtk', 'self'], // khử trùng lặp
      locations: [{ province: 'Hà Nội', district: 'Cầu Giấy' }, { province: 'TP. Hồ Chí Minh', district: null }],
      shop: { name: 'Yugi Corner', slug: s, description: 'Mô tả shop' },
    });
    expect((await http().get('/auth/me').set('Authorization', u.auth)).body.displayName).toBe('Shop Yugi Hà Nội');
  });

  it('cập nhật một phần không xóa các trường khác; locations được thay trọn bộ', async () => {
    const u = await user();
    await patch(u, { bio: 'xin chào', carriers: ['ghn'], locations: [{ province: 'Đà Nẵng' }, { province: 'Huế' }] });
    const r = await patch(u, { shipOnly: true, locations: [{ province: 'Cần Thơ' }] });
    expect(r.body).toMatchObject({ bio: 'xin chào', carriers: ['ghn'], shipOnly: true, locations: [{ province: 'Cần Thơ', district: null }] });
    const cleared = await patch(u, { locations: [] });
    expect(cleared.body.locations).toEqual([]);
  });

  it.each([
    ['đơn vị vận chuyển lạ', { carriers: ['dhl'] }],
    ['quá 10 địa điểm', { locations: Array.from({ length: 11 }, () => ({ province: 'A' })) }],
    ['bio > 500 ký tự', { bio: 'x'.repeat(501) }],
    ['tên rỗng', { displayName: '   ' }],
    ['tên chứa xuống dòng', { displayName: 'a\nb' }],
    ['ký tự điều khiển trong bio', { bio: 'a\u0000b' }],
    ['slug có ký tự lạ', { shop: { name: 'x', slug: 'a b!' } }],
    ['slug quá ngắn', { shop: { name: 'x', slug: 'ab' } }],
    ['slug bắt đầu bằng gạch ngang', { shop: { name: 'x', slug: '-abc' } }],
    ['slug dành riêng', { shop: { name: 'x', slug: 'admin' } }],
    ['trường lạ trong shop', { shop: { name: 'x', slug: 'abc-def', owner: 'hack' } }],
  ])('422 khi %s', async (_n, body) => {
    const u = await user();
    const res = await patch(u, body);
    expect([_n, res.status]).toEqual([_n, 422]);
  });

  it('chống mass-assignment: không thể tự đổi role/status/id qua PATCH', async () => {
    const u = await user();
    for (const extra of [{ role: 'admin' }, { status: 'active' }, { userId: u.id }, { avatarMediaId: '00000000-0000-0000-0000-000000000000' }]) {
      expect([JSON.stringify(extra), (await patch(u, extra)).status]).toEqual([JSON.stringify(extra), 422]);
    }
    expect((await http().get('/auth/me').set('Authorization', u.auth)).body.role).toBe('user');
  });

  it('slug shop duy nhất (không phân biệt hoa thường); đổi slug thì giải phóng slug cũ', async () => {
    const a = await user();
    const b = await user();
    const s = slug();
    expect((await patch(a, { shop: { name: 'A', slug: s } })).status).toBe(200);
    const dup = await patch(b, { shop: { name: 'B', slug: s.toUpperCase() } });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('shop_slug_taken');
    await patch(a, { shop: { name: 'A', slug: slug() } });
    expect((await patch(b, { shop: { name: 'B', slug: s } })).status).toBe(200);
  });

  it('hai người cùng giành một slug đồng thời: chỉ một thắng, giao dịch kia hoàn tác sạch', async () => {
    const us = await Promise.all(Array.from({ length: 5 }, user));
    const s = slug();
    const rs = await Promise.all(us.map((u, i) => patch(u, { displayName: `Tên ${i}`, shop: { name: 'S', slug: s } })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(4);
    // người thua không bị đổi tên (transaction hoàn tác)
    for (let i = 0; i < us.length; i++) {
      const name = (await http().get('/auth/me').set('Authorization', us[i].auth)).body.displayName;
      expect(name === `Tên ${i}`).toBe(rs[i].status === 200);
    }
  });

  it('có thể gỡ shop (đặt null)', async () => {
    const u = await user();
    await patch(u, { shop: { name: 'S', slug: slug() } });
    const r = await patch(u, { shop: { name: null, slug: null } });
    expect(r.body.shop).toMatchObject({ name: null, slug: null });
  });

  describe('trang công khai', () => {
    it('xem được không cần đăng nhập, kèm cấp tin cậy và nhãn "tự khai"', async () => {
      const u = await user();
      const fb = `https://www.facebook.com/${uniq('pub').replace(/_/g, '')}`;
      await http().put('/trust/facebook').set('Authorization', u.auth).send({ url: fb });
      await patch(u, { bio: 'hello', locations: [{ province: 'Hà Nội' }] });
      const res = await http().get(`/users/${u.username.toUpperCase()}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        username: u.username,
        bio: 'hello',
        locations: [{ province: 'Hà Nội', district: null }],
        trust: { level: 2, facebook: { url: fb, selfDeclared: true } },
      });
      expect(res.body.memberSince).toEqual(expect.any(String));
    });

    it('người chưa khai Facebook: L1, không có link', async () => {
      const u = await user();
      expect((await http().get(`/users/${u.username}`)).body.trust).toEqual({ level: 1, facebook: null, ownerVerified: false, legitLinks: [], strikeCount: 0 });
    });

    it('không lộ email, id, vai trò, trạng thái, token', async () => {
      const { body, username } = await registerUser(http, { email: `${uniq()}@example.com` });
      const res = await http().get(`/users/${username}`);
      const json = JSON.stringify(res.body);
      for (const secret of [body.user.id, '@example.com', 'password', 'hash', '"role"', '"status"', 'email', 'token']) {
        expect([secret, json.includes(secret)]).toEqual([secret, false]);
      }
    });

    it('tìm theo slug shop; slug không phân biệt hoa thường', async () => {
      const u = await user();
      const s = slug();
      await patch(u, { shop: { name: 'Shop Test', slug: s, description: 'abc' } });
      const res = await http().get(`/shops/${s.toUpperCase()}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ username: u.username, shop: { name: 'Shop Test', slug: s } });
    });

    it('404 khi không tồn tại; tham số sai định dạng bị từ chối, không chạm DB', async () => {
      expect((await http().get(`/users/${uniq('ghost')}`)).status).toBe(404);
      expect((await http().get(`/shops/${slug()}`)).status).toBe(404);
      expect((await http().get('/users/%25')).status).toBe(422);
      expect((await http().get("/users/a'%20OR%201=1")).status).toBe(422);
    });

    it('tài khoản bị khóa/ban thì ẩn khỏi trang công khai', async () => {
      for (const status of ['locked', 'banned'] as const) {
        const u = await user();
        const s = slug();
        await patch(u, { shop: { name: 'S', slug: s } });
        await db.updateTable('users').set({ status }).where('id', '=', u.id).execute();
        expect((await http().get(`/users/${u.username}`)).status).toBe(404);
        expect((await http().get(`/shops/${s}`)).status).toBe(404);
      }
    });

    it('nội dung người dùng được trả nguyên văn dưới dạng JSON (không sinh HTML)', async () => {
      const u = await user();
      await patch(u, { bio: '<img src=x onerror=alert(1)>' });
      const res = await http().get(`/users/${u.username}`);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.body.bio).toBe('<img src=x onerror=alert(1)>');
    });
  });

  it('/profile/me cần đăng nhập', async () => {
    expect((await http().get('/profile/me')).status).toBe(401);
    expect((await http().patch('/profile/me').send({ bio: 'x' })).status).toBe(401);
  });
});
