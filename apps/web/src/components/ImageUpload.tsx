'use client';
import { useId, useRef, useState } from 'react';
import { resizeImage } from '@/lib/image-resize';
import { uploadImage, UploadError, type Purpose, type UploadedMedia, type UploadDeps } from '@/lib/upload';
import { t } from '@/messages/vi';
import { useAuth } from './AuthProvider';

interface Props {
  purpose: Purpose;
  label: string;
  currentUrl?: string | null;
  /** Ẩn ảnh xem trước (khi nơi dùng đã tự hiển thị ảnh đã tải lên). */
  hidePreview?: boolean;
  /** Dạng ô "+" viền nét đứt, hỗ trợ kéo thả và chọn nhiều ảnh (tối đa `maxFiles` ảnh mỗi lần). */
  tile?: boolean;
  maxFiles?: number;
  onUploaded(media: UploadedMedia): void;
  /** Chỉ để test: thay thế các phụ thuộc mạng/canvas. */
  deps?: Partial<UploadDeps>;
}

export function ImageUpload({ purpose, label, currentUrl, onUploaded, deps, hidePreview, tile, maxFiles = 1 }: Props) {
  const { authedJson } = useAuth();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(currentUrl ?? null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  /** Tải lần lượt từng ảnh (tối đa maxFiles); dừng ở ảnh đầu tiên bị lỗi. */
  async function onFiles(list: FileList | File[] | null | undefined) {
    const files = Array.from(list ?? []).slice(0, Math.max(1, maxFiles));
    if (!files.length) return;
    setError(null);
    setBusy(true);
    try {
      for (const file of files) await uploadOne(file);
    } catch (e) {
      setStatus(null);
      setError(t.upload[e instanceof UploadError ? e.code : 'api']);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function uploadOne(file: File) {
    {
      const media = await uploadImage(file, purpose, {
        json: (m, p, b) => authedJson(m, p, b),
        put: (url, body, headers) => fetch(url, { method: 'PUT', headers, body }),
        resize: (f) => resizeImage(f),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        onStatus: (s) => setStatus(t.upload[s]),
        ...deps,
      });
      setPreview(media.thumbUrl ?? media.url);
      setStatus(t.upload.done);
      onUploaded(media);
    }
  }

  if (tile) {
    return (
      <div className="drop-wrap">
        <label htmlFor={id} className={`drop-tile${over ? ' over' : ''}${busy ? ' busy' : ''}`}
          onDragOver={(e) => { e.preventDefault(); if (!busy) setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) void onFiles(e.dataTransfer.files); }}>
          <span className="plus" aria-hidden="true">{busy ? '…' : '+'}</span>
          <span>{label}</span>
          <input id={id} ref={input} className="sr-only" type="file" multiple={maxFiles > 1} accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => void onFiles(e.target.files)} />
        </label>
        {error && <p role="alert" className="error">{error}</p>}
      </div>
    );
  }

  return (
    <div className="stack upload">
      <label htmlFor={id}>{label}</label>
      {preview && !hidePreview && <img src={preview} alt="" className={purpose === 'avatar' ? 'avatar' : 'cover'} />}
      <input id={id} ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => void onFiles(e.target.files)} />
      {status && <p role="status" className="hint">{status}</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  );
}
