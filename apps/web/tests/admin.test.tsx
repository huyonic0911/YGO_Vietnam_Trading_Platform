import { screen, waitFor, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, SESSION } from './helpers';

vi.mock('next/navigation', async () => {
  const h = await import('./helpers');
  return { useRouter: () => h.router, useSearchParams: () => h.searchParams, usePathname: () => '/admin/users' };
});

import { AdminGuard } from '@/components/admin/AdminGuard';
import { AuditAdmin } from '@/components/admin/AuditAdmin';
import { BlocklistAdmin } from '@/components/admin/BlocklistAdmin';
import { ReportsAdmin, VerificationsAdmin } from '@/components/admin/QueuesAdmin';
import { UsersAdmin } from '@/components/admin/UsersAdmin';
import { AuthProvider } from '@/components/AuthProvider';

beforeEach(() => vi.unstubAllGlobals());
const wrap = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const session = (role: string, mfa: boolean) => ({ body: { ...SESSION, mfa, user: { ...SESSION.user, role } } });
const last = (api: ReturnType<typeof mockApi>, path: string) => api.fn.mock.calls.filter((c: any) => String(c[0]).split('?')[0] === path).map((c: any) => (c[1]?.body ? JSON.parse(c[1].body) : undefined)).at(-1);

describe('AdminGuard', () => {
  it('khách: mời đăng nhập; người dùng thường: từ chối; moderator chưa 2FA: yêu cầu bật 2FA', async () => {
    mockApi();
    const a = wrap(<AdminGuard><p>bí mật</p></AdminGuard>);
    expect(await screen.findByText(/cần đăng nhập/)).toBeInTheDocument();
    a.unmount();
    mockApi({ '/api/auth/refresh': session('user', false) });
    const b = wrap(<AdminGuard><p>bí mật</p></AdminGuard>);
    expect(await screen.findByRole('alert')).toHaveTextContent('không có quyền');
    b.unmount();
    mockApi({ '/api/auth/refresh': session('moderator', false) });
    wrap(<AdminGuard><p>bí mật</p></AdminGuard>);
    expect(await screen.findByRole('alert')).toHaveTextContent('2FA');
    expect(screen.getByRole('link', { name: 'Cài đặt bảo mật' })).toHaveAttribute('href', '/settings/security');
    expect(screen.queryByText('bí mật')).not.toBeInTheDocument();
  });

  it('moderator đã qua 2FA: thấy nội dung và menu không có "Nhật ký"; admin thì có', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true) });
    const a = wrap(<AdminGuard><p>nội dung</p></AdminGuard>);
    expect(await screen.findByText('nội dung')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Xác minh' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Nhật ký' })).not.toBeInTheDocument();
    a.unmount();
    mockApi({ '/api/auth/refresh': session('admin', true) });
    wrap(<AdminGuard><p>nội dung</p></AdminGuard>);
    expect(await screen.findByRole('link', { name: 'Nhật ký' })).toBeInTheDocument();
  });
});

const U = (o: object = {}) => ({ id: 'U1', username: 'nguoi_a', display_name: 'A', role: 'user', status: 'active', ...o });

describe('UsersAdmin', () => {
  it('tìm theo tên: gửi q và limit', async () => {
    const api = mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/users': { body: [U()] } });
    wrap(<UsersAdmin />);
    expect(await screen.findByText('nguoi_a')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Tìm theo tên đăng nhập'), 'ngu');
    await userEvent.click(screen.getByRole('button', { name: 'Tìm' }));
    await waitFor(() => expect(api.fn.mock.calls.some((c: any) => String(c[0]).includes('q=ngu'))).toBe(true));
    expect(api.fn.mock.calls.some((c: any) => String(c[0]).includes('limit=25'))).toBe(true);
  });

  it('đổi trạng thái: bắt buộc lý do (không gọi API nếu thiếu), có lý do thì gửi đúng thân', async () => {
    const api = mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/users': { body: [U()] }, '/api/v1/admin/users/U1/status': { body: { id: 'U1', status: 'banned' } } });
    wrap(<UsersAdmin />);
    await screen.findByText('nguoi_a');
    await userEvent.selectOptions(screen.getByLabelText('Trạng thái'), 'banned');
    await userEvent.click(screen.getByRole('button', { name: /Áp dụng \(trạng thái\)/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nêu lý do');
    expect(api.to('/api/v1/admin/users/U1/status')).toHaveLength(0);
    await userEvent.type(screen.getByLabelText(/Lý do/), '  bom hàng nhiều lần ');
    await userEvent.click(screen.getByRole('button', { name: /Áp dụng \(trạng thái\)/ }));
    expect(await screen.findByText('Đã thực hiện.')).toBeInTheDocument();
    expect(last(api, '/api/v1/admin/users/U1/status')).toEqual({ status: 'banned', reason: 'bom hàng nhiều lần' });
  });

  it('moderator không thấy điều khiển vai trò/đặt lại 2FA; admin thấy', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/users': { body: [U()] } });
    const a = wrap(<UsersAdmin />);
    await screen.findByText('nguoi_a');
    expect(screen.queryByRole('button', { name: 'Đặt lại 2FA' })).not.toBeInTheDocument();
    a.unmount();
    mockApi({ '/api/auth/refresh': session('admin', true), '/api/v1/admin/users': { body: [U()] } });
    wrap(<UsersAdmin />);
    expect(await screen.findByRole('button', { name: 'Đặt lại 2FA' })).toBeInTheDocument();
  });

  it('admin đổi vai trò và đặt lại 2FA đúng thân yêu cầu; lỗi từ API hiện tiếng Việt', async () => {
    const api = mockApi({
      '/api/auth/refresh': session('admin', true), '/api/v1/admin/users': { body: [U()] },
      '/api/v1/admin/users/U1/role': { body: {} }, '/api/v1/admin/users/U1/mfa-reset': err(403, 'cannot_target_self'),
    });
    wrap(<UsersAdmin />);
    await screen.findByText('nguoi_a');
    await userEvent.selectOptions(screen.getByLabelText('Vai trò'), 'moderator');
    await userEvent.click(screen.getByRole('button', { name: /Áp dụng \(vai trò\)/ }));
    await screen.findByText('Đã thực hiện.');
    expect(last(api, '/api/v1/admin/users/U1/role')).toEqual({ role: 'moderator' });
    await userEvent.type(screen.getByLabelText(/Lý do/), 'mất điện thoại');
    await userEvent.click(screen.getByRole('button', { name: 'Đặt lại 2FA' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tự thay đổi chính mình.');
  });

  it('lỗi 403 từ API khi tải danh sách hiện thông báo', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/users': err(403, 'mfa_required') });
    wrap(<UsersAdmin />);
    expect(await screen.findByRole('alert')).toHaveTextContent('2FA');
  });
});

describe('hàng đợi xác minh', () => {
  const V = { id: 'V1', code: 'YGO-ABC234', proof_url: 'https://www.facebook.com/groups/x/posts/1', username: 'nguoi_a', facebook_url: 'https://www.facebook.com/ten.ban' };

  it('hiện mã, link bằng chứng với rel an toàn; duyệt cần ghi chú và bỏ mục khỏi danh sách', async () => {
    const api = mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/verifications': { body: [V] }, '/api/v1/admin/verifications/V1/decide': { body: { id: 'V1', status: 'approved' } } });
    wrap(<VerificationsAdmin />);
    expect(await screen.findByText('YGO-ABC234')).toBeInTheDocument();
    for (const a of screen.getAllByRole('link')) {
      expect(a).toHaveAttribute('target', '_blank');
      expect(a.getAttribute('rel')!.split(' ').sort()).toEqual(['nofollow', 'noopener', 'noreferrer', 'ugc']);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nêu lý do');
    expect(api.to('/api/v1/admin/verifications/V1/decide')).toHaveLength(0);
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'đã đối chiếu mã');
    await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }));
    await waitFor(() => expect(screen.queryByText('YGO-ABC234')).not.toBeInTheDocument());
    expect(last(api, '/api/v1/admin/verifications/V1/decide')).toEqual({ decision: 'approve', note: 'đã đối chiếu mã' });
  });

  it('lỗi facebook_changed hiện tiếng Việt và mục vẫn còn', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/verifications': { body: [V] }, '/api/v1/admin/verifications/V1/decide': err(409, 'facebook_changed') });
    wrap(<VerificationsAdmin />);
    await screen.findByText('YGO-ABC234');
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'ok ok');
    await userEvent.click(screen.getByRole('button', { name: 'Duyệt' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('đã đổi link Facebook');
    expect(screen.getByText('YGO-ABC234')).toBeInTheDocument();
  });

  it('không dựng liên kết cho URL không phải facebook.com (dữ liệu bị lỗi)', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/verifications': { body: [{ ...V, proof_url: 'javascript:alert(1)', facebook_url: 'https://evil.com/x' }] } });
    wrap(<VerificationsAdmin />);
    await screen.findByText('YGO-ABC234');
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(document.body.innerHTML).not.toContain('javascript:');
  });

  it('hàng đợi trống', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/verifications': { body: [] } });
    wrap(<VerificationsAdmin />);
    expect(await screen.findByText('Không có mục nào.')).toBeInTheDocument();
  });
});

describe('hàng đợi khiếu nại mạo danh', () => {
  const R = { id: 'R1', reporter: 'chu_that', target: 'ke_gia', description: 'Dùng link của tôi để lừa đảo', evidence_url: null, target_facebook_url: 'https://www.facebook.com/ten.ban' };

  it('chấp nhận kèm blocklist: gửi uphold + blocklist:true; từ chối: không gửi blocklist', async () => {
    const api = mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/impersonation-reports': { body: [R] }, '/api/v1/admin/impersonation-reports/R1/resolve': { body: { id: 'R1', status: 'upheld' } } });
    const a = wrap(<ReportsAdmin />);
    expect(await screen.findByText('Dùng link của tôi để lừa đảo')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'bằng chứng rõ ràng');
    await userEvent.click(screen.getByLabelText('Đưa link vào blocklist'));
    await userEvent.click(screen.getByRole('button', { name: 'Chấp nhận báo cáo' }));
    await waitFor(() => expect(screen.queryByText('Dùng link của tôi để lừa đảo')).not.toBeInTheDocument());
    expect(last(api, '/api/v1/admin/impersonation-reports/R1/resolve')).toEqual({ decision: 'uphold', note: 'bằng chứng rõ ràng', blocklist: true });
    a.unmount();
    const api2 = mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/impersonation-reports': { body: [R] }, '/api/v1/admin/impersonation-reports/R1/resolve': { body: {} } });
    wrap(<ReportsAdmin />);
    await screen.findByText('Dùng link của tôi để lừa đảo');
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'không đủ bằng chứng');
    await userEvent.click(screen.getByLabelText('Đưa link vào blocklist')); // tick nhưng từ chối thì phải bỏ qua
    await userEvent.click(screen.getByRole('button', { name: 'Từ chối' }));
    await waitFor(() => expect(last(api2, '/api/v1/admin/impersonation-reports/R1/resolve')).toEqual({ decision: 'reject', note: 'không đủ bằng chứng' }));
  });

  it('báo cáo đã được người khác xử lý: hiện lỗi, mục còn lại', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/impersonation-reports': { body: [R] }, '/api/v1/admin/impersonation-reports/R1/resolve': err(409, 'already_resolved') });
    wrap(<ReportsAdmin />);
    await screen.findByText('Dùng link của tôi để lừa đảo');
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'ok ok');
    await userEvent.click(screen.getByRole('button', { name: 'Chấp nhận báo cáo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('đã được xử lý');
  });

  it('mô tả do người dùng nhập hiển thị như chữ (không thành HTML)', async () => {
    mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/impersonation-reports': { body: [{ ...R, description: '<img src=x onerror=alert(1)>' }] } });
    wrap(<ReportsAdmin />);
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img[onerror]')).toBeNull();
  });
});

describe('blocklist', () => {
  it('thêm cần lý do; thành công báo đã gỡ link khỏi người giữ; gỡ khỏi blocklist', async () => {
    const api = mockApi({ '/api/auth/refresh': session('moderator', true), '/api/v1/admin/facebook-blocklist': { body: { detachedUserId: 'U9' } }, '/api/v1/admin/facebook-blocklist/remove': { status: 204 } });
    wrap(<BlocklistAdmin />);
    await userEvent.type(await screen.findByLabelText('Link Facebook'), 'https://m.facebook.com/ke.gia');
    await userEvent.click(screen.getByRole('button', { name: 'Thêm vào blocklist' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nêu lý do');
    await userEvent.type(screen.getByLabelText(/Lý do/), 'mạo danh');
    await userEvent.click(screen.getByRole('button', { name: 'Thêm vào blocklist' }));
    expect(await screen.findByText(/đã gỡ link khỏi một tài khoản/)).toBeInTheDocument();
    expect(last(api, '/api/v1/admin/facebook-blocklist')).toEqual({ url: 'https://m.facebook.com/ke.gia', reason: 'mạo danh' });
    await userEvent.click(screen.getByRole('button', { name: 'Gỡ khỏi blocklist' }));
    await waitFor(() => expect(last(api, '/api/v1/admin/facebook-blocklist/remove')).toEqual({ url: 'https://m.facebook.com/ke.gia' }));
  });
});

describe('nhật ký (audit)', () => {
  const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: String(from - i), actor_id: 'a1b2c3d4-0000', action: 'user.status_changed', target_type: 'user', target_id: 'x', metadata: {}, created_at: '2026-11-22T00:00:00Z' }));

  it('phân trang theo id cuối: nút "Tải thêm" chỉ hiện khi đủ một trang', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      calls.push(path);
      if (path === '/api/auth/refresh') return new Response(JSON.stringify(session('admin', true).body), { status: 200 });
      return new Response(JSON.stringify(path.includes('before=') ? page(50, 3) : page(100, 50)), { status: 200 });
    }));
    wrap(<AuditAdmin />);
    await screen.findAllByText('user.status_changed');
    expect(screen.getAllByRole('row')).toHaveLength(51); // 50 dòng + tiêu đề
    await userEvent.click(screen.getByRole('button', { name: 'Tải thêm' }));
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(54));
    expect(calls.some((c) => c.includes('before=51'))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Tải thêm' })).not.toBeInTheDocument();
  });

  it('403 (không phải admin) hiện lỗi, không sập', async () => {
    mockApi({ '/api/auth/refresh': session('admin', true), '/api/v1/admin/audit': err(403, 'forbidden') });
    wrap(<AuditAdmin />);
    expect(await screen.findByRole('alert')).toHaveTextContent('không có quyền');
  });
});
