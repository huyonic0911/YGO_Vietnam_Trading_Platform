import type { Request } from 'express';

/**
 * IP client. Chỉ tin CF-Connecting-IP khi origin đã bị khóa sau Cloudflare Tunnel (TRUST_CF_HEADER=true);
 * nếu không, header này giả mạo được nên dùng IP của kết nối.
 */
export function clientIp(req: Request, trustCfHeader: boolean): string {
  if (trustCfHeader) {
    const h = req.headers['cf-connecting-ip'];
    if (typeof h === 'string' && h.length <= 45) return h;
  }
  return req.socket.remoteAddress ?? 'unknown';
}
