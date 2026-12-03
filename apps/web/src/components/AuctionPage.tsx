'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { applyFrame, applySnapshot, clockOffset, formatCountdown, minNextBid, remainingMs, type LotView } from '@/lib/auction-state';
import { ChatSocket, type Frame } from '@/lib/chat-socket';
import { formatVnd } from '@/lib/format';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import type { SocketFactory } from './ChatApp';
import { PaymentPanel } from './PaymentPanel';

interface AuctionView {
  id: string; title: string; status: string; onlyL2: boolean; shippingFee: number;
  softClose: { windowSec: number; extSec: number; maxExt: number }; seller: { username: string; displayName: string } | null; lots: LotView[];
}
interface Bid { seq: number; amount: number; at: string; bidder: string; reputation?: { completed: number; bom: number; insufficient: boolean; bomRate: number | null } }
interface Confirm { id: string; amount: number }
const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? 'ws://localhost:3002/ws';
const code = (e: unknown) => (e instanceof ApiError ? e.code : undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function AuctionPage({ auctionId, socketFactory }: { auctionId: string; socketFactory?: SocketFactory }) {
  const { user, authedJson } = useAuth();
  const [auction, setAuction] = useState<AuctionView | null>(null);
  const [lots, setLots] = useState<LotView[]>([]);
  const [offset, setOffset] = useState(0);
  const [, setTick] = useState(0);
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offsetRef = useRef(0);
  const sock = useRef<ChatSocket | null>(null);

  const resync = useCallback(async () => {
    try {
      const snap = await authedJson<{ serverTime: number; lots: any[] }>('GET', `auctions/${auctionId}/state`);
      const off = clockOffset(snap.serverTime);
      offsetRef.current = off; setOffset(off);
      setLots((ls) => applySnapshot(ls, snap));
    } catch { /* lần sau thử lại */ }
  }, [authedJson, auctionId]);

  useEffect(() => {
    authedJson<AuctionView>('GET', `auctions/${auctionId}`).then((a) => { setAuction(a); setLots(a.lots); resync(); }, (e) => setError(errorText(code(e))));
  }, [authedJson, auctionId, resync]);

  // Đếm ngược mượt (4 lần/giây) và resync định kỳ phòng khi mất khung Pub/Sub.
  useEffect(() => {
    const a = setInterval(() => setTick((n) => n + 1), 250);
    const b = setInterval(() => { resync(); }, 15_000);
    return () => { clearInterval(a); clearInterval(b); };
  }, [resync]);

  // Realtime: đăng ký theo dõi TRƯỚC khi lấy snapshot để không hụt cập nhật xen giữa.
  useEffect(() => {
    if (!user) return;
    const getTicket = async () => (await authedJson<{ ticket: string }>('POST', 'chat/ws-ticket')).ticket;
    const s = socketFactory ? socketFactory({ getTicket }) : new ChatSocket({ getTicket, url: WS_URL, createWs: (u) => new WebSocket(u) as any });
    sock.current = s;
    s.onStatus = (st) => setLive(st === 'open');
    s.onOpen = () => { s.raw({ t: 'watch', auction: auctionId }); };
    s.onFrame = (f: Frame) => {
      if (f.t === 'watching') resync();
      else if (f.t === 'auction' && f.auction === auctionId) {
        if (typeof f.serverTime === 'number') { const off = clockOffset(f.serverTime); offsetRef.current = off; setOffset(off); }
        setLots((ls) => (f.lots as any[]).reduce((acc: LotView[], fr) => applyFrame(acc, fr), ls));
      }
    };
    s.start();
    return () => { s.raw({ t: 'unwatch', auction: auctionId }); s.stop(); };
  }, [user, authedJson, socketFactory, auctionId, resync]);

  if (error) return <p role="alert" className="error">{error}</p>;
  if (!auction) return null;
  return (
    <article className="market stack">
      <h1>{auction.title}</h1>
      <p className="hint">{auction.seller && `${t.market.seller}: @${auction.seller.username}`} · {t.auction.shipping}: {formatVnd(auction.shippingFee)}</p>
      {auction.onlyL2 && <p className="hint">{t.auction.onlyL2}</p>}
      {auction.softClose.windowSec > 0 && <p className="hint">{t.auction.softClose}</p>}
      {!live && user && <p role="status" className="hint">{t.auction.connectionLost}</p>}
      {user && auction.status !== 'live' && auction.status !== 'scheduled' && lots.every((l) => l.status === 'closed') && <PaymentPanel auctionId={auction.id} />}
      <div className="stack">{lots.map((l) => <LotCard key={l.id} lot={l} offset={offset} auctionId={auction.id} isSeller={user?.username === auction.seller?.username} />)}</div>
    </article>
  );
}

function LotCard({ lot, offset, auctionId, isSeller }: { lot: LotView; offset: number; auctionId: string; isSeller: boolean }) {
  const { user, authedJson } = useAuth();
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [bids, setBids] = useState<Bid[] | null>(null);
  const [busy, setBusy] = useState(false);
  const remaining = remainingMs(lot.endsAt, offset);
  const open = lot.status === 'live' && remaining > 0;
  const min = minNextBid(lot);

  // Luồng giá hiển thị như bình luận dưới một bài viết: tải ngay và tải lại mỗi khi có giá mới (realtime cập nhật lot).
  useEffect(() => { void loadBids(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [lot.id, lot.bidCount, lot.price]);

  async function loadBids() { try { const r = await authedJson<Bid[]>('GET', `auctions/lots/${lot.id}/bids?limit=50`); if (Array.isArray(r)) setBids(r); } catch { /* bỏ qua */ } }

  async function bid(value: number) {
    setBusy(true); setMsg({});
    const clientBidId = crypto.randomUUID(); // cùng mã khi thử lại => server không tạo hai bid
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await authedJson<{ price: number; extended: boolean }>('POST', `auctions/lots/${lot.id}/bids`, { amount: value, clientBidId });
          setMsg({ ok: `${t.auction.placed}${r.extended ? ` (${t.auction.extended})` : ''}` });
          setAmount('');
          void loadBids();
          return;
        } catch (e) { if (code(e) === 'busy' && attempt < 2) { await sleep(1000); continue; } throw e; }
      }
    } catch (e) {
      const c = code(e);
      setMsg({ error: c === 'bid_too_low' ? `${errorText(c)} (${formatVnd(min)})` : errorText(c) });
    } finally { setBusy(false); }
  }

  async function submitBid(ev: FormEvent) {
    ev.preventDefault();
    const v = Number(amount.replace(/[.,\s]/g, ''));
    if (!Number.isInteger(v) || v < 1000) return setMsg({ error: errorText('invalid_amount') });
    await bid(v);
  }

  async function submitComment(ev: FormEvent) {
    ev.preventDefault();
    const text = comment.trim();
    if (!text) return;
    setMsg({}); setConfirm(null);
    try {
      const r = await authedJson<{ bid?: { price: number }; needsConfirm?: Confirm; bidError?: { code: string } }>('POST', `auctions/lots/${lot.id}/comments`, { text });
      setComment('');
      if (r.bid) setMsg({ ok: t.auction.placed });
      else if (r.needsConfirm) setConfirm(r.needsConfirm);
      else if (r.bidError) setMsg({ error: errorText(r.bidError.code) });
    } catch (e) { setMsg({ error: errorText(code(e)) }); }
  }

  async function doConfirm() {
    if (!confirm) return;
    try { await authedJson('POST', `auctions/confirmations/${confirm.id}/confirm`); setMsg({ ok: t.auction.placed }); } catch (e) { setMsg({ error: errorText(code(e)) }); }
    setConfirm(null);
  }

  const statusText = lot.status === 'closed' ? (lot.outcome === 'sold' ? `${t.auction.sold}${lot.winner ? ` · ${t.auction.winner}: ${lot.winner}` : ''}` : t.auction.noWinner)
    : lot.status === 'closing' ? t.auction.closing : open ? `${t.auction.endsIn} ${formatCountdown(remaining)}` : t.auction.ended;
  // Cao → thấp theo giá; cùng giá thì người đặt trước xếp trước.
  const sorted = bids ? [...bids].sort((a, b) => b.amount - a.amount || a.seq - b.seq) : null;

  return (
    <section className="item" aria-label={`${t.auction.lot} ${lot.position}`}>
      <div className="row">
        {lot.thumbUrl && <img src={lot.thumbUrl} alt={lot.card.name} width={72} />}
        <div>
          <h2>{t.auction.lot} {lot.position}: {lot.card.name}</h2>
          <span className="hint">{lot.condition} · {t.auction.startPrice}: {formatVnd(lot.startPrice)} · {t.auction.step}: {formatVnd(lot.step)}</span>
        </div>
      </div>
      <p><strong className="price" data-testid={`price-${lot.position}`}>{lot.leader || lot.price > 0 ? formatVnd(lot.price) : t.auction.noBids}</strong>{lot.leader && <span className="hint"> · {t.auction.leader}: {lot.leader}</span>}</p>
      <p data-testid={`status-${lot.position}`} className={open ? '' : 'hint'}>{statusText}</p>

      {open && user && !isSeller && (
        <>
          <form onSubmit={submitBid} className="row">
            <input aria-label={`${t.auction.bidAmount} ${lot.position}`} inputMode="numeric" placeholder={String(min)} value={amount} onChange={(e) => setAmount(e.target.value)} />
            <button className="btn" disabled={busy}>{t.auction.bidBtn}</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => bid(min)}>{t.auction.quick} {formatVnd(min)}</button>
          </form>
          <form onSubmit={submitComment} className="row">
            <input aria-label={`Comment ${lot.position}`} placeholder={t.auction.commentPlaceholder} maxLength={200} value={comment} onChange={(e) => setComment(e.target.value)} />
            <button className="btn btn-secondary">{t.auction.commentBtn}</button>
          </form>
        </>
      )}
      {confirm && (
        <div role="alertdialog" aria-label={t.auction.confirmTitle} className="item">
          <p>{t.auction.confirmAsk} <strong>{formatVnd(confirm.amount)}</strong>?</p>
          <div className="row"><button className="btn" onClick={doConfirm}>{t.auction.confirmYes}</button><button className="btn btn-secondary" onClick={() => setConfirm(null)}>{t.auction.confirmNo}</button></div>
        </div>
      )}
      {msg.error && <p role="alert" className="error">{msg.error}</p>}
      {msg.ok && <p role="status">{msg.ok}</p>}

      <section aria-label={t.auction.threadTitle} className="thread">
        <h3>{t.auction.threadTitle}{sorted ? ` (${sorted.length})` : ''}</h3>
        {sorted && sorted.length === 0 && <p className="hint">{t.auction.noBids}</p>}
        <ul className="thread-list">
          {(sorted ?? []).map((b, i) => (
            <li key={b.seq} className="thread-item" data-testid="bid-comment">
              <span className="avatar" aria-hidden="true">{b.bidder.replace(/^@/, '').charAt(0).toUpperCase()}</span>
              <div className="thread-body">
                <div className="thread-head">
                  <strong>{b.bidder}</strong>
                  {i === 0 && (lot.status !== 'closed' || lot.outcome === 'sold') && <span className="badge">{lot.status === 'closed' ? t.auction.winner : t.auction.leader}</span>}
                  <span className="hint">{new Date(b.at).toLocaleString('vi-VN')}</span>
                </div>
                <p className="thread-price">{formatVnd(b.amount)}</p>
                {b.reputation && <span className="hint">{b.reputation.completed} ✓ · {b.reputation.insufficient || b.reputation.bomRate === null ? t.rep.insufficient : `${t.rep.bomRate} ${(b.reputation.bomRate * 100).toFixed(0)}%`}</span>}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}
