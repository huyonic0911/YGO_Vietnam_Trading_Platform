'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadVnAddress, type Address, type VnProvince } from '@/lib/vn-address';
import { Combobox } from './Combobox';

interface Props {
  initial?: Address;
  /** Địa chỉ đầu tiên luôn là mặc định nên không cho bỏ chọn. */
  forceDefault?: boolean;
  onCancel(): void;
  onDone(a: Address): void;
}

/** Thêm/sửa địa chỉ giao dịch theo kiểu Shopee: Tỉnh/Thành phố → Phường/Xã → địa chỉ cụ thể. */
export function AddressDialog({ initial, forceDefault, onCancel, onDone }: Props) {
  const [data, setData] = useState<VnProvince[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [province, setProvince] = useState(initial?.province ?? '');
  const [ward, setWard] = useState(initial?.ward ?? '');
  const [street, setStreet] = useState(initial?.street ?? '');
  const [isDefault, setIsDefault] = useState(forceDefault || !!initial?.isDefault);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { loadVnAddress().then(setData, () => setFailed(true)); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onCancel]);

  const prov = data?.find((p) => p.n === province);
  const submit = () => {
    if (!province) return setErr('Hãy chọn Tỉnh/Thành phố.');
    if (!ward) return setErr('Hãy chọn Phường/Xã.');
    if (!street.trim()) return setErr('Hãy nhập địa chỉ cụ thể (số nhà, tên đường).');
    onDone({ province, ward, street: street.trim(), isDefault });
  };

  return createPortal(
    <div className="crop-backdrop" role="dialog" aria-modal="true" aria-label="Địa chỉ giao dịch" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="crop-modal addr-modal">
        <h2>{initial ? 'Sửa địa chỉ' : 'Địa chỉ mới'}</h2>
        {failed && <p role="alert" className="error">Không tải được danh sách địa phương. Hãy thử lại.</p>}
        <Combobox label="Tỉnh/Thành phố" placeholder="Chọn Tỉnh/Thành phố" value={province} options={(data ?? []).map((p) => p.n)} disabled={!data}
          onChange={(v) => { setProvince(v); setWard(''); setErr(null); }} />
        <Combobox label="Phường/Xã" placeholder={province ? 'Chọn Phường/Xã' : 'Chọn Tỉnh/Thành phố trước'} value={ward} options={(prov?.w ?? []).map((w) => w.n)} disabled={!prov}
          onChange={(v) => { setWard(v); setErr(null); }} />
        <label className="addr-field">Địa chỉ cụ thể
          <input value={street} maxLength={200} placeholder="Số nhà, tên đường" onChange={(e) => { setStreet(e.target.value); setErr(null); }} />
        </label>
        <label className="check"><input type="checkbox" checked={isDefault} disabled={forceDefault || initial?.isDefault} onChange={(e) => setIsDefault(e.target.checked)} /> Đặt làm địa chỉ mặc định</label>
        {err && <p role="alert" className="error">{err}</p>}
        <div className="crop-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>Trở lại</button>
          <button type="button" className="btn" onClick={submit}>Hoàn thành</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
