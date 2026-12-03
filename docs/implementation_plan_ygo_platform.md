# Kế hoạch triển khai – YGO Vietnam Trading Platform

> Căn cứ: `architecture_ygo_platform.md` (v2). Quy mô: 10k tài khoản, ~5k DAU, thiết kế cho 2.000 CCU.
> **Giả định về đội ngũ để ước lượng:** ~4 người (2 backend, 1 frontend, 1 AI/ML) + 1 moderator bán thời gian khi chạy beta (xử lý khiếu nại/báo cáo).
> Thời gian dưới đây tính theo giả định đó và chỉ mang tính tham khảo. Hãy điều chỉnh sau Bước 0.

## Tổng quan

| Bước | Nội dung | Ước lượng | Phụ thuộc | Cổng nghiệm thu (Gate) |
|---|---|---|---|---|
| 0 | Chốt quyết định & Spike rủi ro | 2 tuần | – | Có số liệu AI, PoC auction, quyết định license |
| 1 | Hạ tầng nền | 2 tuần | 0 | Deploy tự động lên staging, có quan sát |
| 2 | Catalog + Auth + Trust & Legit + Admin cơ bản | 4 tuần | 1 | Đăng ký, đăng nhập, khai Facebook (lên L2) chạy được |
| 3 | Media + AI Service + Đăng bán + Tìm kiếm | 5 tuần | 2 | Ảnh → item nháp → đăng bán đạt chỉ tiêu AI |
| 4 | WS Gateway + Chat | 3 tuần | 2 | Chat ổn định ở 2.000 kết nối giả lập |
| 5 | Auction Engine + Bid Parser | 5 tuần | 3, 4 | Không mất bid, race test đạt, chốt phiên đúng |
| 6 | Holding/Deal + Rating + Dispute + Notification + Biểu đồ giá | 4 tuần | 5 | Luồng giao dịch end-to-end |
| 7 | Hardening, load test, DR, closed beta, ra mắt | 4 tuần | 6 | Đạt SLO, qua security review, beta ổn định |

Bước 3 (AI) và Bước 4 (Chat) có thể chạy song song vì nhóm AI độc lập với nhóm realtime. Tổng cộng 29 tuần nếu tuần tự, còn khoảng 26 tuần nếu chạy song song hai bước này. **Lưu ý:** chạy song song cần thêm 1 Frontend từ Bước 3, vì với 1 FE hai bước này vượt năng lực (chi tiết ở `implementation_backlog_ygo_platform.md`). Phần lõi pipeline media (presign, quarantine, re-encode) được làm ở Bước 2 vì upload avatar cần nó.

---

## Bước 0 – Chốt quyết định & Spike rủi ro (2 tuần)

**Mục tiêu:** kiểm chứng các giả định rủi ro nhất trước khi đầu tư xây dựng.

**Công việc**
1. **Spike AI (1,5 tuần)**
   - Thu thập và gán nhãn 500–1.000 ảnh card thật (nhiều góc, sleeve, glare, nhiều card/ảnh).
   - So sánh detector: YOLO11n, YOLOX/PP-YOLOE (license mở), baseline OpenCV. Đo mAP và độ lệch crop.
   - Đo OCR passcode/set code (PaddleOCR) trên crop thật.
   - Đo CLIP embedding trên artwork thật so với catalog: top-1 và top-5.
   - Benchmark CPU (4 và 8 vCPU): thời gian mỗi ảnh, throughput, RAM mỗi worker, so sánh PyTorch với ONNX Runtime.
2. **PoC Auction Lua (1 tuần)**
   - Script Lua + Stream + consumer ghi PG + chốt phiên.
   - Test race: 200 client bid đồng thời lên một phiên. Kill Redis giữa chừng với AOF `always`, kiểm tra không mất bid đã ack.
3. **PoC WS fan-out (3 ngày)**
   - 2.000–5.000 kết nối giả lập vào một phiên, 10 bid/s, gộp cập nhật 200 ms. Đo CPU/RAM, độ trễ, hành vi khi reconnect.
4. **Bid Parser (3 ngày)**
   - Thu thập ≥ 300 comment mẫu từ nhóm Facebook thực tế. Dựng bộ test ban đầu.
5. **Chốt quyết định**
   - Detector và license (mục 7 của kiến trúc).
   - Hạ tầng (VN hay SG), nhà cung cấp.
   - Thời hạn holding, `MAX_EXT`, `CAP_FACTOR` của parser. (Đã chốt: không có hạn mức bid theo cấp.)
   - Tư vấn pháp lý: đăng ký TMĐT, bảo vệ dữ liệu cá nhân, sở hữu trí tuệ ảnh card.
   - Kiểm tra R2: giới hạn size lúc presign, chính sách Meta về link Facebook.

**Sản phẩm bàn giao:** báo cáo spike (số liệu AI, PoC), ADR cho các quyết định, cập nhật kiến trúc nếu số liệu khác giả định.

**Tiêu chí nghiệm thu**
- Có số liệu độ chính xác và throughput thực tế. Nếu OCR + embedding top-5 < ngưỡng chấp nhận (đề xuất ≥ 90% có card đúng trong top-5), **dừng và điều chỉnh phạm vi AI** (ví dụ luôn bắt xác nhận tay).
- PoC auction: 0 bid mất, winner luôn khớp giữa Redis và PG.

**Rủi ro:** thu thập dữ liệu mất nhiều thời gian hơn dự kiến → bắt đầu thu thập ngay từ ngày đầu.

---

## Bước 1 – Hạ tầng nền (2 tuần)

**Công việc**
1. Repo, cấu trúc modular monolith NestJS với 3 entrypoint (`api`, `ws-gateway`, `worker`), repo/package riêng cho AI Service và Next.js.
2. CI/CD: lint, test, quét bảo mật (npm audit, pip-audit, Trivy), build image, migration, deploy rolling lên staging.
3. IaC cho staging/prod: VM, PostgreSQL (+ PgBouncer, pgvector, PITR), Redis-A (AOF `always`, `noeviction`, replica), Redis-B (`allkeys-lru`), R2 buckets (`quarantine/`, `public/`, `crops/`, `private/`).
4. Cloudflare: DNS, WAF, rate limit, Turnstile, Tunnel (khóa origin), cấu hình đọc `CF-Connecting-IP` đúng cách.
5. Quản lý secret, cấu hình theo môi trường, feature flag/kill switch.
6. Quan sát: log có cấu trúc (không PII), OpenTelemetry, Prometheus/Grafana, Sentry, các cảnh báo nền (mục 4.3 kiến trúc).
7. Migration framework có phiên bản; seed dữ liệu dev.

**Sản phẩm:** môi trường staging chạy được, pipeline xanh, dashboard cơ bản.

**Nghiệm thu**
- Merge vào `main` thì tự deploy staging, rollback được trong vài phút.
- Truy cập thẳng IP origin bị chặn.
- Restore thử một bản backup PITR thành công.

---

## Bước 2 – Catalog, Auth, Trust & Legit, Admin cơ bản (4 tuần)

**Công việc**
1. **Catalog**
   - Import dữ liệu YGOJSON: `cards`, `card_printings` (set code, rarity, lang, passcode).
   - Index passcode/set code, tên (unaccent + pg_trgm).
   - Kiểm tra giấy phép dữ liệu/ảnh, quy trình cập nhật catalog định kỳ.
2. **Auth**
   - Đăng ký local (không verify email), Facebook OAuth, Google OAuth, bảng `auth_identities`.
   - argon2id, Turnstile, rate limit, khóa tạm khi thử sai, refresh token rotation, revoke.
   - Chỉ liên kết social với tài khoản có sẵn khi email đã verify bởi provider.
   - Tùy chọn thêm email, quy trình khôi phục qua moderator.
3. **Profile**
   - Tên, địa điểm giao dịch (một hoặc nhiều/chỉ ship), đơn vị vận chuyển ưa thích, ảnh đại diện/nền (qua pipeline media đơn giản), trang shop.
4. **Trust & Legit**
   - Khai `facebook_url` (chuẩn hóa, unique) và `legit_links` (tùy chọn). Cấp L0 (chưa đăng nhập) / L1 (đã đăng nhập) / L2 (đã khai Facebook). L1 → L2 **tự động**, hệ thống chỉ kiểm tra định dạng, unique, blocklist. **Không có bước moderator duyệt.**
   - Hiển thị trên profile và bài đăng: link Facebook, huy hiệu "Có bài legit", tuổi tài khoản, số giao dịch, điểm đánh giá, strike, nhãn "tự khai, chưa kiểm chứng". Link mở với `rel="noopener noreferrer nofollow ugc"`, cảnh báo liên kết ngoài.
   - **Tùy chọn:** mã xác minh `YGO-XXXXXX` (hết hạn 48h) để lấy huy hiệu "Đã xác minh chủ sở hữu Facebook". Không phải điều kiện đăng bán.
   - Quy trình khiếu nại mạo danh: gỡ link khỏi tài khoản mạo danh (về L1), strike.
   - Rate limit cho L0 (theo IP) ở Cloudflare và Redis-B.
5. **Admin cơ bản**
   - RBAC `user/moderator/admin`, 2FA TOTP cho moderator/admin.
   - Hàng đợi khiếu nại mạo danh và xác minh chủ sở hữu (tùy chọn), gỡ link vi phạm, khóa tài khoản, blocklist Facebook.
   - Audit log cho mọi thao tác nhạy cảm.
6. Frontend: đăng ký/đăng nhập, profile, trang cài đặt xác minh, trang admin.

**Sản phẩm:** người dùng đăng ký, khai link Facebook là lên L2 ngay, không cần duyệt.

**Nghiệm thu**
- Hai tài khoản không thể dùng cùng một `facebook_url` đã chuẩn hóa (kể cả `m.facebook.com` hay có tham số).
- Test phân quyền tự động: người dùng thường không truy cập được `/admin`; thao tác admin đều có audit log.
- Brute-force đăng nhập bị chặn bằng rate limit.
- Xác minh server **không** gọi ra URL Facebook.
- Khai Facebook hợp lệ thì lên L2 ngay lập tức; link trùng hoặc nằm trong blocklist bị từ chối.
- L0 không chat/bid được, bị rate limit theo IP; L1 không đăng bán được.

**Rủi ro:** không duyệt thủ công nên mạo danh Facebook/bài legit giả dễ hơn → nhãn "tự khai" rõ ràng, khiếu nại nhanh, đo số báo cáo mạo danh trong beta.

---

## Bước 3 – Media, AI Service, Đăng bán, Tìm kiếm (5 tuần)

**Công việc**
1. **Pipeline media**
   - Pre-signed PUT vào `quarantine/{userId}/{uuid}`, `POST /media/{id}/complete`.
   - Worker: kiểm size/magic bytes, re-encode (xóa EXIF), sinh thumbnail WebP, chuyển sang `public/`; từ chối và xóa file không hợp lệ.
   - Domain tách riêng không cookie, `nosniff`, không cho SVG. Client resize trước khi upload.
2. **AI Service (FastAPI + ONNX)**
   - Endpoint nội bộ nhận object key: detect + crop + perspective, OCR, embedding, truy vấn pgvector trả top-5 kèm độ tin cậy.
   - Hàng đợi `ai_jobs`, giới hạn concurrency, timeout, chặn decompression bomb, xác thực service-to-service, credential R2 tối thiểu quyền.
3. **Luồng đăng bán**
   - Upload ảnh → `202` + `job_id` → tiến độ qua polling (WS bổ sung ở Bước 4).
   - 1 card: tạo item nháp. Nhiều card: người dùng tick bán lẻ/bán theo set.
   - Người dùng xác nhận/sửa card (top-5), điền condition, giá. Lưu phản hồi sửa lỗi để cải thiện.
   - Publish yêu cầu cấp L2. Chuyển trạng thái item `draft → active` bằng điều kiện chống bán trùng.
4. **Tìm kiếm**
   - Tìm theo tên, lọc theo level/type/attribute/rarity/giá, tìm trong trang shop, keyset pagination.
   - Tìm bằng ảnh qua cùng pipeline, kèm rate limit và cache theo hash.
5. Frontend: trang upload, màn hình xác nhận card, danh sách/chi tiết card, trang shop, tìm kiếm.

**Sản phẩm:** người bán L2 đăng một ảnh nhiều card, xác nhận, đăng bán; người mua tìm được.

**Nghiệm thu**
- Trên bộ ảnh thật của Bước 0: card đúng nằm trong top-5 ≥ 90% (con số do Bước 0 xác nhận).
- Burst 50 ảnh: toàn bộ xong trong thời gian chấp nhận được, API không timeout, các request khác không chậm lại.
- File độc hại (polyglot, SVG, ảnh khổng lồ) bị từ chối. Ảnh công khai không còn EXIF GPS.
- Không thể đăng bán trùng một item ở hai kênh.

**Rủi ro:** độ chính xác thấp → mặc định bắt xác nhận tay, tắt tự gán bằng feature flag.

---

## Bước 4 – WS Gateway & Chat (3 tuần, có thể song song với Bước 3)

**Công việc**
1. `ws-gateway` tách process: auth bằng ticket ngắn hạn, kiểm tra `Origin`, heartbeat, giới hạn kết nối theo user/IP, ngắt kết nối khi ban/đổi mật khẩu.
2. Hội thoại 1–1: `conversations`, `messages` (partition theo tháng, `seq`), `client_msg_id` idempotent, bù tin theo `last_seq`.
3. Presence/typing trong Redis-B (TTL), không ghi DB. Đếm tin chưa đọc.
4. Gửi ảnh/video qua pipeline media (limit 10 MB / 50 MB, 60s), chỉ nhận `media_id`.
5. Chống lạm dụng: rate limit tin nhắn, giới hạn hội thoại mới/ngày cho tài khoản mới (L1), chỉ người đã đăng nhập mới chat được, chặn/báo cáo người dùng, cảnh báo ảnh QR ngoài luồng, hiển thị cảnh báo cho link ngoài.
6. Reconnect: exponential backoff + jitter; deploy rolling có drain.
7. Frontend: giao diện chat, danh sách hội thoại, thông báo realtime.

**Nghiệm thu**
- Test tải: 2.000 kết nối, 50 tin/s, p95 gửi → nhận ≤ 1s.
- Rolling deploy gateway không gây mất tin (đã ack) và không tạo reconnect storm.
- Test IDOR: không đọc/subscribe được hội thoại của người khác.
- Tin XSS trong chat không thực thi.

---

## Bước 5 – Auction Engine & Bid Parser (5 tuần)

**Công việc**
1. **Mô hình & API**
   - Tạo phiên: ảnh, giá khởi điểm từng item, bước giá, lịch bắt đầu (mặc định ngay), `ends_at`, cấu hình soft-close (`window`, `ext`, `MAX_EXT`), thông tin nhận tiền (STK/QR mã hóa), phí ship.
   - Trạng thái `scheduled → live → closing → closed | cancelled`, job mở phiên theo lịch.
2. **Engine (theo kiến trúc 2.2)**
   - Lua script, idempotency theo `bid_id`, Stream + consumer ghi `bids` append-only, event `extend`.
   - Job `close_auction` đọc lại `ends_at` rồi tự delay lại nếu cần, reconciler 30s quét phiên quá hạn.
   - Chốt phiên: `closing` → drain → winner từ PG, đối chiếu Redis, ghi `auction_results`, tạo holding, thông báo.
   - Dựng lại state Redis từ PG.
3. **Realtime:** Pub/Sub, `seq`, gộp cập nhật 200 ms, `GET /auctions/{id}/state` để resync, đếm ngược theo giờ server.
4. **Bid Parser**
   - Tokenizer tuyến tính, từ điển tiếng Việt, heuristic có điều kiện, độ tin cậy, bước xác nhận cho trường hợp mơ hồ/giá cao.
   - Rate limit bid và comment.
5. **Chống gian lận trong phiên:** chặn người bán bid phiên mình, hiển thị cấp và strike của người bid cho người bán, tùy chọn "chỉ nhận bid từ người đã khai Facebook (L2)" theo từng phiên, gắn cờ tài khoản mới bid bất thường và tài khoản trùng IP/thiết bị, công cụ moderator void bid (có lý do, audit log, tính lại người dẫn đầu).
6. **Bảo mật thông tin thanh toán:** mã hóa STK, QR ở bucket private, chỉ lộ cho winner sau khi chốt, audit mỗi lần xem.
7. Frontend: trang phiên, ô comment/bid, bảng lịch sử giá (sắp xếp theo thời gian/giá), đồng hồ đếm ngược, màn hình xác nhận bid.

**Nghiệm thu**
- Race test: 200 client × 1.000 bid, mỗi phiên luôn đúng một người thắng, `bid_count` Redis = số dòng PG.
- Kill Redis-A, kill worker giữa lúc chốt: không mất bid đã ack, không chốt hai lần, không kẹt phiên.
- Soft-close dừng ở `MAX_EXT`.
- Bid Parser trên ≥ 300 comment mẫu: tỉ lệ false positive thấp (ngưỡng do bạn quyết, đề xuất < 1% đối với bid được áp dụng tự động; các ca mơ hồ phải đi qua bước xác nhận).
- Fuzz/ReDoS không làm chậm event loop.
- STK chỉ winner thấy; truy cập được ghi log.

**Rủi ro:** logic tiền tệ là điểm khó nhất → review code chéo, property-based test cho Lua/chốt phiên.

---

## Bước 6 – Holding/Deal, Rating, Dispute, Notification, Biểu đồ giá (4 tuần)

**Công việc**
1. **Holding/Deal**
   - Holding group theo `(buyer, shop)`, tự gom và tính tổng tiền + phí ship.
   - Luồng "Chốt kèo" → `negotiating` → **người mua "Đã nhận hàng" + người bán "Đã giao hàng và nhận đủ tiền"** → `completed`; lựa chọn "để shop giữ".
   - Một bên xác nhận, bên kia im lặng: nhắc ngày 2 và 5, sau 7 ngày thành `unconfirmed` (không tính thành công, không tính bom).
   - Báo "bom hàng" (hai chiều): bên bị báo có 48h phản hồi; không phản hồi → `bom_confirmed` + strike; có phản hồi → `disputed`, moderator quyết định; báo sai có chủ ý bị strike.
   - Hết hạn holding sau N ngày kèm nhắc trước, người bán giải phóng được item.
   - Người mua xem ảnh các card đang hold theo từng shop.
2. **Rating & Strike**
   - Đánh giá hai chiều sau giao dịch. Hệ thống strike dẫn đến hạn chế/khóa, blocklist Facebook khi khóa.
   - **Chỉ số uy tín** trên hồ sơ, bài đăng và danh sách người bid: số giao dịch thành công, tỉ lệ bom hàng (tách vai trò mua/bán), chưa xác nhận, số đối tác khác nhau. Dưới 5 giao dịch có kết quả thì ghi "Chưa đủ dữ liệu". Bảng `user_stats` do worker cập nhật, kèm job đối soát hằng đêm.
   - **Chống làm giả chỉ số:** tối đa 3 giao dịch/cặp tài khoản được tính, giá trị tối thiểu, gắn cờ cặp lặp/trùng IP/tài khoản mới dồn dập, moderator void được.
3. **Báo cáo/Tranh chấp**
   - Báo cáo người dùng/bài/tin nhắn (ảnh + mô tả), hàng đợi moderator, trạng thái xử lý, liên kết với strike và void bid.
4. **Notification**
   - In-app (WS + bảng), thông báo thắng bid, nhắc holding, kết quả xử lý khiếu nại/báo cáo. Hàng đợi có retry.
5. **Biểu đồ giá**
   - `price_trades` chỉ nhận giao dịch `completed` (cả hai bên xác nhận), cờ `excluded` cho outlier/void.
   - Worker cập nhật `price_candles_daily` gia tăng, cache Redis-B.
   - Lightweight Charts, khóa theo printing + rarity + condition, nhãn "dữ liệu ít", xử lý nến rỗng.

**Nghiệm thu**
- Test end-to-end: thắng nhiều card của một shop → một holding group đúng tổng tiền → hoàn tất → có `price_trade`.
- Một giao dịch bị tranh chấp không đi vào biểu đồ giá.
- Không thể hoàn tất cùng một item hai lần (test đồng thời).
- Giao dịch chỉ `completed` khi đủ **cả hai** xác nhận. Một bên xác nhận sau 7 ngày thì thành `unconfirmed`, không vào chỉ số thành công/bom và không vào biểu đồ giá.
- Quy trình bom hàng: không phản hồi sau 48h thì `bom_confirmed` và có strike; có phản hồi thì sang `disputed`. Tỉ lệ bom hiển thị đúng công thức, dưới 5 giao dịch hiển thị "Chưa đủ dữ liệu".
- Test chống làm giả: cặp tài khoản giao dịch lặp quá 3 lần không tăng thêm chỉ số; giao dịch dưới giá trị tối thiểu không được tính; void thì chỉ số và biểu đồ giá được tính lại.
- Job đối soát đêm cho ra `user_stats` đúng bằng tính trực tiếp từ `deals`.

---

## Bước 7 – Hardening, Load test, DR, Closed beta, Ra mắt (4 tuần)

**Công việc**
1. **Security review**
   - Pentest nội bộ/ngoài theo OWASP ASVS (IDOR, XSS, CSRF, CSWSH, SSRF, upload, auth, rate limit, secret).
   - Rà soát phân quyền tự động, quét phụ thuộc, kiểm tra cấu hình Cloudflare và origin lock.
2. **Load test** (k6 hoặc tương đương)

| Kịch bản | Mục tiêu |
|---|---|
| Duyệt/tìm kiếm | 300 rps, p95 ≤ 300 ms |
| WS | 2.000 CCU ổn định, 5.000 vẫn đạt SLO, 10.000 không sập (suy giảm có kiểm soát) |
| Phiên hot | 2.000 người xem, 10 bid/s, bid p95 ≤ 300 ms, hiển thị ≤ 1s |
| Cuối phiên | Nhiều phiên kết thúc cùng lúc, 30 bid/s toàn hệ thống |
| AI | Burst 50 ảnh × nhiều người dùng, hệ thống khác không chậm |
| Reconnect | Khởi động lại gateway khi 2.000 kết nối, hồi phục không bão |

3. **Độ tin cậy**
   - Diễn tập: mất Redis-A, mất worker, mất PG (restore PITR), mất AI Service. Kiểm tra RPO ≤ 5 phút, RTO ≤ 1 giờ.
   - Chaos test cho reconciler: phiên quá hạn luôn được chốt.
4. **Vận hành**
   - Runbook sự cố (kẹt phiên, lệch Redis–PG, AI chậm), cảnh báo, on-call, trang status.
   - Quy trình moderator: xử lý khiếu nại mạo danh, tranh chấp, void bid; đào tạo.
5. **Closed beta**
   - Mời 100–300 người dùng từ cộng đồng, kèm kênh phản hồi. Theo dõi tỉ lệ sai của AI, parser, số khiếu nại mạo danh, số tranh chấp.
   - Tinh chỉnh ngưỡng AI/parser theo dữ liệu thật. Theo dõi tỉ lệ bom hàng và mạo danh để quyết định có cần bổ sung ràng buộc (ví dụ yêu cầu xác minh chủ sở hữu trước khi bán) không.
6. **Ra mắt**
   - Mở dần theo đợt (waitlist), giám sát chặt tuần đầu, sẵn sàng kill switch (tìm kiếm ảnh, tự gán AI, tạo phiên mới).
   - Hoàn tất các hạng mục pháp lý đã xác định ở Bước 0.

**Nghiệm thu / Go-No-Go**
- Đạt SLO trong mục 4.4 của kiến trúc ở mức 2.000 CCU, không mất bid ở mọi kịch bản lỗi.
- Không còn lỗ hổng mức Cao/Nghiêm trọng chưa xử lý.
- Diễn tập DR đạt RPO/RTO, runbook đã được thử.
- Beta: không có sự cố mất tiền/mất bid, tỉ lệ tranh chấp trong ngưỡng đã thỏa thuận.

---

## Phụ lục A – Quản lý rủi ro xuyên suốt

| Rủi ro | Dấu hiệu sớm | Hành động |
|---|---|---|
| AI kém chính xác | Top-5 < 90% ở spike | Giảm phạm vi tự động hóa, luôn xác nhận tay, thu thêm dữ liệu |
| Mạo danh Facebook / bài legit giả | Nhiều khiếu nại mạo danh, báo cáo lừa đảo từ tài khoản L2 | Đẩy mạnh huy hiệu xác minh tùy chọn, gỡ link nhanh, cân nhắc thêm ràng buộc nếu tỉ lệ cao |
| Quá tải moderator | Hàng đợi khiếu nại/báo cáo > 48h | Bán tự động hóa, thêm moderator, ưu tiên theo cờ |
| Lỗi logic auction | Lệch Redis–PG, phiên kẹt | Alert, kill switch, dừng tạo phiên mới, xử lý theo runbook |
| Trễ tiến độ | Spike kéo dài, AI cần tinh chỉnh | Giữ Gate của từng bước, cắt giảm tính năng phụ (tìm kiếm bằng ảnh, Web Push) |

## Phụ lục B – Việc có thể cắt/ hoãn nếu cần rút tiến độ

1. Tìm kiếm bằng ảnh người dùng (giữ nhận diện khi đăng bán).
2. Video trong chat (giữ ảnh trước).
3. Web Push và ứng dụng mobile.
4. Biểu đồ giá nâng cao (giữ biểu đồ nến ngày).
5. Heuristic nội suy giá của parser (chỉ nhận định dạng rõ ràng + xác nhận).

**Không được cắt:** AOF/đối soát auction, quarantine upload, phân cấp quyền (L0/L1/L2), quy trình khiếu nại mạo danh, audit log admin, backup + diễn tập restore.
