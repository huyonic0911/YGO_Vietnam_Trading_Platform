import { describe, expect, it, vi } from 'vitest';
import { fitWithin } from '@/lib/image-resize';
import { uploadImage, UploadError, type UploadDeps } from '@/lib/upload';
import { ApiError } from '@/lib/api';

const file = (type = 'image/jpeg', size = 100) => new File([new Uint8Array(size)], 'a', { type });

function deps(over: Partial<UploadDeps> = {}, statuses: string[] = []): UploadDeps & { json: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn> } {
  const json = vi.fn(async (method: string, path: string) => {
    if (method === 'POST' && path === 'media') return { id: 'M1', uploadUrl: 'https://s3/put', headers: { 'Content-Type': 'image/jpeg' } };
    if (path === 'media/M1/complete') return { id: 'M1', status: 'uploaded' };
    if (path === 'media/M1') return { status: statuses.shift() ?? 'ready', rejectReason: null, url: 'https://cdn/x.webp', thumbUrl: 'https://cdn/x_t.webp', width: 10, height: 8 };
    throw new Error(`bất ngờ: ${method} ${path}`);
  });
  const put = vi.fn(async () => ({ ok: true }));
  return { json, put, resize: async (f: File) => f, sleep: async () => undefined, ...over } as any;
}

describe('fitWithin', () => {
  it.each([
    [1000, 500, 2048, 1000, 500], [4000, 3000, 2048, 2048, 1536], [3000, 4000, 2048, 1536, 2048], [5000, 1, 2048, 2048, 1], [2048, 2048, 2048, 2048, 2048],
  ])('%ix%i trong %i -> %ix%i', (w, h, max, ew, eh) => expect(fitWithin(w, h, max)).toEqual({ width: ew, height: eh }));
});

describe('uploadImage', () => {
  it('đúng thứ tự: presign -> PUT -> complete -> chờ ready; PUT dùng đúng URL và header đã ký', async () => {
    const d = deps({}, ['uploaded', 'processing', 'ready']);
    const seen: string[] = [];
    const out = await uploadImage(file(), 'avatar', { ...d, onStatus: (s) => seen.push(s) });
    expect(out).toMatchObject({ id: 'M1', status: 'ready', url: 'https://cdn/x.webp' });
    expect(d.json.mock.calls.map((c) => `${c[0]} ${c[1]}`)).toEqual(['POST media', 'POST media/M1/complete', 'GET media/M1', 'GET media/M1', 'GET media/M1']);
    expect(d.json.mock.calls[0][2]).toEqual({ purpose: 'avatar', contentType: 'image/jpeg', size: 100 });
    expect(d.put).toHaveBeenCalledWith('https://s3/put', expect.any(Blob), { 'Content-Type': 'image/jpeg' });
    expect(seen).toEqual(['resizing', 'uploading', 'processing']);
  });

  it.each(['image/gif', 'image/svg+xml', 'text/html', 'application/pdf', ''])('từ chối loại %p trước khi gọi mạng', async (type) => {
    const d = deps();
    await expect(uploadImage(file(type), 'avatar', d)).rejects.toMatchObject({ code: 'unsupported_type' });
    expect(d.json).not.toHaveBeenCalled();
  });

  it('ảnh vẫn quá 10 MB sau khi co -> too_large, không gọi mạng', async () => {
    const d = deps({ resize: async () => new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'image/jpeg' }) });
    await expect(uploadImage(file(), 'listing', d)).rejects.toMatchObject({ code: 'too_large' });
    expect(d.json).not.toHaveBeenCalled();
  });

  it('dùng loại ảnh sau khi co (vd. WebP) khi xin URL upload', async () => {
    const d = deps({ resize: async () => new Blob(['x'], { type: 'image/webp' }) });
    await uploadImage(file('image/png'), 'avatar', d);
    expect(d.json.mock.calls[0][2]).toMatchObject({ contentType: 'image/webp', size: 1 });
  });

  it('lỗi API khi xin URL: giữ mã lỗi; PUT thất bại (HTTP lỗi hoặc ngoại lệ) -> upload_failed và không gọi complete', async () => {
    const api = deps({}, []);
    api.json.mockRejectedValueOnce(new ApiError(429, 'too_many_pending'));
    await expect(uploadImage(file(), 'avatar', api)).rejects.toMatchObject({ code: 'api', detail: 'too_many_pending' });
    for (const put of [async () => ({ ok: false }), async () => { throw new TypeError('network'); }]) {
      const d = deps({ put } as any);
      await expect(uploadImage(file(), 'avatar', d)).rejects.toMatchObject({ code: 'upload_failed' });
      expect(d.json.mock.calls.map((c) => c[1])).toEqual(['media']);
    }
  });

  it('worker từ chối ảnh -> rejected kèm lý do', async () => {
    const d = deps({}, []);
    d.json.mockImplementation(async (m: string, p: string) => p === 'media' ? { id: 'M1', uploadUrl: 'u', headers: {} } : p.endsWith('complete') ? {} : { status: 'rejected', rejectReason: 'invalid_image' });
    await expect(uploadImage(file(), 'avatar', d)).rejects.toMatchObject({ code: 'rejected', detail: 'invalid_image' });
  });

  it('chờ quá lâu -> timeout (không lặp vô hạn)', async () => {
    const sleep = vi.fn(async () => undefined);
    const d = deps({ sleep }, Array(100).fill('processing'));
    await expect(uploadImage(file(), 'avatar', d)).rejects.toMatchObject({ code: 'timeout' });
    expect(sleep.mock.calls.length).toBeLessThanOrEqual(40);
  });

  it('UploadError là Error có mã', () => expect(new UploadError('timeout')).toBeInstanceOf(Error));
});
