import { FacebookUrlError, normalizeFacebookLink } from '../src/modules/trust/facebook-url';

const norm = (u: unknown) => normalizeFacebookLink(u);
const code = (u: unknown) => {
  try {
    norm(u);
  } catch (e) {
    return (e as FacebookUrlError).code;
  }
  return 'OK';
};

describe('normalizeFacebookLink (legit link / bằng chứng)', () => {
  it('bỏ tham số theo dõi, fragment; chuẩn hóa host', () => {
    const a = norm('https://m.facebook.com/groups/muabanygo/posts/12345/?fbclid=abc&utm_source=x&__tn__=R#frag');
    expect(a.url).toBe('https://www.facebook.com/groups/muabanygo/posts/12345');
    expect(norm('http://facebook.com/groups/muabanygo/posts/12345').key).toBe(a.key);
    expect(norm('facebook.com/groups/MuaBanYGO/posts/12345/').key).toBe(a.key);
  });

  it('giữ tham số định danh của permalink', () => {
    const r = norm('https://www.facebook.com/permalink.php?story_fbid=111&id=222&fbclid=zzz&ref=x');
    expect(r.url).toBe('https://www.facebook.com/permalink.php?story_fbid=111&id=222');
    expect(norm('https://m.facebook.com/permalink.php?id=222&story_fbid=111').key).toBe(r.key); // thứ tự tham số không ảnh hưởng
  });

  it('chấp nhận bài, ảnh, share link, nhóm có đường dẫn con', () => {
    for (const u of [
      'https://www.facebook.com/john.doe/posts/12345',
      'https://www.facebook.com/share/p/AbCdEf123/',
      'https://www.facebook.com/photo.php?fbid=123&set=a.456',
      'https://www.facebook.com/groups/12345/permalink/678/',
    ]) expect(code(u)).toBe('OK');
  });

  it.each([
    ['https://www.facebook.com/', 'not_profile'],
    ['https://www.facebook.com/john.doe', 'not_profile'],            // trang gốc, không phải nội dung cụ thể
    ['https://www.facebook.com/photo.php', 'not_profile'],            // .php không có tham số
    ['https://www.facebook.com/l.php?u=https%3A%2F%2Fevil.com', 'not_profile'], // link chuyển hướng
    ['https://www.facebook.com/login/x', 'not_profile'],
    ['https://www.facebook.com/dialog/share', 'not_profile'],
    ['https://evil.com/groups/1/posts/2', 'unsupported_host'],
    ['https://facebook.com.evil.com/a/b', 'unsupported_host'],
    ['https://www.facebook.com/a/b%2Fc', 'invalid_url'],
    ['javascript:alert(1)', 'invalid_url'],
    [`https://www.facebook.com/${'a/'.repeat(120)}`, 'invalid_url'],
  ])('từ chối %s', (u, c) => expect(code(u)).toBe(c));

  it('tham số định danh có giá trị lạ bị loại bỏ (không chèn được nội dung)', () => {
    const r = norm('https://www.facebook.com/permalink.php?story_fbid=1&id=<script>');
    expect(r.url).toBe('https://www.facebook.com/permalink.php?story_fbid=1');
  });
});
