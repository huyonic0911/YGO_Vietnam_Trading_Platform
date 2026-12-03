import { screen, waitFor, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, router, SESSION, setSearchParams } from './helpers';

vi.mock('next/navigation', async () => {
  const h = await import('./helpers');
  return { useRouter: () => h.router, useSearchParams: () => h.searchParams };
});

import { AuthProvider } from '@/components/AuthProvider';
import { CallbackHandler } from '@/components/CallbackHandler';
import { SecuritySettings } from '@/components/SecuritySettings';
import { TrustSettings } from '@/components/TrustSettings';

beforeEach(() => { vi.unstubAllGlobals(); router.replace.mockClear(); setSearchParams(''); });
const wrap = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const FB = 'https://www.facebook.com/ten.ban';

/** Máy trạng thái giả cho các endpoint trust. */
function trustApi(init: { level?: 1 | 2; verified?: boolean; ver?: any; legit?: any[] } = {}) {
  const st = { level: init.level ?? 1, url: init.level === 2 ? FB : null as string | null, verified: init.verified ?? false, ver: init.ver ?? null, legit: init.legit ?? [] };
  const api = mockApi({
    '/api/auth/refresh': { body: SESSION },
    '/api/v1/trust/me': () => ({ body: { level: st.url ? 2 : 1, facebook: st.url && { url: st.url }, ownerVerified: st.verified } }),
    '/api/v1/trust/facebook': (b, m) => { if (m === 'DELETE') { st.url = null; return { body: {} }; } if (b.url.includes('evil')) return err(422, 'invalid_facebook_url'); if (b.url.includes('taken')) return err(409, 'facebook_taken'); if (b.url.includes('blocked')) return err(403, 'facebook_blocked'); st.url = b.url; return { body: {} }; },
    '/api/v1/trust/legit-links': (b, m) => { if (m === 'GET') return { body: st.legit }; if (st.legit.length >= 5) return err(409, 'legit_limit_reached'); st.legit.push({ id: `L${st.legit.length}`, url: b.url }); return { status: 201, body: {} }; },
    '/api/v1/trust/verification': (_b, m) => { if (m === 'GET') return { body: st.ver }; st.ver = { id: 'V1', code: 'YGO-ABC234', code_expires_at: new Date(Date.now() + 48 * 3600e3).toISOString(), status: 'issued', review_note: null }; return { body: {} }; },
    '/api/v1/trust/verification/submit': () => { st.ver = { ...st.ver, status: 'pending' }; return { body: { status: 'pending' } }; },
    '/api/v1/trust/impersonation-reports': (b) => (b.targetUsername === 'ghost' ? err(404, 'user_not_found') : { status: 201, body: {} }),
  });
  return { api, st };
}
const bodyOf = (api: ReturnType<typeof mockApi>, path: string, method?: string) => api.fn.mock.calls.filter((c: any) => c[0] === path && (!method || c[1]?.method === method)).map((c: any) => (c[1]?.body ? JSON.parse(c[1].body) : undefined)).at(-1);

describe('TrustSettings', () => {
  it('chưa đăng nhập: mời đăng nhập', async () => {
    mockApi();
    wrap(<TrustSettings />);
    expect(await screen.findByText(/cần đăng nhập/)).toBeInTheDocument();
  });

  it('L1 khai Facebook hợp lệ -> lên L2 ngay, hiện thông báo', async () => {
    const { api } = trustApi();
    wrap(<TrustSettings />);
    expect(await screen.findByText('L1')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Link Facebook cá nhân'), FB);
    await userEvent.click(screen.getByRole('button', { name: 'Lưu link' }));
    expect(await screen.findByText('Đã lưu. Bạn đang ở cấp L2.')).toBeInTheDocument();
    expect(await screen.findByText('L2')).toBeInTheDocument();
    expect(bodyOf(api, '/api/v1/trust/facebook', 'PUT')).toEqual({ url: FB });
  });

  it.each([
    ['https://evil.com/x', 'Link không hợp lệ'],
    ['https://www.facebook.com/taken.one', 'đã được tài khoản khác sử dụng'],
    ['https://www.facebook.com/blocked.one', 'không được phép sử dụng'],
  ])('lỗi với link %s hiển thị thông điệp tiếng Việt, vẫn L1', async (url, text) => {
    trustApi();
    wrap(<TrustSettings />);
    await screen.findByText('L1');
    await userEvent.type(screen.getByLabelText('Link Facebook cá nhân'), url);
    await userEvent.click(screen.getByRole('button', { name: 'Lưu link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(screen.getByText('L1')).toBeInTheDocument();
  });

  it('gỡ link: về L1', async () => {
    trustApi({ level: 2 });
    wrap(<TrustSettings />);
    await screen.findByText('L2');
    await userEvent.click(screen.getByRole('button', { name: 'Gỡ link' }));
    expect(await screen.findByText('Đã gỡ link, bạn quay về cấp L1.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gỡ link' })).not.toBeInTheDocument();
  });

  it('legit link: có nhãn "tự khai", thêm và xóa; lỗi vượt giới hạn hiện tiếng Việt', async () => {
    const { api } = trustApi({ level: 2, legit: Array.from({ length: 5 }, (_, i) => ({ id: `L${i}`, url: `https://www.facebook.com/groups/x/posts/${i}` })) });
    wrap(<TrustSettings />);
    await screen.findByText('L2');
    expect(screen.getAllByText('Tự khai, chưa kiểm chứng').length).toBeGreaterThanOrEqual(1);
    await userEvent.type(screen.getByLabelText('Thêm link legit'), 'https://www.facebook.com/groups/x/posts/9');
    await userEvent.click(screen.getByRole('button', { name: 'Thêm link legit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Tối đa 5 link legit.');
    expect(bodyOf(api, '/api/v1/trust/legit-links', 'POST')).toEqual({ url: 'https://www.facebook.com/groups/x/posts/9' });
  });

  it('xác minh chủ sở hữu: lấy mã -> hiện mã -> nộp bằng chứng -> chờ duyệt', async () => {
    const { api } = trustApi({ level: 2 });
    wrap(<TrustSettings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Lấy mã xác minh' }));
    expect(await screen.findByTestId('verify-code')).toHaveTextContent('YGO-ABC234');
    await userEvent.type(screen.getByLabelText('Link bài viết chứa mã'), 'https://www.facebook.com/groups/x/posts/1');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi để duyệt' }));
    expect(await screen.findAllByText('Đã gửi, đang chờ moderator duyệt.')).not.toHaveLength(0);
    expect(bodyOf(api, '/api/v1/trust/verification/submit')).toEqual({ proofUrl: 'https://www.facebook.com/groups/x/posts/1' });
  });

  it('không hiện mục xác minh khi ở L1 hoặc đã xác minh', async () => {
    trustApi();
    const { unmount } = wrap(<TrustSettings />);
    await screen.findByText('L1');
    expect(screen.queryByText(/Xác minh chủ sở hữu Facebook \(tùy chọn\)/)).not.toBeInTheDocument();
    unmount();
    trustApi({ level: 2, verified: true });
    wrap(<TrustSettings />);
    await screen.findByText('L2');
    expect(screen.queryByRole('button', { name: 'Lấy mã xác minh' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Đã xác minh chủ sở hữu Facebook').length).toBeGreaterThan(0);
  });

  it('mã bị từ chối: hiện lý do của moderator và cho phép lấy mã mới', async () => {
    trustApi({ level: 2, ver: { id: 'V', code: 'YGO-OLD', code_expires_at: new Date().toISOString(), status: 'rejected', review_note: 'không thấy mã' } });
    wrap(<TrustSettings />);
    expect(await screen.findByText(/Bị từ chối: không thấy mã/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lấy mã xác minh' })).toBeInTheDocument();
  });

  it('báo cáo mạo danh: gửi đủ trường, xóa form khi thành công; lỗi 404 hiện tiếng Việt', async () => {
    const { api } = trustApi({ level: 2 });
    wrap(<TrustSettings />);
    await screen.findByText('L2');
    await userEvent.type(screen.getByLabelText('Tên đăng nhập của tài khoản mạo danh'), 'ghost');
    await userEvent.type(screen.getByLabelText(/Mô tả/), 'Tài khoản này dùng link của tôi');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tìm thấy người dùng này.');
    const target = screen.getByLabelText('Tên đăng nhập của tài khoản mạo danh') as HTMLInputElement;
    await userEvent.clear(target);
    await userEvent.type(target, 'imposter');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    expect(await screen.findByText('Đã gửi báo cáo. Moderator sẽ xem xét.')).toBeInTheDocument();
    expect(bodyOf(api, '/api/v1/trust/impersonation-reports')).toEqual({ targetUsername: 'imposter', description: 'Tài khoản này dùng link của tôi' });
    expect(target.value).toBe('');
  });
});

describe('SecuritySettings', () => {
  const base = (extra: Record<string, any> = {}) => mockApi({
    '/api/auth/refresh': { body: SESSION },
    '/api/v1/auth/identities': () => ({ body: [] }),
    '/api/v1/auth/me': () => ({ body: { mfa: false } }),
    ...extra,
  });

  it('bật 2FA: hiện khóa bí mật, mã sai định dạng bị chặn, mã đúng thì nhận phiên mới (mfa) qua BFF', async () => {
    const api = base({
      '/api/v1/auth/mfa/setup': () => ({ body: { secret: 'JBSWY3DPEHPK3PXP', otpauthUri: 'otpauth://totp/YGO:a?secret=JBSWY3DPEHPK3PXP' } }),
      '/api/auth/mfa/enable': () => ({ body: { ...SESSION, accessToken: 'AT2', mfa: true } }),
    });
    wrap(<SecuritySettings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Bật xác thực hai bước' }));
    expect(await screen.findByTestId('mfa-secret')).toHaveTextContent('JBSWY3DPEHPK3PXP');
    await userEvent.type(screen.getByLabelText('Nhập mã 6 số để xác nhận'), '12');
    await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mã gồm đúng 6 chữ số');
    expect(api.to('/api/auth/mfa/enable')).toHaveLength(0);
    await userEvent.clear(screen.getByLabelText('Nhập mã 6 số để xác nhận'));
    await userEvent.type(screen.getByLabelText('Nhập mã 6 số để xác nhận'), '123456');
    await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    expect(await screen.findByText('Đã bật xác thực hai bước.')).toBeInTheDocument();
    const call = api.fn.mock.calls.find((c: any) => c[0] === '/api/auth/mfa/enable')!;
    expect((call[1]!.headers as any).authorization).toBe('Bearer AT');
    expect(JSON.parse(call[1]!.body as string)).toEqual({ code: '123456' });
  });

  it('mã 2FA sai: hiện lỗi tiếng Việt, vẫn ở bước nhập mã', async () => {
    base({ '/api/v1/auth/mfa/setup': () => ({ body: { secret: 'S', otpauthUri: 'otpauth://x' } }), '/api/auth/mfa/enable': err(401, 'invalid_mfa_code') });
    wrap(<SecuritySettings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Bật xác thực hai bước' }));
    await userEvent.type(await screen.findByLabelText('Nhập mã 6 số để xác nhận'), '000000');
    await userEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mã xác thực không đúng.');
    expect(screen.getByTestId('mfa-secret')).toBeInTheDocument();
  });

  it('đã bật 2FA thì không hiện nút bật', async () => {
    base({ '/api/v1/auth/me': () => ({ body: { mfa: true } }) });
    wrap(<SecuritySettings />);
    expect(await screen.findByText('Đã bật xác thực hai bước.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bật xác thực hai bước' })).not.toBeInTheDocument();
  });

  describe('liên kết đăng nhập', () => {
    const assign = vi.fn();
    beforeEach(() => { assign.mockClear(); Object.defineProperty(window, 'location', { value: { ...window.location, assign }, writable: true, configurable: true }); });

    it('liên kết Google: chuyển hướng tới URL https; chỉ hiện nút của nhà cung cấp chưa liên kết', async () => {
      base({ '/api/v1/auth/identities': () => ({ body: [{ provider: 'facebook', display_name: 'FB A' }] }), '/api/v1/auth/oauth/google/link': () => ({ body: { authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?s=1' } }) });
      wrap(<SecuritySettings />);
      expect(await screen.findByText(/Facebook \(FB A\)/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Liên kết Facebook' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Liên kết Google' }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?s=1'));
    });

    it('từ chối URL không phải https', async () => {
      base({ '/api/v1/auth/oauth/google/link': () => ({ body: { authorizeUrl: 'http://evil.example/x' } }) });
      wrap(<SecuritySettings />);
      await userEvent.click(await screen.findByRole('button', { name: 'Liên kết Google' }));
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(assign).not.toHaveBeenCalled();
    });

    it('hủy liên kết: lỗi "cách đăng nhập duy nhất" hiện tiếng Việt', async () => {
      base({ '/api/v1/auth/identities': () => ({ body: [{ provider: 'google', display_name: null }] }), '/api/v1/auth/identities/google': err(409, 'last_login_method') });
      wrap(<SecuritySettings />);
      await userEvent.click(await screen.findByRole('button', { name: 'Hủy liên kết' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('cách đăng nhập duy nhất');
    });

    it('quay lại từ OAuth liên kết: hiện thông báo thành công', async () => {
      setSearchParams('linked=google');
      base();
      wrap(<SecuritySettings />);
      expect(await screen.findByText('Đã liên kết tài khoản.')).toBeInTheDocument();
    });
  });
});

describe('CallbackHandler: liên kết thêm', () => {
  it('?linked=google chuyển tới trang bảo mật, không đòi ticket, không gọi exchange', async () => {
    setSearchParams('linked=google');
    const api = mockApi();
    wrap(<CallbackHandler />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/settings/security?linked=google'));
    expect(api.to('/api/auth/oauth/exchange')).toHaveLength(0);
  });

  it('?linked=giá-trị-lạ bị bỏ qua (không open redirect)', async () => {
    setSearchParams('linked=../../evil');
    mockApi();
    wrap(<CallbackHandler />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
