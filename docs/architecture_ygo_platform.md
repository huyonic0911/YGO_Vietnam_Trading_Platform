# Kiến trúc tổng thể – Nền tảng Giao dịch Card Game YGO Vietnam

> Phiên bản 2 – cập nhật sau phản biện về hiệu năng, khả năng chịu tải và bảo mật.
> Tài liệu liên quan: `YGO_Vietam_Trading_Platform.docx` (yêu cầu), `implementation_plan_ygo_platform.md` (kế hoạch triển khai).

## 0. Quyết định đã chốt & thay đổi so với v1

| # | Nội dung | Quyết định |
|---|---|---|
| 1 | Quy mô | Tối đa **10.000 tài khoản**, **~5.000 DAU**. Không phải 10k đồng thời. |
| 2 | Vector DB | **pgvector** (bỏ Qdrant). ~16k vector artwork (số liệu thật từ YGOJSON, không phải 30k) × 512 chiều không cần hệ thống riêng. |
| 3 | Chống gian lận | Dùng **link Facebook cá nhân + link bài check legit** (phù hợp thói quen cộng đồng), link legit là **tùy chọn**, người mua tự quyết định. Phân cấp quyền (mục 2.4): L0 chưa đăng nhập (xem, search có rate limit); L1 đã đăng nhập (xem, chat, bid, search không giới hạn, bid không giới hạn số tiền); L2 đã khai Facebook (thêm quyền đăng bán/đấu giá). **Không có bước moderator duyệt bắt buộc.** |
| 4 | Auction | Redis Lua + Stream (không mất bid), chốt phiên có đối soát, giới hạn gia hạn (mục 1.2). |
| 5 | AI | Chạy **bất đồng bộ** qua job queue, không gọi HTTP đồng bộ từ API (mục 1.1). |
| 6 | Redis | Tách **2 instance** vì BullMQ yêu cầu `noeviction`, còn cache cần LRU. |
| 7 | Triển khai | Tách 3 entrypoint từ cùng codebase: `api`, `ws-gateway`, `worker`. |
| 8 | Bổ sung mới | Chat schema, Trust & Legit, Order/Deal, Dispute, Admin, Notification, Observability, Backup/DR. |

**Còn chờ quyết định** (xem mục 7): license YOLO (AGPL-3.0), nơi đặt hạ tầng (VN hay Singapore), tư vấn pháp lý.

---

## 1. Mô hình tải & giả định kích thước

| Chỉ số | Giả định | Ghi chú |
|---|---|---|
| Tài khoản | 10.000 | Tối đa |
| DAU | 5.000 | |
| CCU đỉnh (kết nối WS) | 500–1.000 thường, **2.000 thiết kế**, 5.000 kiểm thử, 10.000 stress | Đỉnh vào giờ cao điểm tối và cuối phiên đấu giá |
| Người xem 1 phiên hot | 500 thường, 2.000 xấu nhất | |
| Bid đỉnh | ~10/s mỗi phiên, ~30/s toàn hệ thống | Giai đoạn soft-close |
| REST đỉnh | ~100–300 rps | Ảnh phục vụ qua CDN |
| Ảnh upload | ~1.500 ảnh/ngày, burst 50 ảnh/lần | AI bắt buộc bất đồng bộ |
| Dung lượng ảnh | ~0,6 GB/ngày sau resize (~18 GB/tháng) | Chưa tính video chat |

Các số trên là **giả định**, phải được xác nhận bằng load test ở Bước 8 của kế hoạch. Với quy mô này, 2 node ứng dụng + 1 node AI + PostgreSQL + 2 Redis là đủ. Không cần Kubernetes ở giai đoạn đầu.

### Sơ đồ tổng thể

```
Client (Next.js Web / React Native sau này)
        │  HTTPS / WSS
        ▼
Cloudflare (WAF · CDN · Turnstile · Rate limit)   ← origin khóa bằng Tunnel/Authenticated Origin Pulls
        │
        ├──────────────► Core Backend (NestJS, cùng codebase, 3 entrypoint)
        │                   ├─ api         (REST)
        │                   ├─ ws-gateway  (WebSocket: chat + auction realtime)
        │                   └─ worker      (BullMQ: AI job, close auction, aggregate, notify)
        │                          │
        │          ┌───────────────┼───────────────────────┐
        │          ▼               ▼                       ▼
        │   PostgreSQL 16     Redis-A (bền vững)      Redis-B (cache)
        │   + pgvector        AOF always, noeviction  allkeys-lru
        │   (qua PgBouncer)   bid state · Stream ·    cache · rate-limit ·
        │                     BullMQ · Pub/Sub        presence
        │                          │
        │                          ▼  (job, không gọi đồng bộ)
        │                   AI / CV Service (FastAPI, nội bộ, CPU, ONNX)
        │                          │
        └──────────────────────────▼
                          Cloudflare R2 (quarantine/ · public/ · crops/ · private/)
```

---

## 2. Phân rã kỹ thuật theo module

### 2.1. AI / Computer Vision Pipeline

**Luồng bất đồng bộ**

1. Client resize ảnh (cạnh dài ≤ 2048px, JPEG/WebP) rồi xin pre-signed URL từ API. Key do **server sinh**, dạng `quarantine/{userId}/{uuid}`.
2. Client PUT thẳng lên R2, sau đó gọi `POST /media/{id}/complete`.
3. Worker kiểm tra: `HEAD` để xác nhận kích thước, kiểm tra magic bytes, **re-encode** ảnh (loại bỏ EXIF/GPS và payload ẩn), sinh thumbnail WebP, rồi chuyển sang `public/`.
4. API tạo `ai_job` rồi trả `202 + job_id`. Worker đẩy job cho AI Service chỉ bằng **object key nội bộ**, không bao giờ nhận URL tùy ý để tránh SSRF.
5. Kết quả (bbox, quad, ứng viên nhận diện) được lưu vào DB. Tiến độ gửi cho client qua WS, và client có thể polling `GET /ai-jobs/{id}` làm phương án dự phòng.

**Detect & auto-crop**
- Phát hiện card bằng detector fine-tune, sau đó perspective transform để nắn thẳng.
- 1 box: tự crop. Nhiều box: trả tọa độ về FE để người dùng tick (bán lẻ → tạo n item nháp từ crop; bán cả set → giữ ảnh gốc, danh sách card làm gợi ý mô tả).
- **Baseline:** làm thêm bộ detector cổ điển (OpenCV contour + perspective) để so sánh và dự phòng.
- **Giấy phép:** Ultralytics YOLO11 theo AGPL-3.0. Cần chọn một trong ba phương án ở mục 7 trước khi dùng cho sản phẩm.

**Nhận diện card (2 lớp)**
- **Lớp 1 – OCR** (PaddleOCR trên ONNX) vùng passcode/set code. Tra DB theo index.
  - Set code chỉ định danh **printing** (set + rarity + ngôn ngữ), không phải card duy nhất.
  - Con số chính xác thực tế phải đo ở Phase 0. **Không coi 99% là cam kết.**
- **Lớp 2 – Embedding artwork** (CLIP ViT-B/32, 512 chiều) lưu trong **pgvector**, index HNSW, cosine similarity.
  - Chỉ cần ~16k vector (14,6k card, 16,1k artwork) nên truy vấn rất nhanh. Thời gian chính là trích embedding (~100–300 ms CPU).
  - Luôn trả **top-5 ứng viên kèm độ tin cậy**. Dưới ngưỡng thì bắt người dùng xác nhận, không tự gán.
  - Đo domain gap giữa ảnh catalog và ảnh chụp thật. Có thể cần thêm embedding từ ảnh thật (feedback loop) khi người dùng sửa kết quả.

**Hiệu năng & an toàn**
- Chạy CPU với ONNX Runtime/OpenVINO. Gom batch. Mỗi worker nạp model một lần.
- Giới hạn concurrency, kích thước ảnh, số card tối đa mỗi ảnh. Chặn decompression bomb (Pillow `MAX_IMAGE_PIXELS`).
- Model dùng định dạng ONNX/safetensors và pin hash. **Không `torch.load` file không tin cậy.**
- AI Service chỉ nằm trong mạng nội bộ, xác thực service-to-service. Credential R2 của service là read-only trên `public/`, write-only trên `crops/`.
- **Tìm kiếm bằng ảnh:** cùng pipeline, nhưng rate limit theo user, cache theo hash ảnh và đặt timeout. Đây là điểm dễ bị abuse.
- Mục tiêu: p95 ≤ 20s cho mỗi ảnh, throughput ≥ 1 ảnh/s trên 8 vCPU.

### 2.2. Auction Engine

**Trạng thái phiên:** `scheduled → live → closing → closed | cancelled`

**Redis-A (AOF `always`, `noeviction`)** – volume thấp (~30 ghi/s) nên fsync mỗi lệnh vẫn rất nhẹ. Dữ liệu nằm trong hash `auction:{id}`: `status, current_price, leader_id, ends_at, ext_count, bid_count, step`.

**Đặt giá (Lua script, atomic)**

```
input : auction_id, user_id, amount (số nguyên VND), bid_id (UUID do server sinh)
1. now = redis.call('TIME')              -- giờ server là duy nhất, không dùng giờ client
2. dedupe: SETNX bid:{bid_id}            -- idempotency
3. từ chối nếu status ≠ live hoặc now ≥ ends_at
4. từ chối nếu amount < current_price + step (hoặc < giá khởi điểm khi chưa có bid)
5. cập nhật current_price, leader_id, bid_count++
6. soft-close: nếu ends_at - now ≤ window và ext_count < MAX_EXT → ends_at += ext, ext_count++
7. XADD bids:stream {auction_id, bid_id, user_id, amount, ts, ends_at, event}
8. trả {ok, current_price, ends_at, seq}
```

- Hai bid cùng giá không thể cùng hợp lệ (bước 4), nên bid **sớm hơn thắng**. Không cần tie-break riêng.
- API từ chối trước khi vào Lua nếu người bán tự bid phiên của mình, hoặc người bid thuộc cấp thấp hơn mức "chỉ nhận bid từ người đã khai Facebook (L2)" mà người bán bật cho phiên đó (mục 2.4). Không có hạn mức số tiền theo cấp.
- `MAX_EXT` (mặc định 10) và trần thời gian tổng chặn việc gia hạn vô hạn.

**Ghi bền & đối soát**
- Consumer group đọc Stream và `INSERT ... ON CONFLICT (bid_id) DO NOTHING` vào bảng `bids` (append-only), sau đó `XACK`. Event `extend` cập nhật `auctions.ends_at` trong PG.
- Nếu Redis mất dữ liệu, trạng thái phiên được dựng lại từ PG (`max(amount)`, `ends_at`, `bid_count`).

**Chốt phiên**
1. Job `close_auction` chạy trễ theo `ends_at`. Khi chạy, nó **đọc lại `ends_at` từ Redis**. Nếu `now < ends_at` (do gia hạn) thì tự delay lại, không cần xóa job cũ.
2. Cron reconciler 30 giây một lần quét các phiên `live` đã quá hạn mà chưa chốt, để không bao giờ kẹt phiên.
3. Lua đặt `status = closing` (từ chối mọi bid mới). Worker chờ đến khi số bid trong PG bằng `bid_count` trong Redis (Stream đã drain).
4. Winner = bid hợp lệ cao nhất (sớm nhất khi bằng giá) **tính từ PG**, đối chiếu với `leader_id` của Redis. Lệch thì báo động và dừng để xử lý tay.
5. Ghi `auction_results`, tạo holding, gửi thông báo thắng. Mọi bước idempotent.

**Realtime**
- Pub/Sub kênh `auction:{id}`, mỗi message kèm `seq` (= `bid_count`/version).
- WS gateway **gộp cập nhật** theo cửa sổ ~200 ms (khoảng 5 lần/giây) và chỉ gửi delta.
- Client phát hiện hụt `seq` thì gọi `GET /auctions/{id}/state` để resync. Pub/Sub là at-most-once nên bắt buộc có cơ chế này.

**Bid Parser tiếng Việt (rule-based)**
- Chạy **ở server**, đầu vào giới hạn ≤ 200 ký tự, dùng tokenizer tuyến tính (không regex backtrack) kèm timeout.
- Chuẩn hóa: bỏ dấu khi so khớp, từ điển `k, nghìn, ngàn, lít, củ, ca, chục, triệu, tr...`, số chữ ("mười", "hai lăm"...).
- Heuristic "25 → 25.000" chỉ áp dụng khi kết quả hợp lệ (≥ giá hiện tại + bước) **và** ≤ `CAP_FACTOR × giá hiện tại`.
- Mỗi kết quả có **độ tin cậy**:
  - *Cao*: đặt bid ngay.
  - *Trung bình/thấp, hoặc giá vượt ngưỡng*: comment vẫn đăng, nhưng bid chỉ có hiệu lực sau khi người dùng bấm "Xác nhận bid 25.000đ?".
- Bộ test: ≥ 300 câu comment thực tế, đo precision/recall và đặc biệt đo tỉ lệ **false positive** (hiểu nhầm số lượng, số điện thoại... thành giá).
- Rate limit: 1 bid/s/user/phiên, 5 comment/10s/user.

### 2.3. Chat & Realtime

**Gateway**
- WebSocket (NestJS) chạy ở process `ws-gateway` riêng, sticky session. Auth bằng **ticket ngắn hạn** (30–60s) do API cấp, không để token trên query string. Kiểm tra `Origin`.
- Heartbeat 25s (proxy hay cắt kết nối idle ~100s). Khi user bị ban hoặc đổi mật khẩu thì ngắt kết nối.
- Reconnect có exponential backoff + jitter. Triển khai theo rolling và drain graceful để tránh reconnect storm.
- Kiểm tra quyền ở **mỗi lần subscribe** (hội thoại, phiên đấu giá). Không subscribe kênh tùy ý.

**Giao thức tin nhắn**
- Mỗi tin có `client_msg_id` (idempotent) và `seq` tăng dần theo hội thoại. Client gửi `last_seq`, server bù tin bị lỡ.
- Presence và typing chỉ nằm trong Redis-B với TTL, **không ghi DB**.
- Lịch sử: phân trang cursor theo `seq`. Bảng `messages` partition theo tháng.

**Media**
- Dùng cùng pipeline upload như mục 2.1 (quarantine → xác thực → re-encode).
- Giới hạn mặc định: ảnh ≤ 10 MB, video ≤ 50 MB và ≤ 60 giây (cấu hình được). MVP không transcode, chỉ sinh thumbnail.
- Tin nhắn chỉ tham chiếu `media_id`, không nhận URL ngoài. Link ngoài hiển thị dạng text kèm cảnh báo, riêng link Facebook hiện cảnh báo "liên kết ngoài".
- Chống lừa đảo QR trong chat: cảnh báo khi người dùng nhận ảnh QR/số tài khoản ngoài luồng đấu giá, và gợi ý dùng thông tin tài khoản chính thức của phiên.
- Spam: rate limit tin nhắn, giới hạn số hội thoại mới/ngày với tài khoản L1 mới, nút chặn/báo cáo.

### 2.4. Trust & Legit

Nguyên tắc: link Facebook và bài check legit là **thông tin để người mua tự cân nhắc**. Nền tảng không đứng ra bảo chứng và **không có bước duyệt thủ công bắt buộc** để được đăng bán.

**Dữ liệu**
- `facebook_url`: chuẩn hóa (`facebook.com`, `m.facebook.com`, `fb.com`, bỏ tham số tracking), **unique** → một Facebook chỉ gắn với một tài khoản, cản nick clone.
- `legit_links`: **tùy chọn**, một hoặc nhiều link bài check legit, `status ∈ {active, removed}` (`removed` khi moderator gỡ do báo cáo được xác nhận).
- Hồ sơ và mỗi bài đăng/phiên hiển thị: link Facebook, huy hiệu "Có bài legit" (nếu có), tuổi tài khoản, số giao dịch thành công và tỉ lệ bom hàng (tách vai trò mua/bán, xem mục 2.6), điểm đánh giá, số strike. Nhãn rõ ràng: "Thông tin do người dùng tự khai, nền tảng chưa kiểm chứng". Tài khoản mới chưa có giao dịch gắn nhãn "Tài khoản mới".
- Nút "Mở Facebook (liên kết ngoài)" và nút "Báo cáo" luôn hiển thị.

**Quy tắc xử lý link**
- Chỉ **lưu và hiển thị**, server **không fetch** URL Facebook (tránh SSRF, đồng thời Meta chặn scraping).
- Link mở bằng `rel="noopener noreferrer nofollow ugc"`.
- Meta Graph API hiện không trả URL profile cho Facebook Login, nên **không thể tự động đối chiếu**. Cần kiểm chứng lại chính sách Meta hiện hành.

**Phân cấp quyền**

| Cấp | Điều kiện | Quyền |
|---|---|---|
| L0 | Chưa đăng nhập | Xem, tìm kiếm (có rate limit theo IP) |
| L1 | Đã đăng nhập, chưa khai Facebook | Xem, chat, bid, tìm kiếm không giới hạn |
| L2 | Đã khai `facebook_url` (bài legit là tùy chọn) | Toàn bộ quyền L1 + **đăng bán, tạo phiên đấu giá** |

- L1 → L2 là **tự động**. Hệ thống chỉ kiểm tra: URL đúng định dạng, chưa bị tài khoản khác dùng, không nằm trong blocklist. Không cần moderator duyệt.
- **L0:** rate limit ở Cloudflare và Redis-B theo IP. Không chat, không bid. Tìm kiếm bằng ảnh yêu cầu đăng nhập để bảo vệ AI Service.
- **L1 "tìm kiếm không giới hạn"** áp dụng cho tìm theo chữ. Tìm bằng ảnh vẫn có trần kỹ thuật rộng rãi để chống lạm dụng AI Service.
- **Bid không bị chặn theo cấp hay số tiền.** Bước "xác nhận bid" của parser (mục 2.2) chỉ hỏi lại khi giá bất thường (nghi gõ nhầm), người dùng vẫn đặt được.
- Người bán thấy cấp, tuổi tài khoản và số strike của từng người bid. Khi tạo phiên, người bán có thể bật "chỉ nhận bid từ người đã khai Facebook (L2)".

**Rủi ro chính và biện pháp**

Vì người bán chỉ cần tự khai link, **mạo danh Facebook của người khác hoặc dựng bài legit giả** trở thành rủi ro lớn nhất. Biện pháp:
1. **Nhãn "tự khai"** rõ ràng ở mọi nơi hiển thị.
2. **Huy hiệu tùy chọn "Đã xác minh chủ sở hữu Facebook":** người dùng bình luận mã `YGO-XXXXXX` (hết hạn 48h) vào bài ghim trên fanpage, moderator đối chiếu tài khoản bình luận với `facebook_url`. Không bắt buộc, không phải điều kiện đăng bán. Người mua có thể lọc theo huy hiệu này.
3. **Khiếu nại mạo danh:** chủ thật của Facebook bị chiếm trước có thể khiếu nại. Sau khi xác minh qua mã fanpage, moderator gỡ link khỏi tài khoản mạo danh, tài khoản đó về L1 (mất quyền đăng bán), kèm strike.
4. **Báo cáo, strike, blocklist** (bên dưới).
5. Chống shill bid: cấm người bán bid phiên của mình, `facebook_url` unique, gắn cờ tài khoản trùng IP/thiết bị và tài khoản mới bid bất thường (chỉ gắn cờ, không tự động chặn).
6. Moderator có thể **void bid** (ghi lý do, audit log) và hệ thống tính lại người dẫn đầu.

**Hậu kiểm**
- Chấm điểm giao dịch 2 chiều sau khi hoàn tất.
- Hệ thống **strike**: bom hàng (thắng bid không giao dịch), bid ảo, lừa đảo bị xác nhận → hạn chế, rồi khóa. Facebook URL của tài khoản bị khóa vào blocklist, không thể khai lại.
- Báo cáo lừa đảo được xác nhận thì gỡ link Facebook/legit khỏi hồ sơ (về L1) và đánh dấu công khai.

**Đăng ký/đăng nhập (giữ yêu cầu không verify email)**
- Facebook/Google OAuth: chỉ liên kết với tài khoản local khi email đã được provider verify. Bảng `auth_identities(provider, provider_uid)` là unique.
- Tài khoản local: argon2id, Cloudflare Turnstile, rate limit theo IP và theo tài khoản, khóa tạm khi thử sai nhiều lần.
- Quên mật khẩu cho tài khoản local: cho phép **tùy chọn thêm email** sau khi đăng ký; nếu không có thì khôi phục qua moderator bằng đối chiếu Facebook (cùng cơ chế mã xác minh ở trên).

### 2.5. Biểu đồ giá (TradingView-like)

- **Khóa chuỗi giá:** `card_printing_id + rarity + condition`. Không gộp mọi rarity vào một mã card, nếu không OHLC vô nghĩa.
- **Chỉ tính giao dịch thành công:** cả người bán và người mua đều đã xác nhận (định nghĩa ở mục 2.6). Giao dịch bom hàng, chưa xác nhận, bị moderator void hay outlier bị loại (cờ `excluded`).
- Khối lượng thưa nên vẽ biểu đồ có xử lý nến rỗng, hiển thị số giao dịch và nhãn "dữ liệu ít". Không bịa giá.
- Tổng hợp OHLCV: bảng `price_candles_daily` cập nhật gia tăng bởi worker khi có giao dịch mới (không cần materialized view). Cache kết quả trong Redis-B.
- Frontend: TradingView Lightweight Charts.

### 2.6. Holding & Deal (Order)

**Vòng đời item:** `draft → active → reserved → sold`, đồng thời `reserved` gồm "đang đấu giá" và "đang trong holding".

- Chuyển trạng thái bằng `UPDATE ... WHERE status = 'active'` (kiểm tra số dòng ảnh hưởng). Một item chỉ thuộc **một** kênh bán (bán thường hoặc đấu giá) tại một thời điểm. Cấm bán trùng một physical card.
- **Holding group** theo cặp `(buyer, shop)`: tự gom các card thắng/mua, tính tổng tiền card + phí ship (cố định hoặc "thương lượng sau").
- Luồng: `holding → negotiating` (người mua bấm "Chốt kèo", hai bên chat) → hai bên xác nhận (xem bên dưới) → `completed` → tạo `price_trade` và mời đánh giá.
- Người mua chọn "để shop giữ hàng" thì item ở lại holding. **Hết hạn sau N ngày** (mặc định 14, cấu hình) kèm nhắc trước; hết hạn thì người bán được phép giải phóng item và đánh dấu tranh chấp nếu cần.
- Thông tin STK/QR (xem mục 4.2) chỉ lộ cho **người thắng** sau khi phiên chốt.

**Xác nhận giao dịch & chỉ số uy tín**

*Giao dịch thành công (`completed`)* khi **cả hai bên đều đã xác nhận**:
- Người mua xác nhận "Đã nhận hàng".
- Người bán xác nhận "Đã giao hàng và nhận đủ tiền".
- Giao dịch chỉ được tạo qua luồng của nền tảng (từ kết quả đấu giá hoặc mua thường, qua "Chốt kèo"), giữa hai tài khoản đã đăng nhập và đã có hội thoại với nhau. Người bán luôn là L2, người mua tối thiểu L1, nên điều kiện "cả hai từ L1 trở lên" luôn được thỏa. L0 không thể tham gia giao dịch.

*Các trạng thái còn lại*
- **Chưa xác nhận:** mới một bên xác nhận. Hệ thống nhắc ở ngày 2 và ngày 5. Sau **7 ngày** kể từ lần xác nhận đầu mà bên kia vẫn im lặng thì thành `unconfirmed`. Giao dịch này **không tính là thành công và cũng không tính là bom hàng**, hiển thị riêng ("chưa xác nhận"). Hai bên vẫn có thể mở tranh chấp.
- **Bom hàng:** một bên báo bên kia không thực hiện (người bán báo người mua không nhận/không trả tiền; người mua báo người bán không giao). Bên bị báo có **48h phản hồi**.
  - Không phản hồi → `bom_confirmed`, sinh strike cho bên bị báo.
  - Có phản hồi → `disputed`, moderator quyết định. Báo sai có chủ ý thì strike cho người báo.
- **Hủy / void:** hai bên thống nhất hủy, hoặc moderator void (gian lận). Không tính vào bất kỳ chỉ số nào.

*Chỉ số hiển thị trên hồ sơ, trên bài đăng và trên danh sách người bid*, tách theo vai trò **người mua** và **người bán**:

| Chỉ số | Cách tính |
|---|---|
| Số giao dịch thành công | Số deal `completed` |
| Tỉ lệ bom hàng | `bom_confirmed / (completed + bom_confirmed)` |
| Chưa xác nhận | Số deal `unconfirmed` (hiển thị riêng) |
| Số đối tác khác nhau | Số tài khoản khác nhau đã giao dịch thành công |

- Dưới **5** giao dịch đã có kết quả (đề xuất, cấu hình được) thì ghi "Chưa đủ dữ liệu" thay vì hiện tỉ lệ, nhưng vẫn hiện số lượng. Tránh trường hợp 1 giao dịch ra 100%.
- Hiển thị cả toàn thời gian và 90 ngày gần nhất.

*Chống làm giả chỉ số* (hai nick tự xác nhận cho nhau để nâng uy tín, đặc biệt nguy hiểm vì không có duyệt thủ công):
- Hiển thị "số đối tác khác nhau" cạnh số giao dịch.
- Cùng một cặp tài khoản chỉ tính tối đa 3 giao dịch vào chỉ số (đề xuất).
- Giao dịch dưới giá trị tối thiểu (đề xuất 10.000đ, cấu hình được) không tính vào chỉ số.
- Gắn cờ cho moderator các cặp giao dịch lặp nhiều lần, hoặc trùng IP/thiết bị, hoặc tài khoản mới có nhiều giao dịch dồn dập. Moderator có thể void để loại khỏi chỉ số và biểu đồ giá.

*Triển khai*
- `deals` có `seller_confirmed_at`, `buyer_confirmed_at`, `status`, `reported_by`, `reported_at`, `contest_until`. Chuyển trạng thái trong transaction, idempotent.
- Bảng `user_stats` (số liệu tổng hợp theo vai trò) do worker cập nhật khi có sự kiện của deal, kèm job đối soát hằng đêm dựng lại từ `deals`. Hồ sơ đọc từ `user_stats` và cache ngắn hạn trong Redis-B.

### 2.7. Tìm kiếm

- Tên card (đa ngôn ngữ, có dấu): `unaccent` + `pg_trgm` + tsvector. Lọc theo level/type/attribute/rarity/giá/shop dựa trên index.
- Tìm trong trang của một shop: cùng truy vấn với điều kiện `seller_id`.
- Người chưa đăng nhập (L0): rate limit theo IP (Cloudflare + Redis-B), không tìm bằng ảnh. Người đã đăng nhập: tìm theo chữ không giới hạn.
- Phân trang bằng keyset, không dùng `OFFSET` lớn. Cache các truy vấn phổ biến ngắn hạn.
- Khi dữ liệu hoặc nhu cầu tăng nhiều, cân nhắc Meilisearch/Typesense. Chưa cần ở giai đoạn này.

### 2.8. Thông báo, Báo cáo/Tranh chấp, Admin

- **Notification:** in-app (qua WS + bảng `notifications`), Web Push sau. Hàng đợi riêng, có retry.
- **Báo cáo/tranh chấp:** báo cáo người dùng/bài đăng/tin nhắn (có ảnh và mô tả), luồng `open → investigating → resolved/dismissed`, gắn với strike và void bid.
- **Admin (`/admin`)**: RBAC `user / moderator / admin`, 2FA TOTP bắt buộc cho moderator và admin, **audit log** cho mọi thao tác nhạy cảm (gỡ link vi phạm, xác minh chủ sở hữu Facebook, void bid, khóa tài khoản, xem STK). Vai trò moderator giờ là xử lý báo cáo/khiếu nại và xác minh tùy chọn, không phải cổng duyệt bắt buộc.

---

## 3. Thiết kế cơ sở dữ liệu (khái quát)

| Nhóm | Bảng chính | Lưu ý thiết kế |
|---|---|---|
| Catalog | `cards`, `card_printings` (set_code, rarity, lang, passcode), `card_embeddings` (vector(512), HNSW) | Passcode/set code index. Giá và biểu đồ gắn với **printing**. |
| Người dùng | `users`, `auth_identities`, `user_profiles`, `meeting_locations`, `shipping_prefs` | `auth_identities(provider, provider_uid)` unique |
| Trust | `user_trust` (strikes, `fb_owner_verified`), `legit_links` (tùy chọn), `fb_verify_codes` (tùy chọn), `fb_blocklist` | `facebook_url_normalized` unique |
| Media | `media_assets` (status: quarantine/ready/rejected, owner, size, mime, hash) | Mọi tham chiếu ảnh/video đi qua `media_id` |
| Bán | `listing_items` (card_printing_id nullable, condition, price, status), `listing_media` | `status` có ràng buộc và chuyển trạng thái bằng điều kiện |
| Đấu giá | `auctions`, `auction_items`, `bids` (append-only, `voided_at/by`), `auction_results`, `seller_payment_info` | `bids.bid_id` unique; `seller_payment_info` mã hóa |
| Holding/Deal | `holding_groups`, `holding_items`, `deals` (hai mốc xác nhận, trạng thái bom/tranh chấp), `ratings`, `user_stats` | Hết hạn holding, `UNIQUE` item đang reserved, chỉ số tính từ `deals` |
| Giá | `price_trades` (printing, rarity, condition, price, source, confirmed_at, excluded), `price_candles_daily` | Chỉ giao dịch `completed` (cả hai bên xác nhận) |
| Chat | `conversations`, `conversation_members`, `messages` (partition theo tháng, `seq`), `message_media` | Index `(conversation_id, seq)` |
| Vận hành | `notifications`, `reports`, `disputes`, `strikes`, `audit_logs`, `ai_jobs` | `audit_logs` chỉ ghi thêm |

- Số tiền: `bigint` VND (không dùng float).
- Migration có phiên bản bắt buộc (không `synchronize` ở production).
- Kết nối qua **PgBouncer** (transaction pooling). WS không giữ kết nối DB.
- Backup: WAL archiving + base backup (PITR) đẩy lên R2, thử restore định kỳ.

---

## 4. Công nghệ & hạ tầng

### 4.1. Bảng công nghệ

| Tầng | Công nghệ | Lý do |
|---|---|---|
| Frontend | Next.js 14+ | SEO, SSR trang card/shop |
| Mobile | React Native | Tái sử dụng logic (giai đoạn sau) |
| Core Backend | NestJS (3 entrypoint: api / ws-gateway / worker) | Type-safe, tích hợp WS và queue; tách để event loop không bị chặn |
| AI / CV | FastAPI + ONNX Runtime (CPU) | PyTorch chỉ dùng để train/export |
| CSDL | PostgreSQL 16 + **pgvector** + PgBouncer | Một nơi cho quan hệ, giao dịch tài chính và vector |
| Redis-A | Redis 7.x, AOF `always`, `noeviction` | Bid state, Stream, BullMQ, Pub/Sub |
| Redis-B | Redis 7.x, `allkeys-lru` | Cache, rate limit, presence |
| Storage/CDN | Cloudflare R2 + CDN | Egress gần như miễn phí; thumbnail WebP |
| Edge | Cloudflare WAF, Turnstile, Tunnel | Khóa origin, chống bot |

### 4.2. Bảo mật

| Hạng mục | Biện pháp |
|---|---|
| Origin | Chỉ nhận traffic từ Cloudflare (Tunnel hoặc Authenticated Origin Pulls). Chỉ tin `CF-Connecting-IP` từ dải IP Cloudflare. |
| Xác thực | argon2id, Turnstile, rate limit, refresh token rotation, revoke và ngắt WS khi ban. Cookie `HttpOnly + Secure + SameSite`, CSRF cho các route dùng cookie. |
| Phân quyền | Kiểm tra quyền ở mọi truy vấn hội thoại/phiên/holding (chống IDOR). Test tự động cho phân quyền. |
| Upload | Quarantine → xác thực magic bytes → re-encode → public. Phục vụ từ domain riêng không cookie, `X-Content-Type-Options: nosniff`, không cho SVG. Kiểm chứng việc R2 giới hạn size lúc presign, nếu không thì giới hạn bằng bước hậu kiểm và xóa file vượt. |
| STK/QR | Mã hóa khi lưu (AES-GCM, khóa tách khỏi DB). QR lưu bucket private, truy cập bằng signed URL ngắn hạn. Chỉ lộ cho winner sau khi chốt phiên, ghi audit log mỗi lần xem. |
| XSS/Injection | Escape toàn bộ nội dung người dùng (chat, comment, mô tả). CSP nghiêm. Truy vấn tham số hóa. |
| AI Service | Mạng nội bộ, xác thực service-to-service, chỉ nhận object key, giới hạn tài nguyên, model đã pin hash. |
| Bí mật & PII | Secret trong secret manager, không commit. Log không chứa PII. Mã hóa disk/backup. Quy trình xóa dữ liệu theo yêu cầu. |
| Admin | RBAC, 2FA, audit log, IP allowlist tùy chọn. |
| Chuỗi cung ứng | Khóa phiên bản dependency, quét lỗ hổng trong CI (npm audit/pip-audit/Trivy). |

### 4.3. Triển khai & vận hành

- **Topology khởi đầu:** 2 VM ứng dụng (container `api`, `ws-gateway`, `worker`), 1 VM AI (8 vCPU), PostgreSQL (managed hoặc tự quản + PITR), Redis-A và Redis-B (A có replica). Docker Compose đủ cho giai đoạn đầu, chưa cần Kubernetes.
- **Môi trường:** dev / staging / prod, IaC (Terraform hoặc Ansible), CI/CD (lint, test, quét bảo mật, migration, deploy rolling).
- **Quan sát:** OpenTelemetry + Prometheus/Grafana (hoặc dịch vụ managed), Sentry, log có cấu trúc.
  - Cảnh báo: độ trễ Stream (consumer lag), độ sâu queue, p95 AI job, số kết nối WS, **số phiên quá hạn chưa chốt**, lệch `bid_count` Redis–PG, tỉ lệ lỗi 5xx.
- **Sao lưu/DR:** RPO ≤ 5 phút (PITR), RTO ≤ 1 giờ. Diễn tập restore trước khi ra mắt.
- **Feature flag / kill switch:** tắt được tìm kiếm bằng ảnh, AI auto-assign, đấu giá mới khi có sự cố.

### 4.4. Mục tiêu hiệu năng (SLO)

| Chỉ số | Mục tiêu |
|---|---|
| Xác nhận bid (p95) | ≤ 300 ms |
| Bid → người xem thấy (p95) | ≤ 1 s |
| API đọc (p95) | ≤ 300 ms |
| AI job mỗi ảnh (p95) | ≤ 20 s |
| Sẵn sàng | 99,5% (ưu tiên khung giờ đấu giá) |
| Mất bid đã xác nhận | 0 |

---

## 5. Rủi ro còn lại

| Rủi ro | Giảm thiểu |
|---|---|
| Độ chính xác AI thấp hơn kỳ vọng | Spike Phase 0 với dữ liệu thật, luôn có bước xác nhận của người dùng, ghi nhận sửa lỗi để cải thiện |
| Mạo danh Facebook / bài legit giả (rủi ro lớn nhất vì không duyệt thủ công) | Nhãn "tự khai", huy hiệu xác minh chủ sở hữu tùy chọn, khiếu nại mạo danh, `facebook_url` unique, hiển thị tuổi tài khoản/giao dịch/strike, strike + blocklist |
| Thanh toán ngoài nền tảng (không escrow) | Ngoài phạm vi MVP. Giảm thiểu bằng uy tín, hiển thị cấp/strike của người bid, strike + blocklist, tranh chấp |
| Dữ liệu giá thưa/dễ làm giả | Chỉ tính giao dịch cả hai bên đã xác nhận, lọc outlier, chống nick tự xác nhận cho nhau, nhãn "dữ liệu ít" |
| Moderator quá tải | Hàng đợi báo cáo/khiếu nại, tự động gắn cờ ưu tiên |
| Một Redis hỏng | Redis-A có replica + AOF, dựng lại state từ PG, reconciler |

## 6. Roadmap (tóm tắt; chi tiết ở `implementation_plan_ygo_platform.md`)

| Phase | Nội dung |
|---|---|
| 0 | Chốt quyết định + spike: AI (độ chính xác/throughput/license), Lua auction, fan-out WS, tư vấn pháp lý |
| 1 | Hạ tầng nền + Catalog (YGOJSON, printing) + Auth + Trust & Legit + Admin cơ bản |
| 2 | Media pipeline + AI Service + Đăng bán + Tìm kiếm (text & ảnh) |
| 3 | WS Gateway + Chat |
| 4 | Auction Engine + Bid Parser |
| 5 | Holding/Deal + Rating + Dispute + Notification + Biểu đồ giá |
| 6 | Hardening: bảo mật, load test (2k → 5k → 10k CCU), DR drill, closed beta, ra mắt |

## 7. Câu hỏi mở (cần chốt)

1. **Detector:** mua license Ultralytics, dùng detector license mở (YOLOX/PP-YOLOE, Apache-2.0), hay baseline OpenCV? Quyết định sau spike Phase 0.
2. **Vị trí hạ tầng:** Việt Nam hay Singapore (độ trễ, quy định lưu trữ dữ liệu)?
3. **Pháp lý:** đăng ký website TMĐT, bảo vệ dữ liệu cá nhân (Nghị định 13/2023), sở hữu trí tuệ ảnh card (Konami). Cần tư vấn chuyên môn.
4. **Tham số nghiệp vụ** (`MAX_EXT`, `CAP_FACTOR` của parser, thời hạn holding) do nghiệp vụ quyết định. Đã chốt: không có hạn mức bid theo cấp.
5. **Đội ngũ và nhân sự moderator** để ước lượng tiến độ và vận hành.
