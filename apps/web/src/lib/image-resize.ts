/** Kích thước đích khi co ảnh để vừa trong khung max x max, giữ tỉ lệ, không phóng to. */
export function fitWithin(w: number, h: number, max: number): { width: number; height: number } {
  if (w <= max && h <= max) return { width: w, height: h };
  const r = Math.min(max / w, max / h);
  return { width: Math.max(1, Math.round(w * r)), height: Math.max(1, Math.round(h * r)) };
}

export const MAX_EDGE = 2048;
export const MAX_BYTES = 10 * 1024 * 1024;
export const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Co ảnh phía client trước khi upload (tiết kiệm băng thông, tránh vượt 10 MB). Server vẫn re-encode và kiểm tra lại.
 * Ảnh đã nhỏ thì giữ nguyên tệp gốc.
 */
export async function resizeImage(file: File, max = MAX_EDGE): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const { width, height } = fitWithin(bmp.width, bmp.height, max);
  if (width === bmp.width && height === bmp.height && file.size <= MAX_BYTES) { bmp.close(); return file; }
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, width, height);
  bmp.close();
  const toBlob = (type: string, q?: number) => new Promise<Blob | null>((res) => canvas.toBlob(res, type, q));
  const webp = await toBlob('image/webp', 0.9);
  if (webp && webp.type === 'image/webp') return webp;
  return (await toBlob('image/jpeg', 0.9)) ?? file;
}
