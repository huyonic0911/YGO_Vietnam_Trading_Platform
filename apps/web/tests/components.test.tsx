import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, renderWithAuth, router, SESSION, setSearchParams } from './helpers';

vi.mock('next/navigation', async () => {
  const h = await import('./helpers');
  return { useRouter: () => h.router, useSearchParams: () => h.searchParams };
});

import { AuthProvider, useAuth } from '@/components/AuthProvider';
import { CallbackHandler } from '@/components/CallbackHandler';
import { LoginForm } from '@/components/LoginForm';
import { RegisterForm } from '@/components/RegisterForm';
import { SocialButtons } from '@/components/SocialButtons';

beforeEach(() => {
  router.push.mockClear();
  router.replace.mockClear();
  sessionStorage.clear();
  setSearchParams('');
  delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  vi.unstubAllGlobals();
});

const type = async (label: RegExp | string, text: string) => userEvent.type(screen.getByLabelText(label), text);

describe('LoginForm', () => {
  it('để trống thì báo lỗi tiếng Việt và không gọi API', async () => {
    const api = mockApi();
    renderWithAuth(<LoginForm />);
    await waitFor(() => expect(api.to('/api/auth/refresh')).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(await screen.findAllByText('Bắt buộc')).toHaveLength(2);
    expect(api.to('/api/auth/login')).toHaveLength(0);
  });

  it('đăng nhập đúng: gửi tên đã cắt khoảng trắng, chuyển về trang chủ', async () => {
    const api = mockApi({ '/api/auth/login': { body: SESSION } });
    renderWithAuth(<LoginForm />);
    await type('Tên đăng nhập', '  nguoi_a  ');
    await type('Mật khẩu', 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/'));
    expect(api.to('/api/auth/login')[0].body).toEqual({ username: 'nguoi_a', password: 'correct-horse' });
  });

  it.each([
    ['invalid_credentials', 401, 'Tên đăng nhập hoặc mật khẩu không đúng.'],
    ['login_locked', 429, 'Bạn đã nhập sai quá nhiều lần. Hãy thử lại sau.'],
    ['account_banned', 403, 'Tài khoản đã bị khóa.'],
    ['mã-lạ-chưa-biết', 500, 'Có lỗi xảy ra. Hãy thử lại sau.'],
  ])('lỗi %s hiển thị thông điệp tiếng Việt, không chuyển trang', async (code, status, text) => {
    mockApi({ '/api/auth/login': err(status, code) });
    renderWithAuth(<LoginForm />);
    await type('Tên đăng nhập', 'a');
    await type('Mật khẩu', 'b');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('mất kết nối: báo lỗi mạng', async () => {
    const api = mockApi();
    api.fn.mockImplementation(async (p: string) => { if (p === '/api/auth/login') throw new TypeError('fetch failed'); return new Response('{}', { status: 401 }); });
    renderWithAuth(<LoginForm />);
    await type('Tên đăng nhập', 'a');
    await type('Mật khẩu', 'b');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không kết nối được máy chủ');
  });

  it('captcha_required: hiện khung Turnstile khi có site key', async () => {
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = 'site-key';
    mockApi({ '/api/auth/login': err(401, 'captcha_required') });
    renderWithAuth(<LoginForm />);
    expect(screen.queryByTestId('turnstile')).not.toBeInTheDocument();
    await type('Tên đăng nhập', 'a');
    await type('Mật khẩu', 'b');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
    expect(await screen.findByTestId('turnstile')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('captcha');
  });

  describe('xác thực hai bước', () => {
    async function toMfaStep(verify: any) {
      const api = mockApi({ '/api/auth/login': { body: { mfaRequired: true, mfaToken: 'MT' } }, '/api/auth/mfa/verify': verify });
      renderWithAuth(<LoginForm />);
      await type('Tên đăng nhập', 'mod');
      await type('Mật khẩu', 'pw');
      await userEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }));
      await screen.findByText('Xác thực hai bước');
      return api;
    }

    it('chuyển sang nhập mã; mã sai định dạng không gọi API; mã đúng thì vào', async () => {
      const api = await toMfaStep({ body: { ...SESSION, mfa: true } });
      await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
      expect(await screen.findByText('Mã gồm đúng 6 chữ số')).toBeInTheDocument();
      expect(api.to('/api/auth/mfa/verify')).toHaveLength(0);
      await type(/Mã xác thực/, '123456');
      await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
      await waitFor(() => expect(router.push).toHaveBeenCalledWith('/'));
      expect(api.to('/api/auth/mfa/verify')[0].body).toEqual({ mfaToken: 'MT', code: '123456' });
    });

    it('mã sai: báo lỗi và ở lại bước nhập mã; token hết hạn: quay về đăng nhập', async () => {
      await toMfaStep(err(401, 'invalid_mfa_code'));
      await type(/Mã xác thực/, '000000');
      await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Mã xác thực không đúng.');
      expect(screen.getByText('Xác thực hai bước')).toBeInTheDocument();
    });

    it('invalid_mfa_token đưa người dùng về form đăng nhập', async () => {
      await toMfaStep(err(401, 'invalid_mfa_token'));
      await type(/Mã xác thực/, '000000');
      await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
      expect(await screen.findByLabelText('Tên đăng nhập')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('hết hạn');
    });

    it('quay lại từ OAuth của tài khoản có 2FA: tự vào bước nhập mã, token bị xóa khỏi sessionStorage', async () => {
      sessionStorage.setItem('ygo_pending_mfa', 'MT-OAUTH');
      mockApi();
      renderWithAuth(<LoginForm />);
      expect(await screen.findByText('Xác thực hai bước')).toBeInTheDocument();
      expect(sessionStorage.getItem('ygo_pending_mfa')).toBeNull();
    });
  });
});

describe('RegisterForm', () => {
  it('kiểm tra từng trường với thông điệp tiếng Việt', async () => {
    const api = mockApi();
    renderWithAuth(<RegisterForm />);
    await type('Tên đăng nhập', 'a b!');
    await type('Mật khẩu', 'ngan');
    await type(/Email/, 'khong-phai-email');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
    expect(await screen.findByText('Chỉ gồm a-z, 0-9 và dấu _ (3-30 ký tự)')).toBeInTheDocument();
    expect(screen.getByText('Mật khẩu tối thiểu 8 ký tự')).toBeInTheDocument();
    expect(screen.getByText('Email không hợp lệ')).toBeInTheDocument();
    expect(api.to('/api/auth/register')).toHaveLength(0);
  });

  it('gắn lỗi trùng tên đăng nhập vào đúng ô', async () => {
    mockApi({ '/api/auth/register': err(409, 'username_taken') });
    renderWithAuth(<RegisterForm />);
    await type('Tên đăng nhập', 'da_co');
    await type('Mật khẩu', 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
    const msg = await screen.findByText('Tên đăng nhập đã được dùng.');
    expect(screen.getByLabelText('Tên đăng nhập')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Tên đăng nhập')).toHaveAccessibleDescription(msg.textContent!);
  });

  it('thành công: bỏ qua các trường tùy chọn để trống, chuẩn hóa chữ thường, chuyển trang chủ', async () => {
    const api = mockApi({ '/api/auth/register': { status: 201, body: SESSION } });
    renderWithAuth(<RegisterForm />);
    await type('Tên đăng nhập', 'NguoiMoi');
    await type('Mật khẩu', 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/'));
    const body = api.to('/api/auth/register')[0].body;
    expect(body).toEqual({ username: 'nguoimoi', password: 'correct-horse' });
    expect('email' in body || 'displayName' in body).toBe(false);
  });

  it('mật khẩu không bị cắt khoảng trắng hay ghi vào thông báo lỗi', async () => {
    const api = mockApi({ '/api/auth/register': err(500, 'internal') });
    renderWithAuth(<RegisterForm />);
    await type('Tên đăng nhập', 'abc');
    await type('Mật khẩu', '  khoang trang  ');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
    await screen.findByRole('alert');
    expect(api.to('/api/auth/register')[0].body.password).toBe('  khoang trang  ');
    expect(document.body.textContent).not.toContain('khoang trang');
  });
});

describe('SocialButtons', () => {
  const assign = vi.fn();
  beforeEach(() => {
    assign.mockClear();
    Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true, configurable: true });
  });

  it('chuyển hướng tới URL https của nhà cung cấp', async () => {
    mockApi({ '/api/auth/oauth/google/start': { body: { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=s' } } });
    renderWithAuth(<SocialButtons />);
    await userEvent.click(screen.getByRole('button', { name: 'Tiếp tục với Google' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=s'));
  });

  it.each(['http://evil.example/x', 'javascript:alert(1)'])('từ chối URL không phải https: %s', async (url) => {
    mockApi({ '/api/auth/oauth/facebook/start': { body: { authorizeUrl: url } } });
    renderWithAuth(<SocialButtons />);
    await userEvent.click(screen.getByRole('button', { name: 'Tiếp tục với Facebook' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('nhà cung cấp chưa cấu hình: báo lỗi và mở lại nút', async () => {
    mockApi({ '/api/auth/oauth/google/start': err(404, 'provider_not_configured') });
    renderWithAuth(<SocialButtons />);
    await userEvent.click(screen.getByRole('button', { name: 'Tiếp tục với Google' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('chưa khả dụng');
    expect(screen.getByRole('button', { name: 'Tiếp tục với Google' })).toBeEnabled();
  });
});

describe('CallbackHandler (OAuth)', () => {
  it('đổi ticket đúng một lần (kể cả StrictMode), xóa ticket khỏi URL, về trang chủ', async () => {
    setSearchParams('ticket=TK');
    const replaceState = vi.spyOn(window.history, 'replaceState');
    const api = mockApi({ '/api/auth/oauth/exchange': { body: SESSION } });
    render(<StrictMode><AuthProvider><CallbackHandler /></AuthProvider></StrictMode>);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
    expect(api.to('/api/auth/oauth/exchange')).toHaveLength(1);
    expect(api.to('/api/auth/oauth/exchange')[0].body).toEqual({ ticket: 'TK' });
    expect(replaceState).toHaveBeenCalledWith(null, '', '/auth/callback');
  });

  it('tài khoản có 2FA: cất mfaToken vào sessionStorage (không để trên URL) rồi về trang đăng nhập', async () => {
    setSearchParams('ticket=TK');
    mockApi({ '/api/auth/oauth/exchange': { body: { mfaRequired: true, mfaToken: 'MT' } } });
    renderWithAuth(<CallbackHandler />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));
    expect(sessionStorage.getItem('ygo_pending_mfa')).toBe('MT');
  });

  it.each([['error=account_banned', 'Tài khoản đã bị khóa.'], ['error=invalid_state', 'Có lỗi xảy ra'], ['', 'Phiên đăng nhập không hợp lệ']])(
    'tham số "%s": hiện lỗi, không gọi API', async (q, text) => {
      setSearchParams(q);
      const api = mockApi();
      renderWithAuth(<CallbackHandler />);
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
      expect(api.to('/api/auth/oauth/exchange')).toHaveLength(0);
      expect(screen.getByRole('link', { name: 'Quay lại đăng nhập' })).toHaveAttribute('href', '/login');
    });

  it('ticket hết hạn: báo lỗi', async () => {
    setSearchParams('ticket=OLD');
    mockApi({ '/api/auth/oauth/exchange': err(401, 'invalid_ticket') });
    renderWithAuth(<CallbackHandler />);
    expect(await screen.findByRole('alert')).toHaveTextContent('không hợp lệ hoặc đã hết hạn');
  });
});

describe('AuthProvider', () => {
  const Probe = () => {
    const { user, loading, logout } = useAuth();
    return <div><span data-testid="s">{loading ? 'loading' : user ? user.username : 'anon'}</span><button onClick={() => logout()}>out</button></div>;
  };

  it('khôi phục phiên từ cookie đúng một lần dù StrictMode chạy effect hai lần', async () => {
    const api = mockApi({ '/api/auth/refresh': { body: SESSION } });
    render(<StrictMode><AuthProvider><Probe /></AuthProvider></StrictMode>);
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent('a'));
    expect(api.to('/api/auth/refresh')).toHaveLength(1); // refresh token chỉ dùng được một lần
  });

  it('không có phiên: khách; đăng xuất gọi API và xóa người dùng', async () => {
    mockApi();
    renderWithAuth(<Probe />);
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent('anon'));
    mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/auth/logout': { status: 204 } });
    const api = mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/auth/logout': { status: 204 } });
    renderWithAuth(<Probe />);
    await waitFor(() => expect(screen.getAllByTestId('s').at(-1)).toHaveTextContent('a'));
    await userEvent.click(screen.getAllByText('out').at(-1)!);
    await waitFor(() => expect(screen.getAllByTestId('s').at(-1)).toHaveTextContent('anon'));
    expect(api.to('/api/auth/logout')).toHaveLength(1);
  });

  it('access token không bao giờ nằm trong localStorage/sessionStorage', async () => {
    mockApi({ '/api/auth/refresh': { body: SESSION } });
    renderWithAuth(<Probe />);
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent('a'));
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('AT');
  });
});
