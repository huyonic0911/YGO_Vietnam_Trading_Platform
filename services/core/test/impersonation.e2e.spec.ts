import { INestApplication } from '@nestjs/common';
import { Kysely } from 'kysely';
import { Database } from '../src/db/schema';
import { createApp, Http, makeStaff, makeUser, uniq } from './helpers';

const fbProfile = () => `https://www.facebook.com/${uniq('imp').replace(/_/g, '')}`;

describe('khiếu nại mạo danh (2.6)', () => {
  let app: INestApplication;
  let db: Kysely<Database>;
  let http: Http;
  beforeAll(async () => ({ app, db, http } = await createApp()));
  afterAll(() => app.close());

  const declare = (u: { auth: string }, url: string) => http().put('/trust/facebook').set('Authorization', u.auth).send({ url });
  const report = (u: { auth: string }, target: string, extra: object = {}) =>
    http().post('/trust/impersonation-reports').set('Authorization', u.auth).send({ targetUsername: target, description: 'Tài khoản này dùng link Facebook của tôi để lừa đảo', ...extra });
  const resolve = (mod: { auth: string }, id: string, body: object) =>
    http().post(`/admin/impersonation-reports/${id}/resolve`).set('Authorization', mod.auth).send({ note: 'đã xem xét bằng chứng', ...body });
  const trustOf = (u: { auth: string }) => http().get('/trust/me').set('Authorization', u.auth).then((r) => r.body);

  /** victim (chủ thật) báo cáo imposter đang giữ link Facebook của họ. */
  async function scenario() {
    const imposter = await makeUser(http);
    const victim = await makeUser(http);
    const url = fbProfile();
    expect((await declare(imposter, url)).status).toBe(200);
    expect((await declare(victim, url)).status).toBe(409); // chủ thật không khai được vì bị chiếm
    const rep = await report(victim, imposter.username);
    expect(rep.status).toBe(201);
    return { imposter, victim, url, reportId: rep.body.id as string };
  }

  it('báo cáo ghi nhận link mà tài khoản bị tố đang giữ; lưu bằng chứng đã chuẩn hóa', async () => {
    const imposter = await makeUser(http);
    const victim = await makeUser(http);
    await declare(imposter, fbProfile());
    const rep = await report(victim, imposter.username, { evidenceUrl: 'https://m.facebook.com/groups/ygo/posts/1?fbclid=x' });
    expect(rep.status).toBe(201);
    const row = await db.selectFrom('impersonation_reports').selectAll().where('id', '=', rep.body.id).executeTakeFirstOrThrow();
    expect(row.evidence_url).toBe('https://www.facebook.com/groups/ygo/posts/1');
    expect(row.target_facebook_key).toMatch(/^u:/);
  });

  it.each([
    ['user không tồn tại', () => uniq('ghost'), {}, 404],
    ['mô tả quá ngắn', null, { description: 'ngắn' }, 422],
    ['bằng chứng sai host', null, { evidenceUrl: 'https://evil.com/a/b' }, 422],
  ])('từ chối báo cáo: %s', async (_n, target, extra, status) => {
    const imposter = await makeUser(http);
    const victim = await makeUser(http);
    const r = await report(victim, typeof target === 'function' ? target() : imposter.username, extra);
    expect(r.status).toBe(status);
  });

  it('không tự báo cáo mình; không báo cáo trùng khi còn báo cáo mở', async () => {
    const a = await makeUser(http);
    const b = await makeUser(http);
    expect((await report(a, a.username)).status).toBe(422);
    expect((await report(a, b.username)).status).toBe(201);
    const dup = await report(a, b.username);
    expect([dup.status, dup.body.error.code]).toEqual([409, 'report_exists']);
  });

  it('báo cáo cần đăng nhập; người dùng thường không xem/xử lý được hàng đợi', async () => {
    const { victim, reportId } = await scenario();
    expect((await http().post('/trust/impersonation-reports').send({})).status).toBe(401);
    expect((await http().get('/admin/impersonation-reports').set('Authorization', victim.auth)).status).toBe(403);
    expect((await resolve(victim, reportId, { decision: 'uphold' })).status).toBe(403);
  });

  it('moderator xem hàng đợi (người báo, người bị tố, link đang giữ)', async () => {
    const { imposter, victim, url, reportId } = await scenario();
    const mod = await makeStaff(http, 'moderator', db);
    const q = await http().get('/admin/impersonation-reports').query({ username: imposter.username }).set('Authorization', mod.auth);
    expect(q.body).toHaveLength(1);
    expect(q.body.find((x: any) => x.id === reportId)).toMatchObject({ reporter: victim.username, target: imposter.username, target_facebook_url: url, status: 'open' });
  });

  it('chấp nhận: gỡ link kẻ mạo danh (về L1), thêm strike, chủ thật khai được link, có audit', async () => {
    const { imposter, victim, url, reportId } = await scenario();
    const mod = await makeStaff(http, 'moderator', db);
    const r = await resolve(mod, reportId, { decision: 'uphold' });
    expect(r.body).toEqual({ id: reportId, status: 'upheld', detached: true, blocked: false });
    expect((await trustOf(imposter)).level).toBe(1);
    expect((await http().get(`/users/${imposter.username}`)).body.trust.strikeCount).toBe(1);
    expect((await declare(victim, url)).status).toBe(200); // link được giải phóng cho chủ thật
    const audit = await db.selectFrom('audit_logs').selectAll().where('action', '=', 'impersonation.upheld').where('target_id', '=', imposter.id).executeTakeFirstOrThrow();
    expect(audit.actor_id).toBe(mod.id);
    expect(audit.metadata).toMatchObject({ reportId, detached: true, blocked: false });
    const strike = await db.selectFrom('user_strikes').selectAll().where('user_id', '=', imposter.id).executeTakeFirstOrThrow();
    expect(strike).toMatchObject({ source_type: 'impersonation_report', source_id: reportId, created_by: mod.id });
  });

  it('chấp nhận kèm blocklist: không ai khai lại được link đó', async () => {
    const { victim, url, reportId } = await scenario();
    const mod = await makeStaff(http, 'moderator', db);
    expect((await resolve(mod, reportId, { decision: 'uphold', blocklist: true })).body).toMatchObject({ detached: true, blocked: true });
    const r = await declare(victim, url);
    expect([r.status, r.body.error.code]).toEqual([403, 'facebook_blocked']);
  });

  it('gỡ cả huy hiệu xác minh của kẻ mạo danh', async () => {
    const { imposter, reportId } = await scenario();
    await db.updateTable('trust_profiles').set({ owner_verified_at: new Date(), owner_verified_key: (await db.selectFrom('trust_profiles').select('facebook_key').where('user_id', '=', imposter.id).executeTakeFirstOrThrow()).facebook_key }).where('user_id', '=', imposter.id).execute();
    expect((await trustOf(imposter)).ownerVerified).toBe(true);
    const mod = await makeStaff(http, 'moderator', db);
    await resolve(mod, reportId, { decision: 'uphold' });
    expect(await trustOf(imposter)).toMatchObject({ level: 1, ownerVerified: false });
  });

  it('từ chối báo cáo: không gỡ link, không strike', async () => {
    const { imposter, reportId } = await scenario();
    const mod = await makeStaff(http, 'moderator', db);
    expect((await resolve(mod, reportId, { decision: 'reject' })).body).toMatchObject({ status: 'rejected', detached: false });
    expect((await trustOf(imposter)).level).toBe(2);
    expect((await http().get(`/users/${imposter.username}`)).body.trust.strikeCount).toBe(0);
  });

  it('bị tố đã đổi link trước khi xử lý: không gỡ link mới, nhưng vẫn strike', async () => {
    const { imposter, reportId } = await scenario();
    await declare(imposter, fbProfile());
    const mod = await makeStaff(http, 'moderator', db);
    expect((await resolve(mod, reportId, { decision: 'uphold' })).body).toMatchObject({ status: 'upheld', detached: false });
    expect((await trustOf(imposter)).level).toBe(2);
    expect((await http().get(`/users/${imposter.username}`)).body.trust.strikeCount).toBe(1);
  });

  it('xử lý đồng thời hoặc xử lý lại: chỉ một lần có hiệu lực, strike không bị nhân đôi', async () => {
    const { imposter, reportId } = await scenario();
    const m1 = await makeStaff(http, 'moderator', db);
    const m2 = await makeStaff(http, 'moderator', db);
    const rs = await Promise.all([resolve(m1, reportId, { decision: 'uphold' }), resolve(m2, reportId, { decision: 'uphold' }), resolve(m1, reportId, { decision: 'reject' })]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
    // Người thắng không xác định trước: strike đúng bằng 1 nếu quyết định thắng là uphold, 0 nếu là reject — không bao giờ nhân đôi.
    const winner = rs.find((r) => r.status === 200)!.body.status;
    expect((await http().get(`/users/${imposter.username}`)).body.trust.strikeCount).toBe(winner === 'upheld' ? 1 : 0);
  });

  it('bắt buộc nêu lý do xử lý; id sai định dạng/không tồn tại', async () => {
    const mod = await makeStaff(http, 'moderator', db);
    const { reportId } = await scenario();
    const noNote = await http().post(`/admin/impersonation-reports/${reportId}/resolve`).set('Authorization', mod.auth).send({ decision: 'reject' });
    expect(noNote.status).toBe(422);
    expect((await resolve(mod, 'khong-phai-uuid', { decision: 'reject' })).status).toBe(400);
    expect((await resolve(mod, '00000000-0000-4000-8000-000000000000', { decision: 'reject' })).status).toBe(404);
  });
});
