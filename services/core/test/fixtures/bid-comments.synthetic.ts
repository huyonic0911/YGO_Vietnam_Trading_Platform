/**
 * Corpus comment ĐẤU GIÁ TỔNG HỢP (do lập trình viên viết, KHÔNG phải comment thật từ Facebook).
 * Vì vậy các chỉ số đo trên corpus này chỉ chứng minh parser xử lý đúng các mẫu đã biết; tỉ lệ false positive ngoài đời thật
 * PHẢI đo lại trên ≥ 300 comment thật theo plan (Bước 0, task 0.8) trước khi tin vào ngưỡng.
 */
export interface Case { text: string; expect: 'none' | { kind: 'bid' | 'ambiguous'; confidence?: 'high' | 'medium' | 'low'; amount?: number } }
export const CTX_B = { startPrice: 100_000, step: 10_000, currentPrice: 150_000, hasLeader: true }; // minNext 160k, cap 450k
export const CTX_A = { startPrice: 10_000, step: 1_000, currentPrice: 0, hasLeader: false };        // minNext 10k, cap 30k

const prefixes = ['', 'bid ', 'em bid ', 'lên ', 'chốt ', 'anh lấy ', 'đấu ', 'ok '];
const suffixes = ['', ' nhé', ' ạ', '!', ' nha shop', ' 😀'];
// [cách viết, số tiền]
const amounts: [string, number][] = [
  ['200k', 200_000], ['200K', 200_000], ['200 k', 200_000], ['250.000', 250_000], ['250.000đ', 250_000], ['250,000', 250_000], ['250 nghìn', 250_000],
  ['250 ngàn', 250_000], ['250nghin', 250_000], ['300k', 300_000], ['2 lít', 200_000], ['2 lít rưỡi', 250_000], ['3 lít', 300_000],
  ['hai trăm nghìn', 200_000], ['hai trăm năm mươi nghìn', 250_000], ['ba trăm k', 300_000], ['hai trăm năm mươi k', 250_000], ['160k', 160_000], ['450k', 450_000], ['1.000.000', 1_000_000],
];

export const positives: Case[] = [];
let n = 0;
for (const p of prefixes) for (const [form, value] of amounts) {
  const text = `${p}${form}${suffixes[n++ % suffixes.length]}`.trim();
  // 1.000.000 vượt trần 450k => cần xác nhận (medium); còn lại là bid rõ ràng
  positives.push({ text, expect: { kind: 'bid', confidence: value > 450_000 ? 'medium' : 'high', amount: value } });
}

export const handPositives: Case[] = [
  { text: '250000', expect: { kind: 'bid', confidence: 'high', amount: 250_000 } },
  { text: 'bid 250000', expect: { kind: 'bid', confidence: 'high', amount: 250_000 } },
  { text: 'mã đơn 250000', expect: { kind: 'bid', confidence: 'medium', amount: 250_000 } },     // số trần không có từ đặt giá => xác nhận
  { text: 'em 250000 nhé', expect: { kind: 'bid', confidence: 'medium', amount: 250_000 } },
  { text: '1tr', expect: { kind: 'bid', confidence: 'medium', amount: 1_000_000 } },            // vượt trần
  { text: '1tr2', expect: { kind: 'bid', confidence: 'medium', amount: 1_200_000 } },
  { text: '1 triệu rưỡi', expect: { kind: 'bid', confidence: 'medium', amount: 1_500_000 } },
  { text: '1 củ', expect: { kind: 'bid', confidence: 'medium', amount: 1_000_000 } },
  { text: '2 củ rưỡi', expect: { kind: 'bid', confidence: 'medium', amount: 2_500_000 } },
  { text: '200', expect: { kind: 'bid', confidence: 'medium', amount: 200_000 } },               // bare => 200k, cần xác nhận
  { text: 'bid 250', expect: { kind: 'bid', confidence: 'medium', amount: 250_000 } },
  { text: '5 ca', expect: { kind: 'bid', confidence: 'low', amount: 5_000 } },                    // dưới giá tối thiểu
  { text: '200k hay 250k', expect: { kind: 'ambiguous', confidence: 'low' } },
  { text: 'card 3 200k', expect: { kind: 'bid', confidence: 'high', amount: 200_000 } },
  { text: 'lot 2 bid 250k', expect: { kind: 'bid', confidence: 'high', amount: 250_000 } },
  { text: '#4 300k', expect: { kind: 'bid', confidence: 'high', amount: 300_000 } },
  { text: '50k', expect: { kind: 'bid', confidence: 'low', amount: 50_000 } },                    // dưới tối thiểu (160k)
  { text: '159k', expect: { kind: 'bid', confidence: 'low', amount: 159_000 } },
  { text: '2m', expect: { kind: 'bid', confidence: 'medium', amount: 2_000_000 } },
  { text: '2 lá 200k', expect: { kind: 'bid', confidence: 'high', amount: 200_000 } },
  { text: '2024', expect: { kind: 'bid', confidence: 'low', amount: 2_024 } },
];

export const negatives: Case[] = [];
// số điện thoại
for (let i = 0; i < 20; i++) {
  const d = String(100000000 + ((i * 7919231) % 899999999)).padStart(9, '0');
  const forms = [`0${d}`, `zalo 0${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`, `sdt 0${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`, `+84 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`];
  negatives.push({ text: forms[i % forms.length], expect: 'none' });
}
for (let i = 1; i <= 20; i++) {
  negatives.push({ text: `card ${i}`, expect: 'none' }, { text: `#${i} đẹp quá`, expect: 'none' }, { text: `lấy ${i} lá`, expect: 'none' });
}
for (let i = 1; i <= 12; i++) negatives.push({ text: `giao dịch hôm ${i + 10}/${i}`, expect: 'none' });
for (const y of [2019, 2020, 2021, 2022, 2023, 2024, 2025]) negatives.push({ text: `card in năm ${y}`, expect: 'none' });
for (const t of [
  'đẹp quá shop ơi', 'còn card này không ạ', 'giá bao nhiêu vậy', 'ship về Hà Nội mấy ngày', 'ok', 'hóng', 'up', 'cho em xin thêm ảnh', 'card này có bị xước không',
  'set LOB 25th anniversary', '1st edition đúng không', 'LOB-EN001 ultra rare', 'em là sinh viên năm 3', 'đấu giá lúc 8h tối nha', 'lô 10 lá', 'mình lấy 5 lá giá bao nhiêu',
  'x2', 'x3 nhé', 'cho em 2 con', '4 tấm ạ', 'mua 3 cái', 'sau 2 ngày giao', 'mất 3 tuần', 'đã 5 tuổi', 'hơn 10 phút nữa', 'shop 24h không', 'em chờ 2 tiếng rồi',
  'hay quá', 'cho mình xem ảnh sau', 'dm riêng giúp em', 'mình ở quận 7', 'ở 25 Nguyễn Trãi', 'tầng 12 chung cư', 'đơn của em mã 12', 'thẻ này 1 lá thôi à',
  'tên em là Minh', 'bạn ơi', 'có ship COD không', 'còn hàng không shop', 'thanks shop', 'cảm ơn ạ', 'xin chào', 'chúc đấu giá thành công', 'ủng hộ shop', '🔥🔥🔥',
  '', '   ', '.....', '!!!', 'a', 'ok ok ok', 'mình tag bạn: @abc', 'link: facebook.com/abc', 'chia sẻ bài viết', 'bao giờ kết thúc vậy ạ',
]) negatives.push({ text: t, expect: 'none' });

export const all: Case[] = [...positives, ...handPositives, ...negatives];
