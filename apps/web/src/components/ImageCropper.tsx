'use client';
import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState } from 'react';

interface Props {
  file: File;
  /** Tỉ lệ rộng/cao của khung cắt (1 = vuông). */
  aspect: number;
  /** Khung tròn (avatar) hay chữ nhật (ảnh bìa). */
  round?: boolean;
  /** Cạnh dài của ảnh kết quả (px). */
  outEdge: number;
  title: string;
  busy?: boolean;
  onCancel(): void;
  onConfirm(blob: File): void;
}

const MAX_W = 480, MAX_H = 340;
const MAX_ZOOM = 4;

/** Chọn vùng cắt: khung cố định, kéo ảnh bằng chuột/ngón tay, phóng to thu nhỏ bằng thanh trượt hoặc con lăn. */
export function ImageCropper({ file, aspect, round, outEdge, title, busy, onCancel, onConfirm }: Props) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { const u = URL.createObjectURL(file); setUrl(u); return () => URL.revokeObjectURL(u); }, [file]);
  const imgRef = useRef<HTMLImageElement>(null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 }); // vị trí góc trên-trái của ảnh trong khung
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  const frame = useMemo(() => {
    const w = Math.min(MAX_W, MAX_H * aspect);
    return { w, h: w / aspect };
  }, [aspect]);

  const base = nat ? Math.max(frame.w / nat.w, frame.h / nat.h) : 1; // vừa đủ phủ khung
  const scale = base * zoom;
  const clamp = (x: number, y: number, s = scale) => {
    if (!nat) return { x, y };
    return { x: Math.min(0, Math.max(frame.w - nat.w * s, x)), y: Math.min(0, Math.max(frame.h - nat.h * s, y)) };
  };

  function onLoad() {
    const im = imgRef.current!;
    const n = { w: im.naturalWidth, h: im.naturalHeight };
    setNat(n);
    const s = Math.max(frame.w / n.w, frame.h / n.h);
    setPos({ x: (frame.w - n.w * s) / 2, y: (frame.h - n.h * s) / 2 });
  }

  function changeZoom(next: number, cx = frame.w / 2, cy = frame.h / 2) {
    if (!nat) return;
    const z = Math.min(MAX_ZOOM, Math.max(1, next));
    const s2 = base * z;
    // giữ nguyên điểm (cx, cy) khi phóng
    const ix = (cx - pos.x) / scale, iy = (cy - pos.y) / scale;
    setZoom(z);
    setPos(clamp(cx - ix * s2, cy - iy * s2, s2));
  }

  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const h = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      changeZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  });

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [busy, onCancel]);

  async function confirm() {
    if (!nat || !imgRef.current) return;
    const ow = Math.round(aspect >= 1 ? outEdge : outEdge * aspect);
    const oh = Math.round(ow / aspect);
    const canvas = document.createElement('canvas');
    canvas.width = ow; canvas.height = oh;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgRef.current, -pos.x / scale, -pos.y / scale, frame.w / scale, frame.h / scale, 0, 0, ow, oh);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/webp', 0.92));
    const out = blob && blob.type === 'image/webp' ? blob : await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
    if (!out) return;
    onConfirm(new File([out], out.type === 'image/webp' ? 'crop.webp' : 'crop.jpg', { type: out.type }));
  }

  return createPortal(
    <div className="crop-backdrop" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="crop-modal">
        <h2>{title}</h2>
        <div
          ref={stage}
          className={`crop-stage${round ? ' round' : ''}`}
          style={{ width: frame.w, height: frame.h }}
          onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { px: e.clientX, py: e.clientY, x: pos.x, y: pos.y }; }}
          onPointerMove={(e) => { const d = drag.current; if (d) setPos(clamp(d.x + e.clientX - d.px, d.y + e.clientY - d.py)); }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img ref={imgRef} src={url ?? undefined} alt="" draggable={false} onLoad={onLoad}
            style={nat ? { width: nat.w * scale, height: nat.h * scale, transform: `translate(${pos.x}px, ${pos.y}px)` } : { visibility: 'hidden' }} />
        </div>
        <label className="crop-zoom">
          <span aria-hidden="true">−</span>
          <input type="range" min={1} max={MAX_ZOOM} step={0.01} value={zoom} aria-label="Thu phóng" onChange={(e) => changeZoom(Number(e.target.value))} />
          <span aria-hidden="true">+</span>
        </label>
        <div className="crop-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>Hủy</button>
          <button type="button" className="btn" disabled={busy || !nat} onClick={() => void confirm()}>{busy ? 'Đang tải lên…' : 'Lưu'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
