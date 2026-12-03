# Kế hoạch triển khai chi tiết (Backlog kỹ thuật) – YGO Vietnam Trading Platform

> Bổ sung cho `implementation_plan_ygo_platform.md` (kế hoạch theo bước, mức tổng quan). File này chia nhỏ thành **task có người phụ trách, ước lượng, phụ thuộc**, kèm cấu trúc repo, quy ước kỹ thuật và checklist khởi động.
> Căn cứ: `architecture_ygo_platform.md` (v2). Hiện **chưa có mã nguồn nào**, repo chỉ có thư mục `docs/`.

## 1. Giả định về đội ngũ & cách ước lượng

| Vai trò | Ký hiệu | Số người |
|---|---|---|
| Backend (NestJS, hạ tầng) | BE | 2 |
| Frontend (Next.js) | FE | 1 từ Bước 0–2, **2 từ Bước 3** (xem 1.1) |
| AI/ML (Python, và parser) | AI | 1 |

- Đơn vị: **ngày công (pd)**. Năng lực hiệu dụng mỗi người là **4 pd/tuần** (đã trừ họp, review, hỗ trợ lẫn nhau).
- Ước lượng mang tính tham khảo ±30%. Chốt lại sau Bước 0 khi có số liệu spike.

### 1.1. Điều chỉnh so với kế hoạch trước

Khi chia task, **Frontend là nút thắt**: Bước 3 (upload, xác nhận card, tìm kiếm) và Bước 4 (chat) cộng lại cần ~39 pd FE trong 5 tuần, một người chỉ làm được ~20 pd. Hai lựa chọn:
- **(A) Thêm 1 FE từ Bước 3** → hai bước chạy song song, tổng khoảng **26 tuần**.
- **(B) Giữ 1 FE** → Bước 3 và 4 chạy tuần tự, tổng khoảng **29 tuần**.

Tài liệu dưới đây lập theo phương án **(A)**. Ghi chú thêm: phần lõi của pipeline media (presign, quarantine, re-encode) được chuyển sang **Bước 2** vì upload avatar/ảnh nền cần nó. Bước 3 chỉ mở rộng cho AI.

## 2. Cấu trúc repo & quy ước

```
ygo-platform/                      (monorepo: pnpm workspaces + Turborepo)
├─ apps/
│  ├─ web/                         Next.js (khu vực công khai, /admin, PWA-ready)
│  └─ mobile/                      React Native (sau MVP, chỉ giữ chỗ)
├─ services/
│  ├─ core/                        NestJS, 3 entrypoint: main.api.ts · main.ws.ts · main.worker.ts
│  │  └─ src/modules/
│  │     auth · users · trust · catalog · media · listings · search · ai-jobs
│  │     chat · auctions (engine · parser · scheduler) · deals (holding · stats) · pricing
│  │     notifications · moderation (reports · disputes) · admin · audit
│  └─ ai/                          FastAPI + ONNX Runtime (+ training/, eval/)
├─ packages/
│  ├─ shared/                      kiểu dùng chung, schema zod, client API sinh từ OpenAPI
│  └─ config/                      eslint, tsconfig, prettier
├─ db/migrations/                  SQL thuần, có phiên bản
├─ infra/                          Terraform/Ansible, docker-compose, cấu hình Cloudflare
├─ tools/                          import catalog, corpus bid parser, kịch bản k6
└─ docs/                           kiến trúc, kế hoạch, ADR
```

**Quy ước bắt buộc**
- **Ranh giới module:** module chỉ gọi nhau qua service/event công khai, **không truy cập bảng của module khác**. Kiểm tra bằng `dependency-cruiser`/`eslint-plugin-boundaries` trong CI.
- **Lớp truy vấn:** Kysely hoặc Drizzle kèm **migration SQL thuần** (cần cho partition, pgvector, HNSW). Tránh ORM che SQL. Chốt bằng ADR ở Bước 0.
- **API:** OpenAPI sinh từ code, validate đầu vào bằng zod/class-validator, lỗi theo một định dạng thống nhất.
- **Tiền:** `bigint` VND, không dùng float.
- **Git:** trunk-based, PR nhỏ, bắt buộc 1 reviewer, conventional commits, feature flag cho tính năng chưa xong.
- **ADR:** mỗi quyết định kiến trúc ghi một file trong `docs/adr/`.

**Chiến lược kiểm thử (áp dụng mọi bước)**

| Loại | Công cụ | Ghi chú |
|---|---|---|
| Unit | Jest / pytest | Tối thiểu cho mọi logic nghiệp vụ |
| Tích hợp | Testcontainers (PostgreSQL, Redis) | Chạy trong CI, không mock DB |
| Thuộc tính | fast-check | Lua auction, state machine deal, parser |
| E2E | Playwright | Luồng chính: đăng ký → đăng bán → bid → giao dịch |
| Tải | k6 | Bước 0 (PoC), Bước 7 (đầy đủ) |
| AI | Bộ ảnh vàng + harness đánh giá | **Chạy trong CI, fail nếu chỉ số tụt dưới ngưỡng** |
| Bảo mật | Test phân quyền tự động, quét phụ thuộc | Mọi endpoint có test từ chối truy cập |

**Definition of Done (mọi task)**: có test, qua CI, có migration lên/xuống, có log/metric cần thiết, không có secret trong mã, có tài liệu API/ADR nếu thay đổi hợp đồng.

## 3. Lịch tổng thể

| Bước | Nội dung | Tuần | Phụ thuộc |
|---|---|---|---|
| 0 | Chốt quyết định & spike | W1–2 | – |
| 1 | Hạ tầng nền | W3–4 | 0 |
| 2 | Catalog, Auth, Trust, Admin, Media lõi | W5–8 | 1 |
| 3 | AI, Đăng bán, Tìm kiếm | W9–13 | 2 |
| 4 | WS Gateway & Chat | W9–11 | 2 (song song với 3) |
| 5 | Auction & Bid Parser | W14–18 | 3, 4 |
| 6 | Deal, Uy tín, Dispute, Thông báo, Biểu đồ giá | W19–22 | 5 |
| 7 | Hardening, tải, DR, beta, ra mắt | W23–26 | 6 |

**Đường găng:** 0 → 1 → 2 → 3 (AI) → 5 (auction) → 6 → 7. Bước 4 nằm ngoài đường găng nhưng **phải xong trước Bước 5** vì auction dùng WS gateway. Hai rủi ro lớn nhất trên đường găng là độ chính xác AI (Bước 3) và độ đúng của auction (Bước 5).

---

## Bước 0 – Chốt quyết định & Spike (W1–2)

Năng lực: BE 16 · FE 8 · AI 8 (sau khi AI nhờ BE/FE hỗ trợ gán nhãn).

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 0.1 | Thu thập & gán nhãn 500–1.000 ảnh card thật (nhiều góc, sleeve, glare, nhiều card/ảnh); cả đội hỗ trợ | AI (+all) | 6 | – |
| 0.2 | Benchmark detector: YOLO11n, YOLOX/PP-YOLOE, baseline OpenCV (mAP, độ lệch crop) | AI | 3 | 0.1 |
| 0.3 | Đánh giá OCR (PaddleOCR) trên passcode/set code | AI | 2 | 0.1 |
| 0.4 | Đánh giá CLIP embedding: top-1/top-5 trên artwork thật so với catalog | AI | 2 | 0.1 |
| 0.5 | Benchmark CPU 4/8 vCPU, PyTorch vs ONNX (thời gian/ảnh, RAM/worker) | AI | 1 | 0.2–0.4 |
| 0.6 | PoC auction: Lua + Stream + consumer ghi PG + chốt phiên; test 200 client; kill Redis giữa chừng với AOF `always` | BE | 7 | – |
| 0.7 | PoC WS fan-out: 2.000–5.000 kết nối, 10 bid/s, gộp 200 ms, reconnect | BE | 4 | – |
| 0.8 | Thu corpus ≥ 300 comment bid thực tế; dựng bộ test + baseline parser | BE/AI | 3 | – |
| 0.9 | ADR: lớp truy vấn, detector & license, hạ tầng/hosting, cấu trúc monorepo | BE | 2 | 0.2 |
| 0.10 | Kiểm tra R2 (giới hạn size lúc presign), chính sách Meta về link Facebook; khởi động tư vấn pháp lý | BE | 1 | – |
| 0.11 | Wireframe luồng chính: upload→xác nhận card, trang đấu giá, hồ sơ + chỉ số uy tín, chat | FE | 8 | – |

**Đầu ra:** báo cáo spike, các ADR, danh sách tham số đã chốt (mục 6). **Gate:** top-5 ≥ 90% (hoặc quyết định thu hẹp phạm vi AI); PoC auction 0 bid mất.

---

## Bước 1 – Hạ tầng nền (W3–4)

Năng lực: BE 16 · FE 8 · AI 8.

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 1.1 | Scaffold monorepo, `core` với 3 entrypoint chạy được + `/health`, lint ranh giới module | BE | 2 | 0.9 |
| 1.2 | CI/CD: lint, test, quét bảo mật, build image, migration, deploy rolling staging | BE | 3 | 1.1 |
| 1.3 | IaC staging: VM app/AI, PostgreSQL + PgBouncer + pgvector, Redis-A (AOF `always`, `noeviction`, replica), Redis-B (LRU) | BE | 4 | 0.9 |
| 1.4 | Cloudflare: DNS, WAF, rate limit, Turnstile, Tunnel (khóa origin), đọc `CF-Connecting-IP`; quản lý secret | BE | 2 | 1.3 |
| 1.5 | Quan sát: log có cấu trúc (không PII), OpenTelemetry, Prometheus/Grafana, Sentry, cảnh báo nền | BE | 3 | 1.3 |
| 1.6 | Framework migration + schema nền; backup WAL/PITR lên R2 và **thử restore** | BE | 2 | 1.3 |
| 1.7 | Next.js skeleton, design system nền (token, component cơ bản), i18n tiếng Việt, client API sinh từ OpenAPI | FE | 8 | 0.11 |
| 1.8 | Scaffold AI Service (FastAPI, ONNX Runtime, `/health`, Docker, CI), môi trường train, quản lý dataset (DVC) | AI | 8 | 0.2 |

**Gate:** merge `main` thì tự deploy staging và rollback được; truy cập thẳng IP origin bị chặn; restore PITR thành công.

---

## Bước 2 – Catalog, Auth, Trust, Admin, Media lõi (W5–8)

Năng lực: BE 32 · FE 16 · AI 16.

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 2.1 | Auth local (không verify email), session, refresh token rotation, revoke | BE | 5 | 1.6 |
| 2.2 | OAuth Facebook/Google, `auth_identities`, chỉ liên kết khi email đã verify bởi provider | BE | 3 | 2.1 |
| 2.3 | Rate limit + Turnstile guard, khóa tạm khi thử sai | BE | 2 | 1.4 |
| 2.4 | API hồ sơ: tên, địa điểm giao dịch, đơn vị vận chuyển, ảnh đại diện/nền, trang shop | BE | 3 | 2.1 |
| 2.5 | **Trust:** chuẩn hóa `facebook_url`, unique, blocklist, cấp L0/L1/L2 (tự động), guard theo cấp | BE | 4 | 2.1 |
| 2.6 | `legit_links` (tùy chọn), mã xác minh chủ sở hữu (tùy chọn), backend hàng đợi khiếu nại mạo danh | BE | 3 | 2.5 |
| 2.7 | RBAC `user/moderator/admin`, 2FA TOTP cho moderator/admin, audit log | BE | 4 | 2.1 |
| 2.8 | **Media lõi:** presign PUT vào `quarantine/`, `complete`, worker kiểm size + magic bytes, re-encode, bỏ EXIF, thumbnail WebP, chuyển `public/` | BE | 5 | 1.3 |
| 2.9 | Import catalog YGOJSON → `cards`, `card_printings`; index passcode/set code/tên (unaccent + trgm) | AI | 3 | 1.6 |
| 2.10 | Pipeline batch tính embedding artwork catalog → `card_embeddings` (pgvector, HNSW) | AI | 3 | 2.9 |
| 2.11 | Fine-tune detector v1 từ dữ liệu spike (theo quyết định ADR) | AI | 5 | 0.2, 1.8 |
| 2.12 | Module OCR: crop vùng passcode/set code, tra DB | AI | 3 | 2.9 |
| 2.13 | Harness đánh giá AI trong CI (bộ ảnh vàng, ngưỡng fail) | AI | 2 | 2.11 |
| 2.14 | FE: đăng ký/đăng nhập, quên mật khẩu (tùy chọn email) | FE | 3 | 2.1 |
| 2.15 | FE: hồ sơ + trang shop (khung), component upload ảnh | FE | 5 | 2.4, 2.8 |
| 2.16 | FE: cài đặt Facebook/legit, huy hiệu, nhãn "tự khai" | FE | 2 | 2.5 |
| 2.17 | FE: khung `/admin`, hàng đợi khiếu nại/xác minh, quản lý người dùng | FE | 6 | 2.7 |

**Gate:** khai Facebook hợp lệ → lên L2 ngay; trùng link (kể cả `m.facebook.com`, có tham số) bị từ chối; test phân quyền tự động đạt; brute-force bị chặn; server không gọi ra URL Facebook; file độc hại bị từ chối ở quarantine.

---

## Bước 3 – AI, Đăng bán, Tìm kiếm (W9–13)

Năng lực: BE ~20 (còn lại cho Bước 4) · FE 20 · AI 20.

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 3.1 | `ai_jobs`: hàng đợi, worker điều phối, giới hạn concurrency/timeout, tiến độ (polling; WS ở Bước 4) | BE | 4 | 2.8 |
| 3.2 | API đăng bán: nhận kết quả AI, tạo item nháp, xác nhận/sửa card (top-5), điều kiện, giá | BE | 6 | 3.1 |
| 3.3 | Máy trạng thái item `draft→active→reserved→sold`, chặn bán trùng (UPDATE có điều kiện + ràng buộc unique) | BE | 3 | 3.2 |
| 3.4 | Guard "đăng bán/đấu giá cần L2" | BE | 1 | 2.5 |
| 3.5 | Tìm kiếm: tên (trgm/unaccent), lọc level/type/attribute/rarity/giá, keyset pagination, tìm trong trang shop | BE | 5 | 2.9 |
| 3.6 | Tìm bằng ảnh: endpoint, rate limit, cache theo hash, yêu cầu đăng nhập | BE | 3 | 3.1 |
| 3.7 | Rate limit L0 theo IP cho tìm kiếm (Cloudflare + Redis-B) | BE | 1 | 1.4 |
| 3.8 | Endpoint AI: detect + crop + perspective, OCR, embedding, top-5 kèm độ tin cậy; chỉ nhận object key | AI | 7 | 2.11, 2.12 |
| 3.9 | Xử lý ảnh nhiều card; crop ghi vào `crops/` với credential tối thiểu | AI | 3 | 3.8 |
| 3.10 | Tối ưu ONNX/OpenVINO, batch, giới hạn concurrency, chống decompression bomb | AI | 3 | 3.8 |
| 3.11 | Bảng phản hồi sửa lỗi của người dùng (để cải thiện), model registry + pin hash | AI | 3 | 3.8 |
| 3.12 | Đo throughput/burst 50 ảnh, so với SLO (p95 ≤ 20s/ảnh) | AI | 1 | 3.10 |
| 3.13 | Kiểm thử hồi quy AI trong CI với bộ ảnh vàng | AI | 2 | 2.13 |
| 3.14 | FE: upload ảnh + tiến độ, màn hình xác nhận card (chọn top-5, bán lẻ/theo set) | FE | 10 | 3.2 |
| 3.15 | FE: danh sách/chi tiết card, trang shop có tìm kiếm | FE | 6 | 3.5 |
| 3.16 | FE: giao diện tìm kiếm, lọc, tìm bằng ảnh | FE | 4 | 3.5, 3.6 |

**Gate:** top-5 đúng ≥ 90% trên bộ ảnh vàng; burst 50 ảnh không làm API timeout hay chậm các request khác; không thể bán trùng một item ở hai kênh; ảnh công khai không còn EXIF GPS.

---

## Bước 4 – WS Gateway & Chat (W9–11, song song với Bước 3)

Năng lực: BE ~20 · FE 12 (FE thứ hai) · cần bổ sung từ Bước 3.

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 4.1 | `ws-gateway`: ticket ngắn hạn, kiểm `Origin`, heartbeat, giới hạn kết nối theo user/IP, ngắt khi ban/đổi mật khẩu | BE | 5 | 2.1 |
| 4.2 | Schema `conversations`, `messages` (partition theo tháng, `seq`), `client_msg_id` idempotent | BE | 5 | 1.6 |
| 4.3 | Bù tin theo `last_seq`, đếm chưa đọc, kiểm quyền subscribe từng hội thoại/phòng | BE | 3 | 4.2 |
| 4.4 | Presence/typing (Redis-B, TTL), không ghi DB | BE | 1 | 4.1 |
| 4.5 | Gửi ảnh/video qua media pipeline (10 MB / 50 MB, 60s), chỉ nhận `media_id` | BE | 2 | 2.8 |
| 4.6 | Chống lạm dụng: rate limit, giới hạn hội thoại mới/ngày cho tài khoản mới, chặn/báo cáo, cảnh báo ảnh QR ngoài luồng, cảnh báo link ngoài | BE | 2 | 4.2 |
| 4.7 | Reconnect backoff + jitter, deploy rolling có drain | BE | 1 | 4.1 |
| 4.8 | FE: thư viện client realtime (reconnect, `seq`, resync) dùng chung với auction | FE | 4 | 4.1 |
| 4.9 | FE: giao diện chat, danh sách hội thoại, thông báo | FE | 11 | 4.3 |

**Gate:** 2.000 kết nối, 50 tin/s, p95 gửi → nhận ≤ 1s; rolling deploy gateway không mất tin đã ack; test IDOR đạt; tin chứa XSS không thực thi.

---

## Bước 5 – Auction & Bid Parser (W14–18)

Năng lực: BE 40 · FE 40 (2 FE) · AI 20.

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 5.1 | Mô hình phiên + API tạo/xem + scheduler mở phiên theo lịch | BE | 5 | 3.3 |
| 5.2 | Lua script (validate, dedupe, soft-close có `MAX_EXT`, `XADD`) + test thuộc tính | BE | 4 | 0.6 |
| 5.3 | Consumer Stream → PG (`ON CONFLICT DO NOTHING`), event `extend`, dựng lại state từ PG | BE | 4 | 5.2 |
| 5.4 | Job `close_auction` (đọc lại `ends_at`), reconciler 30s, trạng thái `closing`, chờ drain, winner từ PG + đối chiếu Redis, ghi `auction_results` | BE | 6 | 5.3 |
| 5.5 | Pub/Sub kênh phiên, gộp cập nhật 200 ms, `seq`, endpoint `GET /auctions/{id}/state` | BE | 4 | 4.1, 5.2 |
| 5.6 | API bid: idempotency, rate limit, chặn người bán tự bid, tùy chọn "chỉ nhận L2" | BE | 3 | 5.2 |
| 5.7 | Luồng comment → bid, bước xác nhận bid cho ca mơ hồ/giá cao | BE | 2 | 5.6, 5.9 |
| 5.8 | Cờ shill bid (trùng IP/thiết bị, tài khoản mới bid bất thường), công cụ void bid + tính lại người dẫn đầu | BE | 3 | 5.4 |
| 5.9 | Thông tin nhận tiền: mã hóa STK, QR ở bucket private, chỉ lộ cho winner sau chốt, audit mỗi lần xem | BE | 3 | 5.1 |
| 5.10 | Test chaos/race: kill Redis-A, kill worker lúc chốt, 200 client × 1.000 bid, fuzz | BE | 3 | 5.4 |
| 5.11 | **Bid Parser** (tokenizer tuyến tính, từ điển, heuristic có điều kiện, độ tin cậy, timeout) | AI | 6 | 0.8 |
| 5.12 | Tinh chỉnh parser trên corpus ≥ 300 comment, đo false positive; fuzz/ReDoS | AI | 4 | 5.11 |
| 5.13 | Cải thiện model AI từ phản hồi sửa lỗi (vòng 1) | AI | 6 | 3.11 |
| 5.14 | Heuristic gắn cờ gian lận (cặp tài khoản, thiết bị) phục vụ 5.8 | AI | 2 | 5.8 |
| 5.15 | FE: trang phiên (đếm ngược theo giờ server, giá hiện tại, resync) | FE | 6 | 5.5 |
| 5.16 | FE: ô comment/bid, màn hình xác nhận bid, bảng lịch sử giá (sắp theo thời gian/giá) | FE | 6 | 5.7 |
| 5.17 | FE: wizard tạo phiên (ảnh, giá khởi điểm từng item, bước giá, lịch, gia hạn, thông tin nhận tiền) | FE | 8 | 5.1 |
| 5.18 | FE: bảng điều khiển phiên của người bán, trang kết quả cho winner | FE | 4 | 5.4 |

**Gate:** mỗi phiên luôn đúng một người thắng; `bid_count` Redis = số dòng PG; kill Redis/worker giữa chốt không mất bid, không chốt hai lần, không kẹt phiên; soft-close dừng ở `MAX_EXT`; false positive của parser dưới ngưỡng đã chốt; STK chỉ winner xem được.

---

## Bước 6 – Deal, Uy tín, Dispute, Thông báo, Biểu đồ giá (W19–22)

Năng lực: BE 32 · FE 32 · AI 16.

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 6.1 | Holding group `(buyer, shop)`: gom item, tính tổng tiền + phí ship; hết hạn N ngày kèm nhắc | BE | 4 | 5.4 |
| 6.2 | Máy trạng thái `deals`: hai mốc xác nhận (`buyer_confirmed_at`, `seller_confirmed_at`), nhắc ngày 2/5, `unconfirmed` sau 7 ngày | BE | 6 | 6.1 |
| 6.3 | Báo bom hàng hai chiều, cửa sổ phản hồi 48h, `bom_confirmed` / `disputed`, strike, phạt báo sai | BE | 4 | 6.2 |
| 6.4 | `user_stats` (thành công, bom, chưa xác nhận, đối tác khác nhau, theo vai trò) cập nhật theo sự kiện + job đối soát đêm, cache | BE | 4 | 6.2 |
| 6.5 | Chống làm giả chỉ số: tối đa 3 giao dịch/cặp, giá trị tối thiểu, cờ cặp lặp/trùng IP/tài khoản mới dồn dập, void | BE | 2 | 6.4 |
| 6.6 | Đánh giá hai chiều sau giao dịch | BE | 2 | 6.2 |
| 6.7 | Thông báo: bảng, đẩy qua WS, hàng đợi có retry (thắng bid, nhắc holding/xác nhận, kết quả khiếu nại) | BE | 4 | 4.1 |
| 6.8 | Báo cáo/tranh chấp: người dùng/bài/tin nhắn, hàng đợi moderator, liên kết strike/void | BE | 3 | 2.7 |
| 6.9 | Giá: `price_trades` (chỉ deal `completed`), `price_candles_daily` cập nhật gia tăng, cache, API biểu đồ | BE | 4 | 6.2 |
| 6.10 | Vòng cải thiện AI #2 + theo dõi drift | AI | 8 | 5.13 |
| 6.11 | Hỗ trợ kiểm thử đối soát `user_stats`, bộ dữ liệu giả lập chống gian lận | AI | 4 | 6.5 |
| 6.12 | Chuẩn bị bộ dữ liệu và kịch bản cho load test (Bước 7) | AI | 4 | 5.10 |
| 6.13 | FE: giao diện holding + xem ảnh card đang giữ theo shop | FE | 5 | 6.1 |
| 6.14 | FE: xác nhận "đã nhận hàng"/"đã giao hàng", báo bom, phản hồi | FE | 6 | 6.3 |
| 6.15 | FE: chỉ số uy tín trên hồ sơ, bài đăng, danh sách người bid ("Chưa đủ dữ liệu" khi < 5) | FE | 5 | 6.4 |
| 6.16 | FE: trung tâm thông báo, báo cáo/tranh chấp, đánh giá | FE | 6 | 6.7, 6.8 |
| 6.17 | FE: biểu đồ giá (Lightweight Charts, nến rỗng, nhãn "dữ liệu ít") | FE | 5 | 6.9 |
| 6.18 | FE: công cụ moderator (hàng đợi tranh chấp, void bid/deal, xem cờ) | FE | 5 | 6.8 |

**Gate:** luồng đầu-cuối thắng nhiều card → một holding group đúng tổng tiền → hai bên xác nhận → có `price_trade`; giao dịch chỉ `completed` khi đủ cả hai xác nhận; `user_stats` đối soát đúng; giao dịch tranh chấp/void không vào biểu đồ giá.

---

## Bước 7 – Hardening, tải, DR, Beta, Ra mắt (W23–26)

Năng lực: BE 32 · FE 32 · AI 16.

| ID | Task | Vai trò | pd | Phụ thuộc |
|---|---|---|---|---|
| 7.1 | Security review/pentest theo OWASP ASVS (IDOR, XSS, CSRF, CSWSH, SSRF, upload, auth, rate limit, secret) và sửa lỗi | BE | 8 | 6 |
| 7.2 | Kịch bản k6: duyệt/tìm kiếm 300 rps; WS 2k/5k/10k; phiên hot 2.000 người xem; nhiều phiên kết thúc cùng lúc; burst AI; reconnect storm | BE | 5 | 6.12 |
| 7.3 | Diễn tập DR: mất Redis-A, worker, PG (restore PITR), AI Service; đo RPO ≤ 5 phút, RTO ≤ 1 giờ | BE | 4 | 1.6 |
| 7.4 | Runbook sự cố (kẹt phiên, lệch Redis–PG, AI chậm), cảnh báo, trang status | BE | 3 | 7.2 |
| 7.5 | Tối ưu hiệu năng theo kết quả tải | BE | 6 | 7.2 |
| 7.6 | Sửa lỗi từ beta | BE | 6 | beta |
| 7.7 | FE: tối ưu hiệu năng, khả năng truy cập, mobile web | FE | 10 | 6 |
| 7.8 | FE: trang trợ giúp, onboarding, trang lỗi, SEO trang card/shop | FE | 6 | 6 |
| 7.9 | FE: sửa lỗi từ beta | FE | 12 | beta |
| 7.10 | AI: cải thiện theo phản hồi beta, theo dõi drift | AI | 12 | beta |
| 7.11 | Closed beta 100–300 người, kênh phản hồi, theo dõi AI/parser/khiếu nại/bom hàng | Cả đội | – | 7.1–7.5 |
| 7.12 | Hoàn tất pháp lý, mở dần theo đợt, theo dõi tuần đầu, sẵn sàng kill switch | Chủ dự án | – | 7.11 |

**Go/No-Go:** đạt SLO ở 2.000 CCU, không mất bid ở mọi kịch bản lỗi, không còn lỗ hổng Cao/Nghiêm trọng, DR đạt RPO/RTO, beta không có sự cố mất tiền/bid.

---

## 4. Checklist khởi động Bước 0 (cần có trước ngày đầu)

| # | Việc | Người |
|---|---|---|
| 1 | Xác nhận đội ngũ và có thêm FE thứ hai hay không (phương án A/B) | Chủ dự án |
| 2 | Nguồn ảnh card thật cho gán nhãn (ai chụp, bao nhiêu ảnh, đồng ý sử dụng) | Chủ dự án + AI |
| 3 | Tài khoản/ngân sách: Cloudflare, R2, nhà cung cấp VM, domain | Chủ dự án |
| 4 | Fanpage của nền tảng và bài ghim cho xác minh chủ sở hữu (tùy chọn) | Chủ dự án |
| 5 | Chọn đầu mối pháp lý/tư vấn | Chủ dự án |
| 6 | Quyền truy cập nhóm Facebook để lấy corpus comment bid (có xin phép) | Chủ dự án |

## 5. Rủi ro điều phối

| Rủi ro | Hành động |
|---|---|
| FE là nút thắt (Bước 3–4) | Thêm FE thứ hai hoặc chuyển sang phương án tuần tự |
| Dữ liệu gán nhãn chậm | Bắt đầu thu thập từ ngày 1, cả đội hỗ trợ trong tuần đầu |
| AI chưa đạt ngưỡng ở Gate Bước 3 | Dừng, thu hẹp phạm vi tự động hóa (luôn xác nhận tay), không chuyển sang Bước 5 khi chưa quyết định |
| Task Lua/chốt phiên bị đánh giá thấp | Review chéo, test thuộc tính, ưu tiên làm sớm (đã có PoC ở Bước 0) |
| Tham số nghiệp vụ chưa chốt làm kẹt Bước 5–6 | Chốt hết trước W9 (mục 6) |

## 6. Tham số nghiệp vụ cần chốt (trước W9)

| Tham số | Đề xuất hiện tại |
|---|---|
| `MAX_EXT` (số lần gia hạn tối đa), cửa sổ và thời gian mỗi lần gia hạn | 10 lần; ví dụ cửa sổ 2 phút, cộng 2 phút |
| `CAP_FACTOR` của parser (bội số so với giá hiện tại phải xác nhận) | Cần dữ liệu thật từ corpus |
| Thời hạn holding | 14 ngày |
| Mốc `unconfirmed` sau xác nhận một bên | 7 ngày (nhắc ngày 2, 5) |
| Cửa sổ phản hồi khi bị báo bom hàng | 48 giờ |
| Số giao dịch tối thiểu để hiện tỉ lệ bom | 5 |
| Tối đa giao dịch/cặp tài khoản được tính | 3 |
| Giá trị giao dịch tối thiểu được tính | 10.000đ |
| Giới hạn upload ảnh/video | 10 MB / 50 MB và 60 giây |
