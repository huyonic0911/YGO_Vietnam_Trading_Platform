// Origin của kho lưu trữ: trình duyệt PUT ảnh thẳng lên đó (presigned URL) và tải ảnh công khai từ domain media.
const uploadOrigin = process.env.NEXT_PUBLIC_UPLOAD_ORIGIN ?? '';
// Địa chỉ ws-gateway (ws:// hoặc wss://) mà trình duyệt kết nối trực tiếp.
const wsOrigin = process.env.NEXT_PUBLIC_WS_URL ? new URL(process.env.NEXT_PUBLIC_WS_URL).origin : '';
const mediaOrigin = process.env.NEXT_PUBLIC_MEDIA_ORIGIN ?? '';

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"} https://challenges.cloudflare.com`, // 'unsafe-eval' chỉ ở dev (React refresh), KHÔNG có ở production // Next cần inline cho hydration; siết bằng nonce ở Bước 7
  "frame-src https://challenges.cloudflare.com",
  `connect-src 'self' ${uploadOrigin} ${wsOrigin}`.trim(),
  `img-src 'self' data: blob: ${mediaOrigin}`.trim(),
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/** @type {import('next').NextConfig} */
export default {
  poweredByHeader: false,
  distDir: process.env.NEXT_DIST_DIR || '.next', // bản production chạy thử dùng thư mục riêng để không đụng bản dev
  devIndicators: { position: 'bottom-right' }, // tránh đè lên nút đổi theme ở góc trái dưới
  reactStrictMode: true,
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: csp },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'X-Frame-Options', value: 'DENY' },
      ],
    }];
  },
};
