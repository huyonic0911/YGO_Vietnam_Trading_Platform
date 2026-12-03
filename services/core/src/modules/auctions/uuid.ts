import { createHash } from 'crypto';

/** UUID v5 (RFC 4122, SHA-1): xác định, không đoán được chéo người dùng nếu không biết cả hai thành phần. */
export function uuidv5(name: string, namespace: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(ns).update(name).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** Namespace cố định cho bid_id (do dự án sinh ngẫu nhiên một lần). */
export const BID_NAMESPACE = '3f9c1c52-6d2b-4a53-9a4e-0b8f1d5e7a21';
