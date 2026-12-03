import { INestApplication } from '@nestjs/common';
import { createApp, Http, randomIp, registerUser, uniq } from './helpers';
import { LOGIN_POLICY } from '../src/modules/auth/login-throttle.service';

describe('rate limit & khóa tạm (2.3)', () => {
  let app: INestApplication;
  let http: Http;
  beforeAll(async () => ({ app, http } = await createApp()));
  afterAll(() => app.close());

  const badLogin = (username: string, ip: string) =>
    http(ip).post('/auth/login').send({ username, password: 'sai-mat-khau-xyz' });

  it('register giới hạn 10 lần/giờ theo IP, IP khác không bị ảnh hưởng', async () => {
    const ip = randomIp();
    for (let i = 0; i < 10; i++) expect((await registerUser(http, {}, ip)).res.status).toBe(201);
    const blocked = await registerUser(http, {}, ip);
    expect(blocked.res.status).toBe(429);
    expect(blocked.res.body.error.code).toBe('rate_limited');
    expect(Number(blocked.res.headers['retry-after'])).toBeGreaterThan(0);
    expect((await registerUser(http, {}, randomIp())).res.status).toBe(201);
  });

  it('khóa tạm (ip, username) sau 5 lần sai, kể cả khi lần sau nhập đúng mật khẩu', async () => {
    const { username, password } = await registerUser(http);
    const ip = randomIp();
    for (let i = 0; i < LOGIN_POLICY.lockIpUser; i++) expect((await badLogin(username, ip)).status).toBe(401);
    const locked = await http(ip).post('/auth/login').send({ username, password });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('login_locked');
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    // IP khác vẫn đăng nhập được (chủ tài khoản không bị kẻ tấn công ở IP khác khóa)
    expect((await http(randomIp()).post('/auth/login').send({ username, password })).status).toBe(200);
  });

  it('username không tồn tại bị khóa y hệt (không lộ tài khoản nào có thật)', async () => {
    const username = uniq('ghost');
    const ip = randomIp();
    for (let i = 0; i < LOGIN_POLICY.lockIpUser; i++) await badLogin(username, ip);
    const res = await badLogin(username, ip);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('login_locked');
  });

  it('đăng nhập thành công xóa bộ đếm sai của (ip, username)', async () => {
    const { username, password } = await registerUser(http);
    const ip = randomIp();
    for (let i = 0; i < LOGIN_POLICY.lockIpUser - 1; i++) await badLogin(username, ip);
    expect((await http(ip).post('/auth/login').send({ username, password })).status).toBe(200);
    for (let i = 0; i < LOGIN_POLICY.lockIpUser - 1; i++) expect((await badLogin(username, ip)).status).toBe(401);
  });

  it('brute-force phân tán nhiều IP vẫn bị khóa theo username', async () => {
    const { username, password } = await registerUser(http);
    for (let i = 0; i < LOGIN_POLICY.lockUser; i++) await badLogin(username, randomIp());
    const res = await http(randomIp()).post('/auth/login').send({ username, password });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('login_locked');
  });

  it('username so khớp không phân biệt hoa thường (không né khóa bằng đổi hoa/thường)', async () => {
    const { username } = await registerUser(http);
    const ip = randomIp();
    for (let i = 0; i < LOGIN_POLICY.lockIpUser; i++) await badLogin(i % 2 ? username.toUpperCase() : username, ip);
    expect((await badLogin(username, ip)).status).toBe(429);
  });
});
