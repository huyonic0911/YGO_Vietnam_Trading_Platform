'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { CONDITIONS, conditionOf } from '@/lib/condition';
import { DEFAULT_ORIGIN, ORIGINS, type Origin } from '@/lib/origin';
import { CardFan } from './CardFan';
import { ImageUpload } from './ImageUpload';
import { ZoomableImage } from './ImageViewer';
import { PriceInput } from './PriceInput';
import { useToast } from './Toast';
import { parsePriceInput } from '@/lib/price-input';

interface Photo { id: string; thumb: string; full: string }
interface Item { key: string; photos: Photo[]; condition: string; origin: Origin; price: string; draftId?: string; err?: string }

const MAX_ITEMS = 50;
const MAX_PHOTOS_PER_ITEM = 4;
const code = (e: unknown) => (e instanceof ApiError ? e.code : undefined);
// Mã khóa ngẫu nhiên: không dùng bộ đếm (bộ đếm bị đặt lại khi nạp lại code => trùng khóa => thao tác trên một sản phẩm tác động lên cả sản phẩm khác).
const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
const newItem = (): Item => ({ key: newKey(), photos: [], condition: 'NM', origin: DEFAULT_ORIGIN, price: '' });
const parsePrice = parsePriceInput;

/** Một bài đăng gồm nhiều sản phẩm; mỗi sản phẩm là một tin riêng trong chợ, có tình trạng, giá, mô tả và các ảnh của riêng nó. */
export function SellForm() {
  const { user, loading, authedJson } = useAuth();
  const [items, setItems] = useState<Item[]>(() => [newItem()]);
  const [note, setNote] = useState(''); // một mô tả cho cả bài đăng, áp dụng cho mọi sản phẩm trong bài
  const [error, setError] = useState<string | null>(null);
  const [needL2, setNeedL2] = useState(false);
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  // Tự sửa nếu có hai sản phẩm trùng mã khóa (ví dụ trạng thái cũ còn sót sau khi nạp lại code): cấp mã mới cho bản trùng.
  useEffect(() => {
    setItems((xs) => {
      const seen = new Set<string>();
      let changed = false;
      const out = xs.map((x) => {
        let key = String(x.key);
        if (seen.has(key)) { key = newKey(); changed = true; }
        seen.add(key);
        return key === x.key ? x : { ...x, key };
      });
      return changed ? out : xs;
    });
  }, [items]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin} <Link href="/login">{t.nav.login}</Link></p>;

  const patch = (key: string, p: Partial<Item>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...p, err: undefined } : x)));

  function problem(it: Item): string | null {
    const amount = parsePrice(it.price);
    if (it.photos.length === 0) return t.sell.photoRequired;
    if (!Number.isInteger(amount) || amount < 1000 || amount > 1_000_000_000) return t.sell.priceInvalid;
    return null;
  }

  async function publishAll() {
    setError(null); setNeedL2(false);
    if (!note.trim()) return setError(t.sell.noteRequired);
    const probs = new Map(items.map((it) => [it.key, problem(it)] as const));
    if ([...probs.values()].some(Boolean)) {
      setItems((xs) => xs.map((x) => ({ ...x, err: probs.get(x.key) ?? undefined })));
      return setError(t.sell.fixItems);
    }
    setBusy(true);
    const done = new Set<string>();
    const drafts = new Map<string, string>();
    const errs = new Map<string, string>();
    const publishedIds: string[] = [];
    try {
      for (const it of items) {
        try {
          const fields = { note: note.trim(), condition: it.condition, origin: it.origin, price: parsePrice(it.price), mediaIds: it.photos.map((p) => p.id) };
          let id = it.draftId;
          if (id) await authedJson('PATCH', `listings/${id}`, fields);
          else { id = (await authedJson<{ id: string }>('POST', 'listings', fields)).id; drafts.set(it.key, id); }
          await authedJson('POST', `listings/${id}/publish`);
          done.add(it.key); publishedIds.push(id);
        } catch (e) {
          if (code(e) === 'trust_level_required') { setNeedL2(true); break; }
          errs.set(it.key, errorText(code(e)));
        }
      }
    } finally { setBusy(false); }
    if (!errs.size && done.size === items.length) { router.push(`/sell/done?ids=${publishedIds.join(',')}`); return; }
    if (done.size) toast.show(done.size === items.length ? t.sell.published : `${t.sell.published} (${done.size}/${items.length})`);
    if (errs.size) setError(t.sell.fixItems);
    // Sản phẩm đã xử lý xong thì bỏ khỏi form; còn lại giữ nguyên (kèm nháp đã tạo) để thử lại, không tạo bản trùng.
    setItems((xs) => {
      const rest = xs.filter((x) => !done.has(x.key)).map((x) => ({ ...x, draftId: drafts.get(x.key) ?? x.draftId, err: errs.get(x.key) }));
      return rest.length ? rest : [newItem()];
    });
  }

  return (
    <div className="stack sell">
      <h1>{t.sell.title}</h1>

      <label>{t.sell.note}<textarea value={note} maxLength={2000} rows={4} onChange={(e) => { setNote(e.target.value); setError(null); }} /></label>

      <ol className="item-list">
        {items.map((it, n) => (
          <li key={it.key} className="sell-item" aria-label={`${t.sell.itemTitle} ${n + 1}`}>
            <div className="sell-line">
              <span className="sell-index" aria-hidden="true">{n + 1}</span>
              <div className="photo-grid">
                {it.photos.length > 0 && (
                  <CardFan variant="sell" items={it.photos.map((p) => ({
                    key: p.id,
                    node: (
                      <>
                        <button type="button" className="photo-remove" aria-label={t.sell.removePhoto} title={t.sell.removePhoto} onClick={() => setItems((xs) => xs.map((x) => (x.key === it.key ? { ...x, photos: x.photos.filter((y) => y.id !== p.id), err: undefined } : x)))}>×</button>
                        <ZoomableImage thumb={p.thumb} full={p.full} />
                      </>
                    ),
                  }))} />
                )}
                {it.photos.length < MAX_PHOTOS_PER_ITEM && (
                  <ImageUpload tile hidePreview purpose="listing" label={t.sell.addPhoto} maxFiles={MAX_PHOTOS_PER_ITEM - it.photos.length}
                    onUploaded={(m) => setItems((xs) => xs.map((x) => (x.key === it.key && x.photos.length < MAX_PHOTOS_PER_ITEM ? { ...x, photos: [...x.photos, { id: m.id, thumb: m.thumbUrl ?? m.url, full: m.url }], err: undefined } : x)))} />
                )}
              </div>
              <div className="sell-fields-row">
                <label className="f-cond"><span className="field-label">{t.market.condition}</span>
                  <select className="cond-select" value={it.condition} style={{ background: conditionOf(it.condition)?.color, color: conditionOf(it.condition)?.text }} onChange={(e) => patch(it.key, { condition: e.target.value })}>{CONDITIONS.map((c) => <option key={c.code} value={c.code} style={{ background: c.color, color: c.text }}>{c.code} · {c.name}</option>)}</select>
                </label>
                <label className="f-origin"><span className="field-label">{t.sell.origin}</span>
                  <select value={it.origin} onChange={(e) => patch(it.key, { origin: e.target.value as Origin })}>{ORIGINS.map((o) => <option key={o} value={o}>{o}</option>)}</select>
                </label>
                <label className="f-price"><span className="field-label">{t.sell.price}</span><PriceInput value={it.price} onChange={(v) => patch(it.key, { price: v })} /></label>
                <button type="button" className="icon-btn" aria-label={t.sell.removeItem} title={t.sell.removeItem}
                  onClick={() => (items.length > 1 ? setItems((xs) => xs.filter((x) => x.key !== it.key)) : setItems([newItem()]))}>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" /></svg>
                </button>
              </div>
            </div>
            {it.err && <p role="alert" className="error">{it.err}</p>}
          </li>
        ))}
      </ol>

      {items.length < MAX_ITEMS && <button type="button" className="btn btn-secondary" onClick={() => setItems((xs) => [...xs, newItem()])}>{t.sell.addItem}</button>}

      {error && <p role="alert" className="error">{error}</p>}
      {needL2 && <p role="alert">{t.sell.needL2} <Link href="/settings/trust">{t.sell.needL2Link}</Link></p>}
      <div className="row end">
        <button type="button" className="btn" disabled={busy} onClick={() => publishAll()}>{t.sell.publish}</button>
      </div>
    </div>
  );
}
