# Catalog YGO – cài đặt và số liệu thực tế (task 2.9)

Nguồn: [YGOJSON](https://github.com/iconmaster5326/YGOJSON), bản `aggregate.zip` dựng sẵn (không chạy bộ sinh dữ liệu của họ vì nó tải Yugipedia nhiều giờ).
Dữ liệu gốc của YGOJSON lấy từ YGOPRODeck, Yaml Yugi và Yugipedia. Mã YGOJSON theo MIT, nhưng **dữ liệu và ảnh card có chủ sở hữu riêng** (xem mục "Pháp lý").

## Số liệu thực tế (YGOJSON increment 2339)

| Đối tượng | Số lượng | Ghi chú |
|---|---|---|
| Card duy nhất | **14.616** | monster 9.242 · spell 2.838 · trap 2.059 · token 301 · skill 176. **Không phải 30k** như ước tính ban đầu |
| Ảnh/artwork (mỗi cái một passcode) | 16.121 | 1.173 card có nhiều artwork. Đây là số vector embedding cần tính |
| Passcode | 14.389 dòng tra cứu | 517 card không có passcode (370 là skill/token) |
| Bản dịch tên/hiệu ứng | 118.361 | 10 ngôn ngữ (en, ja, fr, de, it, es, ko, pt, zh-CN, zh-TW), chưa có tiếng Việt |
| Set | 3.306 | |
| Printing | 427.022 dòng | card × set × locale × edition; 393.513 dòng có set code; 256.732 set code khác nhau |

## Chạy

```bash
# 1) PostgreSQL 16 + pgvector (chỉ bind 127.0.0.1:5442; mật khẩu ngẫu nhiên trong infra/.env, đã gitignore)
docker compose -f infra/docker-compose.dev.yml --env-file infra/.env up -d

# 2) Tạo schema (idempotent, theo dõi bằng bảng schema_migrations)
cd tools/catalog_import && uv venv .venv --python 3.10 && uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python migrate.py

# 3) Tải dữ liệu YGOJSON vào thư mục riêng rồi import (~45–90 giây)
mkdir -p ~/ygojson/data-aggregate && cd ~/ygojson/data-aggregate
curl -L -o aggregate.zip https://github.com/iconmaster5326/YGOJSON/releases/download/v1/aggregate.zip && unzip -o aggregate.zip
cd - && .venv/bin/python import_ygojson.py --data ~/ygojson/data-aggregate
```

Kết nối thử: `docker exec -it ygo_postgres psql -U ygo -d ygo`.

Import chạy lại được nhiều lần (upsert theo khóa chính). Dòng đã bị xóa khỏi nguồn **không** tự bị xóa khỏi DB, vì card đã có ảnh/embedding/giá gắn vào thì không nên mất âm thầm.

## Schema (db/migrations/0001_catalog.sql)

`cards` · `card_texts` (theo ngôn ngữ) · `card_images` · `card_passwords` (tra passcode → card) · `card_embeddings` (rỗng, chờ bước AI 2.10) · `sets` · `set_locales` · `printings`.

Đã kiểm tra các truy vấn chính dùng đúng index:

| Truy vấn | Kết quả |
|---|---|
| Passcode `89631139` → Blue-Eyes White Dragon | Index-only scan trên khóa chính |
| Tìm tên gõ thiếu `blue eyes whit drago` | Trả đúng Blue-Eyes White Dragon (độ giống 0,76), ~50 ms trên 118k dòng (tất cả ngôn ngữ), nên lọc thêm theo `lang` hoặc dùng LIMIT |
| Tìm tên tiếng Nhật chứa `青眼` | Hoạt động |
| Set code `LOB-EN001` | Index scan, ~0,5 ms |

## Điều cần biết khi dùng dữ liệu

1. **Set code không đủ định danh một printing.** Cùng một set code có thể thuộc nhiều bản ghi set khác nhau: ví dụ `LOB-EN001` nằm ở hai set cùng tên "Legend of Blue Eyes White Dragon", và các set quà tặng giải đấu dùng chung mã `2024-EN003`. Khoảng 6.800 nhóm (13.852 dòng, ~3%) bị trùng như vậy. Khi OCR đọc ra set code, kết quả có thể là nhiều ứng viên, cần cho người dùng xác nhận. **Khóa chuỗi giá nên là `(card_id, set_code, rarity, edition, locale)`**, không phải riêng set code.
2. **Printing có `locale = ''` hoặc `edition = ''`** nghĩa là nguồn không ghi (586 khối nội dung không có locale). Đây là giá trị đặt sẵn, không phải lỗi.
3. **15 passcode dùng chung cho nhiều card** (khóa chính của `card_passwords` là `(password, card_id)`). Tra passcode có thể trả nhiều hơn một card.
4. **ATK/DEF `?`** được lưu thành `atk = NULL` kèm `atk_unknown = true` (92 card ATK, 63 card DEF).
5. **Chưa có tên tiếng Việt.** Người dùng tìm bằng tên tiếng Anh hoặc ngôn ngữ khác. Nếu cần tiếng Việt thì phải bổ sung nguồn riêng.
6. **Dữ liệu nguồn cập nhật hằng ngày.** Hiện lấy một bản chụp. Cần quy trình cập nhật định kỳ (tải lại aggregate rồi chạy lại import).

## Pháp lý và bước tiếp theo

- Ảnh card (`card_images.art_url`, `card_url`) là URL tới `images.ygoprodeck.com`. **Đừng hotlink trong sản phẩm** và đừng tải hàng loạt khi chưa kiểm tra điều khoản của YGOPRODeck về tải ảnh. Hình card thuộc bản quyền Konami. Bước tính embedding (2.10) cần ~16k ảnh artwork, cần quyết định nguồn tải một cách có kiểm soát và tải **một lần** rồi lưu cục bộ.
- Mục "Pháp lý" trong kiến trúc (câu hỏi mở số 3) vẫn cần tư vấn chuyên môn.
