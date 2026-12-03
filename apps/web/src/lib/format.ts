/** Giá VND dạng 1.234.000đ. Giá luôn là số nguyên (đồng), không dùng số thực. */
export const formatVnd = (n: number) => `${new Intl.NumberFormat('vi-VN').format(n)}đ`;
