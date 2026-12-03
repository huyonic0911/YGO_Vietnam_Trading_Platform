import type { Request } from 'express';
import { clientIp } from '../src/common/client-ip';

const req = (h: Record<string, string>, remote = '1.2.3.4') =>
  ({ headers: h, socket: { remoteAddress: remote } }) as unknown as Request;

describe('clientIp', () => {
  it('bỏ qua CF-Connecting-IP khi không tin (client tự giả mạo được)', () => {
    expect(clientIp(req({ 'cf-connecting-ip': '9.9.9.9' }), false)).toBe('1.2.3.4');
  });
  it('dùng CF-Connecting-IP khi origin đã khóa sau Cloudflare', () => {
    expect(clientIp(req({ 'cf-connecting-ip': '9.9.9.9' }), true)).toBe('9.9.9.9');
  });
  it('header quá dài hoặc thiếu thì quay về IP kết nối', () => {
    expect(clientIp(req({ 'cf-connecting-ip': 'x'.repeat(100) }), true)).toBe('1.2.3.4');
    expect(clientIp(req({}), true)).toBe('1.2.3.4');
  });
});
