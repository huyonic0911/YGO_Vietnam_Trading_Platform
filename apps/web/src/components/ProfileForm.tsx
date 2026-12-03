'use client';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '@/lib/api';
import { errorText, t } from '@/messages/vi';
import { formatAddress, type Address } from '@/lib/vn-address';
import { AddressDialog } from './AddressDialog';
import { CarrierLogo } from './CarrierLogo';
import { NavIcon } from './NavIcon';
import { useToast } from './Toast';
import { useAuth } from './AuthProvider';

const CARRIERS = ['ghn', 'ghtk', 'spx', 'viettel_post', 'vnpost', 'jt', 'ninja_van', 'grab', 'ahamove', 'self', 'other'];
const MAX_LOCATIONS = 10;

interface OwnProfile {
  username: string; displayName: string; bio: string; shipOnly: boolean; carriers: string[];
  locations: Address[];
  avatarUrl: string | null; coverUrl: string | null;
}

export function ProfileForm({ embedded = false }: { embedded?: boolean } = {}) {
  const { user, loading, authedJson } = useAuth();
  const [p, setP] = useState<OwnProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [dlg, setDlg] = useState<{ index: number | null } | null>(null);

  useEffect(() => {
    if (!user) return;
    authedJson<OwnProfile>('GET', 'profile/me').then(setP, (e) => setError(errorText(e instanceof ApiError ? e.code : undefined)));
  }, [user, authedJson]);

  if (loading) return null;
  if (!user) return <p>{t.profile.needLogin} <Link href="/login">{t.nav.login}</Link></p>;
  if (!p) return error ? <p role="alert" className="error">{error}</p> : null;

  const set = <K extends keyof OwnProfile>(k: K, v: OwnProfile[K]) => { setP({ ...p, [k]: v }); };

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    if (!p) return;
    setError(null); setBusy(true);
    try {
      const out = await authedJson<OwnProfile>('PATCH', 'profile/me', {
        displayName: p.displayName.trim() || undefined,
        bio: p.bio,
        shipOnly: p.shipOnly,
        carriers: p.carriers,
        locations: p.locations.map((l) => ({ province: l.province, ward: l.ward, street: l.street, isDefault: !!l.isDefault })),
      });
      setP(out); toast.show(t.profile.saved);
    } catch (e) {
      setError(errorText(e instanceof ApiError ? e.code : 'internal'));
    } finally { setBusy(false); }
  }

  const toggleCarrier = (c: string) => set('carriers', p.carriers.includes(c) ? p.carriers.filter((x) => x !== c) : [...p.carriers, c]);
  // Luôn đúng một địa chỉ mặc định (nếu có địa chỉ).
  const normalize = (xs: Address[]) => xs.length && !xs.some((x) => x.isDefault) ? xs.map((x, i) => ({ ...x, isDefault: i === 0 })) : xs;
  const saveAddr = (a: Address) => {
    const i = dlg?.index ?? null;
    let xs = i === null ? [...p.locations, a] : p.locations.map((l, j) => (j === i ? a : l));
    if (a.isDefault) xs = xs.map((l) => ({ ...l, isDefault: l === a }));
    set('locations', normalize(xs)); setDlg(null);
  };
  const removeAddr = (i: number) => set('locations', normalize(p.locations.filter((_, j) => j !== i)));
  const makeDefault = (i: number) => set('locations', p.locations.map((l, j) => ({ ...l, isDefault: j === i })));

  return (
    <form onSubmit={onSubmit} className="stack" aria-labelledby={embedded ? undefined : 'profile-title'} aria-label={embedded ? t.profile.title : undefined}>
      {!embedded && <h1 id="profile-title">{t.profile.title}</h1>}
      {!embedded && <p><Link href={`/u/${p.username}`}>{t.profile.viewPublic}</Link></p>}

      <label>{t.fields.displayName.replace(' (tùy chọn)', '')}
        <input value={p.displayName} maxLength={60} onChange={(e) => set('displayName', e.target.value)} />
      </label>
      <label>{t.profile.bio}
        <textarea value={p.bio} maxLength={500} rows={4} onChange={(e) => set('bio', e.target.value)} />
      </label>

      <fieldset className="addr-box">
        <legend>{t.profile.locations}</legend>
        <ul className="addr-list">
          {p.locations.map((l, i) => (
            <li key={i} className={`addr-card${l.isDefault ? ' is-default' : ''}`}>
              <label className="addr-pick" title="Đặt làm địa chỉ mặc định">
                <input type="radio" name="default-address" className="addr-radio" checked={!!l.isDefault} onChange={() => makeDefault(i)} aria-label={`Chọn làm mặc định: ${formatAddress(l)}`} />
                <span className="addr-dot" aria-hidden="true" />
                <span className="addr-text">
                  <strong>{l.street || '—'}</strong>
                  <span className="hint">{[l.ward, l.province].filter(Boolean).join(', ') || formatAddress(l)}</span>
                </span>
              </label>
              <div className="addr-actions">
                <button type="button" className="addr-icon" aria-label="Sửa địa chỉ" title="Sửa" onClick={() => setDlg({ index: i })}><NavIcon name="edit" size={18} /></button>
                <button type="button" className="addr-icon addr-del" aria-label="Xóa địa chỉ" title="Xóa" onClick={() => removeAddr(i)}><NavIcon name="trash" size={18} /></button>
              </div>
            </li>
          ))}
        </ul>
        {p.locations.length === 0 && <p className="hint">Bạn chưa có địa chỉ giao dịch nào.</p>}
        {p.locations.length < MAX_LOCATIONS && (
          <button type="button" className="btn btn-secondary addr-add" onClick={() => setDlg({ index: null })}>+ {t.profile.addLocation}</button>
        )}
      </fieldset>
      {dlg && <AddressDialog initial={dlg.index === null ? undefined : p.locations[dlg.index]} forceDefault={dlg.index === null && p.locations.length === 0} onCancel={() => setDlg(null)} onDone={saveAddr} />}

      <label className="check"><input type="checkbox" checked={p.shipOnly} onChange={(e) => set('shipOnly', e.target.checked)} /> {t.profile.shipOnly}</label>

      <fieldset>
        <legend>{t.profile.carriers}</legend>
        <div className="carrier-grid">
        {CARRIERS.map((c) => (
          <label key={c} className={`carrier-card${p.carriers.includes(c) ? ' on' : ''}`}>
            <input type="checkbox" className="carrier-check" checked={p.carriers.includes(c)} onChange={() => toggleCarrier(c)} />
            <CarrierLogo id={c} />
            <span className="carrier-name">{t.carriers[c]}</span>
            <span className="carrier-tick" aria-hidden="true"><NavIcon name="check" size={12} /></span>
          </label>
        ))}
        </div>
      </fieldset>

      {error && <p role="alert" className="error">{error}</p>}
      <button className="btn" disabled={busy}>{t.profile.save}</button>
    </form>
  );
}
