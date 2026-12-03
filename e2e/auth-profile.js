const { chromium } = require('playwright');
const BASE = 'http://web:3001';
const u = 'e2e_' + Math.random().toString(36).slice(2, 8), pw = 'Matkhau-Manh-123';
const log = []; const ok = (n, c, d = '') => { log.push(`${c ? 'PASS' : 'FAIL'} ${n} ${d}`); };
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } }); const p = await ctx.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  const shot = (n) => p.screenshot({ path: `/work/shots/${n}.png`, fullPage: true });
  const step = async (n, f) => { try { await f(); } catch (e) { ok(n, false, e.message.split('\n')[0]); await shot('FAIL-' + n).catch(() => {}); } };

  await step('home', async () => { await p.goto(BASE); ok('home loads', (await p.title()).includes('YGO')); await shot('01-home'); });
  await step('register-invalid', async () => {
    await p.goto(BASE + '/register'); await p.getByLabel('Tên đăng nhập').fill('a'); await p.getByLabel('Mật khẩu').fill('123');
    await p.getByRole('button', { name: 'Đăng ký' }).click(); await p.waitForTimeout(800);
    ok('register rejects weak input', p.url().endsWith('/register') && (await p.getByRole('alert').count()) + (await p.locator('[aria-invalid="true"]').count()) > 0); await shot('02-register-invalid');
  });
  await step('register', async () => {
    await p.goto(BASE + '/register'); await p.getByLabel('Tên đăng nhập').fill(u); await p.getByLabel('Mật khẩu').fill(pw); await p.getByLabel(/Tên hiển thị/).fill('Người Test');
    await p.getByRole('button', { name: 'Đăng ký' }).click(); await p.waitForURL((x) => !x.pathname.startsWith('/register'), { timeout: 8000 });
    ok('register success + redirect', true, p.url()); await shot('03-after-register');
    ok('header shows logged-in nav', (await p.getByRole('link', { name: 'Người Test' }).or(p.getByRole('link', { name: 'Test Đổi Tên' })).count()) > 0);
  });
  await step('cookie', async () => {
    const c = (await ctx.cookies()).find((x) => /refresh/i.test(x.name)); ok('refresh cookie httpOnly+Strict', !!c && c.httpOnly && c.sameSite === 'Strict', JSON.stringify(c && { n: c.name, h: c.httpOnly, s: c.sameSite, path: c.path }));
    ok('no token in localStorage', (await p.evaluate(() => JSON.stringify(localStorage))).length < 5);
  });
  await step('reload-session', async () => { await p.reload(); await p.waitForTimeout(1200); ok('session survives reload', (await p.getByRole('link', { name: 'Người Test' }).or(p.getByRole('link', { name: 'Test Đổi Tên' })).count()) > 0); });
  await step('profile-edit', async () => {
    await p.goto(BASE + '/profile'); await p.getByLabel('Giới thiệu').waitFor({ timeout: 8000 });
    await p.getByLabel(/^Tên hiển thị/).fill('Test Đổi Tên'); await p.getByLabel('Giới thiệu').fill('Bio thử nghiệm <b>x</b>');
    await shot('04-profile-form'); await p.getByRole('button', { name: 'Lưu thay đổi' }).click(); await p.getByText('Đã lưu.').waitFor({ timeout: 6000 }); ok('profile saved', true);
  });
  await step('public-profile', async () => {
    await p.goto(BASE + '/u/' + u); await p.getByText('Test Đổi Tên').first().waitFor({ timeout: 8000 }); await shot('05-public-profile');
    ok('public profile shows name', true); ok('bio HTML escaped (no <b> element)', (await p.locator('main b').count()) === 0);
    ok('shows reputation block', (await p.getByText(/Chưa đủ dữ liệu|Thành công/).count()) > 0);
  });
  await step('trust', async () => { await p.goto(BASE + '/settings/trust'); await p.waitForTimeout(1500); await shot('06-trust'); ok('trust page renders', (await p.locator('h1').count()) > 0, await p.locator('h1').first().innerText()); });
  await step('security', async () => { await p.goto(BASE + '/settings/security'); await p.waitForTimeout(1500); await shot('07-security'); ok('security page renders', (await p.locator('h1').count()) > 0, await p.locator('h1').first().innerText()); });
  await step('logout', async () => { await p.getByRole('button', { name: 'Đăng xuất' }).click(); await p.waitForTimeout(1200); ok('logout hides user nav', (await p.getByRole('link', { name: 'Người Test' }).or(p.getByRole('link', { name: 'Test Đổi Tên' })).count()) === 0); await p.goto(BASE + '/profile'); await p.waitForTimeout(1500); await shot('08-profile-after-logout'); ok('/profile after logout does not show form', (await p.getByLabel('Giới thiệu').count()) === 0); });
  await step('login-wrong', async () => { await p.goto(BASE + '/login'); await p.getByLabel('Tên đăng nhập').fill(u); await p.getByLabel('Mật khẩu').fill('sai-mat-khau-1'); await p.getByRole('button', { name: 'Đăng nhập' }).first().click(); await p.getByRole('alert').waitFor({ timeout: 6000 }); ok('wrong password shows error', true, await p.getByRole('alert').innerText()); await shot('09-login-wrong'); });
  await step('login', async () => { await p.goto(BASE + '/login'); await p.getByLabel('Tên đăng nhập').fill(u); await p.getByLabel('Mật khẩu').fill(pw); await p.getByRole('button', { name: 'Đăng nhập' }).first().click(); await p.waitForURL((x) => !x.pathname.startsWith('/login'), { timeout: 8000 }); ok('login success', true, p.url()); await shot('10-after-login'); });
  await step('mobile', async () => { await p.setViewportSize({ width: 375, height: 800 }); await p.goto(BASE + '/profile'); await p.waitForTimeout(1500); const w = await p.evaluate(() => document.documentElement.scrollWidth); ok('no horizontal scroll at 375px', w <= 376, 'scrollWidth=' + w); await shot('11-mobile-profile'); });
  await step('404', async () => { const r = await p.goto(BASE + '/khong-ton-tai'); ok('404 status + page', r.status() === 404 && (await p.getByText('Không tìm thấy trang').count()) > 0); });
  ok('no JS/console errors', errs.length === 0, errs.slice(0, 5).join(' | '));
  console.log(log.join('\n')); await b.close();
})();
