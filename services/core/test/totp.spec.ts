import { base32Decode, base32Encode, hotp, stepAt, verifyTotp } from '../src/modules/auth/totp';
import { SecretBox } from '../src/modules/auth/secret-box';
import { randomBytes } from 'crypto';

// Secret chuẩn của RFC 4226/6238: "12345678901234567890"
const SECRET = Buffer.from('12345678901234567890');

describe('TOTP (RFC)', () => {
  it('HOTP khớp vector RFC 4226', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((e, i) => expect(hotp(SECRET, i)).toBe(e));
  });

  it('TOTP khớp vector RFC 6238 (6 chữ số cuối của mã 8 chữ số)', () => {
    expect(hotp(SECRET, stepAt(59_000))).toBe('287082');
    expect(hotp(SECRET, stepAt(1_111_111_109_000))).toBe('081804');
    expect(hotp(SECRET, stepAt(1_234_567_890_000))).toBe('005924');
  });

  it('base32 round-trip', () => {
    for (let n = 1; n < 40; n++) {
      const b = randomBytes(n);
      expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    }
    expect(base32Encode(SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('chấp nhận lệch ±1 bước, từ chối xa hơn', () => {
    const now = 1_700_000_000_000;
    const code = (offsetSteps: number) => hotp(SECRET, stepAt(now) + offsetSteps);
    expect(verifyTotp(SECRET, code(0), now)).toBe(stepAt(now));
    expect(verifyTotp(SECRET, code(-1), now)).toBe(stepAt(now) - 1);
    expect(verifyTotp(SECRET, code(1), now)).toBe(stepAt(now) + 1);
    expect(verifyTotp(SECRET, code(-2), now)).toBeNull();
    expect(verifyTotp(SECRET, code(2), now)).toBeNull();
  });

  it('chống dùng lại mã (replay): bước <= lastStep bị từ chối', () => {
    const now = 1_700_000_000_000;
    const step = stepAt(now);
    expect(verifyTotp(SECRET, hotp(SECRET, step), now, step)).toBeNull();
    expect(verifyTotp(SECRET, hotp(SECRET, step - 1), now, step)).toBeNull();
    expect(verifyTotp(SECRET, hotp(SECRET, step + 1), now, step)).toBe(step + 1);
  });

  it.each(['', '12345', '1234567', 'abcdef', '12 456', '１２３４５６'])('từ chối mã sai định dạng %p', (c) => {
    expect(verifyTotp(SECRET, c, Date.now())).toBeNull();
  });
});

describe('SecretBox (AES-256-GCM)', () => {
  const box = new SecretBox(randomBytes(32));
  it('mã hóa rồi giải mã đúng, mỗi lần ra bản mã khác nhau, không chứa bản rõ', () => {
    const a = box.seal(SECRET);
    expect(box.open(a).equals(SECRET)).toBe(true);
    expect(box.seal(SECRET)).not.toBe(a);
    expect(Buffer.from(a, 'base64').includes(SECRET)).toBe(false);
  });
  it('phát hiện bản mã bị sửa và sai khóa', () => {
    const b = Buffer.from(box.seal(SECRET), 'base64');
    b[b.length - 1] ^= 1;
    expect(() => box.open(b.toString('base64'))).toThrow();
    expect(() => new SecretBox(randomBytes(32)).open(box.seal(SECRET))).toThrow();
  });
  it('từ chối khóa sai độ dài', () => {
    expect(() => new SecretBox(randomBytes(16))).toThrow();
  });
});
