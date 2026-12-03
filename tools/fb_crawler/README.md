# fb_crawler – thu thập ảnh card từ group Facebook (phục vụ gán nhãn, task 0.1)

Mở Facebook bằng một trình duyệt thật (Chromium, Playwright) dưới tài khoản **của bạn**, vào từng group trong danh sách, tự cuộn và tải ảnh của các bài viết.

## Đọc trước khi chạy

- **Vi phạm điều khoản Facebook.** Điều khoản của Facebook cấm thu thập dữ liệu tự động khi chưa được cho phép bằng văn bản. Tài khoản của bạn có thể bị yêu cầu xác minh, bị giới hạn, hoặc bị khóa, và tool này không có cách nào đảm bảo tránh được. Hãy cân nhắc dùng tài khoản mà bạn chấp nhận rủi ro mất.
- **Xin phép admin group.** Ảnh thuộc về người đăng. Hãy nhờ admin group đồng ý, tốt nhất bằng một bài thông báo trong group nói rõ mục đích. Việc này cũng giúp bạn có nguồn ảnh tự nguyện, an toàn hơn về mặt pháp lý.
- **Dữ liệu cá nhân.** Ảnh có thể chứa khuôn mặt, địa chỉ, giấy tờ, thông tin giao dịch. Chỉ dùng nội bộ để huấn luyện, không công khai hay chia sẻ lại. Khi gán nhãn, hãy loại bỏ ảnh có người hoặc thông tin cá nhân. Nghị định 13/2023 về bảo vệ dữ liệu cá nhân có thể áp dụng, nên hỏi tư vấn pháp lý.
- **Giữ lượng nhỏ.** Mặc định rất thận trọng (cuộn chậm, nghỉ giữa các group, giới hạn bài/ảnh/thời gian). Tăng tốc đồng nghĩa tăng nguy cơ bị giới hạn tài khoản. Tool **không** có cơ chế che giấu hay lách phát hiện, và sẽ dừng ngay khi gặp yêu cầu xác minh hoặc cảnh báo giới hạn.

## Cài đặt

```bash
cd tools/fb_crawler
uv venv .venv --python 3.10
uv pip install --python .venv/bin/python -r requirements.txt -r requirements-dev.txt
.venv/bin/playwright install chromium
cp config.example.yaml config.yaml   # rồi điền danh sách group
```

## Chạy trên server không có màn hình

Server không có màn hình nên `login` kiểu thường không mở được cửa sổ. Dùng màn hình ảo `Xvfb` và điều khiển trình duyệt từ Chrome trên máy của bạn qua DevTools.

**1. Đăng nhập (làm một lần)**

Trên server:
```bash
cd tools/fb_crawler
xvfb-run -a .venv/bin/python crawl.py login --remote     # mặc định cổng 9222
```
Tool in ra thông báo và chờ. **Giữ nguyên terminal này.**

Trên máy của bạn:
1. Chuyển tiếp cổng 9222 của server về máy bạn. Dùng VS Code (tab **Ports** → Forward a Port → `9222`) hoặc `ssh -L 9222:127.0.0.1:9222 <user>@<server>`.
2. Mở Chrome, vào `http://localhost:9222`. Bạn sẽ thấy danh sách trang đang mở. Bấm **inspect** ở trang Facebook.
3. Trong cửa sổ DevTools, bật **Toggle screencast** (biểu tượng điện thoại/máy tính ở góc trên). Bạn sẽ thấy trang Facebook và có thể click, gõ phím như bình thường.
4. Đăng nhập, xử lý 2FA nếu có. Xong thì quay lại terminal trên server nhấn **Enter**.

Cổng DevTools chỉ nghe ở `127.0.0.1` của server, không mở ra mạng. **Không** đổi sang `0.0.0.0` vì ai kết nối được sẽ điều khiển được phiên Facebook của bạn.

Vì đăng nhập từ IP của server nên Facebook có thể coi đây là thiết bị lạ và yêu cầu xác minh. Việc đó bình thường, bạn xử lý ngay trong cửa sổ điều khiển từ xa.

**2. Thu thập ảnh**

Chạy cùng trình duyệt (có màn hình ảo) với lúc đăng nhập để hành vi giống nhau:
```bash
xvfb-run -a .venv/bin/python crawl.py crawl --dry-run
xvfb-run -a .venv/bin/python crawl.py crawl
```
Nếu gặp yêu cầu xác minh giữa chừng, tool dừng. Mở lại `login --remote` để xử lý bằng tay.

## Sử dụng

```bash
.venv/bin/python crawl.py login            # mở trình duyệt, bạn tự đăng nhập (kể cả 2FA), xong nhấn Enter
.venv/bin/python crawl.py crawl --dry-run  # thử 1 group: chỉ đếm bài/ảnh, chưa tải
.venv/bin/python crawl.py crawl            # chạy thật
.venv/bin/python crawl.py crawl --group ygo-vn-trade-1
.venv/bin/python crawl.py stats
.venv/bin/python crawl.py diagnose      # dry-run ra 0 bài? in cấu trúc trang tool nhìn thấy
```

Nên chạy `--dry-run` với một group trước để kiểm tra tool có "thấy" bài viết trong giao diện hiện tại của Facebook không.

## Kết quả

```
output/<name>/<sha16>.jpg     ảnh đã tải
output/<name>/manifest.jsonl  mỗi dòng: file, sha256, post_id, w, h, url_key, crawled_at
state.db                      để chạy lại không tải trùng
```

- Chỉ lưu ảnh và `post_id`. **Không lưu tên tác giả, nội dung bài hay bình luận.**
- Lọc ảnh nhỏ (avatar, icon, dưới `min_side_px`), bỏ ảnh trong bình luận, khử trùng theo nội dung (sha256).
- Chạy lại nhiều lần sẽ chỉ tải phần mới.

Đưa ảnh vào CVAT: tạo task trong project *YGO Card Detection*, tải thư mục `output/<name>/` lên (xem `docs/cvat_labeling_guide.md`).

## Giới hạn đã biết

- **Chưa kiểm thử với Facebook thật.** Selftest (`tests/selftest.py`) chỉ kiểm thử logic cuộn, trích xuất, lọc, khử trùng, giới hạn trên một trang giả lập. Giao diện Facebook dùng DOM bị làm rối và đổi thường xuyên, nên bộ chọn có thể cần chỉnh. Hãy thử bằng `--dry-run`.
- Chỉ lấy ảnh **hiển thị trong bảng tin** (thường độ phân giải trung bình). Bài nhiều ảnh có thể chỉ lộ vài ảnh đầu kèm "+N". Tool chưa mở từng bài để lấy đủ.
- `--dry-run` không tải ảnh nên không khử trùng theo nội dung, số ảnh đếm có thể cao hơn thực tế.
- Group riêng tư mà bạn chưa là thành viên, hoặc group bật kiểm duyệt đặc biệt, sẽ không hiện bài.
- Không tự xử lý CAPTCHA/checkpoint. Gặp là dừng, bạn tự xử lý bằng tay.

## Kiểm thử

```bash
.venv/bin/python tests/selftest.py
```

## Bảo mật

`.profile/` chứa phiên đăng nhập Facebook của bạn (cookie). Không commit, không chia sẻ, không copy lên máy khác. `.gitignore` đã loại trừ.
