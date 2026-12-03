/** Xuất xứ của thẻ. Mặc định UK. */
export const ORIGINS = ['US', 'UK', 'JP', 'JK', 'AE', 'KR'] as const;
export type Origin = (typeof ORIGINS)[number];
export const DEFAULT_ORIGIN: Origin = 'UK';
