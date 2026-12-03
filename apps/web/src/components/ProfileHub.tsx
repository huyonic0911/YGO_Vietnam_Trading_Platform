'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { resizeImage } from '@/lib/image-resize';
import { uploadImage, UploadError, type Purpose } from '@/lib/upload';
import { formatVnd } from '@/lib/format';
import { errorText, t } from '@/messages/vi';
import { useAuth } from './AuthProvider';
import { ImageCropper } from './ImageCropper';
import { MyListings } from './MyListings';
import { NavIcon } from './NavIcon';
import { useToast } from './Toast';
import { ProfileForm } from './ProfileForm';
import { ReputationBadges, type Reputation } from './ReputationBadges';

type Tab = 'overview' | 'edit' | 'listings' | 'deals';
const TABS: Tab[] = ['overview', 'edit', 'listings', 'deals'];

interface OwnProfile { username: string; displayName: string; bio: string; avatarUrl: string | null; coverUrl: string | null }
interface DealRow { id: string; status: string; role: 'buyer' | 'seller'; buyer: string; seller: string; amount: number; createdAt: string }

/** Trang Hồ sơ: đầu trang (ảnh bìa, avatar, tên, cấp tin cậy) + các mục: Tổng quan, Chỉnh sửa, Tin đăng của tôi, Giao dịch. */
export function ProfileHub() {
  const { user, loading, authedJson } = useAuth();
  const [tab, setTab] = useState<Tab>('overview');
  const [p, setP] = useState<OwnProfile | null>(null);
  const [rep, setRep] = useState<Reputation | null>(null);
  const [activeCount, setActiveCount] = useState<number | null>(null);
  const [deals, setDeals] = useState<DealRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const coverRef = useRef<HTMLDivElement>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [crop, setCrop] = useState<{ kind: 'avatar' | 'cover'; file: File; aspect: number } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuOpen]);

  function pick(kind: 'avatar' | 'cover', files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    const r = coverRef.current;
    setCrop({ kind, file: f, aspect: kind === 'avatar' ? 1 : r ? r.clientWidth / r.clientHeight : 4 });
  }

  async function saveCrop(file: File) {
    if (!crop) return;
    const purpose: Purpose = crop.kind;
    setSaving(true); setError(null);
    try {
      const media = await uploadImage(file, purpose, {
        json: (m, pth, b) => authedJson(m, pth, b),
        put: (url, body, headers) => fetch(url, { method: 'PUT', headers, body }),
        resize: (f) => resizeImage(f),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      });
      const out = await authedJson<OwnProfile>('PATCH', 'profile/me', crop.kind === 'avatar' ? { avatarMediaId: media.id } : { coverMediaId: media.id });
      setP((cur) => (cur ? { ...cur, avatarUrl: out.avatarUrl, coverUrl: out.coverUrl } : out));
      toast.show(crop.kind === 'avatar' ? 'Đã cập nhật ảnh đại diện.' : 'Đã cập nhật ảnh bìa.');
      setCrop(null);
    } catch (e) {
      setError(e instanceof UploadError ? t.upload[e.code] : errorText(e instanceof ApiError ? e.code : undefined));
      setCrop(null);
    } finally { setSaving(false); }
  }

  async function removeCover() {
    setMenuOpen(false); setError(null);
    try {
      const out = await authedJson<OwnProfile>('PATCH', 'profile/me', { coverMediaId: null });
      setP((cur) => (cur ? { ...cur, coverUrl: out.coverUrl } : out));
      toast.show('Đã xóa ảnh bìa.');
    } catch (e) { setError(errorText(e instanceof ApiError ? e.code : undefined)); }
  }

  // Mục đang xem được giữ trên địa chỉ (#edit, #listings…) để tải lại trang vẫn ở đúng mục
  useEffect(() => {
    const fromHash = () => { const h = window.location.hash.replace('#', '') as Tab; setTab(TABS.includes(h) ? h : 'overview'); };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, []);
  const choose = (next: Tab) => { setTab(next); window.history.replaceState(null, '', next === 'overview' ? window.location.pathname : `#${next}`); };

  useEffect(() => {
    if (!user) return;
    const fail = (e: unknown) => setError(errorText(e instanceof ApiError ? e.code : undefined));
    authedJson<OwnProfile>('GET', 'profile/me').then(setP, fail);
    authedJson<Reputation>('GET', `users/${user.username}/reputation`).then(setRep, () => undefined);
    authedJson<{ items: unknown[] }>('GET', 'me/listings?status=active&limit=50').then((r) => setActiveCount(r.items.length), () => undefined);
  }, [user, authedJson]);

  // Giao dịch chỉ tải khi mở mục
  useEffect(() => {
    if (!user || tab !== 'deals' || deals) return;
    authedJson<DealRow[]>('GET', 'deals').then(setDeals, (e) => setError(errorText(e instanceof ApiError ? e.code : undefined)));
  }, [user, tab, deals, authedJson]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin} <Link href="/login">{t.nav.login}</Link></p>;

  const initial = (p?.displayName || user.displayName || user.username).charAt(0).toUpperCase();

  return (
    <div className="profile-hub stack">
      <header className="ph-header">
        <div ref={coverRef} className="ph-cover" style={p?.coverUrl ? { backgroundImage: `url(${p.coverUrl})` } : undefined}>
          <div className="ph-cover-menu" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="ph-dots" aria-label="Tùy chọn ảnh bìa" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}><NavIcon name="more" size={20} /></button>
            {menuOpen && (
              <ul className="ph-menu" role="menu">
                <li><button type="button" role="menuitem" onClick={() => { setMenuOpen(false); coverInput.current?.click(); }}><NavIcon name="image" size={16} /> Chỉnh sửa ảnh bìa</button></li>
                {p?.coverUrl && <li><button type="button" role="menuitem" className="danger" onClick={() => void removeCover()}><NavIcon name="trash" size={16} /> Xóa ảnh bìa</button></li>}
              </ul>
            )}
          </div>
        </div>
        <input ref={coverInput} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" tabIndex={-1} onChange={(e) => { pick('cover', e.target.files); e.target.value = ''; }} />
        <input ref={avatarInput} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" tabIndex={-1} onChange={(e) => { pick('avatar', e.target.files); e.target.value = ''; }} />
        <div className="ph-id">
          <button type="button" className="ph-avatar-btn" aria-label="Đổi ảnh đại diện" onClick={() => avatarInput.current?.click()}>
            {p?.avatarUrl ? <img className="ph-avatar" src={p.avatarUrl} alt="" /> : <span className="ph-avatar ph-avatar-letter" aria-hidden="true">{initial}</span>}
            <span className="ph-avatar-edit" aria-hidden="true"><NavIcon name="edit" size={24} /></span>
          </button>
          <div className="ph-names">
            <h1>{p?.displayName || user.displayName}</h1>
            <span className="hint">@{user.username}</span>
            {user.role !== 'user' && <ul className="badges"><li className="badge badge-ok">{t.profileHub.role_staff[user.role] ?? user.role}</li></ul>}
          </div>
          <div className="ph-actions">
            <Link className="btn btn-secondary btn-sm" href={`/u/${user.username}`}>{t.profileHub.viewPublic}</Link>
          </div>
        </div>
      </header>

      {crop && (
        <ImageCropper file={crop.file} aspect={crop.aspect} round={crop.kind === 'avatar'} outEdge={crop.kind === 'avatar' ? 512 : 1600}
          title={crop.kind === 'avatar' ? 'Chọn vùng ảnh đại diện' : 'Chọn vùng ảnh bìa'} busy={saving} onCancel={() => setCrop(null)} onConfirm={(f) => void saveCrop(f)} />
      )}

      <div role="tablist" aria-label={t.profileHub.tabsLabel} className="ph-tabs">
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" id={`ph-tab-${k}`} aria-selected={tab === k} aria-controls={`ph-panel-${k}`} className="ph-tab" onClick={() => choose(k)}>{t.profileHub.tabs[k]}</button>
        ))}
      </div>

      {error && <p role="alert" className="error">{error}</p>}

      <section role="tabpanel" id={`ph-panel-${tab}`} aria-labelledby={`ph-tab-${tab}`} className="stack">
        {tab === 'overview' && (
          <>
            <ul className="ph-stats">
              <li>
                <button type="button" className="ph-stat-btn" onClick={() => choose('listings')}>
                  <span className="ph-stat-n">{activeCount === null ? '–' : activeCount}</span>
                  <span className="hint">{t.profileHub.activeListings}</span>
                </button>
              </li>
            </ul>
            {p?.bio && <p className="prewrap">{p.bio}</p>}
            {rep && <ReputationBadges reputation={rep} />}
          </>
        )}
        {tab === 'edit' && <ProfileForm embedded />}
        {tab === 'listings' && <MyListings embedded />}
        {tab === 'deals' && (
          <>
            <p><Link href="/holdings">{t.profileHub.viewHoldings}</Link></p>
            {deals && deals.length === 0 && <p className="hint">{t.profileHub.noDeals}</p>}
            <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
              {(deals ?? []).map((d) => (
                <li key={d.id} className="item ph-deal">
                  <Link href={`/deals/${d.id}`}><strong>{t.profileHub.role[d.role]}</strong> {t.profileHub.with} @{d.role === 'buyer' ? d.seller : d.buyer}</Link>
                  <span>{formatVnd(d.amount)}</span>
                  <span className="badge">{t.deal.dealStatuses[d.status] ?? d.status}</span>
                  <span className="hint">{new Date(d.createdAt).toLocaleDateString('vi-VN')}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
