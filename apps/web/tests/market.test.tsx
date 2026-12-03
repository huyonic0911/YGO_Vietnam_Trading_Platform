import { screen, waitFor, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, SESSION } from './helpers';

vi.mock('next/navigation', async () => {
  const h = await import('./helpers');
  return { useRouter: () => h.router, useSearchParams: () => h.searchParams };
});

import { AuthProvider } from '@/components/AuthProvider';
import { ListingDetail } from '@/components/ListingDetail';
import { ListingSearch } from '@/components/ListingSearch';
import { MyListings } from '@/components/MyListings';
import { SellForm } from '@/components/SellForm';
import { isAllowed } from '@/lib/proxy-config';
import { formatVnd } from '@/lib/format';

beforeEach(() => vi.unstubAllGlobals());
const wrap = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const item = (n: number, over: object = {}) => ({ id: `0a1b2c3d-0000-4000-8000-00000000000${n}`, price: 50000 * n, condition: 'NM', thumbUrl: `https://cdn/t${n}.webp`, card: { name: `Card ${n}` }, printing: { setCode: 'LOB-EN001', rarity: 'Ultra Rare' }, seller: { username: 'ban_a' }, ...over });
const qs = (api: ReturnType<typeof mockApi>, path = '/api/v1/listings') => api.fn.mock.calls.map((c: any) => String(c[0])).filter((p) => p.split('?')[0] === path).map((p) => new URLSearchParams(p.split('?')[1] ?? ''));

describe('định dạng và proxy', () => {
  it('formatVnd dùng dấu chấm ngăn nghìn', () => { expect(formatVnd(1234000)).toBe('1.234.000đ'); expect(formatVnd(1000)).toBe('1.000đ'); });
  it.each([['GET', 'listings'], ['GET', 'search/cards'], ['POST', 'listings'], ['PATCH', 'listings/0a1b2c3d-0000-4000-8000-000000000001'], ['POST', 'listings/0a1b2c3d-0000-4000-8000-000000000001/publish'], ['GET', 'me/listings'], ['GET', 'cards/0a1b2c3d-0000-4000-8000-000000000001/printings']])('cho phép %s %s', (m, p) => expect(isAllowed(p, m)).toBe(true));
  it.each([['DELETE', 'listings'], ['PUT', 'listings'], ['POST', 'search/cards'], ['POST', 'listings/abc/publish'], ['GET', 'me/listings/abc/../../auth'], ['POST', 'me/listings']])('chặn %s %s', (m, p) => expect(isAllowed(p, m)).toBe(false));
});

describe('ListingSearch', () => {
  it('khách vẫn tìm được (không cần đăng nhập); hiển thị giá, tên, độ hiếm, người bán', async () => {
    const api = mockApi({ '/api/v1/listings': { body: { items: [item(1), item(2)], nextCursor: null } } });
    wrap(<ListingSearch />);
    expect(await screen.findByText('Card 1')).toBeInTheDocument();
    expect(screen.getByText('50.000đ')).toBeInTheDocument();
    expect(screen.getAllByText(/LOB-EN001 · Ultra Rare · NM/)).toHaveLength(2);
    expect(screen.getAllByText(/@ban_a/).length).toBe(2);
    expect(screen.getAllByRole('link')[0]).toHaveAttribute('href', `/listings/${item(1).id}`);
    expect(qs(api)[0].get('sort')).toBe('new');
  });

  it('lọc: gửi đúng tham số, bỏ qua trường trống; shop cố định theo người bán', async () => {
    const api = mockApi({ '/api/v1/listings': { body: { items: [], nextCursor: null } } });
    wrap(<ListingSearch seller="ban_a" />);
    expect(await screen.findByText('Không tìm thấy tin đăng nào.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Tìm theo tên card'), ' Blue-Eyes ');
    await userEvent.selectOptions(screen.getByLabelText('Loại'), 'spell');
    await userEvent.selectOptions(screen.getByLabelText('Sắp xếp'), 'price_asc');
    await userEvent.type(screen.getByLabelText('Giá từ'), '10000');
    await userEvent.click(screen.getByRole('button', { name: 'Tìm' }));
    await waitFor(() => expect(qs(api)).toHaveLength(2));
    const p = qs(api)[1];
    expect(Object.fromEntries(p)).toEqual({ q: 'Blue-Eyes', type: 'spell', sort: 'price_asc', minPrice: '10000', seller: 'ban_a', limit: '20' });
  });

  it('"Xem thêm" nối thêm kết quả bằng con trỏ và ẩn nút khi hết', async () => {
    let n = 0;
    const api = mockApi({ '/api/v1/listings': () => ({ body: n++ === 0 ? { items: [item(1)], nextCursor: 'CUR1' } : { items: [item(2)], nextCursor: null } }) });
    wrap(<ListingSearch />);
    await screen.findByText('Card 1');
    await userEvent.click(screen.getByRole('button', { name: 'Xem thêm' }));
    expect(await screen.findByText('Card 2')).toBeInTheDocument();
    expect(screen.getByText('Card 1')).toBeInTheDocument();
    expect(qs(api)[1].get('cursor')).toBe('CUR1');
    expect(screen.queryByRole('button', { name: 'Xem thêm' })).not.toBeInTheDocument();
  });

  it('bị giới hạn tốc độ: hiện thông báo tiếng Việt', async () => {
    mockApi({ '/api/v1/listings': err(429, 'rate_limited') });
    wrap(<ListingSearch />);
    expect(await screen.findByRole('alert')).toHaveTextContent('thao tác quá nhanh');
  });
});

describe('ListingDetail', () => {
  const L = { id: 'x', status: 'active', condition: 'LP', price: 1500000, note: '<img src=x onerror=alert(1)>', card: { id: 'c', name_en: 'Blue-Eyes', card_type: 'monster', attribute: 'LIGHT', level: 8 }, printing: { setCode: 'LOB-EN001', rarity: 'Ultra Rare' }, photos: [{ mediaId: 'm', url: 'https://cdn/a.webp', thumbUrl: 'https://cdn/a_t.webp' }, { mediaId: 'n', url: null, thumbUrl: null }], seller: { username: 'ban_a', displayName: 'Bạn A' }, publishedAt: null };
  it('hiển thị giá, trạng thái, nhãn "người bán tự khai"; ghi chú là chữ thuần; ảnh mở tab mới an toàn', () => {
    mockApi();
    wrap(<ListingDetail l={L} />);
    expect(screen.getByText('1.500.000đ')).toBeInTheDocument();
    expect(screen.getByText('Đang bán')).toBeInTheDocument();
    expect(screen.getByText(/Thông tin do người bán tự khai/)).toBeInTheDocument();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img[onerror]')).toBeNull();
    const photoLink = screen.getAllByRole('link').find((a) => a.getAttribute('href') === 'https://cdn/a.webp')!;
    expect(photoLink.getAttribute('rel')).toContain('noopener');
    expect(screen.getAllByRole('img')).toHaveLength(1); // ảnh không có URL bị bỏ
    expect(screen.getByRole('link', { name: /Bạn A \(@ban_a\)/ })).toHaveAttribute('href', '/u/ban_a');
  });
  it.each([['reserved', 'Đang được giữ'], ['sold', 'Đã bán']])('trạng thái %s', (s, text) => {
    mockApi();
    wrap(<ListingDetail l={{ ...L, status: s }} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe('SellForm', () => {
  const api = (extra: Record<string, any> = {}) => mockApi({
    '/api/auth/refresh': { body: SESSION },
    '/api/v1/listings': (b: any, m: string) => (m === 'POST' ? { status: 201, body: { id: 'L1', ...b } } : { body: {} }),
    '/api/v1/listings/L1/publish': { body: { id: 'L1', status: 'active' } },
    ...extra,
  });
  const body = (a: ReturnType<typeof mockApi>, path: string) => a.fn.mock.calls.filter((c: any) => c[0] === path && c[1]?.body).map((c: any) => JSON.parse(c[1].body)).at(-1);
  const fill = async (desc: string, price: string) => {
    if (desc) await userEvent.type(await screen.findByLabelText('Mô tả'), desc);
    if (price) await userEvent.type(await screen.findByLabelText('Giá (đ)'), price);
  };

  it('chưa đăng nhập: mời đăng nhập', async () => {
    mockApi();
    wrap(<SellForm />);
    expect(await screen.findByText(/cần đăng nhập/)).toBeInTheDocument();
  });

  it('không có bước tìm/chọn card: chỉ ảnh, mô tả, tình trạng, giá', async () => {
    api();
    wrap(<SellForm />);
    await screen.findByLabelText('Mô tả');
    expect(screen.queryByLabelText(/Tìm card/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Tiêu đề/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Giá (đ)')).toBeInTheDocument();
  });

  it('lưu nháp: gửi đúng thân (không có cardId), form được đặt lại', async () => {
    const a = api();
    wrap(<SellForm />);
    await fill('Kozmoll Dark Lady - Secret Rare', '1.500.000');
    await userEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    expect(await screen.findByText('Đã lưu nháp.')).toBeInTheDocument();
    expect(body(a, '/api/v1/listings')).toEqual({ note: 'Kozmoll Dark Lady - Secret Rare', condition: 'NM', price: 1500000 });
    expect(a.to('/api/v1/listings/L1/publish')).toHaveLength(0);
    expect(screen.getByLabelText('Mô tả')).toHaveValue('');
  });

  it('mô tả trống bị chặn ở client, không gọi API', async () => {
    const a = api();
    wrap(<SellForm />);
    await fill('', '20000');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng bán' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Hãy viết mô tả');
    expect(a.to('/api/v1/listings')).toHaveLength(0);
  });

  it.each([['', 'Giá phải là số nguyên'], ['999', 'Giá phải là số nguyên'], ['1000000001', 'Giá phải là số nguyên'], ['12abc', 'Giá phải là số nguyên']])('giá "%s" bị chặn ở client, không gọi API', async (price, text) => {
    const a = api();
    wrap(<SellForm />);
    await fill('Một lá bài', price);
    await userEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(a.to('/api/v1/listings')).toHaveLength(0);
  });

  it('đăng bán thành công: tạo nháp rồi gọi publish', async () => {
    const a = api();
    wrap(<SellForm />);
    await fill('Một lá bài', '20000');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng bán' }));
    expect(await screen.findByText('Đã đăng bán.')).toBeInTheDocument();
    expect(a.to('/api/v1/listings/L1/publish')).toHaveLength(1);
  });

  it('chưa đủ L2: nháp được giữ, hiện hướng dẫn khai Facebook', async () => {
    api({ '/api/v1/listings/L1/publish': err(403, 'trust_level_required') });
    wrap(<SellForm />);
    await fill('Một lá bài', '20000');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng bán' }));
    expect(await screen.findByText(/cần khai link Facebook \(cấp L2\)/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Khai link Facebook' })).toHaveAttribute('href', '/settings/trust');
    expect(screen.getByText('Đã lưu nháp.')).toBeInTheDocument();
  });

  it('lỗi từ API (thiếu ảnh) hiện thông điệp tiếng Việt', async () => {
    api({ '/api/v1/listings/L1/publish': err(422, 'photo_required') });
    wrap(<SellForm />);
    await fill('Một lá bài', '20000');
    await userEvent.click(screen.getByRole('button', { name: 'Đăng bán' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cần ít nhất một ảnh');
  });
});

describe('MyListings', () => {
  const R = (id: string, status: string) => ({ id, status, price: 50000, condition: 'NM', card: { name_en: `Card ${id}` } });
  it('hiển thị trạng thái và đúng hành động theo trạng thái', async () => {
    mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/v1/me/listings': { body: { items: [R('d', 'draft'), R('a', 'active'), R('r', 'reserved'), R('s', 'sold')], nextCursor: null } } });
    wrap(<MyListings />);
    await screen.findByText('Card d');
    expect(screen.getByText('Nháp')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Đăng bán' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Xóa nháp' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Gỡ tin' })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: 'Chợ' })).toHaveLength(3); // active, reserved, sold có link xem
  });

  it('đăng bán một nháp: gọi publish rồi tải lại; chưa L2 thì hướng dẫn', async () => {
    let published = false;
    const a = mockApi({
      '/api/auth/refresh': { body: SESSION },
      '/api/v1/me/listings': () => ({ body: { items: [R('d', published ? 'active' : 'draft')], nextCursor: null } }),
      '/api/v1/listings/d/publish': () => { published = true; return { body: {} }; },
    });
    wrap(<MyListings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Đăng bán' }));
    expect(await screen.findByRole('button', { name: 'Gỡ tin' })).toBeInTheDocument();
    expect(a.to('/api/v1/listings/d/publish')).toHaveLength(1);
  });

  it('chưa L2: hiện hướng dẫn khai Facebook, tin vẫn là nháp', async () => {
    mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/v1/me/listings': { body: { items: [R('d', 'draft')], nextCursor: null } }, '/api/v1/listings/d/publish': err(403, 'trust_level_required') });
    wrap(<MyListings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Đăng bán' }));
    expect(await screen.findByRole('link', { name: 'Khai link Facebook' })).toBeInTheDocument();
    expect(screen.getByText('Nháp')).toBeInTheDocument();
  });

  it('xóa nháp gọi DELETE; danh sách trống', async () => {
    let gone = false;
    const a = mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/v1/me/listings': () => ({ body: { items: gone ? [] : [R('d', 'draft')], nextCursor: null } }), '/api/v1/listings/d': (_b: any, m: string) => { if (m === 'DELETE') gone = true; return { status: 204 }; } });
    wrap(<MyListings />);
    await userEvent.click(await screen.findByRole('button', { name: 'Xóa nháp' }));
    expect(await screen.findByText('Bạn chưa có tin nào.')).toBeInTheDocument();
    expect(a.fn.mock.calls.some((c: any) => c[1]?.method === 'DELETE')).toBe(true);
  });
});
