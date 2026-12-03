'use client';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { ChatSocket, type Frame, type Status } from '@/lib/chat-socket';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { ImageUpload } from './ImageUpload';

interface Conv { id: string; peer: { username: string; displayName: string }; unread: number; lastSeq: number; preview: string }
interface Msg { key: string; id?: string; seq?: number; from: string; body: string; at?: string; media: { id: string; thumbUrl: string | null }[]; state: 'sent' | 'sending' | 'failed'; error?: string }
const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? 'ws://localhost:3002/ws';
const MAX_BODY = 2000;
const code = (e: unknown) => (e instanceof ApiError ? e.code : undefined);

export type SocketFactory = (deps: { getTicket(): Promise<string> }) => ChatSocket;

export function ChatApp({ socketFactory }: { socketFactory?: SocketFactory }) {
  const { user, loading, authedJson } = useAuth();
  const params = useSearchParams();
  const [convs, setConvs] = useState<Conv[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Record<string, Msg[]>>({});
  const [peerRead, setPeerRead] = useState<Record<string, number>>({});
  const [typingConv, setTypingConv] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<{ id: string; thumb: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const sock = useRef<ChatSocket | null>(null);
  const activeRef = useRef<string | null>(null);
  const lastSeq = useRef<Record<string, number>>({});
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSent = useRef(0);
  activeRef.current = active;
  const me = user?.id;

  const merge = useCallback((conv: string, incoming: Msg[]) => {
    setMsgs((prev) => {
      const list = [...(prev[conv] ?? [])];
      for (const m of incoming) {
        const i = list.findIndex((x) => (m.id && x.id === m.id) || x.key === m.key);
        if (i >= 0) list[i] = { ...list[i], ...m }; else list.push(m);
      }
      list.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
      return { ...prev, [conv]: list };
    });
    for (const m of incoming) if (m.seq) lastSeq.current[conv] = Math.max(lastSeq.current[conv] ?? 0, m.seq);
  }, []);

  const loadConvs = useCallback(() => authedJson<Conv[]>('GET', 'chat/conversations').then(setConvs, (e) => setError(errorText(code(e)))), [authedJson]);

  const markRead = useCallback((conv: string) => {
    const seq = lastSeq.current[conv];
    if (seq) sock.current?.raw({ t: 'read', conv, seq });
    setConvs((cs) => cs.map((c) => (c.id === conv ? { ...c, unread: 0 } : c)));
  }, []);

  const select = useCallback(async (id: string) => {
    setActive(id); setError(null); setNotice(null); setReporting(false);
    try {
      const h = await authedJson<{ id: string; seq: number; from: string; body: string; at: string; media: Msg['media'] }[]>('GET', `chat/conversations/${id}/messages?limit=50`);
      merge(id, h.map((m) => ({ key: m.id, id: m.id, seq: m.seq, from: m.from, body: m.body, at: m.at, media: m.media, state: 'sent' as const })));
      markRead(id);
    } catch (e) { setError(errorText(code(e))); }
  }, [authedJson, merge, markRead]);

  // Kết nối WebSocket (một lần); bù tin sau mỗi lần mở lại.
  useEffect(() => {
    if (!user) return;
    const getTicket = async () => (await authedJson<{ ticket: string }>('POST', 'chat/ws-ticket')).ticket;
    const s = socketFactory ? socketFactory({ getTicket }) : new ChatSocket({ getTicket, url: WS_URL, createWs: (u) => new WebSocket(u) as any });
    sock.current = s;
    s.onStatus = setStatus;
    s.onOpen = () => { for (const [conv, seq] of Object.entries(lastSeq.current)) s.raw({ t: 'sync', conv, after: seq }); };
    s.onFrame = (f: Frame) => {
      if (f.t === 'ack') {
        // Chỉ cập nhật id/seq/trạng thái của tin đã gửi lạc quan; không đụng tới nội dung.
        setMsgs((prev) => ({ ...prev, [f.conv]: (prev[f.conv] ?? []).map((m) => (m.key === f.cid ? { ...m, id: f.id, seq: f.seq, at: f.at, state: 'sent' as const, error: undefined } : m)) }));
        lastSeq.current[f.conv] = Math.max(lastSeq.current[f.conv] ?? 0, f.seq);
      }
      else if (f.t === 'msg') {
        merge(f.conv, [{ key: f.cid ?? f.id, id: f.id, seq: f.seq, from: f.from, body: f.body, at: f.at, media: f.media ?? [], state: 'sent' }]);
        if (f.from !== me) {
          if (activeRef.current === f.conv) markRead(f.conv);
          else setConvs((cs) => (cs.some((c) => c.id === f.conv) ? cs.map((c) => (c.id === f.conv ? { ...c, unread: c.unread + 1, preview: f.body } : c)) : (loadConvs(), cs)));
        }
      } else if (f.t === 'sync') merge(f.conv, f.messages.map((m: any) => ({ key: m.id, id: m.id, seq: m.seq, from: m.from, body: m.body, at: m.at, media: m.media, state: 'sent' as const })));
      else if (f.t === 'read') setPeerRead((r) => ({ ...r, [f.conv]: Math.max(r[f.conv] ?? 0, f.seq) }));
      else if (f.t === 'typing') {
        setTypingConv(f.conv);
        if (typingTimer.current) clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => setTypingConv(null), 3000);
      } else if (f.t === 'error' && f.cid) {
        setMsgs((prev) => ({ ...prev, [f.conv]: (prev[f.conv] ?? []).map((m) => (m.key === f.cid ? { ...m, state: 'failed' as const, error: errorText(f.code) } : m)) }));
      }
    };
    s.start();
    return () => { s.stop(); if (typingTimer.current) clearTimeout(typingTimer.current); };
  }, [user, authedJson, socketFactory, merge, markRead, loadConvs, me]);

  useEffect(() => { if (user) loadConvs(); }, [user, loadConvs]);

  // /chat?with=<username>: mở (hoặc tạo) hội thoại rồi chọn.
  const withUser = params.get('with');
  useEffect(() => {
    if (!user || !withUser) return;
    authedJson<{ id: string }>('POST', 'chat/conversations', { username: withUser }).then(
      (r) => { loadConvs(); select(r.id); },
      (e) => setError(errorText(code(e))),
    );
  }, [user, withUser, authedJson, loadConvs, select]);

  const peer = useMemo(() => convs.find((c) => c.id === active)?.peer ?? (withUser && active ? { username: withUser, displayName: withUser } : null), [convs, active, withUser]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;

  function submit(ev: FormEvent) {
    ev.preventDefault();
    const body = text.trim();
    if (!active || (!body && !attachments.length) || body.length > MAX_BODY) return;
    const cid = crypto.randomUUID();
    merge(active, [{ key: cid, from: me!, body, media: attachments.map((a) => ({ id: a.id, thumbUrl: a.thumb })), state: 'sending' }]);
    const frame = { t: 'send', conv: active, cid, ...(body ? { body } : {}), ...(attachments.length ? { media: attachments.map((a) => a.id) } : {}) };
    if (!sock.current?.sendMessage(frame)) { /* offline: giữ trong hàng đợi, tự gửi khi kết nối lại */ }
    setText(''); setAttachments([]);
  }

  function onType(v: string) {
    setText(v);
    const now = Date.now();
    if (active && v && now - lastTypingSent.current > 2000) { lastTypingSent.current = now; sock.current?.raw({ t: 'typing', conv: active }); }
  }

  async function block() {
    if (!peer) return;
    try { await authedJson('POST', 'chat/blocks', { username: peer.username }); setNotice(t.chat.blocked); } catch (e) { setError(errorText(code(e))); }
  }
  async function report(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const reason = String(new FormData(ev.currentTarget).get('reason') ?? '').trim();
    if (reason.length < 5 || !active) return setError(errorText('validation_failed'));
    try { await authedJson('POST', 'chat/reports', { conversationId: active, reason }); setNotice(t.chat.reportSent); setReporting(false); } catch (e) { setError(errorText(code(e))); }
  }

  const list = active ? msgs[active] ?? [] : [];
  const ownLastSeen = peerRead[active ?? ''] ?? 0;
  return (
    <div className="chat" aria-label={t.chat.title}>
      <aside>
        <h1>{t.chat.title}</h1>
        {convs.length === 0 ? <p className="hint">{t.chat.empty}</p> : (
          <ul className="chat-list">
            {convs.map((c) => (
              <li key={c.id}>
                <button type="button" aria-current={c.id === active} onClick={() => select(c.id)}>
                  <strong>{c.peer.displayName}</strong>{c.unread > 0 && <span className="unread-badge" aria-label={`${c.unread} ${t.chat.unread}`}>{c.unread}</span>}
                  <span className="hint block">{c.preview}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <section className="thread" aria-label={peer ? `@${peer.username}` : t.chat.title}>
        {status === 'revoked' ? <p role="alert" className="error">{t.chat.revoked}</p>
          : status !== 'open' && <p role="status" className="hint">{status === 'connecting' ? t.chat.connecting : t.chat.reconnecting}</p>}
        {error && <p role="alert" className="error">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {!active ? <p className="hint">{t.chat.pick}</p> : (
          <>
            <div className="row">
              <strong>{peer?.displayName}</strong>
              <button type="button" className="link" onClick={block}>{t.chat.block}</button>
              <button type="button" className="link" onClick={() => setReporting((v) => !v)}>{t.chat.report}</button>
              {typingConv === active && <span className="hint">{t.chat.typing}</span>}
            </div>
            {reporting && (
              <form onSubmit={report} className="row">
                <input name="reason" aria-label={t.chat.reportReason} maxLength={1000} />
                <button className="btn btn-secondary">{t.chat.reportSend}</button>
              </form>
            )}
            <div className="msgs" role="log" aria-label={t.chat.message}>
              {list.map((m) => (
                <div key={m.key} className={`msg${m.from === me ? ' mine' : ''}`}>
                  {m.body}
                  {m.media.map((x) => x.thumbUrl && <img key={x.id} src={x.thumbUrl} alt="" width={120} />)}
                  <small>
                    {m.state === 'sending' && t.chat.sending}
                    {m.state === 'failed' && `${t.chat.failed}: ${m.error ?? ''}`}
                    {m.state === 'sent' && m.from === me && m.seq !== undefined && m.seq <= ownLastSeen && t.chat.seen}
                  </small>
                </div>
              ))}
            </div>
            <form onSubmit={submit} className="stack">
              <div className="gallery">{attachments.map((a) => <img key={a.id} src={a.thumb} alt="" width={64} />)}</div>
              {attachments.length < 4 && <ImageUpload purpose="chat" label={t.chat.attach} onUploaded={(m) => setAttachments((as) => [...as, { id: m.id, thumb: m.thumbUrl ?? m.url }])} />}
              <div className="row">
                <input aria-label={t.chat.message} placeholder={t.chat.placeholder} value={text} maxLength={MAX_BODY} onChange={(e) => onType(e.target.value)} style={{ flex: 1 }} />
                <button className="btn">{t.chat.send}</button>
              </div>
            </form>
          </>
        )}
        <p className="safety">{t.chat.safety}</p>
      </section>
    </div>
  );
}
