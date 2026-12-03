'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/messages/vi';

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Xem ảnh ôm trọn màn hình, dùng chung cho mọi nơi cần phóng to ảnh.
 * - Con lăn chuột: phóng to/thu nhỏ quanh vị trí con trỏ. Kéo chuột (hoặc một ngón tay) để di chuyển ảnh. Chụm hai ngón (điện thoại) để zoom.
 * - Nhấp đúp: phóng nhanh/đặt lại. Phím + / − / 0 và các nút trên thanh công cụ. Esc hoặc nút × để đóng.
 */
export function ImageLightbox({ src, alt = '', onClose }: { src: string; alt?: string; onClose(): void }) {
  const [view, setView] = useState({ s: 1, x: 0, y: 0 }); // s: tỉ lệ; x, y: dịch chuyển (px) so với tâm màn hình
  const [dragging, setDragging] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const root = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; s: number } | null>(null);
  const moved = useRef(false); // vừa kéo: không coi lần nhả chuột là "bấm" (tránh đóng nhầm)

  /** Đặt lại tỉ lệ/dịch chuyển, giữ ảnh trong vùng nhìn thấy. */
  const apply = (s: number, x: number, y: number) => {
    const sc = clamp(s, MIN_SCALE, MAX_SCALE);
    // Giới hạn kéo theo KÍCH THƯỚC ẢNH THẬT hiển thị (object-fit: contain), không theo cả khung màn hình: ảnh luôn phủ kín chiều nào đã lớn hơn màn hình, chiều còn lại căn giữa
    const W = window.innerWidth, H = window.innerHeight;
    const im = imgRef.current;
    const ratio = im && im.naturalWidth && im.naturalHeight ? im.naturalWidth / im.naturalHeight : W / H;
    const dispW = Math.min(W, H * ratio), dispH = Math.min(H, W / ratio);
    const limX = Math.max(0, (dispW * sc - W) / 2);
    const limY = Math.max(0, (dispH * sc - H) / 2);
    setView({ s: sc, x: clamp(x, -limX, limX), y: clamp(y, -limY, limY) });
  };
  /** Zoom theo hệ số, giữ nguyên điểm dưới con trỏ (cx, cy tính từ tâm màn hình). */
  const zoomAt = (factor: number, cx = 0, cy = 0) => {
    const v = viewRef.current;
    const sc = clamp(v.s * factor, MIN_SCALE, MAX_SCALE);
    const k = sc / v.s;
    apply(sc, cx - (cx - v.x) * k, cy - (cy - v.y) * k);
  };
  const fromCenter = (clientX: number, clientY: number) => ({ cx: clientX - window.innerWidth / 2, cy: clientY - window.innerHeight / 2 });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === '+' || e.key === '=') zoomAt(1.25);
      else if (e.key === '-' || e.key === '_') zoomAt(0.8);
      else if (e.key === '0') apply(1, 0, 0);
    };
    window.addEventListener('keydown', onKey);
    // Con lăn cần listener không thụ động để chặn trang phía sau cuộn
    const el = root.current;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); const { cx, cy } = fromCenter(e.clientX, e.clientY); zoomAt(Math.exp(-e.deltaY * 0.0015), cx, cy); };
    el?.addEventListener('wheel', onWheel, { passive: false });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); el?.removeEventListener('wheel', onWheel); document.body.style.overflow = prevOverflow; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  const onPointerDown = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved.current = false;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), s: viewRef.current.s };
    }
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = fromCenter((a.x + b.x) / 2, (a.y + b.y) / 2);
      zoomAt((pinch.current.s * (dist / pinch.current.dist)) / viewRef.current.s, mid.cx, mid.cy);
      moved.current = true;
      return;
    }
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    if (Math.abs(dx) + Math.abs(dy) > 0) moved.current = true;
    const v = viewRef.current;
    if (v.s > 1) apply(v.s, v.x + dx, v.y + dy);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) setDragging(false);
  };

  if (typeof document === 'undefined') return null;
  const pct = Math.round(view.s * 100);
  // Vẽ thẳng vào <body> (portal): không bị quy tắc kích thước/cắt của khối ảnh nhỏ chứa nó áp nhầm lên ảnh phóng to
  return createPortal(
    <div ref={root} className="lightbox" role="dialog" aria-modal="true" aria-label={t.viewer.view} onClick={() => { if (moved.current) { moved.current = false; return; } }}>
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <button type="button" aria-label={t.viewer.zoomOut} title={t.viewer.zoomOut} onClick={() => zoomAt(0.8)} disabled={view.s <= MIN_SCALE}>−</button>
        <span className="lightbox-pct" aria-live="polite">{pct}%</span>
        <button type="button" aria-label={t.viewer.zoomIn} title={t.viewer.zoomIn} onClick={() => zoomAt(1.25)} disabled={view.s >= MAX_SCALE}>+</button>
        <button type="button" aria-label={t.viewer.reset} title={t.viewer.reset} onClick={() => apply(1, 0, 0)} disabled={view.s === 1}>⤢</button>
      </div>
      <button type="button" className="lightbox-close" aria-label={t.viewer.close} onClick={onClose}>×</button>
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        draggable={false}
        className={dragging ? 'dragging' : view.s > 1 ? 'zoomed' : ''}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, transition: dragging ? 'none' : 'transform .12s ease-out' }}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => { const { cx, cy } = fromCenter(e.clientX, e.clientY); if (viewRef.current.s > 1) apply(1, 0, 0); else zoomAt(3, cx, cy); }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
    </div>,
    document.body,
  );
}

/** Ảnh bấm vào để xem toàn màn hình: hiển thị ảnh nhỏ (`thumb`), bấm thì mở `full`. Tự quản lý trạng thái mở/đóng. */
export function ZoomableImage({ thumb, full, alt = '', className }: { thumb: string; full?: string | null; alt?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`zoomable${className ? ` ${className}` : ''}`} aria-label={t.viewer.view} onClick={() => setOpen(true)}>
        <img src={thumb} alt={alt} />
      </button>
      {open && <ImageLightbox src={full || thumb} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}
