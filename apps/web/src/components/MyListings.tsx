'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { formatVnd } from '@/lib/format';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { ConditionBadge } from './ConditionBadge';
import { CardFan } from './CardFan';
import { ZoomableImage } from './ImageViewer';
import { useToast } from './Toast';

type Status = 'active' | 'sold';
interface Photo { mediaId: string; url: string | null; thumbUrl: string | null }
interface Row {
  id: string; status: Status; channel?: 'fixed' | 'auction' | null; price: number; condition: string; origin?: string;
  title?: string; note?: string; card: { name_en: string } | null; photos?: Photo[]; createdAt?: string; publishedAt?: string | null;
}
interface Page { items: Row[]; nextCursor: string | null }
const FILTERS = ['active', 'sold'] as const;
type Filter = (typeof FILTERS)[number];
const code = (e: unknown) => (e instanceof ApiError ? e.code : undefined);
const MAX_THUMBS = 4;

/** Phần mô tả sau dòng đầu (dòng đầu đã là tên hiển thị của tin). */
const snippet = (note = '') => note.split(/\r?\n/).slice(1).join(' ').trim();

/** Quản lý tin đăng của tôi: lọc theo trạng thái, ảnh xem trước từng sản phẩm, thông tin chính và thao tác ngay trên từng dòng. */
export function MyListings({ embedded = false }: { embedded?: boolean } = {}) {
  const { user, loading, authedJson } = useAuth();
  const [filter, setFilter] = useState<Filter>('active');
  const toast = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null); // tin đang chờ xác nhận xóa

  const load = useCallback(async (f: Filter, after?: string) => {
    try {
      const qs = new URLSearchParams({ limit: '20', status: f, ...(after ? { cursor: after } : {}) });
      const p = await authedJson<Page>('GET', `me/listings?${qs}`);
      setRows((prev) => (after && prev ? [...prev, ...p.items] : p.items));
      setCursor(p.nextCursor);
    } catch (e) { setError(errorText(code(e))); }
  }, [authedJson]);
  useEffect(() => { if (user) { setRows(null); setCursor(null); void load(filter); } }, [user, filter, load]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin} <Link href="/login">{t.nav.login}</Link></p>;

  async function act(id: string, fn: () => Promise<unknown>, done: string) {
    setError(null); setBusyId(id); setConfirmId(null);
    try { await fn(); toast.show(done); await load(filter); } catch (e) { setError(errorText(code(e))); } finally { setBusyId(null); }
  }

  return (
    <div className="my-listings stack">
      <div className="ml-toolbar">
        {!embedded && <h1>{t.sell.mine}</h1>}
        <div role="group" aria-label={t.sell.mineFiltersLabel} className="ml-filters">
          {FILTERS.map((f) => (
            <button key={f} type="button" className="ml-chip" data-tone={f === 'sold' ? 'red' : 'green'} aria-pressed={filter === f} onClick={() => setFilter(f)}>{t.sell.mineFilters[f]}</button>
          ))}
        </div>
        <Link href="/sell" className="btn btn-sm ml-new">+ {t.sell.newListing}</Link>
      </div>

      {error && <p role="alert" className="error">{error}</p>}

      {rows === null && !error && <div className="stack" aria-busy="true"><div className="skeleton ml-skeleton" /><div className="skeleton ml-skeleton" /></div>}
      {rows && rows.length === 0 && <p className="hint">{t.sell.mineEmpty[filter]}</p>}

      <ul className="ml-list">
        {(rows ?? []).map((r) => {
          const photos = (r.photos ?? []).filter((p) => p.thumbUrl || p.url);
          const extra = Math.max(0, photos.length - MAX_THUMBS);
          const name = r.title || r.card?.name_en || '';
          const desc = snippet(r.note);
          const busy = busyId === r.id;
          return (
            <li key={r.id} className="ml-row" data-status={r.status}>
              <div className="ml-photos" aria-label={`${photos.length} ${t.sell.minePhotos}`}>
                {photos.length === 0 && <span className="ml-nophoto">{t.sell.mineNoPhoto}</span>}
                {photos.length > 0 && (
                  <CardFan variant="list" items={photos.slice(0, MAX_THUMBS).map((p, i) => ({
                    key: p.mediaId,
                    node: (
                      <>
                        <ZoomableImage thumb={(p.thumbUrl ?? p.url)!} full={p.url} alt={name} />
                        {i === MAX_THUMBS - 1 && extra > 0 && <span className="ml-more" aria-hidden="true">+{extra}</span>}
                      </>
                    ),
                  }))} />
                )}
              </div>

              <div className="ml-info">
                <strong className="ml-title">{name}</strong>
                <div className="ml-meta">
                  <span className={`ml-status st-${r.status}`}>{t.sell.statuses[r.status]}</span>
                  {r.channel === 'auction' && <span className="badge">{t.sell.mineInAuction}</span>}
                  <ConditionBadge code={r.condition} />
                  {r.origin && <span className="origin-badge">{r.origin}</span>}
                </div>
                {desc && <p className="ml-desc">{desc}</p>}
                <span className="hint">
                  {r.publishedAt ? `${t.sell.minePosted} ${new Date(r.publishedAt).toLocaleDateString('vi-VN')}` : r.createdAt ? `${t.sell.mineCreated} ${new Date(r.createdAt).toLocaleDateString('vi-VN')}` : ''}
                </span>
              </div>

              <div className="ml-side">
                <span className="ml-price">{formatVnd(r.price)}</span>
                <div className="ml-actions">
                  <Link href={`/listings/${r.id}`} className="btn btn-secondary btn-sm">{t.sell.mineView}</Link>
                  {r.status === 'active' && r.channel !== 'auction' && (
                    <button type="button" className="btn btn-sm ml-sold-btn" title={t.sell.mineMarkSoldHint} disabled={busy} onClick={() => act(r.id, () => authedJson('POST', `listings/${r.id}/mark-sold`), t.sell.mineMarkedSold)}>{t.sell.mineMarkSold}</button>
                  )}
                  {r.status === 'sold' && (
                    <button type="button" className="btn btn-sm" title={t.sell.mineReopenHint} disabled={busy} onClick={() => act(r.id, () => authedJson('POST', `listings/${r.id}/reopen`), t.sell.mineReopened)}>{t.sell.mineReopen}</button>
                  )}
                  {r.channel !== 'auction' && (confirmId === r.id ? (
                    <span className="ml-confirm" role="group" aria-label={t.sell.mineConfirmDelete}>
                      <span className="hint">{t.sell.mineConfirmDelete}</span>
                      <button type="button" className="btn btn-sm ml-danger" disabled={busy} onClick={() => act(r.id, () => authedJson('DELETE', `listings/${r.id}`), t.sell.mineDeleted)}>{t.sell.mineConfirmYes}</button>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirmId(null)}>{t.sell.mineConfirmNo}</button>
                    </span>
                  ) : (
                    <button type="button" className="icon-btn" aria-label={t.sell.mineDelete} title={t.sell.mineDelete} disabled={busy} onClick={() => setConfirmId(r.id)}>
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" /></svg>
                    </button>
                  ))}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {cursor && <button type="button" className="btn btn-secondary" onClick={() => load(filter, cursor)}>{t.market.loadMore}</button>}
    </div>
  );
}
