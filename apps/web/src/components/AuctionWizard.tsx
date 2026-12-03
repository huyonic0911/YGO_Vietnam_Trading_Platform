'use client';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { formatVnd } from '@/lib/format';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

interface Draft { id: string; price: number; title?: string; card: { name_en: string } | null; condition: string }
interface Picked { startPrice: string; step: string }
const code = (e: unknown) => (e instanceof ApiError ? e.code : undefined);
const num = (s: string) => Number(s.replace(/[.,\s]/g, ''));
const pad = (n: number) => String(n).padStart(2, '0');
/** Giá trị mặc định cho <input type="datetime-local"> theo giờ địa phương. */
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function AuctionWizard() {
  const { user, loading, authedJson } = useAuth();
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [picked, setPicked] = useState<Record<string, Picked>>({});
  const [form, setForm] = useState({ title: '', startsAt: '', endsAt: localInput(new Date(Date.now() + 86_400_000)), windowSec: '120', extSec: '120', maxExt: '10', shippingFee: '0', bank: '', holder: '', account: '' });
  const [onlyL2, setOnlyL2] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needL2, setNeedL2] = useState(false);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (user) authedJson<{ items: Draft[] }>('GET', 'me/listings?status=draft&limit=50').then((r) => setDrafts(r.items), (e) => setError(errorText(code(e))));
  }, [user, authedJson]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin}</p>;

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const toggle = (d: Draft) => setPicked((p) => { const n = { ...p }; if (n[d.id]) delete n[d.id]; else n[d.id] = { startPrice: String(Math.max(1000, d.price)), step: '10000' }; return n; });

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setError(null); setNeedL2(false);
    const lots = Object.entries(picked).map(([listingId, p]) => ({ listingId, startPrice: num(p.startPrice), step: num(p.step) }));
    if (!lots.length || lots.some((l) => !Number.isInteger(l.startPrice) || l.startPrice < 1000 || !Number.isInteger(l.step) || l.step < 1000)) return setError(t.auction.need);
    if (!form.title.trim()) return setError(errorText('validation_failed'));
    const maxExt = Number(form.maxExt);
    if (!Number.isInteger(maxExt) || maxExt < 0 || maxExt > 10) return setError(errorText('invalid_schedule'));
    const endsAt = new Date(form.endsAt);
    const startsAt = form.startsAt ? new Date(form.startsAt) : null;
    if (Number.isNaN(endsAt.getTime()) || (startsAt && Number.isNaN(startsAt.getTime()))) return setError(errorText('invalid_schedule'));
    const hasPay = form.bank.trim() || form.holder.trim() || form.account.trim();
    setBusy(true);
    try {
      const r = await authedJson<{ id: string }>('POST', 'auctions', {
        title: form.title.trim(), endsAt: endsAt.toISOString(), ...(startsAt ? { startsAt: startsAt.toISOString() } : {}),
        softClose: { windowSec: Number(form.windowSec), extSec: Number(form.extSec), maxExt }, onlyL2, shippingFee: num(form.shippingFee) || 0, lots,
        ...(hasPay ? { payment: { bank: form.bank.trim(), holder: form.holder.trim(), account: form.account.trim() } } : {}),
      });
      setCreatedId(r.id);
    } catch (e) {
      if (code(e) === 'trust_level_required') setNeedL2(true); else setError(errorText(code(e)));
    } finally { setBusy(false); }
  }

  if (createdId) return <div className="stack"><p role="status">{t.auction.created}</p><Link href={`/auctions/${createdId}`}>{t.auction.title}</Link></div>;

  return (
    <form onSubmit={submit} className="stack" aria-labelledby="wiz-title">
      <h1 id="wiz-title">{t.auction.newTitle}</h1>
      <fieldset>
        <legend>{t.auction.pickListings}</legend>
        {drafts && drafts.length === 0 && <p className="hint">{t.auction.noDrafts} <Link href="/sell">{t.auction.createDraft}</Link></p>}
        {(drafts ?? []).map((d) => (
          <div key={d.id} className="stack">
            <label className="check"><input type="checkbox" checked={!!picked[d.id]} onChange={() => toggle(d)} /> {d.title || d.card?.name_en} · {d.condition} · {formatVnd(d.price)}</label>
            {picked[d.id] && (
              <div className="row">
                <label>{t.auction.startPrice}<input aria-label={`${t.auction.startPrice} ${d.title || d.card?.name_en}`} inputMode="numeric" value={picked[d.id].startPrice} onChange={(e) => setPicked({ ...picked, [d.id]: { ...picked[d.id], startPrice: e.target.value } })} /></label>
                <label>{t.auction.step}<input aria-label={`${t.auction.step} ${d.title || d.card?.name_en}`} inputMode="numeric" value={picked[d.id].step} onChange={(e) => setPicked({ ...picked, [d.id]: { ...picked[d.id], step: e.target.value } })} /></label>
              </div>
            )}
          </div>
        ))}
      </fieldset>

      <label>{t.auction.titleField}<input value={form.title} maxLength={100} onChange={set('title')} /></label>
      <div className="row">
        <label>{t.auction.startsAt}<input type="datetime-local" value={form.startsAt} onChange={set('startsAt')} /></label>
        <label>{t.auction.endsAt}<input type="datetime-local" value={form.endsAt} onChange={set('endsAt')} /></label>
      </div>
      <div className="row">
        <label>{t.auction.windowSec}<input inputMode="numeric" value={form.windowSec} onChange={set('windowSec')} /></label>
        <label>{t.auction.extSec}<input inputMode="numeric" value={form.extSec} onChange={set('extSec')} /></label>
        <label>{t.auction.maxExt}<input inputMode="numeric" value={form.maxExt} onChange={set('maxExt')} /></label>
      </div>
      <label className="check"><input type="checkbox" checked={onlyL2} onChange={(e) => setOnlyL2(e.target.checked)} /> {t.auction.onlyL2Field}</label>
      <label>{t.auction.shippingField}<input inputMode="numeric" value={form.shippingFee} onChange={set('shippingFee')} /></label>
      <fieldset>
        <legend>{t.auction.paymentOptional}</legend>
        <label>{t.auction.bankField}<input value={form.bank} maxLength={60} onChange={set('bank')} /></label>
        <label>{t.auction.holderField}<input value={form.holder} maxLength={100} onChange={set('holder')} /></label>
        <label>{t.auction.accountField}<input inputMode="numeric" value={form.account} maxLength={30} onChange={set('account')} /></label>
      </fieldset>
      {error && <p role="alert" className="error">{error}</p>}
      {needL2 && <p role="alert">{t.sell.needL2} <Link href="/settings/trust">{t.sell.needL2Link}</Link></p>}
      <button className="btn" disabled={busy}>{t.auction.create}</button>
    </form>
  );
}
