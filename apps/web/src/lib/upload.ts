import { ApiError } from './api';
import { ACCEPTED, MAX_BYTES } from './image-resize';

export type Purpose = 'avatar' | 'cover' | 'listing' | 'chat';
export interface UploadedMedia { id: string; status: 'ready'; url: string; thumbUrl: string | null; width: number; height: number }

export class UploadError extends Error {
  constructor(public readonly code: 'unsupported_type' | 'too_large' | 'upload_failed' | 'rejected' | 'timeout' | 'api', public readonly detail?: string) {
    super(code);
  }
}

export interface UploadDeps {
  /** Gọi API đã xác thực (qua proxy). */
  json<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** PUT thẳng lên URL có chữ ký (bucket quarantine). */
  put(url: string, body: Blob, headers: Record<string, string>): Promise<{ ok: boolean }>;
  resize(file: File): Promise<Blob>;
  sleep(ms: number): Promise<void>;
  onStatus?(s: 'resizing' | 'uploading' | 'processing'): void;
}

const POLL_MS = 800;
const MAX_POLLS = 40; // ~32 giây

/** presign -> PUT -> complete -> chờ worker xử lý. Ném UploadError với mã rõ ràng để hiển thị thông báo phù hợp. */
export async function uploadImage(file: File, purpose: Purpose, d: UploadDeps): Promise<UploadedMedia> {
  if (!ACCEPTED.includes(file.type)) throw new UploadError('unsupported_type');
  d.onStatus?.('resizing');
  const blob = await d.resize(file);
  if (blob.size > MAX_BYTES) throw new UploadError('too_large');
  const type = ACCEPTED.includes(blob.type) ? blob.type : file.type;

  d.onStatus?.('uploading');
  let created: { id: string; uploadUrl: string; headers: Record<string, string> };
  try {
    created = await d.json('POST', 'media', { purpose, contentType: type, size: blob.size });
  } catch (e) {
    throw new UploadError('api', e instanceof ApiError ? e.code : undefined);
  }
  const put = await d.put(created.uploadUrl, blob, created.headers).catch(() => ({ ok: false }));
  if (!put.ok) throw new UploadError('upload_failed');
  try {
    await d.json('POST', `media/${created.id}/complete`);
  } catch (e) {
    throw new UploadError('api', e instanceof ApiError ? e.code : undefined);
  }

  d.onStatus?.('processing');
  for (let i = 0; i < MAX_POLLS; i++) {
    const m = await d.json<{ status: string; rejectReason: string | null; url: string | null; thumbUrl: string | null; width: number | null; height: number | null }>('GET', `media/${created.id}`);
    if (m.status === 'ready' && m.url) return { id: created.id, status: 'ready', url: m.url, thumbUrl: m.thumbUrl, width: m.width ?? 0, height: m.height ?? 0 };
    if (m.status === 'rejected') throw new UploadError('rejected', m.rejectReason ?? undefined);
    await d.sleep(POLL_MS);
  }
  throw new UploadError('timeout');
}
