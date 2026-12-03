import { screen, waitFor, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, SESSION } from './helpers';

vi.mock('next/navigation', async () => {
  const h = await import('./helpers');
  return { useRouter: () => h.router, useSearchParams: () => h.searchParams };
});

import { AuthProvider, useAuth } from '@/components/AuthProvider';
import { ImageUpload } from '@/components/ImageUpload';
import { ProfileForm } from '@/components/ProfileForm';
import { PublicProfileView } from '@/components/PublicProfileView';
import { safeFacebookHref } from '@/components/TrustBadges';
import type { PublicProfile } from '@/lib/public-api';

beforeEach(() => vi.unstubAllGlobals());
const wrap = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const OWN = { username: 'a', displayName: 'Người A', bio: 'xin chào', shipOnly: false, carriers: ['ghn'], locations: [{ province: 'Hà Nội', district: null }], avatarUrl: null, coverUrl: null };
const loggedIn = (extra: Record<string, any> = {}) => mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/v1/profile/me': (b: any) => ({ body: b ? { ...OWN, ...b } : OWN }), ...extra });
const patchBody = (api: ReturnType<typeof mockApi>) => api.fn.mock.calls.filter((c: any) => c[1]?.method === 'PATCH').map((c: any) => JSON.parse(c[1].body)).at(-1);

describe('authedJson (AuthProvider)', () => {
  const Probe = ({ run }: { run: (a: ReturnType<typeof useAuth>) => void }) => { const a = useAuth(); if (!a.loading) run(a); return null; };

  it('gặp 401: refresh đúng một lần rồi thử lại với token mới; nhiều lời gọi đồng thời dùng chung một refresh', async () => {
    let n = 0;
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      const auth = (init?.headers as any)?.authorization;
      calls.push(`${path} ${auth ?? '-'}`);
      if (path === '/api/auth/refresh') return new Response(JSON.stringify({ ...SESSION, accessToken: n++ === 0 ? 'T1' : 'T2' }), { status: 200 });
      return auth === 'Bearer T2' ? new Response(JSON.stringify({ ok: true }), { status: 200 }) : new Response('{}', { status: 401 });
    }));
    let api!: ReturnType<typeof useAuth>;
    wrap(<Probe run={(a) => { api = a; }} />);
    await waitFor(() => expect(api?.accessToken).toBe('T1'));
    const rs = await Promise.all([api.authedJson('GET', 'profile/me'), api.authedJson('GET', 'profile/me'), api.authedJson('GET', 'profile/me')]);
    expect(rs).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(calls.filter((c) => c.startsWith('/api/auth/refresh'))).toHaveLength(2); // 1 lúc khởi động + 1 dùng chung
  });

  it('refresh thất bại: ném lỗi 401, không lặp vô hạn', async () => {
    const fetchFn = vi.fn(async (path: string) => path === '/api/auth/refresh' ? new Response('{}', { status: 401 }) : new Response(JSON.stringify({ error: { code: 'unauthorized' } }), { status: 401 }));
    vi.stubGlobal('fetch', fetchFn);
    let api!: ReturnType<typeof useAuth>;
    wrap(<Probe run={(a) => { api = a; }} />);
    await waitFor(() => expect(api).toBeDefined());
    await expect(api.authedJson('GET', 'profile/me')).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    // Refresh thất bại thì không thử lại lời gọi gốc: đúng một lần, không vòng lặp.
    expect(fetchFn.mock.calls.filter((c) => c[0] === '/api/v1/profile/me')).toHaveLength(1);
  });
});

describe('ImageUpload', () => {
  const ready = { id: 'M1', status: 'ready' as const, url: 'https://cdn/a.webp', thumbUrl: 'https://cdn/a_t.webp', width: 5, height: 5 };

  it('chọn ảnh hợp lệ: báo tiến độ, hiện ảnh xem trước, gọi onUploaded', async () => {
    mockApi({ '/api/auth/refresh': { body: SESSION } });
    const onUploaded = vi.fn();
    const put = vi.fn();
    wrap(<ImageUpload purpose="avatar" label="Ảnh đại diện" onUploaded={onUploaded} deps={{ json: (async (m: string, p: string) => p === 'media' ? { id: 'M1', uploadUrl: 'u', headers: {} } : p.endsWith('complete') ? {} : { status: 'ready', url: ready.url, thumbUrl: ready.thumbUrl, width: 5, height: 5, rejectReason: null }) as any, put: async (...a: any[]) => { put(...a); return { ok: true }; }, resize: async (f) => f, sleep: async () => undefined }} />);
    await userEvent.upload(screen.getByLabelText('Ảnh đại diện'), new File([new Uint8Array(10)], 'a.png', { type: 'image/png' }));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledWith(ready));
    expect(screen.getByRole('status')).toHaveTextContent('Đã tải lên.');
    expect(document.querySelector('img')).toHaveAttribute('src', ready.thumbUrl);
    expect(put).toHaveBeenCalledOnce();
  });

  it.each([
    ['image/gif', 'Chỉ nhận ảnh JPEG, PNG hoặc WebP.'],
  ])('loại %s: báo lỗi tiếng Việt, không gọi onUploaded', async (type, msg) => {
    mockApi({ '/api/auth/refresh': { body: SESSION } });
    const onUploaded = vi.fn();
    wrap(<ImageUpload purpose="cover" label="Ảnh bìa" onUploaded={onUploaded} />);
    const input = screen.getByLabelText('Ảnh bìa') as HTMLInputElement;
    await userEvent.upload(input, new File([new Uint8Array(10)], 'a.gif', { type }), { applyAccept: false });
    expect(await screen.findByRole('alert')).toHaveTextContent(msg);
    expect(onUploaded).not.toHaveBeenCalled();
  });

  it('worker từ chối ảnh: hiện thông báo "không hợp lệ"', async () => {
    mockApi({ '/api/auth/refresh': { body: SESSION } });
    wrap(<ImageUpload purpose="avatar" label="Ảnh" onUploaded={vi.fn()} deps={{ json: (async (m: string, p: string) => p === 'media' ? { id: 'M', uploadUrl: 'u', headers: {} } : p.endsWith('complete') ? {} : { status: 'rejected', rejectReason: 'invalid_image' }) as any, put: async () => ({ ok: true }), resize: async (f) => f, sleep: async () => undefined }} />);
    await userEvent.upload(screen.getByLabelText('Ảnh'), new File([new Uint8Array(10)], 'a.png', { type: 'image/png' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ảnh không hợp lệ hoặc bị hỏng.');
  });
});

describe('ProfileForm', () => {
  it('chưa đăng nhập: mời đăng nhập, không tải hồ sơ', async () => {
    const api = mockApi();
    wrap(<ProfileForm />);
    expect(await screen.findByText(/cần đăng nhập/)).toBeInTheDocument();
    expect(api.to('/api/v1/profile/me')).toHaveLength(0);
  });

  it('tải hồ sơ, sửa, lưu: gửi đúng thân PATCH (bỏ địa điểm trống, chuẩn hóa slug chữ thường)', async () => {
    const api = loggedIn();
    wrap(<ProfileForm />);
    expect(await screen.findByDisplayValue('xin chào')).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Giới thiệu'));
    await userEvent.type(screen.getByLabelText('Giới thiệu'), 'Bán card');
    await userEvent.click(screen.getByRole('button', { name: 'Thêm địa điểm' })); // dòng trống phải bị bỏ khi lưu
    await userEvent.click(screen.getByLabelText('Chỉ giao hàng (không gặp trực tiếp)'));
    await userEvent.click(screen.getByLabelText('GHTK'));
    await userEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect(await screen.findByText('Đã lưu.')).toBeInTheDocument();
    expect(patchBody(api)).toMatchObject({
      bio: 'Bán card', shipOnly: true, carriers: ['ghn', 'ghtk'],
      locations: [{ province: 'Hà Nội', district: null }],
    });
    expect('avatarMediaId' in patchBody(api)).toBe(false);
  });

  it('thêm/xóa địa điểm; tối đa 10', async () => {
    loggedIn();
    wrap(<ProfileForm />);
    await screen.findByDisplayValue('xin chào');
    for (let i = 0; i < 9; i++) await userEvent.click(screen.getByRole('button', { name: 'Thêm địa điểm' }));
    expect(screen.queryByRole('button', { name: 'Thêm địa điểm' })).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Xóa' })[0]);
    expect(screen.getByRole('button', { name: 'Thêm địa điểm' })).toBeInTheDocument();
  });
});

const PUB: PublicProfile = {
  username: 'a', displayName: 'Người A', memberSince: '2026-01-02T00:00:00Z', bio: '<img src=x onerror=alert(1)>', shipOnly: true, carriers: ['ghn', 'zzz'],
  locations: [{ province: 'Hà Nội', ward: 'Phường Cầu Giấy', isDefault: false }, { province: 'Huế', ward: 'Phường Ba Đình', isDefault: true }],
  avatarUrl: 'https://cdn/a.webp', coverUrl: null,
  trust: { level: 2, facebook: { url: 'https://www.facebook.com/john.doe', selfDeclared: true }, ownerVerified: true, legitLinks: [{ url: 'https://www.facebook.com/groups/x/posts/1', selfDeclared: true }, { url: 'https://evil.com/phish', selfDeclared: true }], strikeCount: 2 },
};

describe('trang công khai & huy hiệu', () => {
  // Liên kết ngoài (mở tab mới) khác với liên kết nội bộ như "Tin nhắn".
  const external = () => screen.queryAllByRole('link').filter((a) => a.getAttribute('target') === '_blank');
  // PublicProfileView nhúng ô tìm kiếm "Đang bán" (client component) nên cần AuthProvider và API giả.
  const render = (ui: React.ReactElement) => { mockApi({ '/api/v1/listings': { body: { items: [], nextCursor: null } } }); return wrap(ui); };
  it('hiển thị nhãn "tự khai", cảnh báo liên kết ngoài, huy hiệu xác minh/legit/strike', () => {
    render(<PublicProfileView p={PUB} />);
    expect(screen.getByText('Yugi Corner')).toBeInTheDocument();
    expect(screen.getAllByText('Tự khai, chưa kiểm chứng').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Liên kết ngoài/)).toBeInTheDocument();
    expect(screen.getByText('Đã xác minh chủ sở hữu Facebook')).toBeInTheDocument();
    expect(screen.getByText('Có bài legit')).toBeInTheDocument();
    expect(screen.getByText('Cảnh cáo: 2')).toBeInTheDocument();
    expect(screen.getByText('Hà Nội'.length ? /Cầu Giấy, Hà Nội · Huế/ : '')).toBeInTheDocument();
    expect(screen.getByText(/GHN, zzz/)).toBeInTheDocument();
  });

  it('liên kết ngoài có rel="noopener noreferrer nofollow ugc" và mở tab mới', () => {
    render(<PublicProfileView p={PUB} />);
    expect(external()).toHaveLength(2);
    for (const a of external()) {
      expect(a).toHaveAttribute('target', '_blank');
      expect(a.getAttribute('rel')!.split(' ').sort()).toEqual(['nofollow', 'noopener', 'noreferrer', 'ugc']);
    }
  });

  it('bỏ qua liên kết không phải facebook.com (phòng thủ nếu dữ liệu bị lỗi)', () => {
    render(<PublicProfileView p={PUB} />);
    expect(document.body.innerHTML).not.toContain('evil.com');
    expect(external()).toHaveLength(2);
  });

  it('văn bản do người dùng nhập được hiển thị như chữ, không thành HTML', () => {
    render(<PublicProfileView p={PUB} />);
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img[onerror]')).toBeNull();
  });

  it('chưa khai Facebook: hiện "Chưa khai Facebook", không có liên kết', () => {
    render(<PublicProfileView p={{ ...PUB, trust: { level: 1, facebook: null, ownerVerified: false, legitLinks: [], strikeCount: 0 } }} />);
    expect(screen.getByText('Chưa khai Facebook')).toBeInTheDocument();
    expect(external()).toHaveLength(0);
    expect(screen.queryByText('Có bài legit')).toBeNull();
  });

  it.each([
    ['https://www.facebook.com/a', true], ['http://www.facebook.com/a', false], ['https://facebook.com.evil.com/a', false],
    ['https://user:pw@www.facebook.com/a', false], ['javascript:alert(1)', false], ['', false], ['https://m.facebook.com/a', false],
  ])('safeFacebookHref(%p) -> %p', (u, ok) => expect(safeFacebookHref(u) !== null).toBe(ok));
});
