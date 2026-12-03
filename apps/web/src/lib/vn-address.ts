export interface VnWard { c: number; n: string }
export interface VnProvince { c: number; n: string; w: VnWard[] }

let cache: Promise<VnProvince[]> | null = null;
/** Danh mục Tỉnh/Thành phố → Phường/Xã (34 tỉnh, 3.321 phường/xã), tải một lần khi cần. */
export function loadVnAddress(): Promise<VnProvince[]> {
  cache ??= fetch('/vn-address.json').then((r) => { if (!r.ok) throw new Error('vn-address'); return r.json() as Promise<VnProvince[]>; }).catch((e) => { cache = null; throw e; });
  return cache;
}

/** Bỏ dấu + chữ thường để tìm kiếm "ha noi" ra "Hà Nội". */
export const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();

export interface Address { province: string; ward: string; street: string; isDefault?: boolean }
export const formatAddress = (a: Pick<Address, 'province' | 'ward' | 'street'>) => [a.street, a.ward, a.province].filter(Boolean).join(', ');
