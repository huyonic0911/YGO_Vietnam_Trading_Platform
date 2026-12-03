import { FacebookUrlError, normalizeFacebookUrl } from '../src/modules/trust/facebook-url';

const key = (u: string) => normalizeFacebookUrl(u).key;
const code = (u: unknown) => {
  try {
    normalizeFacebookUrl(u);
  } catch (e) {
    return (e as FacebookUrlError).code;
  }
  return 'OK';
};

describe('normalizeFacebookUrl', () => {
  it.each([
    'https://www.facebook.com/john.doe',
    'http://facebook.com/john.doe/',
    'https://m.facebook.com/john.doe',
    'https://mbasic.facebook.com/John.Doe?ref=bookmarks&fref=ts',
    'https://web.facebook.com/johndoe#about',
    'https://touch.facebook.com/johndoe?utm_source=x',
    'facebook.com/john.doe',
    'www.facebook.com/JOHN.DOE/',
    'https://fb.com/johndoe',
    '  https://www.facebook.com/johndoe  ',
    'https://WWW.FACEBOOK.COM:443/johndoe',
    'https://j.o.h.n.d.o.e.facebook.com'.replace('j.o.h.n.d.o.e.', 'www.') + '/j.o.h.n.d.o.e',
  ])('cùng một khóa u:johndoe cho %s', (u) => {
    expect(key(u)).toBe('u:johndoe');
  });

  it('dạng id số quy về cùng một khóa', () => {
    const k = 'id:100012345678901';
    expect(key('https://www.facebook.com/profile.php?id=100012345678901')).toBe(k);
    expect(key('https://m.facebook.com/profile.php?id=100012345678901&ref=x')).toBe(k);
    expect(key('https://facebook.com/100012345678901')).toBe(k);
    expect(key('https://www.facebook.com/people/Nguyen-Van-A/100012345678901/')).toBe(k);
  });

  it('URL hiển thị chuẩn hóa về https://www.facebook.com', () => {
    expect(normalizeFacebookUrl('http://m.facebook.com/John.Doe?x=1').canonicalUrl).toBe('https://www.facebook.com/john.doe');
    expect(normalizeFacebookUrl('m.facebook.com/profile.php?id=100012345678901&x=1').canonicalUrl).toBe(
      'https://www.facebook.com/profile.php?id=100012345678901',
    );
  });

  it('khác người thì khác khóa', () => {
    expect(key('facebook.com/john.doe1')).not.toBe(key('facebook.com/john.doe2'));
  });

  it.each([
    ['https://evil.com/johndoe', 'unsupported_host'],
    ['https://facebook.com.evil.com/johndoe', 'unsupported_host'],
    ['https://evilfacebook.com/johndoe', 'unsupported_host'],
    ['https://facebook.com@evil.com/johndoe', 'invalid_url'],
    ['https://user:pw@facebook.com/johndoe', 'invalid_url'],
    ['https://facebook.com:8443/johndoe', 'invalid_url'],
    ['https://l.facebook.com/l.php?u=https://evil.com', 'unsupported_host'],
    ['https://facebook.com./johndoe', 'unsupported_host'],
    ['ftp://facebook.com/johndoe', 'unsupported_host'],
    ['javascript:alert(1)', 'invalid_url'],
    ['https://fаcebook.com/johndoe', 'unsupported_host'], // chữ а Cyrillic
    ['https://127.0.0.1/johndoe', 'unsupported_host'],
  ])('từ chối host/định dạng nguy hiểm %s', (u, c) => expect(code(u)).toBe(c));

  it.each([
    'https://www.facebook.com/',
    'https://www.facebook.com/groups/12345',
    'https://www.facebook.com/groups/muabanygo/permalink/1',
    'https://www.facebook.com/marketplace/item/12345',
    'https://www.facebook.com/photo.php?fbid=12345',
    'https://www.facebook.com/permalink.php?story_fbid=1&id=2',
    'https://www.facebook.com/profile.php',
    'https://www.facebook.com/profile.php?id=abc',
    'https://www.facebook.com/profile.php?id=123',
    'https://www.facebook.com/john.doe/posts/12345',
    'https://www.facebook.com/abcd', // < 5 ký tự
    'https://www.facebook.com/....x',
    'https://www.facebook.com/home.php',
    'https://www.facebook.com/login',
    'https://www.facebook.com/people/ten/abc',
    'https://www.facebook.com/john%2Edoe',
    'https://www.facebook.com/jo hn',
  ])('không phải trang cá nhân: %s', (u) => expect(['not_profile', 'invalid_url']).toContain(code(u)));

  it.each([undefined, null, 42, {}, '', '   ', 'x'.repeat(301), 'facebook.com/john\u0000doe'])('đầu vào rác %p', (v) =>
    expect(code(v)).toBe('invalid_url'),
  );

  it('không gọi mạng (thuần túy)', () => {
    const f = jest.spyOn(globalThis, 'fetch');
    normalizeFacebookUrl('https://facebook.com/johndoe');
    expect(f).not.toHaveBeenCalled();
    f.mockRestore();
  });
});
