'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { formatVnd } from '@/lib/format';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { ReportButton } from './ReportButton';

interface Deal {
  id: string; groupId: string; status: string; role: 'buyer' | 'seller'; amount: number; shippingFee: number | null;
  buyerConfirmedAt: string | null; sellerConfirmedAt: string | null; confirmDeadline: string | null; completedAt: string | null;
  report: { byMe: boolean; reason: string; respondBy: string; response: string | null } | null; events: { type: string; byMe: boolean; at: string }[];
}
interface Rating { byMe: boolean; ratedRole: string; score: number; comment: string }
const code = (e: unknown) => (e instanceof ApiError ? e.code : undefined);

/** Màn hình giao dịch: hai bên xác nhận, báo bom/phản hồi, đề nghị hủy, đánh giá. Mọi hành động đều được server kiểm tra lại. */
export function DealPage({ id }: { id: string }) {
  const { user, loading, authedJson } = useAuth();
  const [d, setD] = useState<Deal | null>(null);
  const [ratings, setRatings] = useState<Rating[]>([]);
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const [reporting, setReporting] = useState(false);
  const load = useCallback(async () => {
    try {
      const deal = await authedJson<Deal>('GET', `deals/${id}`);
      setD(deal);
      if (deal.status === 'completed') setRatings(await authedJson<Rating[]>('GET', `deals/${id}/ratings`));
    } catch (e) { setMsg({ error: errorText(code(e)) }); }
  }, [authedJson, id]);
  useEffect(() => { if (user) load(); }, [user, load]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;
  if (!d) return msg.error ? <p role="alert" className="error">{msg.error}</p> : null;

  const act = async (path: string, body?: unknown, ok?: string) => {
    setMsg({});
    try { await authedJson('POST', `deals/${id}/${path}`, body); setMsg({ ok }); setReporting(false); await load(); } catch (e) { setMsg({ error: errorText(code(e)) }); }
  };
  const mine = d.role === 'buyer' ? d.buyerConfirmedAt : d.sellerConfirmedAt;
  const cancelRequestedByMe = d.events.some((e) => e.type === 'cancel_requested' && e.byMe);
  const cancelRequestedByPeer = d.events.some((e) => e.type === 'cancel_requested' && !e.byMe);
  const iRated = ratings.some((r) => r.byMe);

  async function onReport(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const reason = String(new FormData(ev.currentTarget).get('reason') ?? '').trim();
    if (reason.length < 10) return setMsg({ error: errorText('validation_failed') });
    await act('report', { reason });
  }
  async function onRespond(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const text = String(new FormData(ev.currentTarget).get('text') ?? '').trim();
    if (text.length < 5) return setMsg({ error: errorText('validation_failed') });
    await act('respond', { text });
  }
  async function onRate(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const fd = new FormData(ev.currentTarget);
    const comment = String(fd.get('comment') ?? '').trim();
    await act('ratings', { score: Number(fd.get('score')), ...(comment ? { comment } : {}) }, t.deal.rated);
  }

  return (
    <article className="stack">
      <h1>{t.deal.dealTitle}</h1>
      <p><span className="badge">{t.deal.dealStatuses[d.status] ?? d.status}</span> · {d.role === 'buyer' ? t.deal.asBuyer : t.deal.asSeller} · {formatVnd(d.amount)}{d.shippingFee !== null && ` + ${formatVnd(d.shippingFee)}`}</p>
      <p><Link href={`/holdings/${d.groupId}`}>{t.deal.holdingTitle}</Link></p>

      {d.status === 'open' && (
        <section className="item stack" aria-label={t.deal.confirmBuyer}>
          {mine ? <p role="status">{t.deal.confirmedByMe}</p> : <button className="btn" onClick={() => act('confirm')}>{d.role === 'buyer' ? t.deal.confirmBuyer : t.deal.confirmSeller}</button>}
          {d.confirmDeadline && <p className="hint">{t.deal.deadline}: {new Date(d.confirmDeadline).toLocaleDateString('vi-VN')}</p>}
          <div className="row">
            {cancelRequestedByMe ? <span className="hint">{t.deal.cancelPending}</span> : <button className="btn btn-secondary" onClick={() => act('cancel')}>{cancelRequestedByPeer ? t.deal.cancelAccept : t.deal.cancelAsk}</button>}
            <button className="link" onClick={() => setReporting((v) => !v)}>{t.deal.reportBom}</button>
          </div>
          {reporting && <form onSubmit={onReport} className="stack"><label>{t.deal.reportReason}<textarea name="reason" rows={3} maxLength={500} /></label><button className="btn btn-secondary">{t.deal.reportSend}</button></form>}
        </section>
      )}

      {d.report && ['bom_reported', 'disputed'].includes(d.status) && (
        <section className="item stack" aria-label={t.deal.reportBom}>
          <p role="status">{d.report.byMe ? t.deal.reportedByMe : t.deal.reportedAgainstMe}</p>
          <p className="prewrap">{d.report.reason}</p>
          {d.status === 'bom_reported' && <p className="hint">{t.deal.respondBy}: {new Date(d.report.respondBy).toLocaleString('vi-VN')}</p>}
          {d.report.response && <p className="prewrap hint">{d.report.response}</p>}
          {d.status === 'bom_reported' && !d.report.byMe && <form onSubmit={onRespond} className="stack"><label>{t.deal.respondText}<textarea name="text" rows={3} maxLength={1000} /></label><button className="btn">{t.deal.respond}</button></form>}
        </section>
      )}

      {d.status === 'completed' && (
        <section className="stack" aria-label={t.deal.ratings}>
          <h2>{t.deal.ratings}</h2>
          {ratings.map((r, i) => <p key={i}>{r.byMe ? 'Bạn' : 'Đối tác'} → {r.ratedRole === 'seller' ? t.deal.asSeller : t.deal.asBuyer}: ★ {r.score}{r.comment && ` — ${r.comment}`}</p>)}
          {!iRated && <form onSubmit={onRate} className="stack"><label>{t.deal.score}<select name="score" defaultValue="5">{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n}</option>)}</select></label><label>{t.deal.comment}<textarea name="comment" rows={2} maxLength={500} /></label><button className="btn">{t.deal.rateSend}</button></form>}
        </section>
      )}

      <section aria-label={t.deal.timeline}>
        <h2>{t.deal.timeline}</h2>
        <ol>{d.events.map((e, i) => <li key={i}>{t.deal.events[e.type] ?? e.type} <span className="hint">· {new Date(e.at).toLocaleString('vi-VN')}</span></li>)}</ol>
      </section>
      {msg.error && <p role="alert" className="error">{msg.error}</p>}
      {msg.ok && <p role="status">{msg.ok}</p>}
      <ReportButton targetType="deal" targetId={d.id} />
    </article>
  );
}
