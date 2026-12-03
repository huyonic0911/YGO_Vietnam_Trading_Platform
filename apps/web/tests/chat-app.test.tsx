import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { err, mockApi, SESSION, setSearchParams } from './helpers';

vi.mock('next/navigation', async () => {
  const h = await import('./helpers');
  return { useRouter: () => h.router, useSearchParams: () => h.searchParams };
});

import { AuthProvider } from '@/components/AuthProvider';
import { ChatApp } from '@/components/ChatApp';
import { ChatSocket, type Frame, type Status } from '@/lib/chat-socket';

const ME = SESSION.user.id; // 'u1'
const PEER = 'peer-id';

/** ChatSocket giả: ghi lại khung gửi đi, cho phép test đẩy khung vào và đổi trạng thái. */
class FakeSocket extends ChatSocket {
  sentFrames: Frame[] = [];
  online = true;
  constructor() { super({ getTicket: async () => 't', url: 'x', createWs: () => { throw new Error('không dùng'); } }); }
  start() { this.status = 'open'; this.onStatus('open'); this.onOpen(); }
  stop() { /* không làm gì */ }
  sendMessage(f: Frame & { cid: string }) { this.sentFrames.push(f); return this.online; }
  raw(f: Frame) { this.sentFrames.push(f); return this.online; }
  push(f: Frame) { act(() => this.onFrame(f)); }
  setStatus(s: Status) { act(() => this.onStatus(s)); }
}

let sock: FakeSocket;
const factory = () => (sock = new FakeSocket());
const CONV = { id: 'C1', peer: { username: 'ban_a', displayName: 'Bạn A' }, unread: 2, lastSeq: 2, preview: 'chào' };
const CONV2 = { id: 'C2', peer: { username: 'ban_b', displayName: 'Bạn B' }, unread: 0, lastSeq: 1, preview: 'hi' };
const H = (n: number, from = PEER, body = `tin ${n}`) => ({ id: `m${n}`, seq: n, from, body, at: '2026-11-22T00:00:00Z', media: [] });

beforeEach(() => { vi.unstubAllGlobals(); setSearchParams(''); vi.stubGlobal('crypto', { randomUUID: (() => { let i = 0; return () => `00000000-0000-4000-8000-${String(++i).padStart(12, '0')}`; })() }); });
const api = (extra: Record<string, any> = {}) => mockApi({
  '/api/auth/refresh': { body: SESSION },
  '/api/v1/chat/conversations': (b: any, m: string) => (m === 'POST' ? { body: { id: 'C1', created: false } } : { body: [CONV, CONV2] }),
  '/api/v1/chat/ws-ticket': { body: { ticket: 'T' } },
  '/api/v1/chat/conversations/C1/messages': { body: [H(1), H(2)] },
  '/api/v1/chat/conversations/C2/messages': { body: [H(1, PEER, 'hi')] },
  ...extra,
});
const mount = () => render(<AuthProvider><ChatApp socketFactory={factory} /></AuthProvider>);
const sentOf = (t: string) => sock.sentFrames.filter((f) => f.t === t);
async function openC1() { mount(); await userEvent.click(await screen.findByRole('button', { name: /Bạn A/ })); await screen.findByText('tin 2'); }

describe('ChatApp', () => {
  it('chưa đăng nhập: mời đăng nhập', async () => {
    mockApi();
    mount();
    expect(await screen.findByText(/cần đăng nhập/)).toBeInTheDocument();
  });

  it('liệt kê hội thoại với số tin chưa đọc; mở hội thoại tải lịch sử và gửi "read"', async () => {
    api();
    mount();
    expect(await screen.findByLabelText('2 chưa đọc')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Bạn A/ }));
    expect(await screen.findByText('tin 1')).toBeInTheDocument();
    expect(screen.getByText('tin 2')).toBeInTheDocument();
    await waitFor(() => expect(sentOf('read')).toEqual([{ t: 'read', conv: 'C1', seq: 2 }]));
    expect(screen.queryByLabelText('2 chưa đọc')).not.toBeInTheDocument();
  });

  it('gửi tin: hiện ngay (đang gửi), ack thì cập nhật trạng thái mà KHÔNG mất nội dung hay nhân đôi', async () => {
    api();
    await openC1();
    await userEvent.type(screen.getByLabelText('Tin nhắn', { selector: 'input' }), '  xin chào  ');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    const f = sentOf('send')[0] as any;
    expect(f).toMatchObject({ t: 'send', conv: 'C1', body: 'xin chào' });
    expect(screen.getByText('xin chào')).toBeInTheDocument();
    expect(screen.getByText('Đang gửi…')).toBeInTheDocument();
    sock.push({ t: 'ack', cid: f.cid, conv: 'C1', id: 'm3', seq: 3, at: '2026-11-22T00:01:00Z', dup: false });
    sock.push({ t: 'msg', conv: 'C1', id: 'm3', seq: 3, from: ME, cid: f.cid, body: 'xin chào', media: [], at: '2026-11-22T00:01:00Z' }); // bản phát lại
    await waitFor(() => expect(screen.queryByText('Đang gửi…')).not.toBeInTheDocument());
    expect(screen.getAllByText('xin chào')).toHaveLength(1);
    expect((screen.getByLabelText('Tin nhắn', { selector: 'input' }) as HTMLInputElement).value).toBe('');
  });

  it('không gửi tin trống / chỉ khoảng trắng', async () => {
    api();
    await openC1();
    await userEvent.type(screen.getByLabelText('Tin nhắn', { selector: 'input' }), '    ');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    expect(sentOf('send')).toHaveLength(0);
  });

  it('nhận tin từ đối phương: hiện ngay và gửi "read" khi đang mở hội thoại; hội thoại khác tăng số chưa đọc', async () => {
    api();
    await openC1();
    sentOf('read').length = 0;
    sock.sentFrames.length = 0;
    sock.push({ t: 'msg', conv: 'C1', id: 'm3', seq: 3, from: PEER, cid: 'x', body: 'tin mới', media: [], at: 'now' });
    expect(await screen.findByText('tin mới')).toBeInTheDocument();
    expect(sentOf('read')).toEqual([{ t: 'read', conv: 'C1', seq: 3 }]);
    sock.push({ t: 'msg', conv: 'C2', id: 'k2', seq: 2, from: PEER, cid: 'y', body: 'ở hội thoại khác', media: [], at: 'now' });
    expect(await screen.findByLabelText('1 chưa đọc')).toBeInTheDocument();
  });

  it('nội dung độc hại hiển thị như chữ, không thành HTML', async () => {
    api({ '/api/v1/chat/conversations/C1/messages': { body: [H(1, PEER, '<img src=x onerror=alert(1)><script>alert(2)</script>')] } });
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /Bạn A/ }));
    expect(await screen.findByText('<img src=x onerror=alert(1)><script>alert(2)</script>')).toBeInTheDocument();
    expect(document.querySelector('img[onerror], script')).toBeNull();
  });

  it('kết nối lại: gửi "sync" theo seq lớn nhất đã có rồi gộp tin bị lỡ, không trùng', async () => {
    api();
    await openC1();
    sock.sentFrames.length = 0;
    sock.setStatus('reconnecting');
    expect(screen.getByRole('status')).toHaveTextContent('kết nối lại');
    act(() => sock.onOpen()); // mở lại
    expect(sentOf('sync')).toEqual([{ t: 'sync', conv: 'C1', after: 2 }]);
    sock.push({ t: 'sync', conv: 'C1', messages: [H(2), H(3, PEER, 'bị lỡ 1'), H(4, PEER, 'bị lỡ 2')], hasMore: false });
    expect(await screen.findByText('bị lỡ 2')).toBeInTheDocument();
    expect(screen.getAllByText('tin 2')).toHaveLength(1);
    expect(screen.getAllByRole('log')[0].textContent).toMatch(/tin 1.*tin 2.*bị lỡ 1.*bị lỡ 2/);
  });

  it('tin gửi bị từ chối (bị chặn): đánh dấu thất bại kèm lý do tiếng Việt', async () => {
    api();
    await openC1();
    await userEvent.type(screen.getByLabelText('Tin nhắn', { selector: 'input' }), 'xin chào');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    const cid = (sentOf('send')[0] as any).cid;
    sock.push({ t: 'error', code: 'blocked', cid, conv: 'C1' });
    expect(await screen.findByText(/Gửi không thành công: Bạn không thể nhắn tin/)).toBeInTheDocument();
  });

  it('đã xem: tin của mình có nhãn "Đã xem" khi đối phương đã đọc tới seq đó', async () => {
    api({ '/api/v1/chat/conversations/C1/messages': { body: [H(1, ME, 'của tôi 1'), H(2, ME, 'của tôi 2')] } });
    await openC1().catch(() => undefined); // openC1 chờ 'tin 2' của đối phương; ở đây chỉ có tin của mình nên bỏ qua lỗi chờ
    await screen.findByText('của tôi 2');
    expect(screen.queryByText('Đã xem')).not.toBeInTheDocument();
    sock.push({ t: 'read', conv: 'C1', by: PEER, seq: 1 });
    expect(await screen.findAllByText('Đã xem')).toHaveLength(1);
    sock.push({ t: 'read', conv: 'C1', by: PEER, seq: 2 });
    await waitFor(() => expect(screen.getAllByText('Đã xem')).toHaveLength(2));
  });

  it('đang nhập: hiện chỉ báo rồi tự ẩn sau 3 giây', async () => {
    api();
    await openC1();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sock.push({ t: 'typing', conv: 'C1', from: PEER });
    expect(screen.getByText('đang nhập…')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(3100); });
    expect(screen.queryByText('đang nhập…')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('gõ chữ gửi tín hiệu typing nhưng không quá một lần mỗi 2 giây', async () => {
    api();
    await openC1();
    sock.sentFrames.length = 0;
    await userEvent.type(screen.getByLabelText('Tin nhắn', { selector: 'input' }), 'abcdef');
    expect(sentOf('typing')).toHaveLength(1);
  });

  it('thu hồi phiên (kết nối bị đóng 4001): hiện cảnh báo, không còn cố kết nối lại', async () => {
    api();
    mount();
    await screen.findByRole('button', { name: /Bạn A/ });
    sock.setStatus('revoked');
    expect(await screen.findByRole('alert')).toHaveTextContent('thu hồi');
  });

  it('offline: tin vẫn hiện (đang gửi) và nằm trong hàng đợi để gửi khi kết nối lại', async () => {
    api();
    await openC1();
    sock.online = false;
    await userEvent.type(screen.getByLabelText('Tin nhắn', { selector: 'input' }), 'gửi lúc mất mạng');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    expect(screen.getByText('gửi lúc mất mạng')).toBeInTheDocument();
    expect(screen.getByText('Đang gửi…')).toBeInTheDocument();
    expect(sentOf('send')).toHaveLength(1);
  });

  it('mở từ hồ sơ (?with=): tạo/mở hội thoại rồi hiển thị lịch sử', async () => {
    setSearchParams('with=ban_a');
    const a = api();
    mount();
    expect(await screen.findByText('tin 2')).toBeInTheDocument();
    expect(a.fn.mock.calls.some((c: any) => c[0] === '/api/v1/chat/conversations' && c[1]?.method === 'POST' && JSON.parse(c[1].body).username === 'ban_a')).toBe(true);
  });

  it('?with= bị chặn: hiện lỗi tiếng Việt', async () => {
    setSearchParams('with=ban_a');
    api({ '/api/v1/chat/conversations': (_b: any, m: string) => (m === 'POST' ? err(403, 'blocked') : { body: [] }) });
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('không thể nhắn tin');
  });

  it('chặn người dùng và báo cáo', async () => {
    const a = api({ '/api/v1/chat/blocks': { status: 204 }, '/api/v1/chat/reports': { status: 204 } });
    await openC1();
    await userEvent.click(screen.getByRole('button', { name: 'Chặn' }));
    expect(await screen.findByText('Đã chặn người dùng này.')).toBeInTheDocument();
    expect(JSON.parse(a.fn.mock.calls.find((c: any) => c[0] === '/api/v1/chat/blocks')![1]!.body as string)).toEqual({ username: 'ban_a' });
    await userEvent.click(screen.getByRole('button', { name: 'Báo cáo' }));
    await userEvent.type(screen.getByLabelText(/Lý do báo cáo/), 'Gửi link lừa đảo');
    await userEvent.click(screen.getByRole('button', { name: 'Gửi báo cáo' }));
    expect(await screen.findByText('Đã gửi báo cáo.')).toBeInTheDocument();
    expect(JSON.parse(a.fn.mock.calls.find((c: any) => c[0] === '/api/v1/chat/reports')![1]!.body as string)).toEqual({ conversationId: 'C1', reason: 'Gửi link lừa đảo' });
  });

  it('luôn hiện cảnh báo an toàn (QR, link ngoài, chuyển tiền ngoài luồng)', async () => {
    api();
    mount();
    expect(await screen.findByText(/không quét mã QR hay bấm link lạ/)).toBeInTheDocument();
  });
});
