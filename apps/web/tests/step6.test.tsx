import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, router, SESSION } from './helpers';

const chart = vi.hoisted(() => ({ created: 0, removed: 0, data: [] as any[] }));
vi.mock('lightweight-charts', () => ({
  createChart: () => { chart.created++; return { addCandlestickSeries: () => ({ setData: (d: any[]) => { chart.data = d; } }), timeScale: () => ({ fitContent: () => undefined }), remove: () => { chart.removed++; } }; },
}));
vi.mock('next/navigation', async () => { const h = await import('./helpers'); return { useRouter: () => h.router, useSearchParams: () => h.searchParams }; });

import { BuyButton } from '@/components/BuyButton';
import { AuthProvider } from '@/components/AuthProvider';
import { DisputesAdmin } from '@/components/admin/DealsAdmin';
import { FlagsAdmin } from '@/components/admin/FlagsAdmin';
import { UserReportsAdmin } from '@/components/admin/ReportsQueue';
import { DealPage } from '@/components/DealPage';
import { HoldingDetail, HoldingsList } from '@/components/HoldingViews';
import { NotificationBell } from '@/components/NotificationBell';
import { NotificationsPage } from '@/components/NotificationsPage';
import { PriceChart } from '@/components/PriceChart';
import { ReportButton } from '@/components/ReportButton';
import { ReputationBadges, type Reputation } from '@/components/ReputationBadges';
import { describeNotification } from '@/lib/notification-text';
import { fillEmptyDays } from '@/lib/price-chart';

const wrap = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const ME = { '/api/auth/refresh': { body: SESSION } };
const bodyOf = (a: ReturnType<typeof mockApi>, path: string) => a.fn.mock.calls.filter((c: any) => String(c[0]).split('?')[0] === path && c[1]?.body).map((c: any) => JSON.parse(c[1].body)).at(-1);
const hits = (a: ReturnType<typeof mockApi>, path: string, method = 'POST') => a.fn.mock.calls.filter((c: any) => String(c[0]).split('?')[0] === path && (c[1]?.method ?? 'GET') === method).length;
beforeEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); chart.created = 0; chart.removed = 0; chart.data = []; router.push.mockClear(); });

describe('biểu đồ giá', () => {
  const c = (day: string, close: number, volume = 1) => ({ day, open: close, high: close, low: close, close, volume });

  it('fillEmptyDays: điền ngày trống bằng nến phẳng tại giá đóng gần nhất, khối lượng 0; không bịa giá trước giao dịch đầu', () => {
    const out = fillEmptyDays([c('2026-11-03', 100), c('2026-11-06', 120)], '2026-11-01', '2026-11-08');
    expect(out.map((x) => [x.day, x.close, x.volume, x.empty])).toEqual([
      ['2026-11-03', 100, 1, false], ['2026-11-04', 100, 0, true], ['2026-11-05', 100, 0, true], ['2026-11-06', 120, 1, false], ['2026-11-07', 120, 0, true], ['2026-11-08', 120, 0, true],
    ]);
    for (const e of out.filter((x) => x.empty)) expect([e.open, e.high, e.low]).toEqual([e.close, e.close, e.close]);
  });
  it('không có nến thì không điền gì', () => expect(fillEmptyDays([], '2026-11-01', '2026-11-05')).toEqual([]));

  it('có dữ liệu: dựng biểu đồ một lần, nến rỗng được tô mờ; dọn biểu đồ khi rời trang', async () => {
    const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    mockApi({ ...ME, '/api/v1/prices/CARD': { body: { lowData: false, trades: 7, candles: [c(day, 150_000, 7)] } } });
    const { unmount } = wrap(<PriceChart cardId="CARD" condition="NM" />);
    expect(await screen.findByTestId('price-chart')).toBeInTheDocument();
    await waitFor(() => expect(chart.created).toBe(1));
    await waitFor(() => expect(chart.data.length).toBeGreaterThanOrEqual(4));
    expect(chart.data.filter((d) => d.color).length).toBe(chart.data.length - 1); // chỉ nến thật là nổi bật
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    unmount();
    await waitFor(() => expect(chart.removed).toBe(1));
  });

  it('dưới 5 giao dịch: gắn nhãn "dữ liệu ít"', async () => {
    mockApi({ ...ME, '/api/v1/prices/CARD': { body: { lowData: true, trades: 2, candles: [c('2026-11-01', 100_000, 2)] } } });
    wrap(<PriceChart cardId="CARD" />);
    expect(await screen.findByRole('note')).toHaveTextContent('Dữ liệu ít');
  });

  it('chưa có giao dịch: thông báo rõ, không dựng biểu đồ', async () => {
    mockApi({ ...ME, '/api/v1/prices/CARD': { body: { lowData: true, trades: 0, candles: [] } } });
    wrap(<PriceChart cardId="CARD" />);
    expect(await screen.findByText(/Chưa có giao dịch hoàn tất/)).toBeInTheDocument();
    expect(chart.created).toBe(0);
  });

  it('gửi đúng tham số truy vấn; lỗi hiển thị tiếng Việt', async () => {
    const a = mockApi({ ...ME, '/api/v1/prices/CARD': err(429, 'rate_limited') });
    wrap(<PriceChart cardId="CARD" entry="E1" locale="en" edition="1st" condition="LP" days={30} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('thao tác quá nhanh');
    const url = String(a.fn.mock.calls.find((c: any) => String(c[0]).startsWith('/api/v1/prices/'))![0]);
    expect(Object.fromEntries(new URLSearchParams(url.split('?')[1]))).toEqual({ condition: 'LP', days: '30', entry: 'E1', locale: 'en', edition: '1st' });
  });
});

describe('chỉ số uy tín', () => {
  const role = (o: object = {}) => ({ completed: 0, bom: 0, unconfirmed: 0, partners: 0, completed90d: 0, bom90d: 0, insufficient: true, bomRate: null, rating: { avg: null, count: 0 }, ...o });
  const rep = (buyer = {}, seller = {}): Reputation => ({ buyer: role(buyer), seller: role(seller) });

  it('dưới 5 giao dịch: "Chưa đủ dữ liệu" thay cho tỉ lệ nhưng VẪN hiện số lượng', () => {
    render(<ReputationBadges reputation={rep({}, { completed: 3, bom: 1, insufficient: true, bomRate: null, partners: 2 })} />);
    const seller = screen.getByLabelText('Khi bán');
    expect(within(seller).getByText('Chưa đủ dữ liệu')).toBeInTheDocument();
    expect(within(seller).getByText(/Thành công: 3/)).toBeInTheDocument();
    expect(within(seller).getByText(/Đối tác khác nhau: 2/)).toBeInTheDocument();
    expect(within(seller).queryByText(/%/)).not.toBeInTheDocument();
  });

  it('đủ dữ liệu: hiện tỉ lệ bom, số bom, chưa xác nhận, điểm đánh giá, 90 ngày', () => {
    render(<ReputationBadges reputation={rep({}, { completed: 4, bom: 1, insufficient: false, bomRate: 0.2, unconfirmed: 2, partners: 5, completed90d: 3, bom90d: 1, rating: { avg: 4.5, count: 6 } })} />);
    const seller = screen.getByLabelText('Khi bán');
    expect(within(seller).getByText(/Tỉ lệ bom: 20%/)).toBeInTheDocument();
    expect(within(seller).getByText(/\(Bom: 1\)/)).toBeInTheDocument();
    expect(within(seller).getByText(/Chưa xác nhận: 2/)).toBeInTheDocument();
    expect(within(seller).getByText(/★ 4.5 \(6\)/)).toBeInTheDocument();
    expect(within(seller).getByText(/90 ngày gần nhất: 3 thành công, 1 bom/)).toBeInTheDocument();
  });

  it('tách rõ vai trò mua và bán; chưa có đánh giá thì ghi "Chưa có"', () => {
    render(<ReputationBadges reputation={rep({ completed: 9, insufficient: false, bomRate: 0 })} />);
    expect(within(screen.getByLabelText('Khi mua')).getByText(/Thành công: 9/)).toBeInTheDocument();
    expect(within(screen.getByLabelText('Khi mua')).getByText(/Tỉ lệ bom: 0%/)).toBeInTheDocument();
    expect(within(screen.getByLabelText('Khi bán')).getByText(/Thành công: 0/)).toBeInTheDocument();
    expect(screen.getAllByText(/Đánh giá: Chưa có/)).toHaveLength(2);
  });
});

describe('thông báo', () => {
  const U = 'aaaaaaaa-0000-4000-8000-000000000001';
  const N = (id: string, type: string, read = false, data: object = {}) => ({ id, type, data, read, at: '2026-11-22T10:00:00Z' });

  it('mọi loại thông báo đã biết có câu tiếng Việt và đường dẫn đúng; loại lạ dùng câu chung', () => {
    for (const type of ['auction_won', 'auction_sold', 'purchase_ok', 'item_purchased', 'holding_expiring', 'holding_expired', 'holding_released']) {
      expect(describeNotification(N('1', type, false, { groupId: U }))).toMatchObject({ href: `/holdings/${U}` });
    }
    for (const type of ['deal_started', 'deal_confirm_requested', 'deal_confirm_reminder', 'deal_completed', 'deal_unconfirmed', 'bom_reported', 'bom_responded', 'bom_confirmed', 'dispute_resolved', 'deal_cancel_requested', 'deal_cancelled', 'rating_received']) {
      expect(describeNotification(N('1', type, false, { dealId: U })).href).toBe(`/deals/${U}`);
    }
    expect(describeNotification(N('1', 'cái_gì_đó_lạ')).text).toBe('Bạn có một thông báo mới.');
    expect(describeNotification(N('1', 'report_resolved')).href).toBeNull();
  });

  it('đường dẫn chỉ nhận UUID: dữ liệu độc hại không tạo ra liên kết nguy hiểm', () => {
    for (const bad of ['javascript:alert(1)', '../../admin', 'https://evil.com', "x' OR 1=1", '']) {
      expect(describeNotification(N('1', 'deal_completed', false, { dealId: bad })).href).toBeNull();
      expect(describeNotification(N('1', 'auction_won', false, { groupId: bad })).href).toBe('/holdings');
    }
  });

  it('chuông: hiện số chưa đọc ("99+" khi quá nhiều), làm mới định kỳ; ẩn khi chưa đăng nhập', async () => {
    let n = 3;
    mockApi({ ...ME, '/api/v1/notifications/unread-count': () => ({ body: { count: n } }) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    wrap(<NotificationBell />);
    expect(await screen.findByRole('link', { name: /Thông báo, 3/ })).toBeInTheDocument();
    n = 250;
    await act(async () => { vi.advanceTimersByTime(30_500); });
    expect(await screen.findByText('99+')).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('chuông không hiện khi chưa đăng nhập', async () => {
    mockApi();
    wrap(<NotificationBell />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('trang thông báo: chưa đọc in đậm, bấm thì đánh dấu đã đọc (đúng id); "đánh dấu tất cả"; xem thêm', async () => {
    let page = 0;
    const a = mockApi({ ...ME, '/api/v1/notifications': () => ({ body: page++ === 0 ? { items: [N('n1', 'deal_completed', false, { dealId: U }), N('n2', 'rating_received', true, { dealId: U })], nextCursor: 'C1' } : { items: [N('n3', 'auction_won', false, { groupId: U })], nextCursor: null } }), '/api/v1/notifications/read': { body: { updated: 1 } } });
    wrap(<NotificationsPage />);
    const first = await screen.findByRole('link', { name: /Giao dịch đã hoàn tất/ });
    expect(first.closest('li')).toHaveAttribute('data-read', 'false');
    await userEvent.click(first);
    await waitFor(() => expect(bodyOf(a, '/api/v1/notifications/read')).toEqual({ ids: ['n1'] }));
    expect(first.closest('li')).toHaveAttribute('data-read', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Xem thêm' }));
    expect(await screen.findByText(/Bạn đã thắng một thẻ/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Đánh dấu đã đọc tất cả' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/notifications/read')).toEqual({}));
    expect(screen.queryByRole('button', { name: 'Đánh dấu đã đọc tất cả' })).not.toBeInTheDocument();
  });

  it('trang thông báo trống', async () => {
    mockApi({ ...ME, '/api/v1/notifications': { body: { items: [], nextCursor: null } } });
    wrap(<NotificationsPage />);
    expect(await screen.findByText('Chưa có thông báo nào.')).toBeInTheDocument();
  });
});

describe('ReportButton', () => {
  it('ẩn khi chưa đăng nhập', async () => {
    mockApi();
    wrap(<ReportButton targetType="user" targetId="abc" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('button', { name: 'Báo cáo' })).not.toBeInTheDocument();
  });

  it('lý do < 10 ký tự bị chặn; hợp lệ thì gửi đúng thân và thông báo thành công', async () => {
    const a = mockApi({ ...ME, '/api/v1/reports': { status: 201, body: { id: 'R' } } });
    wrap(<ReportButton targetType="listing" targetId="L1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Báo cáo' }));
    await userEvent.type(screen.getByLabelText(/Lý do báo cáo/), 'ngắn');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(hits(a, '/api/v1/reports')).toBe(0);
    await userEvent.clear(screen.getByLabelText(/Lý do báo cáo/));
    await userEvent.type(screen.getByLabelText(/Lý do báo cáo/), 'Tin đăng này có dấu hiệu lừa đảo');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    expect(await screen.findByText('Đã gửi báo cáo. Moderator sẽ xem xét.')).toBeInTheDocument();
    expect(bodyOf(a, '/api/v1/reports')).toEqual({ targetType: 'listing', targetId: 'L1', reason: 'Tin đăng này có dấu hiệu lừa đảo' });
  });

  it('báo cáo trùng: hiện lỗi tiếng Việt', async () => {
    mockApi({ ...ME, '/api/v1/reports': err(409, 'report_exists') });
    wrap(<ReportButton targetType="user" targetId="abc" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Báo cáo' }));
    await userEvent.type(screen.getByLabelText(/Lý do báo cáo/), 'Người dùng này gửi link lừa đảo');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('đã có một báo cáo đang chờ xử lý');
  });
});

describe('BuyButton', () => {
  it('chưa đăng nhập: mời đăng nhập; người bán không thấy nút mua hàng của mình', async () => {
    mockApi();
    const { unmount } = wrap(<BuyButton listingId="L1" sellerUsername="ban_a" />);
    expect(await screen.findByRole('link', { name: 'Đăng nhập' })).toBeInTheDocument();
    unmount();
    mockApi({ '/api/auth/refresh': { body: { ...SESSION, user: { ...SESSION.user, username: 'ban_a' } } } });
    wrap(<BuyButton listingId="L1" sellerUsername="ban_a" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('button', { name: 'Mua ngay' })).not.toBeInTheDocument();
  });

  it('mua thành công: dẫn tới holding; thẻ vừa bị mua: báo lỗi và cho thử lại', async () => {
    mockApi({ ...ME, '/api/v1/listings/L1/buy': { body: { groupId: 'G1', created: true } } });
    wrap(<BuyButton listingId="L1" sellerUsername="ban_a" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Mua ngay' }));
    expect(await screen.findByRole('link', { name: 'Đơn hàng' })).toHaveAttribute('href', '/holdings/G1');
  });

  it('thẻ vừa được người khác mua', async () => {
    mockApi({ ...ME, '/api/v1/listings/L1/buy': err(409, 'listing_unavailable') });
    wrap(<BuyButton listingId="L1" sellerUsername="ban_a" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Mua ngay' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('không còn ở trạng thái nháp hoặc đã nằm trong phiên khác');
    expect(screen.getByRole('button', { name: 'Mua ngay' })).toBeEnabled();
  });
});

const HOLD = (o: object = {}) => ({ id: 'G1', status: 'holding', role: 'buyer', buyer: 'ban_b', seller: 'ban_a', itemsTotal: 350_000, shippingFee: null, shippingNegotiable: true, total: 350_000, expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(), items: [{ id: 'i1', listingId: 'l1', card: 'Blue-Eyes', condition: 'NM', price: 250_000, source: 'auction', thumbUrl: 'https://cdn/t.webp' }, { id: 'i2', listingId: 'l2', card: 'Dark Magician', condition: 'LP', price: 100_000, source: 'fixed', thumbUrl: null }], deal: null, ...o });

describe('holding', () => {
  it('danh sách: theo vai trò, số thẻ và tổng tiền', async () => {
    mockApi({ ...ME, '/api/v1/holdings': { body: [{ id: 'G1', status: 'holding', role: 'buyer', buyer: 'b', seller: 'ban_a', itemCount: 2, itemsTotal: 350_000, shippingFee: 30_000, expiresAt: '2026-12-01T00:00:00Z' }, { id: 'G2', status: 'negotiating', role: 'seller', buyer: 'ban_c', seller: 'ban_a', itemCount: 1, itemsTotal: 50_000, shippingFee: null, expiresAt: '2026-12-01T00:00:00Z' }] } });
    wrap(<HoldingsList />);
    expect(await screen.findByText('Bạn mua · @ban_a')).toBeInTheDocument();
    expect(screen.getByText(/2 thẻ · 350.000đ \+ 30.000đ/)).toBeInTheDocument();
    expect(screen.getByText('Bạn bán · @ban_c')).toBeInTheDocument();
  });

  it('người mua thấy tổng tiền, ship "thương lượng sau", ảnh các thẻ và nút "Chốt kèo"', async () => {
    mockApi({ ...ME, '/api/v1/holdings/G1': { body: HOLD() } });
    wrap(<HoldingDetail id="G1" />);
    expect(await screen.findByText('Blue-Eyes')).toBeInTheDocument();
    expect(screen.getByText('Thương lượng sau')).toBeInTheDocument();
    expect(screen.getByText('350.000đ', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByAltText('Blue-Eyes')).toHaveAttribute('src', 'https://cdn/t.webp');
    expect(screen.getByRole('button', { name: 'Chốt kèo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Giải phóng thẻ' })).not.toBeInTheDocument();
  });

  it('có phí ship cố định: cộng vào tổng', async () => {
    mockApi({ ...ME, '/api/v1/holdings/G1': { body: HOLD({ shippingFee: 30_000, shippingNegotiable: false, total: 380_000 }) } });
    wrap(<HoldingDetail id="G1" />);
    expect(await screen.findByText('380.000đ', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('30.000đ')).toBeInTheDocument();
  });

  it('chốt kèo: gọi API rồi chuyển tới màn hình giao dịch', async () => {
    const a = mockApi({ ...ME, '/api/v1/holdings/G1': { body: HOLD() }, '/api/v1/holdings/G1/negotiate': { body: { dealId: 'D1', conversationId: 'C', created: true } } });
    wrap(<HoldingDetail id="G1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Chốt kèo' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/deals/D1'));
    expect(hits(a, '/api/v1/holdings/G1/negotiate')).toBe(1);
  });

  it('holding hết hạn: người mua không chốt kèo được; người bán thấy nút "Giải phóng thẻ"', async () => {
    const expired = { status: 'expired', expiresAt: new Date(Date.now() - 1000).toISOString() };
    mockApi({ ...ME, '/api/v1/holdings/G1': { body: HOLD({ ...expired, role: 'buyer' }) } });
    const a = wrap(<HoldingDetail id="G1" />);
    await screen.findByText('Blue-Eyes');
    expect(screen.queryByRole('button', { name: 'Chốt kèo' })).not.toBeInTheDocument();
    a.unmount();
    let released = false;
    const api = mockApi({ ...ME, '/api/v1/holdings/G1': () => ({ body: HOLD({ ...expired, role: 'seller', status: released ? 'cancelled' : 'expired' }) }), '/api/v1/holdings/G1/release': () => { released = true; return { body: { released: 2 } }; } });
    wrap(<HoldingDetail id="G1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Giải phóng thẻ' }));
    await waitFor(() => expect(hits(api, '/api/v1/holdings/G1/release')).toBe(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Giải phóng thẻ' })).not.toBeInTheDocument());
  });

  it('người bán không có nút chốt kèo; lỗi 404 hiển thị', async () => {
    mockApi({ ...ME, '/api/v1/holdings/G1': { body: HOLD({ role: 'seller' }) } });
    const a = wrap(<HoldingDetail id="G1" />);
    await screen.findByText('Blue-Eyes');
    expect(screen.queryByRole('button', { name: 'Chốt kèo' })).not.toBeInTheDocument();
    a.unmount();
    mockApi({ ...ME, '/api/v1/holdings/G1': err(404, 'not_found') });
    wrap(<HoldingDetail id="G1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tìm thấy');
  });
});

const DEAL = (o: object = {}) => ({ id: 'D1', groupId: 'G1', status: 'open', role: 'buyer', amount: 350_000, shippingFee: null, buyerConfirmedAt: null, sellerConfirmedAt: null, confirmDeadline: null, completedAt: null, report: null, events: [{ type: 'started', byMe: true, at: '2026-11-22T10:00:00Z' }], ...o });

describe('màn hình giao dịch', () => {
  const mount = (deal: object, extra: Record<string, any> = {}) => { const a = mockApi({ ...ME, '/api/v1/deals/D1': () => ({ body: deal }), ...extra }); wrap(<DealPage id="D1" />); return a; };

  it('người mua thấy "Tôi đã nhận hàng", người bán thấy "Tôi đã giao hàng và nhận đủ tiền"', async () => {
    mount(DEAL({ role: 'buyer' }));
    expect(await screen.findByRole('button', { name: 'Tôi đã nhận hàng' })).toBeInTheDocument();
    cleanupAll();
    mount(DEAL({ role: 'seller' }));
    expect(await screen.findByRole('button', { name: 'Tôi đã giao hàng và nhận đủ tiền' })).toBeInTheDocument();
  });
  const cleanupAll = () => { document.body.innerHTML = ''; };

  it('xác nhận: gọi API rồi tải lại; sau khi xác nhận hiện "đang chờ bên kia" và ẩn nút', async () => {
    let confirmed = false;
    const a = mockApi({ ...ME, '/api/v1/deals/D1': () => ({ body: DEAL({ buyerConfirmedAt: confirmed ? '2026-11-22T10:00:00Z' : null, confirmDeadline: new Date(Date.now() + 7 * 86_400_000).toISOString() }) }), '/api/v1/deals/D1/confirm': () => { confirmed = true; return { body: { status: 'open' } }; } });
    wrap(<DealPage id="D1" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Tôi đã nhận hàng' }));
    expect(await screen.findByText('Bạn đã xác nhận, đang chờ bên kia.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tôi đã nhận hàng' })).not.toBeInTheDocument();
    expect(hits(a, '/api/v1/deals/D1/confirm')).toBe(1);
    expect(screen.getByText(/Hạn xác nhận/)).toBeInTheDocument();
  });

  it('báo bom: lý do < 10 ký tự bị chặn; hợp lệ thì gửi', async () => {
    const a = mount(DEAL(), { '/api/v1/deals/D1/report': { body: { status: 'bom_reported' } } });
    await userEvent.click(await screen.findByRole('button', { name: 'Báo bom hàng' }));
    await userEvent.type(screen.getByLabelText(/Mô tả vấn đề/), 'ngắn');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(hits(a, '/api/v1/deals/D1/report')).toBe(0);
    await userEvent.clear(screen.getByLabelText(/Mô tả vấn đề/));
    await userEvent.type(screen.getByLabelText(/Mô tả vấn đề/), 'Người bán không giao hàng sau khi nhận tiền');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/deals/D1/report')).toEqual({ reason: 'Người bán không giao hàng sau khi nhận tiền' }));
  });

  it('bị báo bom: bên bị báo thấy hạn phản hồi và ô phản hồi; người báo thì không có ô phản hồi', async () => {
    const report = (byMe: boolean) => ({ byMe, reason: 'Không giao hàng', at: '2026-11-22T10:00:00Z', respondBy: new Date(Date.now() + 40 * 3_600_000).toISOString(), response: null });
    const a = mount(DEAL({ status: 'bom_reported', report: report(false) }), { '/api/v1/deals/D1/respond': { body: { status: 'disputed' } } });
    expect(await screen.findByText(/Bạn bị báo bom hàng/)).toBeInTheDocument();
    expect(screen.getByText(/Hạn phản hồi/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Giải thích của bạn/), 'Tôi đã gửi hàng, đây là mã vận đơn');
    await userEvent.click(screen.getByRole('button', { name: 'Phản hồi' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/deals/D1/respond')).toEqual({ text: 'Tôi đã gửi hàng, đây là mã vận đơn' }));
    cleanupAll();
    mount(DEAL({ status: 'bom_reported', report: report(true) }));
    expect(await screen.findByText(/Bạn đã báo bom/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Phản hồi' })).not.toBeInTheDocument();
  });

  it('hủy theo thỏa thuận: "Đề nghị hủy" -> chờ; khi bên kia đã đề nghị thì hiện "Đồng ý hủy"', async () => {
    const a = mount(DEAL({ events: [{ type: 'started', byMe: true, at: 'x' }, { type: 'cancel_requested', byMe: false, at: 'y' }] }), { '/api/v1/deals/D1/cancel': { body: { status: 'cancelled' } } });
    await userEvent.click(await screen.findByRole('button', { name: 'Đồng ý hủy' }));
    await waitFor(() => expect(hits(a, '/api/v1/deals/D1/cancel')).toBe(1));
    cleanupAll();
    mount(DEAL({ events: [{ type: 'cancel_requested', byMe: true, at: 'x' }] }));
    expect(await screen.findByText(/Đã gửi đề nghị hủy/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /hủy/ })).not.toBeInTheDocument();
  });

  it('hoàn tất: hiện form đánh giá một lần; sau khi đánh giá chỉ còn xem; lỗi "đã đánh giá" hiển thị tiếng Việt', async () => {
    let rated: any[] = [];
    const a = mockApi({ ...ME, '/api/v1/deals/D1': { body: DEAL({ status: 'completed', completedAt: '2026-11-22T10:00:00Z' }) }, '/api/v1/deals/D1/ratings': (b: any, m: string) => { if (m === 'POST') { rated = [{ byMe: true, ratedRole: 'seller', score: b.score, comment: b.comment ?? '' }]; return { status: 201, body: { id: 'r' } }; } return { body: rated }; } });
    wrap(<DealPage id="D1" />);
    await userEvent.selectOptions(await screen.findByLabelText('Điểm (1–5)'), '4');
    await userEvent.type(screen.getByLabelText(/Nhận xét/), 'Giao nhanh');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi đánh giá' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/deals/D1/ratings')).toEqual({ score: 4, comment: 'Giao nhanh' }));
    expect(await screen.findByText(/★ 4 — Giao nhanh/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gửi đánh giá' })).not.toBeInTheDocument();
  });

  it('dòng thời gian tiếng Việt; người ngoài (404) thấy lỗi', async () => {
    mount(DEAL({ events: [{ type: 'started', byMe: true, at: '2026-11-22T10:00:00Z' }, { type: 'buyer_confirmed', byMe: true, at: '2026-11-22T11:00:00Z' }] }));
    expect(await screen.findByText(/Bắt đầu giao dịch/)).toBeInTheDocument();
    expect(screen.getByText(/Người mua xác nhận đã nhận hàng/)).toBeInTheDocument();
    cleanupAll();
    mockApi({ ...ME, '/api/v1/deals/D1': err(404, 'not_found') });
    wrap(<DealPage id="D1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tìm thấy');
  });
});

describe('công cụ moderator (giao dịch & báo cáo)', () => {
  const MOD = { '/api/auth/refresh': { body: { ...SESSION, mfa: true, user: { ...SESSION.user, role: 'moderator' } } } };
  const dealRow = { id: 'D1', status: 'disputed', amount: 200_000, buyer: 'ban_b', seller: 'ban_a', reportedBy: 'ban_a', reason: 'Không nhận tiền', response: 'Tôi đã chuyển khoản', respondBy: null };

  it('hàng đợi tranh chấp: hiện lý do và phản hồi; quyết định cần ghi chú, gửi đúng thân', async () => {
    const a = mockApi({ ...MOD, '/api/v1/admin/deals': { body: [dealRow] }, '/api/v1/admin/deals/D1/resolve': { body: { id: 'D1' } } });
    wrap(<DisputesAdmin />);
    expect(await screen.findByText('Không nhận tiền')).toBeInTheDocument();
    expect(screen.getByText(/Tôi đã chuyển khoản/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Người báo đúng (xác định bom)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nêu lý do');
    expect(hits(a, '/api/v1/admin/deals/D1/resolve')).toBe(0);
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'bằng chứng chuyển khoản không khớp');
    await userEvent.click(screen.getByRole('button', { name: 'Người báo đúng (xác định bom)' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/admin/deals/D1/resolve')).toEqual({ outcome: 'reporter_right', note: 'bằng chứng chuyển khoản không khớp' }));
  });

  it('vô hiệu giao dịch gửi "reason" (không phải "note"); lỗi từ server hiện tiếng Việt', async () => {
    const a = mockApi({ ...MOD, '/api/v1/admin/deals': { body: [dealRow] }, '/api/v1/admin/deals/D1/void': err(409, 'already_voided') });
    wrap(<DisputesAdmin />);
    await screen.findByText('Không nhận tiền');
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'hai nick tự xác nhận');
    await userEvent.click(screen.getByRole('button', { name: 'Vô hiệu giao dịch' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/admin/deals/D1/void')).toEqual({ reason: 'hai nick tự xác nhận' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('đã bị vô hiệu');
  });

  it('báo cáo người dùng: strike, void bid cần mã bid; mục được xử lý biến mất', async () => {
    let done = false;
    const rep = { id: 'R1', targetType: 'user', targetId: 'x', reason: 'Gửi link lừa đảo trong chat', reporter: 'ban_b', targetUser: 'ban_c', targetStrikes: 2 };
    const a = mockApi({ ...MOD, '/api/v1/admin/reports': () => ({ body: done ? [] : [rep] }), '/api/v1/admin/reports/R1/resolve': () => { done = true; return { body: {} }; } });
    wrap(<UserReportsAdmin />);
    expect(await screen.findByText(/Strike hiện có: 2/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Ghi chú xử lý/), 'đã xác minh vi phạm');
    await userEvent.type(screen.getByLabelText('Mã bid'), '123');
    await userEvent.click(screen.getByRole('button', { name: 'Hủy bid' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/admin/reports/R1/resolve')).toEqual({ action: 'void_bid', note: 'đã xác minh vi phạm', bidId: '123' }));
    await waitFor(() => expect(screen.queryByText(/Strike hiện có/)).not.toBeInTheDocument());
  });

  it('báo cáo: hành động khác không gửi bidId', async () => {
    const a = mockApi({ ...MOD, '/api/v1/admin/reports': { body: [{ id: 'R1', targetType: 'user', targetId: 'x', reason: 'lý do đủ dài ở đây', reporter: 'b', targetUser: 'c', targetStrikes: 0 }] }, '/api/v1/admin/reports/R1/resolve': { body: {} } });
    wrap(<UserReportsAdmin />);
    await userEvent.type(await screen.findByLabelText(/Ghi chú xử lý/), 'bỏ qua vì không đủ căn cứ');
    await userEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }));
    await waitFor(() => expect(bodyOf(a, '/api/v1/admin/reports/R1/resolve')).toEqual({ action: 'dismiss', note: 'bỏ qua vì không đủ căn cứ' }));
  });

  it('cờ nghi làm giả: ba danh sách; rỗng thì ghi "Không có"', async () => {
    mockApi({ ...MOD, '/api/v1/admin/deals-flagged': { body: { repeatedPairs: [{ a: 'x', b: 'y', deals: 5 }], sharedIp: [], newAccountBursts: [{ username: 'moi', deals: 4 }] } } });
    wrap(<FlagsAdmin />);
    expect(await screen.findByText('@x ↔ @y: 5')).toBeInTheDocument();
    expect(screen.getByText('@moi: 4')).toBeInTheDocument();
    expect(screen.getAllByText('Không có.')).toHaveLength(1);
  });
});
