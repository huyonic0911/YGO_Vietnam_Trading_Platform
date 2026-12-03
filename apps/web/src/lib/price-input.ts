/** Quy tắc nhập giá (VND): chỉ giữ chữ số, tự thêm dấu "," mỗi 3 chữ số; nhập ≤ 3 chữ số thì tự thêm "000" khi nhập xong. */
export const MAX_PRICE_DIGITS = 10;
export const MAX_PRICE = 1_000_000_000; // giá tối đa theo backend

/** Chỉ giữ chữ số, bỏ số 0 đầu, giới hạn độ dài. KHÔNG tự ép về giá tối đa: nhập vượt trần thì bị TỪ CHỐI ngay (xem `exceedsMax`). */
export const priceDigits = (raw: string) => raw.replace(/\D/g, '').replace(/^0+/, '').slice(0, MAX_PRICE_DIGITS + 1);

/** Giá trị đang nhập (chuỗi chữ số) vượt quá giá tối đa? */
export const exceedsMax = (digits: string) => digits.length > 0 && Number(digits) > MAX_PRICE;

/** 1234567 -> "1,234,567". */
export const groupThousands = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Định dạng khi đang gõ. */
export const formatPriceInput = (raw: string) => groupThousands(priceDigits(raw));

/** Khi nhập xong: 1–3 chữ số (vd "100") tự thêm 3 số 0 -> "100,000". */
export const completePriceInput = (raw: string) => {
  const d = priceDigits(raw);
  return groupThousands(d.length > 0 && d.length <= 3 ? `${d}000` : d);
};

/** Giá trị số để gửi lên máy chủ (áp dụng cùng quy tắc "thêm 000"). NaN nếu trống. */
export const parsePriceInput = (raw: string) => {
  const d = completePriceInput(raw).replace(/,/g, '');
  return d ? Number(d) : NaN;
};

/** Dạng chữ số thô (không dấu ","): ô nhập lưu số thô, dấu "," chỉ được vẽ phủ lên để không xung đột với bộ gõ. */
export const completePriceDigits = (raw: string) => {
  const d = priceDigits(raw);
  return d.length > 0 && d.length <= 3 ? `${d}000` : d;
};
