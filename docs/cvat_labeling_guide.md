# CVAT – cài đặt & hướng dẫn gán nhãn ảnh card (Task 0.1)

## 1. Thông tin cài đặt trên máy này

| Mục | Giá trị |
|---|---|
| Phiên bản | CVAT v2.81.0 (tự host bằng Docker Compose) |
| Thư mục | `~/cvat/cvat-src` |
| Địa chỉ | http://10.0.64.77:8085 (bind vào IP LAN, `CVAT_HOST=10.0.64.77` trong `.env`). `localhost:8085` **không còn dùng được** |
| Đăng ký tự do | Đã chặn `/api/auth/register` từ ngoài. Tạo user bằng admin (http://10.0.64.77:8085/admin) |
| Tài khoản admin | `admin`, mật khẩu ở `~/cvat/admin_credentials.txt` (quyền 600). Nên đổi sau lần đăng nhập đầu. |
| Project đã tạo | **YGO Card Detection** (id 1) |
| Cổng | Đổi từ 8080 sang 8085/8095 trong `docker-compose.override.yml` vì 8080 đang bị dự án `hts-lookup` dùng |

Nhãn đã tạo sẵn trong project:

| Nhãn | Kiểu | Thuộc tính |
|---|---|---|
| `card` | polygon | `glare`, `sleeve`, `holo` (checkbox). Cờ `occluded` có sẵn của CVAT dùng cho card bị che |
| `code_region` | rectangle | `readable` (checkbox, mặc định bật) |

## 2. Lệnh vận hành

```bash
cd ~/cvat/cvat-src
docker compose ps                  # trạng thái
docker compose stop                # dừng (giữ dữ liệu)
docker compose up -d               # chạy lại
docker compose logs -f cvat_server # xem log
```

**Sao lưu** (dữ liệu nằm trong các volume `cvat_cvat_db`, `cvat_cvat_data`, ...):

```bash
# CSDL
docker exec cvat_db pg_dumpall -U root > ~/cvat/backup_db_$(date +%F).sql
# Ảnh và dữ liệu tải lên
docker run --rm -v cvat_cvat_data:/data -v ~/cvat:/backup alpine \
  tar czf /backup/backup_data_$(date +%F).tgz -C /data .
```

Hãy kiểm tra tên user CSDL và thử khôi phục một lần trước khi tin vào bản sao lưu.

**Nâng cấp:** `git fetch --tags && git checkout <tag mới>`, đọc `CHANGELOG.md` rồi `docker compose pull && docker compose up -d`. Sao lưu trước.

**Truy cập từ mạng LAN:** hiện chạy HTTP thuần trên `10.0.64.77:8085`, mật khẩu đi qua mạng không mã hóa. Chỉ nên dùng trong mạng nội bộ tin cậy. Nếu cần truy cập từ ngoài mạng này, đặt sau reverse proxy có HTTPS hoặc VPN và đổi `CVAT_HOST` đúng tên miền.

## 3. Quy trình gán nhãn

1. **Tạo user** cho từng người gán nhãn bằng trang admin (`/admin` → Users → Add). Tự đăng ký đã bị chặn.
2. **Tạo task:** Projects → *YGO Card Detection* → `+` → *Create a new task*. Tải ảnh lên (nên chia thành các task theo **phiên chụp/nguồn ảnh**). Đặt *Segment size* khoảng 50–100 ảnh mỗi job để chia việc.
3. **Giao job** cho từng người (*Assignee*), người khác làm *Reviewer*.
4. **Gán nhãn** trong job:
   - `card`: vẽ **polygon 4 đỉnh** bám sát viền card, luôn bắt đầu từ góc trên-trái rồi theo chiều kim đồng hồ. Tích `glare/sleeve/holo` nếu có, bật `occluded` nếu bị che.
   - `code_region`: vẽ hộp quanh vùng passcode ở góc dưới-trái. Chỉ làm trên một tập con ảnh để đánh giá OCR (đề xuất khoảng 200 ảnh).
   - Ảnh nhiều card: mỗi card một polygon riêng, không bỏ sót.
5. **Review:** reviewer mở job, kiểm tra và đánh dấu *Accept/Reject*. Cần kiểm tra chéo ít nhất 10% ảnh.
6. **Xuất dữ liệu:** project → *Actions* → *Export dataset* → chọn **COCO 1.0** hoặc một định dạng YOLO có trong danh sách. Chọn theo detector được chọn ở ADR Bước 0.

**Quy tắc chất lượng**
- Chia train/val/test **theo phiên chụp/nguồn ảnh**, không theo từng crop.
- Góc polygon phải đúng thứ tự, nếu không bước nắn thẳng (perspective transform) sẽ cho ảnh lật hoặc xoắn. Nên viết script kiểm tra thứ tự và số đỉnh trước khi huấn luyện.
- Gán cả ảnh khó: glare, sleeve, nghiêng, nền rối.
- Xóa EXIF và xin phép nếu ảnh do người khác chụp.

## 4. Việc còn lại / chưa làm

- **Gán nhãn tự động bằng SAM/detector** trong CVAT cần cài thêm thành phần serverless (Nuclio) hoặc dùng cơ chế mô hình AI của CVAT. Chưa cài. Làm sau khi có đủ ảnh, theo tài liệu CVAT.
- Chưa cấu hình HTTPS hay sao lưu định kỳ.
