'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { CONDITIONS } from '@/lib/condition';
import { ListingTile, type TileItem } from './ListingTile';

interface Page { items: TileItem[]; nextCursor: string | null }

/** Tìm kiếm công khai (không cần đăng nhập). `seller` cố định khi nhúng vào trang người bán. */
export function ListingSearch({ seller }: { seller?: string }) {
  const { authedJson } = useAuth();
  const [form, setForm] = useState({ q: '', type: '', rarity: '', condition: '', minPrice: '', maxPrice: '', sort: 'new' });
  const [items, setItems] = useState<TileItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const applied = useRef(form);

  const run = useCallback(async (f: typeof form, after?: string) => {
    setBusy(true); setError(null);
    const qs = new URLSearchParams({ sort: f.sort, limit: '20' });
    for (const k of ['q', 'type', 'rarity', 'condition', 'minPrice', 'maxPrice'] as const) if (f[k].trim()) qs.set(k, f[k].trim());
    if (seller) qs.set('seller', seller);
    if (after) qs.set('cursor', after);
    try {
      const page = await authedJson<Page>('GET', `listings?${qs}`);
      setItems((prev) => (after && prev ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (e) { setError(errorText(e instanceof ApiError ? e.code : undefined)); }
    finally { setBusy(false); }
  }, [authedJson, seller]);

  useEffect(() => { run(applied.current); }, [run]);
  const submit = (ev: FormEvent) => { ev.preventDefault(); applied.current = form; return run(form); };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="market stack">
      <form onSubmit={submit} className="filters" aria-label={t.market.title}>
        <label>{t.market.search}<input value={form.q} maxLength={80} onChange={set('q')} /></label>
        <label>{t.market.type}
          <select value={form.type} onChange={set('type')}>
            <option value="">{t.market.all}</option>
            {Object.entries(t.market.types).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>{t.market.rarity}<input value={form.rarity} maxLength={60} onChange={set('rarity')} /></label>
        <label>{t.market.condition}
          <select value={form.condition} onChange={set('condition')}>
            <option value="">{t.market.all}</option>
            {CONDITIONS.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
          </select>
        </label>
        <label>{t.market.minPrice}<input inputMode="numeric" value={form.minPrice} onChange={set('minPrice')} /></label>
        <label>{t.market.maxPrice}<input inputMode="numeric" value={form.maxPrice} onChange={set('maxPrice')} /></label>
        <label>{t.market.sort}
          <select value={form.sort} onChange={set('sort')}>
            {Object.entries(t.market.sorts).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <button className="btn" disabled={busy}>{t.market.searchBtn}</button>
      </form>
      {error && <p role="alert" className="error">{error}</p>}
      {items && (items.length === 0 ? <p className="hint">{t.market.empty}</p> : <ul className="grid">{items.map((i) => <ListingTile key={i.id} item={i} />)}</ul>)}
      {cursor && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run(applied.current, cursor)}>{t.market.loadMore}</button>}
    </div>
  );
}
