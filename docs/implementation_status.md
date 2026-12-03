# Tiến độ triển khai (cập nhật 2026-11-22)

Đối chiếu với `implementation_backlog_ygo_platform.md`. "Đã kiểm chứng" nghĩa là có test tự động chạy trên Postgres/Redis/S3 thật trong Docker, hoặc đã chạy thử hệ thống thật.

## Cách chạy
Xem `docs/catalog_setup.md` và comment đầu `infra/docker-compose.dev.yml`. Mọi lệnh Node chạy trong Docker (máy không cần Node).

```bash
C="docker compose -f infra/docker-compose.dev.yml --env-file infra/.env"
$C run --rm core pnpm core test                       # backend (DB test riêng ygo_test, dựng lại mỗi lần)
$C run --rm web  pnpm --filter @ygo/web test          # frontend
$C run --rm -e NODE_ENV=production web pnpm --filter @ygo/web build
```

## Đã làm

| Bước | Task | Trạng thái | Ghi chú |
|---|---|---|---|
| 1 | 1.1 scaffold monorepo, 3 entrypoint | Xong | `main.api`, `main.worker`, `main.ws` |
| 1 | 1.6 framework migration | Xong | migration SQL thuần, chưa có "xuống" tự động |
| 1 | 1.7 Next.js skeleton, i18n vi | Xong | design token ở `globals.css`; client API viết tay (chưa sinh từ OpenAPI) |
| 2 | 2.1 auth local, refresh rotation | Xong | |
| 2 | 2.2 OAuth Google/Facebook | Xong | kiểm chứng bằng nhà cung cấp giả; chưa thử với khóa thật |
| 2 | 2.3 rate limit, Turnstile, khóa tạm | Xong | Turnstile kiểm chứng bằng giả lập |
| 2 | 2.4 hồ sơ, shop | Xong | |
| 2 | 2.5 Trust L0/L1/L2 | Xong | |
| 2 | 2.6 legit links, xác minh chủ sở hữu, khiếu nại mạo danh | Xong | |
| 2 | 2.7 RBAC, 2FA TOTP, audit | Xong | |
| 2 | 2.8 media lõi | Xong | S3 dev là S3Mock: chưa kiểm chứng chữ ký presign/Content-Length trên R2 |
| 2 | 2.9 import catalog | Xong (trước đó) | DB dev hiện rỗng catalog |
| 2 | 2.14–2.17 frontend | Xong | |
| 3 | 3.2–3.5, 3.7 đăng bán thủ công, máy trạng thái, tìm kiếm | Xong | |
| 3 | 3.14–3.16 frontend (không AI) | Xong | upload ảnh → tin đăng thủ công, chưa có nhận diện AI |
| 4 | 4.* ws-gateway, chat | Xong | xem số đo dưới |
| 5 | 5.* đấu giá: engine Lua, bid-writer, closer, soft-close, bid parser, frontend | Xong | chaos test (`scripts/chaos-auction.ts`) đạt; parser kiểm bằng corpus TỔNG HỢP (335 mẫu), chưa đo tỉ lệ dương tính giả trên dữ liệu thật |
| 6 | 6.1–6.9 holding, deal, bom/dispute, rating, uy tín, thông báo, báo cáo, giá | Xong | backend 620 test |
| 6 | 6.13–6.18 frontend (holding, deal, chuông, biểu đồ giá, admin tranh chấp/báo cáo/cờ) | Xong | web 327 test, build production qua |

## Số đo Bước 4 (test tải, một máy, tải và gateway cùng host)

| Kịch bản | Kết quả |
|---|---|
| 2.000 kết nối, ~50 tin/s, 20 s | 986/986 tin đến nơi, p95 gửi→nhận **6,6 ms** (ngưỡng 1.000 ms) |
| 5.000 kết nối, ~100 tin/s, 20 s | 1.961/1.961 tin đến nơi, p95 **4,4 ms** |

Chạy lại: `services/core/scripts/loadtest-ws.ts` (xem comment đầu file).

| 7 | 7.1 (phần tự động) bảo mật: IDOR, 401/403, đầu vào độc hại, JWT giả | Xong phần chạy được | `test/security.e2e.spec.ts`; tìm và sửa 2 lỗi thật (NUL trong username đăng nhập → 500; thân quá lớn → 500) và tắt header `X-Powered-By`. Chưa pentest thủ công/SSRF/upload nâng cao |
| 7 | 7.4 runbook | Xong (tài liệu) | `docs/runbooks.md`; cảnh báo/status page chưa dựng (cần hạ tầng) |
| 7 | 7.8 (một phần) trang 404, trang lỗi, trợ giúp, robots, metadata tin đăng | Xong | web 331 test. Chưa làm: sitemap, kiểm tra a11y/Lighthouse bằng trình duyệt thật, tối ưu mobile |

## Bị chặn / chưa làm (cần quyết định hoặc dữ liệu bên ngoài)

| Hạng mục | Lý do |
|---|---|
| Bước 0 (spike AI, ADR, tư vấn pháp lý) | Cần ảnh card thật gán nhãn, người thật |
| 2.10–2.13, 3.1, 3.6, 3.8–3.13 (AI) | Phụ thuộc detector/OCR/bộ ảnh vàng của Bước 0; tải ~16k ảnh từ YGOPRODeck chưa được quyết định về điều khoản |
| 1.2–1.5 (CI/CD, IaC, Cloudflare, quan sát) | Cần tài khoản/hạ tầng thật (VM, Cloudflare, R2) |
| Kiểm chứng R2 thật, OAuth khóa thật, Turnstile thật | Cần khóa thật |
| 7.2 k6 đầy đủ, 7.3 diễn tập DR, 7.11–7.12 beta/ra mắt | Cần hạ tầng staging, người dùng thật, pháp lý |
| Kiểm thử trình duyệt thật (Playwright) | Chưa thiết lập; mới có jsdom + curl |

## Chưa làm trong Bước 5–6
- QR thanh toán (bucket riêng tư) và ảnh bằng chứng tranh chấp qua chat.
- Chaos test mô phỏng worker chết bằng cách tạm dừng writer; chưa `kill` Redis-A thật trong CI.

## Việc kỹ thuật còn nợ
- Migration "xuống" tự động (hiện chỉ có ghi chú rollback thủ công trong từng file SQL).
- Lint ranh giới module (`eslint-plugin-boundaries`).
- Vài module đọc chéo bảng có chủ đích (module `search` đọc `listing_items` + catalog; ghi chú trong mã).
- CSP còn `'unsafe-inline'` cho script (Next hydration); siết bằng nonce ở Bước 7.
- Socket Docker máy dev đang `chmod 666`; nên `sudo chmod 660 /var/run/docker.sock`.
