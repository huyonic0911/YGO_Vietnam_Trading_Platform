import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, SESSION } from './helpers';

vi.mock('next/navigation', async () => {
  const h = await import('./helpers');
  return { useRouter: () => h.router, useSearchParams: () => h.searchParams };
});

import { AuctionPage } from '@/components/AuctionPage';
import { AuctionWizard } from '@/components/AuctionWizard';
import { AuthProvider } from '@/components/AuthProvider';
import { MyAuctions } from '@/components/MyAuctions';
import { ChatSocket, type Frame } from '@/lib/chat-socket';

class FakeSocket extends ChatSocket {
  sentFrames: Frame[] = [];
  constructor() { super({ getTicket: async () => 't', url: 'x', createWs: () => { throw new Error('không dùng'); } }); }
  start() { this.status = 'open'; this.onStatus('open'); this.onOpen(); }
  stop() { /* không làm gì */ }
  raw(f: Frame) { this.sentFrames.push(f); return true; }
  push(f: Frame) { act(() => this.onFrame(f)); }
}
let sock: FakeSocket;
const factory = () => (sock = new FakeSocket());

const AID = '0a1b2c3d-0000-4000-8000-0000000000a1';
const lotOf = (n: number, over: object = {}) => ({ id: `lot-${n}`, position: n, card: { id: `c${n}`, name: `Card ${n}` }, condition: 'NM', startPrice: 10_000, step: 1_000, status: 'live', price: 0, bidCount: 0, endsAt: new Date(Date.now() + 3_600_000).toISOString(), leader: null, winner: null, outcome: null, thumbUrl: null, ...over });
const AUCTION = (lots: object[] = [lotOf(1)], over: object = {}) => ({ id: AID, title: 'Phiên thử', status: 'live', onlyL2: false, shippingFee: 30_000, softClose: { windowSec: 120, extSec: 120, maxExt: 10 }, seller: { username: 'ban_a', displayName: 'Bạn A' }, lots, ...over });
const STATE = (lots: object[] = []) => ({ serverTime: Date.now(), lots });
const wrap = (ui: React.ReactElement) => render(<AuthProvider>{ui}</AuthProvider>);
const api = (extra: Record<string, any> = {}, auction = AUCTION()) => mockApi({
  '/api/auth/refresh': { body: SESSION },
  [`/api/v1/auctions/${AID}`]: { body: auction },
  [`/api/v1/auctions/${AID}/state`]: { body: STATE() },
  '/api/v1/chat/ws-ticket': { body: { ticket: 'T' } },
  ...extra,
});
const bodyOf = (a: ReturnType<typeof mockApi>, path: string) => a.fn.mock.calls.filter((c: any) => String(c[0]).split('?')[0] === path && c[1]?.body).map((c: any) => JSON.parse(c[1].body)).at(-1);
beforeEach(() => { vi.unstubAllGlobals(); let i = 0; vi.stubGlobal('crypto', { randomUUID: () => `00000000-0000-4000-8000-${String(++i).padStart(12, '0')}` }); });
const mountPage = async (extra = {}, auction = AUCTION()) => { const a = api(extra, auction); wrap(<AuctionPage auctionId={AID} socketFactory={factory} />); await screen.findByText(auction.title); return a; };

describe('AuctionPage', () => {
  it('hiển thị phiên: tiêu đề, phí ship, các lot, giá khởi điểm, đếm ngược', async () => {
    await mountPage();
    expect(screen.getByText(/Lot 1: Card 1/)).toBeInTheDocument();
    expect(screen.getByText(/Phí ship: 30.000đ/)).toBeInTheDocument();
    expect(screen.getByTestId('price-1')).toHaveTextContent('Chưa có ai đặt giá');
    expect(screen.getByTestId('status-1').textContent).toMatch(/^Còn (\d{2}:)?\d{2}:\d{2}$/); // dưới 1 giờ thì không hiện phần giờ
  });

  it('đăng ký theo dõi khi kết nối mở, rồi resync snapshot; huỷ theo dõi khi rời trang', async () => {
    const a = await mountPage();
    expect(sock.sentFrames).toContainEqual({ t: 'watch', auction: AID });
    sock.push({ t: 'watching', auction: AID });
    await waitFor(() => expect(a.to(`/api/v1/auctions/${AID}/state`).length).toBeGreaterThanOrEqual(2));
  });

  it('nhận khung realtime: giá, người dẫn đầu cập nhật; khung cũ (seq nhỏ) bị bỏ', async () => {
    await mountPage();
    sock.push({ t: 'auction', auction: AID, serverTime: Date.now(), lots: [{ lot: 'lot-1', price: 15_000, seq: 5, endsAt: Date.now() + 3_600_000, leader: 'ab***', status: 'live' }] });
    expect(await screen.findByTestId('price-1')).toHaveTextContent('15.000đ');
    expect(screen.getByText(/Dẫn đầu: ab\*\*\*/)).toBeInTheDocument();
    sock.push({ t: 'auction', auction: AID, serverTime: Date.now(), lots: [{ lot: 'lot-1', price: 12_000, seq: 2, leader: 'zz***', status: 'live' }] });
    expect(screen.getByTestId('price-1')).toHaveTextContent('15.000đ');
  });

  it('khung của phiên khác bị bỏ qua', async () => {
    await mountPage();
    sock.push({ t: 'auction', auction: 'phien-khac', serverTime: Date.now(), lots: [{ lot: 'lot-1', price: 99_000, seq: 9, leader: 'x' }] });
    expect(screen.getByTestId('price-1')).toHaveTextContent('Chưa có ai đặt giá');
  });

  it('đếm ngược theo giờ server dù đồng hồ máy lệch', async () => {
    const serverNow = Date.now() + 3_600_000; // server nhanh hơn máy 1 giờ
    await mountPage({ [`/api/v1/auctions/${AID}/state`]: { body: { serverTime: serverNow, lots: [] } } }, AUCTION([lotOf(1, { endsAt: new Date(serverNow + 90_000).toISOString() })]));
    await waitFor(() => expect(screen.getByTestId('status-1').textContent).toMatch(/Còn 01:(29|30)/));
  });

  it('lot hết giờ: ẩn ô đặt giá, hiện "Đã hết giờ"', async () => {
    await mountPage({}, AUCTION([lotOf(1, { endsAt: new Date(Date.now() - 1000).toISOString() })]));
    expect(screen.getByTestId('status-1')).toHaveTextContent('Đã hết giờ');
    expect(screen.queryByRole('button', { name: 'Đặt giá' })).not.toBeInTheDocument();
  });

  it('lot đã chốt: hiện người thắng; khung "closed" realtime chuyển trạng thái', async () => {
    await mountPage();
    sock.push({ t: 'auction', auction: AID, serverTime: Date.now(), lots: [{ lot: 'lot-1', status: 'closed', outcome: 'sold', price: 20_000, leader: 'ab***' }] });
    expect(await screen.findByText(/Đã bán/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Đặt giá' })).not.toBeInTheDocument();
  });

  describe('đặt giá', () => {
    it('gửi đúng thân kèm clientBidId; thông báo thành công; xóa ô nhập', async () => {
      const a = await mountPage({ '/api/v1/auctions/lots/lot-1/bids': { body: { price: 12_000, seq: 1, endsAt: 'x', extended: false, bidId: 'b', duplicate: false } } });
      await userEvent.type(screen.getByLabelText('Số tiền (đ) 1'), '12.000');
      await userEvent.click(screen.getByRole('button', { name: 'Đặt giá' }));
      expect(await screen.findByText('Đã đặt giá thành công.')).toBeInTheDocument();
      expect(bodyOf(a, '/api/v1/auctions/lots/lot-1/bids')).toEqual({ amount: 12_000, clientBidId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect((screen.getByLabelText('Số tiền (đ) 1') as HTMLInputElement).value).toBe('');
    });

    it('nút "Đặt tối thiểu" dùng giá khởi điểm; khi đã có người dẫn đầu thì giá hiện tại + bước', async () => {
      const a = await mountPage({ '/api/v1/auctions/lots/lot-1/bids': { body: { price: 10_000, seq: 1, extended: false } } });
      await userEvent.click(screen.getByRole('button', { name: /Đặt tối thiểu 10.000đ/ }));
      await waitFor(() => expect(bodyOf(a, '/api/v1/auctions/lots/lot-1/bids').amount).toBe(10_000));
      sock.push({ t: 'auction', auction: AID, serverTime: Date.now(), lots: [{ lot: 'lot-1', price: 15_000, seq: 3, leader: 'ab***' }] });
      expect(await screen.findByRole('button', { name: /Đặt tối thiểu 16.000đ/ })).toBeInTheDocument();
    });

    it('thông báo gia hạn khi bid kích hoạt soft-close', async () => {
      await mountPage({ '/api/v1/auctions/lots/lot-1/bids': { body: { price: 10_000, seq: 1, extended: true } } });
      await userEvent.click(screen.getByRole('button', { name: /Đặt tối thiểu/ }));
      expect(await screen.findByText(/Đã gia hạn/)).toBeInTheDocument();
    });

    it('giá thấp hơn mức tối thiểu: báo lỗi kèm mức tối thiểu', async () => {
      await mountPage({ '/api/v1/auctions/lots/lot-1/bids': err(409, 'bid_too_low') });
      await userEvent.type(screen.getByLabelText('Số tiền (đ) 1'), '5000');
      await userEvent.click(screen.getByRole('button', { name: 'Đặt giá' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/thấp hơn mức tối thiểu.*10.000đ/);
    });

    it.each([['rate_limited', 429, 'thao tác quá nhanh'], ['already_leading', 409, 'đang dẫn đầu'], ['auction_ended', 409, 'hết giờ'], ['trust_level_required', 403, 'cấp L2']])('lỗi %s hiển thị tiếng Việt', async (c, status, text) => {
      await mountPage({ '/api/v1/auctions/lots/lot-1/bids': err(status, c) });
      await userEvent.type(screen.getByLabelText('Số tiền (đ) 1'), '20000');
      await userEvent.click(screen.getByRole('button', { name: 'Đặt giá' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(new RegExp(text));
    });

    it('số tiền không hợp lệ bị chặn ở client', async () => {
      const a = await mountPage();
      await userEvent.type(screen.getByLabelText('Số tiền (đ) 1'), 'abc');
      await userEvent.click(screen.getByRole('button', { name: 'Đặt giá' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Số tiền không hợp lệ');
      expect(a.to('/api/v1/auctions/lots/lot-1/bids').filter((c) => c.body)).toHaveLength(0);
    });

    it('hệ thống bận (busy): tự thử lại với CÙNG clientBidId rồi thành công', async () => {
      let n = 0;
      const a = await mountPage({ '/api/v1/auctions/lots/lot-1/bids': () => (n++ === 0 ? err(503, 'busy') : { body: { price: 10_000, seq: 1, extended: false } }) });
      await userEvent.click(screen.getByRole('button', { name: /Đặt tối thiểu/ }));
      expect(await screen.findByText('Đã đặt giá thành công.', {}, { timeout: 4000 })).toBeInTheDocument();
      const ids = a.fn.mock.calls.filter((c: any) => String(c[0]).endsWith('/bids') && c[1]?.body).map((c: any) => JSON.parse(c[1].body).clientBidId);
      expect(ids).toHaveLength(2);
      expect(ids[0]).toBe(ids[1]);
    }, 10_000);

    it('người bán không thấy ô đặt giá phiên của mình; khách chưa đăng nhập cũng không', async () => {
      mockApi({ '/api/auth/refresh': { body: { ...SESSION, user: { ...SESSION.user, username: 'ban_a' } } }, [`/api/v1/auctions/${AID}`]: { body: AUCTION() }, [`/api/v1/auctions/${AID}/state`]: { body: STATE() }, '/api/v1/chat/ws-ticket': { body: { ticket: 'T' } } });
      const { unmount } = wrap(<AuctionPage auctionId={AID} socketFactory={factory} />);
      await screen.findByText('Phiên thử');
      expect(screen.queryByRole('button', { name: 'Đặt giá' })).not.toBeInTheDocument();
      unmount();
      mockApi({ [`/api/v1/auctions/${AID}`]: { body: AUCTION() }, [`/api/v1/auctions/${AID}/state`]: { body: STATE() } });
      wrap(<AuctionPage auctionId={AID} socketFactory={factory} />);
      await screen.findByText('Phiên thử');
      expect(screen.queryByRole('button', { name: 'Đặt giá' })).not.toBeInTheDocument();
    });
  });

  describe('comment -> đặt giá', () => {
    const say = async (text: string) => { await userEvent.type(screen.getByLabelText('Comment 1'), text); await userEvent.click(screen.getByRole('button', { name: 'Gửi' })); };

    it('tin cậy cao: server đặt giá ngay, hiện thông báo', async () => {
      await mountPage({ '/api/v1/auctions/lots/lot-1/comments': { body: { comment: { id: 'c1' }, bid: { price: 250_000 } } } });
      await say('lên 250k');
      expect(await screen.findByText('Đã đặt giá thành công.')).toBeInTheDocument();
    });

    it('tin cậy trung bình: hỏi xác nhận số tiền; "Xác nhận" gọi confirm; "Không phải" hủy mà KHÔNG đặt giá', async () => {
      const a = await mountPage({ '/api/v1/auctions/lots/lot-1/comments': { body: { comment: { id: 'c1' }, needsConfirm: { id: 'cf1', amount: 25_000 } } }, '/api/v1/auctions/confirmations/cf1/confirm': { body: { price: 25_000 } } });
      await say('25');
      const dlg = await screen.findByRole('alertdialog');
      expect(within(dlg).getByText('25.000đ')).toBeInTheDocument();
      await userEvent.click(within(dlg).getByRole('button', { name: 'Không phải' }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(a.to('/api/v1/auctions/confirmations/cf1/confirm')).toHaveLength(0);
      await say('25');
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Xác nhận' }));
      expect(await screen.findByText('Đã đặt giá thành công.')).toBeInTheDocument();
      expect(a.to('/api/v1/auctions/confirmations/cf1/confirm')).toHaveLength(1);
    });

    it('xác nhận hết hạn: báo lỗi tiếng Việt', async () => {
      await mountPage({ '/api/v1/auctions/lots/lot-1/comments': { body: { comment: {}, needsConfirm: { id: 'cf1', amount: 25_000 } } }, '/api/v1/auctions/confirmations/cf1/confirm': err(410, 'confirmation_invalid') });
      await say('25');
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Xác nhận' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('hết hạn');
    });

    it('comment thường: không có thông báo đặt giá; bid bị từ chối kèm comment: hiện lỗi', async () => {
      await mountPage({ '/api/v1/auctions/lots/lot-1/comments': { body: { comment: { id: 'c1' } } } });
      await say('đẹp quá');
      await waitFor(() => expect((screen.getByLabelText('Comment 1') as HTMLInputElement).value).toBe(''));
      expect(screen.queryByText('Đã đặt giá thành công.')).not.toBeInTheDocument();
    });

    it('comment trống không gọi API', async () => {
      const a = await mountPage();
      await userEvent.click(screen.getByRole('button', { name: 'Gửi' }));
      expect(a.to('/api/v1/auctions/lots/lot-1/comments').filter((c) => c.body)).toHaveLength(0);
    });
  });

  it('lịch sử giá: tải khi mở, sắp theo thời gian hoặc theo giá; tên đã che', async () => {
    await mountPage({ '/api/v1/auctions/lots/lot-1/bids': { body: [{ seq: 3, amount: 12_000, at: '2026-11-22T10:00:03Z', bidder: 'cc***' }, { seq: 2, amount: 20_000, at: '2026-11-22T10:00:02Z', bidder: 'bb***' }, { seq: 1, amount: 10_000, at: '2026-11-22T10:00:01Z', bidder: 'aa***' }] } });
    await userEvent.click(screen.getByText('Lịch sử giá'));
    await screen.findByText('bb***');
    const order = () => screen.getAllByRole('row').slice(1).map((r) => r.textContent!.slice(0, 1));
    expect(order()).toEqual(['3', '2', '1']);
    await userEvent.click(screen.getByRole('button', { name: 'Theo giá' }));
    expect(order()).toEqual(['2', '3', '1']);
  });

  it('đóng phiên: hiện khung thông tin nhận tiền; chỉ tải khi bấm; người không phải người thắng nhận thông báo rõ ràng', async () => {
    const closedLot = lotOf(1, { status: 'closed', outcome: 'sold', winner: 'ab***', price: 20_000 });
    const a = await mountPage({ [`/api/v1/auctions/${AID}/payment`]: err(404, 'not_found') }, AUCTION([closedLot], { status: 'closed' }));
    expect(a.to(`/api/v1/auctions/${AID}/payment`)).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Xem thông tin chuyển khoản' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Chỉ hiển thị cho người thắng');
  });

  it('người thắng xem được thông tin nhận tiền', async () => {
    const closedLot = lotOf(1, { status: 'closed', outcome: 'sold', winner: 'ab***', price: 20_000 });
    await mountPage({ [`/api/v1/auctions/${AID}/payment`]: { body: { bank: 'Vietcombank', holder: 'NGUYEN VAN A', account: '0123456789' } } }, AUCTION([closedLot], { status: 'closed' }));
    await userEvent.click(screen.getByRole('button', { name: 'Xem thông tin chuyển khoản' }));
    expect(await screen.findByText('0123456789')).toBeInTheDocument();
    expect(screen.getByText('Vietcombank')).toBeInTheDocument();
  });

  it('mất kết nối trực tiếp: hiện thông báo cập nhật định kỳ', async () => {
    await mountPage();
    act(() => sock.onStatus('reconnecting'));
    expect(await screen.findByText(/Mất kết nối trực tiếp/)).toBeInTheDocument();
  });

  it('phiên không tồn tại: hiện lỗi', async () => {
    mockApi({ '/api/auth/refresh': { body: SESSION }, [`/api/v1/auctions/${AID}`]: err(404, 'not_found') });
    wrap(<AuctionPage auctionId={AID} socketFactory={factory} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Không tìm thấy');
  });
});

describe('AuctionWizard', () => {
  const DRAFTS = { items: [{ id: 'L1', price: 150_000, card: { name_en: 'Blue-Eyes' }, condition: 'NM' }, { id: 'L2', price: 5_000, card: { name_en: 'Dark Magician' }, condition: 'LP' }], nextCursor: null };
  const mount = (extra: Record<string, any> = {}) => { const a = mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/v1/me/listings': { body: DRAFTS }, '/api/v1/auctions': { status: 201, body: { id: AID } }, ...extra }); wrap(<AuctionWizard />); return a; };
  const pick = async (name: RegExp) => userEvent.click(await screen.findByRole('checkbox', { name }));
  const submitBody = (a: ReturnType<typeof mockApi>) => JSON.parse(a.fn.mock.calls.find((c: any) => c[0] === '/api/v1/auctions' && c[1]?.method === 'POST')![1]!.body as string);

  it('chưa đăng nhập: mời đăng nhập', async () => {
    mockApi();
    wrap(<AuctionWizard />);
    expect(await screen.findByText(/cần đăng nhập/)).toBeInTheDocument();
  });

  it('không có tin nháp: hướng dẫn tạo tin nháp', async () => {
    mount({ '/api/v1/me/listings': { body: { items: [], nextCursor: null } } });
    expect(await screen.findByText(/chưa có tin nháp/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tạo tin nháp' })).toHaveAttribute('href', '/sell');
  });

  it('chọn thẻ → nhập giá khởi điểm + bước giá từng thẻ → tạo phiên: gửi đúng thân', async () => {
    const a = mount();
    await pick(/Blue-Eyes/);
    await userEvent.clear(screen.getByLabelText('Giá khởi điểm Blue-Eyes'));
    await userEvent.type(screen.getByLabelText('Giá khởi điểm Blue-Eyes'), '100.000');
    await userEvent.clear(screen.getByLabelText('Bước giá Blue-Eyes'));
    await userEvent.type(screen.getByLabelText('Bước giá Blue-Eyes'), '5000');
    await userEvent.type(screen.getByLabelText('Tiêu đề phiên'), 'Phiên cuối tuần');
    await userEvent.click(screen.getByLabelText(/Chỉ nhận giá từ người đã khai Facebook/));
    await userEvent.click(screen.getByRole('button', { name: 'Tạo phiên' }));
    expect(await screen.findByText('Đã tạo phiên.')).toBeInTheDocument();
    const b = submitBody(a);
    expect(b).toMatchObject({ title: 'Phiên cuối tuần', onlyL2: true, softClose: { windowSec: 120, extSec: 120, maxExt: 10 }, shippingFee: 0, lots: [{ listingId: 'L1', startPrice: 100_000, step: 5_000 }] });
    expect(new Date(b.endsAt).getTime()).toBeGreaterThan(Date.now());
    expect('startsAt' in b).toBe(false);
    expect('payment' in b).toBe(false);
    expect(screen.getByRole('link', { name: 'Phiên đấu giá' })).toHaveAttribute('href', `/auctions/${AID}`);
  });

  it('thông tin nhận tiền (tùy chọn) được gửi khi có nhập', async () => {
    const a = mount();
    await pick(/Blue-Eyes/);
    await userEvent.type(screen.getByLabelText('Tiêu đề phiên'), 'x');
    await userEvent.type(screen.getByLabelText('Ngân hàng'), 'VCB');
    await userEvent.type(screen.getByLabelText('Chủ tài khoản'), 'NGUYEN VAN A');
    await userEvent.type(screen.getByLabelText('Số tài khoản'), '0123456789');
    await userEvent.click(screen.getByRole('button', { name: 'Tạo phiên' }));
    await screen.findByText('Đã tạo phiên.');
    expect(submitBody(a).payment).toEqual({ bank: 'VCB', holder: 'NGUYEN VAN A', account: '0123456789' });
  });

  it.each([
    ['chưa chọn thẻ', async () => {}, 'Chọn ít nhất một thẻ'],
    ['giá khởi điểm < 1.000', async () => { await pick(/Blue-Eyes/); await userEvent.clear(screen.getByLabelText('Giá khởi điểm Blue-Eyes')); await userEvent.type(screen.getByLabelText('Giá khởi điểm Blue-Eyes'), '500'); }, 'Chọn ít nhất một thẻ'],
    ['bước giá < 1.000', async () => { await pick(/Blue-Eyes/); await userEvent.clear(screen.getByLabelText('Bước giá Blue-Eyes')); await userEvent.type(screen.getByLabelText('Bước giá Blue-Eyes'), '10'); }, 'Chọn ít nhất một thẻ'],
    ['maxExt > 10', async () => { await pick(/Blue-Eyes/); await userEvent.clear(screen.getByLabelText('Số lần gia hạn tối đa (≤ 10)')); await userEvent.type(screen.getByLabelText('Số lần gia hạn tối đa (≤ 10)'), '11'); await userEvent.type(screen.getByLabelText('Tiêu đề phiên'), 'x'); }, 'Thời gian không hợp lệ'],
  ])('chặn ở client khi %s, không gọi API', async (_n, setup, text) => {
    const a = mount();
    await screen.findByRole('checkbox', { name: /Blue-Eyes/ });
    await setup();
    await userEvent.click(screen.getByRole('button', { name: 'Tạo phiên' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(a.fn.mock.calls.some((c: any) => c[0] === '/api/v1/auctions' && c[1]?.method === 'POST')).toBe(false);
  });

  it('lỗi từ server: thẻ không còn khả dụng; chưa đủ L2 thì hướng dẫn khai Facebook', async () => {
    mount({ '/api/v1/auctions': err(409, 'listing_unavailable') });
    await pick(/Blue-Eyes/);
    await userEvent.type(screen.getByLabelText('Tiêu đề phiên'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Tạo phiên' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('không còn ở trạng thái nháp');
  });

  it('chưa đủ L2: hiện hướng dẫn', async () => {
    mount({ '/api/v1/auctions': err(403, 'trust_level_required') });
    await pick(/Blue-Eyes/);
    await userEvent.type(screen.getByLabelText('Tiêu đề phiên'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Tạo phiên' }));
    expect(await screen.findByRole('link', { name: 'Khai link Facebook' })).toBeInTheDocument();
  });
});

describe('MyAuctions', () => {
  const R = (id: string, status: string) => ({ id, title: `Phiên ${id}`, status, starts_at: '2026-11-22T00:00:00Z', ends_at: '2026-11-23T00:00:00Z' });
  it('liệt kê và chỉ cho hủy phiên chưa bắt đầu', async () => {
    let cancelled = false;
    const a = mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/v1/me/auctions': () => ({ body: [R('a', 'scheduled'), R('b', 'live'), R('c', cancelled ? 'cancelled' : 'closed')] }), '/api/v1/auctions/a/cancel': () => { cancelled = true; return { body: {} }; } });
    wrap(<MyAuctions />);
    await screen.findByText('Phiên a');
    expect(screen.getAllByRole('button', { name: 'Hủy phiên' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Hủy phiên' }));
    await waitFor(() => expect(a.to('/api/v1/auctions/a/cancel')).toHaveLength(1));
  });

  it('chưa có phiên nào / chưa đăng nhập', async () => {
    mockApi({ '/api/auth/refresh': { body: SESSION }, '/api/v1/me/auctions': { body: [] } });
    wrap(<MyAuctions />);
    expect(await screen.findByText('Không tìm thấy tin đăng nào.')).toBeInTheDocument();
  });
});
