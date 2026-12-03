'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { completePriceDigits, exceedsMax, priceDigits } from '@/lib/price-input';

/**
 * Ô nhập giá, không xung đột với bộ gõ (IME):
 *  - Ô thật chỉ chứa chữ số thô và bị ẨN (opacity 0) để trình duyệt không vẽ gạch chân/nền của đoạn đang soạn; nội dung ô không bao giờ bị sửa trong lúc gõ.
 *  - Lớp hiển thị tự vẽ chữ số kèm dấu "," mỗi 3 chữ số, con trỏ nhấp nháy và vùng chọn => dấu "," hiện ngay khi gõ.
 *  - Rời ô mà chỉ có ≤ 3 chữ số thì tự thêm "000". `value` là chuỗi chữ số thô.
 */
export function PriceInput({ value, onChange, ...rest }: { value: string; onChange(v: string): void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'inputMode'>) {
  const ref = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const lastValid = useRef(''); // giá trị hợp lệ gần nhất (không vượt trần)
  const [focused, setFocused] = useState(false);
  const [sel, setSel] = useState({ s: 0, e: 0 }); // vị trí con trỏ / vùng chọn tính theo chữ số
  if (!exceedsMax(value.replace(/\D/g, ''))) lastValid.current = value;
  // Đang soạn bằng bộ gõ mà vượt trần: vẫn hiển thị giá trị hợp lệ gần nhất (khi chốt sẽ bị từ chối)
  const shown = (exceedsMax(value.replace(/\D/g, '')) ? lastValid.current : value).replace(/\D/g, '');

  // Chặn NGAY TRƯỚC KHI chữ được chèn vào ô (beforeinput): nội dung ô và con trỏ giữ nguyên, người dùng sửa tiếp được.
  // Chặn: ký tự không phải chữ số (khi gõ) và mọi thao tác khiến giá vượt trần (gõ hoặc dán). Đoạn đang soạn của bộ gõ (IME) không chặn được ở bước này nên xử lý khi chốt.
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onBeforeInput = (ev: Event) => {
      const e = ev as InputEvent;
      if (e.isComposing || composing.current || e.inputType === 'insertCompositionText') return;
      if (!e.inputType.startsWith('insert')) return; // xóa/cắt luôn được phép
      const inserted = e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop' ? (e.dataTransfer?.getData('text') ?? e.data ?? '') : (e.data ?? '');
      if ((e.inputType === 'insertText' || e.inputType === 'insertReplacementText') && /\D/.test(inserted)) { e.preventDefault(); return; }
      const cur = latest.current;
      const next = cur.slice(0, el.selectionStart ?? cur.length) + inserted + cur.slice(el.selectionEnd ?? cur.length);
      if (exceedsMax(priceDigits(next))) e.preventDefault();
    };
    el.addEventListener('beforeinput', onBeforeInput);
    return () => el.removeEventListener('beforeinput', onBeforeInput);
  }, []);

  const readSelection = () => {
    const el = ref.current;
    if (!el) return;
    const digitsBefore = (n: number) => el.value.slice(0, n).replace(/\D/g, '').length;
    const next = { s: digitsBefore(el.selectionStart ?? 0), e: digitsBefore(el.selectionEnd ?? 0) };
    setSel((prev) => (prev.s === next.s && prev.e === next.e ? prev : next));
  };
  useLayoutEffect(readSelection, [value]);

  const cells: React.ReactNode[] = [];
  const collapsed = sel.s === sel.e;
  for (let i = 0; i <= shown.length; i++) {
    if (focused && collapsed && sel.s === i) cells.push(<span key="caret" className="price-caret" />);
    if (i === shown.length) break;
    if (i > 0 && (shown.length - i) % 3 === 0) cells.push(<span key={`s${i}`} className={`price-sep${focused && !collapsed && i > sel.s && i < sel.e ? ' sel' : ''}`}>,</span>);
    cells.push(<span key={i} className={`price-digit${focused && !collapsed && i >= sel.s && i < sel.e ? ' sel' : ''}`} data-i={i}>{shown[i]}</span>);
  }

  // Bấm chuột: đặt con trỏ theo VỊ TRÍ HIỂN THỊ (có dấu ","), vì ô thật bị ẩn và không biết bề rộng dấu ","
  const placeCaretFromClick = (e: React.MouseEvent<HTMLInputElement>) => {
    const el = ref.current;
    if (!el || el.selectionStart !== el.selectionEnd) return; // đang bôi đen: để nguyên
    const digits = Array.from(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('.price-digit') ?? []);
    let idx = 0;
    for (const d of digits) { const r = d.getBoundingClientRect(); if (e.clientX > r.left + r.width / 2) idx = Number(d.dataset.i) + 1; }
    const pos = Math.min(idx, el.value.length);
    el.setSelectionRange(pos, pos);
    readSelection();
  };

  return (
    <span className="price-field">
      <span className="price-shell" aria-hidden="true" />
      <span className="price-overlay" aria-hidden="true">{cells}</span>
      <input
        {...rest}
        ref={ref}
        className="price-input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={value}
        onFocus={() => { setFocused(true); readSelection(); }}
        onSelect={readSelection}
        onKeyUp={readSelection}
        onMouseUp={placeCaretFromClick}
        onClick={readSelection}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={(e) => {
          composing.current = false;
          const v = priceDigits(e.currentTarget.value);
          if (exceedsMax(v)) { onChange(lastValid.current); return; } // vượt trần: từ chối, giữ giá trị trước
          if (v !== e.currentTarget.value) onChange(v);
        }}
        onChange={(e) => {
          const raw = e.currentTarget.value;
          // đang soạn bằng bộ gõ: giữ nguyên nội dung ô; còn lại chỉ lọc ký tự lạ/số 0 đầu/trần giá
          if (composing.current || (e.nativeEvent as InputEvent).isComposing) { onChange(raw); return; }
          const d = priceDigits(raw);
          // Vượt giá tối đa: TỪ CHỐI ngay ký tự/đoạn dán vừa nhập (giữ nguyên giá trị trước), không ép về trần sau khi nhập xong
          if (exceedsMax(d)) {
            // (dự phòng) nếu vẫn lọt tới đây: giữ giá trị cũ và đặt lại con trỏ, không để mất con trỏ
            const caretAt = Math.min(sel.s, lastValid.current.length);
            onChange(lastValid.current);
            requestAnimationFrame(() => { const el = ref.current; if (el) { el.setSelectionRange(caretAt, caretAt); readSelection(); } });
            return;
          }
          onChange(d);
        }}
        onBlur={(e) => {
          setFocused(false);
          if (!e.currentTarget.isConnected || !document.hasFocus()) return; // không phải người dùng rời ô (vd. nạp lại code khi dev)
          const done = completePriceDigits(value);
          if (done !== value) onChange(done);
        }}
      />
    </span>
  );
}
