import { createHmac, timingSafeEqual } from 'crypto';

/** TOTP theo RFC 6238 (HMAC-SHA1, 6 chữ số, bước 30s) – tương thích Google Authenticator, Authy, 1Password. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SEC = 30;

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of s.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('base32 không hợp lệ');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const off = h[h.length - 1] & 0xf;
  const code = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (nowMs: number) => Math.floor(nowMs / 1000 / STEP_SEC);

/**
 * Trả về bước khớp, hoặc null. Chấp nhận lệch ±1 bước (đồng hồ lệch) và từ chối bước <= lastStep (chống dùng lại mã).
 */
export function verifyTotp(secret: Buffer, code: string, nowMs: number, lastStep = 0, window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const cur = stepAt(nowMs);
  let found: number | null = null;
  for (let s = cur - window; s <= cur + window; s++) {
    const expected = Buffer.from(hotp(secret, s));
    // so sánh hết mọi bước, thời gian không phụ thuộc vị trí khớp
    if (timingSafeEqual(expected, Buffer.from(code)) && s > lastStep && found === null) found = s;
  }
  return found;
}

export const otpauthUri = (secretB32: string, account: string, issuer = 'YGO Vietnam') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
