'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { fold } from '@/lib/vn-address';

interface Props {
  label: string;
  value: string;
  options: string[];
  placeholder?: string;
  disabled?: boolean;
  onChange(v: string): void;
}

/** Ô chọn có tìm kiếm (không dấu) cho danh sách dài như Tỉnh/Thành phố, Phường/Xã. */
export function Combobox({ label, value, options, placeholder, disabled, onChange }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useMemo(() => { const f = fold(q); return f ? options.filter((o) => fold(o).includes(f)) : options; }, [q, options]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) { setOpen(false); setQ(''); } };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  useEffect(() => { setHi(0); }, [q]);

  const pick = (v: string) => { onChange(v); setOpen(false); setQ(''); };
  return (
    <div className="cb" ref={root}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-l`} autoComplete="off" disabled={disabled}
        placeholder={placeholder} value={open ? q : value}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(list.length - 1, h + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          else if (e.key === 'Enter' && open) { e.preventDefault(); if (list[hi]) pick(list[hi]); }
          else if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); setQ(''); }
        }}
      />
      {open && (
        <ul id={`${id}-l`} role="listbox" className="cb-list">
          {list.length === 0 && <li className="cb-empty">Không tìm thấy</li>}
          {list.map((o, i) => (
            <li key={o} role="option" aria-selected={o === value} className={`cb-opt${i === hi ? ' hi' : ''}${o === value ? ' sel' : ''}`}
              onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(o); }}>{o}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
