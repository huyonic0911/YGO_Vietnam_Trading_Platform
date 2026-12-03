# Runbook sự cố (7.4)

Lệnh mẫu chạy từ thư mục gốc repo. `C="docker compose -f infra/docker-compose.dev.yml --env-file infra/.env"`. Trên production thay bằng cách truy cập tương ứng; các khóa/stream Redis giữ nguyên tên.

Nguyên tắc: **PG là nguồn sự thật của kết quả đấu giá**; Redis-A chỉ là bộ đệm tốc độ. Mọi bid đã ack đều nằm trong Stream `bids:stream` cho tới khi worker ghi vào PG.

## 1. Bid bị tồn đọng (worker chết/chậm)
Triệu chứng: `XLEN bids:stream` tăng, `bids` trong PG không tăng; người dùng thấy giá trên màn hình nhưng lịch sử bid trễ.
1. `$C exec redis-a redis-cli XPENDING bids:stream pg-writer` — xem số entry đang chờ.
2. Kiểm tra worker: `$C ps worker`, `$C logs --tail 100 worker`. Khởi động lại: `$C restart worker`. Worker tự đọc lại entry chờ (idle > ngưỡng) nên **không mất bid**.
3. Không xóa Stream thủ công.

## 2. Entry "độc" trong Stream
Triệu chứng: worker log lỗi lặp lại cùng một entry. Bid-writer tự chuyển entry hỏng sang `bids:dead` sau số lần thử tối đa.
1. `XRANGE bids:dead - + COUNT 20` để xem; lý do nằm trong field của entry.
2. Nếu là bid hợp lệ bị lỗi tạm thời, tạo lại bằng cách chuyển ngược vào `bids:stream` (XADD cùng field) — `bid_id` cố định nên ghi lặp là idempotent.

## 3. Mất Redis-A (crash/restart không còn dữ liệu)
Tác động: đặt bid báo lỗi tạm thời; phiên **không** bị chốt sai vì closer đọc lại từ PG.
1. Khởi động lại Redis-A. Phục hồi trạng thái lot từ PG (`auction_lots` + `bids`) bằng bước dựng lại của engine trước khi mở lại đặt bid; nếu chưa có lệnh dựng lại, giữ phiên ở trạng thái chờ và liên hệ dev.
2. Bid đã ack nhưng chưa kịp ghi PG khi Redis mất **hoàn toàn** (không AOF) là rủi ro đã biết: bật AOF `everysec` trên production (RPO ≤ ~1 s cho phần Stream). Chaos test `services/core/scripts/chaos-auction.ts` xác nhận không mất bid khi Redis còn dữ liệu và worker chết.
3. Sau phục hồi: chạy lại đối soát (mục 4).

## 4. Lệch Redis – PG / phiên `needs_review`
Closer so winner trong PG với Redis; lệch thì đánh dấu `needs_review` và **không** công bố người thắng.
1. Liệt kê: `SELECT id, ends_at, status FROM auction_lots WHERE status = 'needs_review';`
2. So sánh: bid cao nhất trong PG `SELECT user_id, amount, seq FROM bids WHERE lot_id = '<id>' ORDER BY amount DESC, seq LIMIT 3;` với `HGETALL lot:<id>` trên Redis-A.
3. Nếu PG đúng (trường hợp thường gặp khi Redis mất dữ liệu): moderator/admin xử lý qua công cụ admin; tuyệt đối không sửa `auction_results` bằng tay (bảng append-only theo quy ước, audit bắt buộc).
4. Ghi nhận sự cố vào audit log.

## 5. Phiên kẹt không chốt
Triệu chứng: `ends_at` đã qua > 1 phút nhưng chưa có `auction_results`.
1. Worker còn chạy? (mục 1). Vòng `auctions tick` chạy mỗi 500 ms.
2. `SELECT ZRANGEBYSCORE lots:deadlines -inf <now_ms>` trên Redis-A cho các lot đến hạn.
3. Closer an toàn khi chạy lặp (khóa + idempotent): sau khi worker sống lại phiên tự được chốt đúng một lần.

## 6. WebSocket: reconnect storm / quá tải
1. Gateway drain khi nhận SIGTERM (đóng dần, client tự kết nối lại có jitter). Triển khai theo từng instance, không restart đồng loạt.
2. Kiểm tra số kết nối và độ trễ bằng `services/core/scripts/loadtest-ws.ts` trên môi trường staging (số đo tham chiếu trong `docs/implementation_status.md`).
3. Nếu Redis-B quá tải: rate limit/cache bị ảnh hưởng nhưng đấu giá (Redis-A) không phụ thuộc Redis-B.

## 7. Kill switch (khi lộ lỗi nghiêm trọng)
- Tắt đặt bid/đăng phiên mới: tạm thời chặn route `POST /auctions*` ở Cloudflare/reverse proxy (chưa có cờ tính năng trong ứng dụng — việc còn nợ).
- Khóa tài khoản lạm dụng: công cụ admin (cần MFA); mọi thao tác ghi audit.
- Thu hồi phiên đăng nhập: đổi `JWT_SECRET` (đăng xuất toàn bộ access token) và/hoặc xóa `refresh_tokens`.

## 8. Cảnh báo cần dựng (chưa có hạ tầng quan sát)
| Chỉ số | Ngưỡng gợi ý |
|---|---|
| `XLEN bids:stream` | > 1.000 kéo dài 1 phút |
| `XLEN bids:dead` | > 0 |
| `auction_lots` `needs_review` | > 0 |
| lot quá `ends_at` 60 s chưa có kết quả | > 0 |
| tỉ lệ 5xx API | > 1% / 5 phút |
| p95 độ trễ gửi→nhận WS | > 1 s |
| dung lượng đĩa PG / Redis `used_memory` | > 80% |
Trang status và hệ thống cảnh báo cần tài khoản/hạ tầng thật (Bước 1.5), chưa làm.

## 9. Sao lưu / khôi phục PG (chưa diễn tập)
Mục tiêu RPO ≤ 5 phút, RTO ≤ 1 giờ cần PITR (WAL archiving) trên hạ tầng thật. Chưa có môi trường để diễn tập (7.3); **chưa đo** RPO/RTO.
