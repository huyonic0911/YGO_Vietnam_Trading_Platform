#!/usr/bin/env python3
"""Kiểm thử logic cuộn / trích xuất / lọc / khử trùng lặp / giới hạn trên trang giả lập cục bộ.

KHÔNG kiểm thử với Facebook thật: DOM của Facebook thay đổi thường xuyên nên phải thử bằng tay (--dry-run).
Chạy: .venv/bin/python tests/selftest.py
"""
import functools
import http.server
import io
import json
import random
import sys
import tempfile
import threading
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import crawl  # noqa: E402

PAGE = """<!doctype html><meta charset=utf-8><body style="margin:0">
<div role="feed" id="feed"></div>
<script>
let batch = 0;
function addBatch() {
  if (batch >= 3) return;
  for (let i = 0; i < 8; i++) {
    const n = batch * 8 + i;
    const a = document.createElement('div');
    if (new URLSearchParams(location.search).get('mode') === 'posinset') a.setAttribute('aria-posinset', n + 1);
    else a.setAttribute('role', 'article');
    a.style.minHeight = '300px';
    a.innerHTML = `<a href="/groups/1/posts/${1000 + n}/">link</a>
      <img src="/img/avatar_${n}.jpg" width=40 height=40>
      <img src="/img/card_${n % 20}.jpg" style="width:100px;height:80px">
      ${n === 3 ? '<img src="/img/card_5.jpg" style="width:100px;height:80px">' : ''}
      <div role="article"><img src="/img/comment_${n}.jpg" style="width:100px;height:80px"></div>`;
    feed.appendChild(a);
  }
  batch++;
}
addBatch();
window.addEventListener('scroll', () => {
  if (window.innerHeight + window.scrollY > document.body.scrollHeight - 800) addBatch();
});
</script>"""


def make_jpeg(seed: int, size) -> bytes:
    rnd = random.Random(seed)
    img = Image.new("RGB", size)
    img.putdata([(rnd.randrange(256), rnd.randrange(256), rnd.randrange(256)) for _ in range(size[0] * size[1])])
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=90)
    return buf.getvalue()


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="fbcrawl_selftest_"))
    site = tmp / "site"
    (site / "img").mkdir(parents=True)
    (site / "index.html").write_text(PAGE, encoding="utf-8")
    for i in range(20):
        (site / "img" / f"card_{i}.jpg").write_bytes(make_jpeg(i, (500, 400)))
    for n in range(24):
        (site / "img" / f"avatar_{n}.jpg").write_bytes(make_jpeg(100 + n, (40, 40)))
        (site / "img" / f"comment_{n}.jpg").write_bytes(make_jpeg(200 + n, (500, 400)))

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site))
    handler.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"

    def cfg(**over):
        c = crawl.deep_merge(crawl.DEFAULTS, {
            "groups": [{"name": "fake", "url": f"{base}/index.html"}],
            "limits": {"stop_after_idle_scrolls": 4, "max_scrolls_per_group": 60},
            "delay": {"scroll_min_s": 0.05, "scroll_max_s": 0.1, "download_min_s": 0.0,
                      "download_max_s": 0.01, "between_groups_min_s": 0, "between_groups_max_s": 0},
            "filters": {"image_host_patterns": ["127.0.0.1"], "skip_url_substrings": [], "min_bytes": 1000},
            "browser": {"profile_dir": str(tmp / "profile"), "headless": True},
            "output_dir": str(tmp / "out"), "state_db": str(tmp / "state.db"),
        })
        return crawl.deep_merge(c, over)

    failures = []

    def check(cond, msg):
        print(("PASS " if cond else "FAIL ") + msg)
        if not cond:
            failures.append(msg)

    # 1) dry-run: đếm nhưng không ghi gì
    rc = crawl.run_crawl(cfg(), dry_run=True, check_login=False)
    check(rc == 0, "dry-run thoát mã 0")
    check(not (tmp / "out" / "fake").exists(), "dry-run không tạo file ảnh")

    # 2) chạy thật: 24 bài, 20 ảnh duy nhất; avatar nhỏ và ảnh bình luận bị loại; trùng nội dung bị khử
    rc = crawl.run_crawl(cfg(), check_login=False)
    files = sorted(p.name for p in (tmp / "out" / "fake").glob("*.jpg"))
    manifest = [json.loads(line) for line in (tmp / "out" / "fake" / "manifest.jsonl").read_text().splitlines()]
    check(rc == 0, "crawl thoát mã 0")
    check(len(files) == 20, f"lưu đúng 20 ảnh duy nhất (thực tế {len(files)})")
    check(len(manifest) == 20, "manifest có 20 dòng")
    check(all(set(r) == {"file", "sha256", "post_id", "w", "h", "url_key", "crawled_at"} for r in manifest),
          "manifest không chứa tên tác giả/nội dung bài")
    check(not any("comment" in r["url_key"] or "avatar" in r["url_key"] for r in manifest),
          "bỏ ảnh bình luận và avatar")

    # 3) chạy lại: tăng dần, không tải lại gì
    before = len(files)
    crawl.run_crawl(cfg(), check_login=False)
    after = len(list((tmp / "out" / "fake").glob("*.jpg")))
    check(after == before, "chạy lại không tải trùng")

    # 3b) giao diện mới: bài là phần tử aria-posinset (không có role=article), bình luận lồng role=article
    cfg_pi = cfg(groups=[{"name": "posinset", "url": f"{base}/index.html?mode=posinset"}],
                 state_db=str(tmp / "state_pi.db"), output_dir=str(tmp / "out_pi"))
    crawl.run_crawl(cfg_pi, check_login=False)
    pi_files = list((tmp / "out_pi" / "posinset").glob("*.jpg"))
    pi_manifest = (tmp / "out_pi" / "posinset" / "manifest.jsonl").read_text()
    check(len(pi_files) == 20, f"chế độ aria-posinset: lưu đúng 20 ảnh duy nhất (thực tế {len(pi_files)})")
    check("comment" not in pi_manifest and "avatar" not in pi_manifest, "chế độ aria-posinset: bỏ ảnh bình luận và avatar")

    # 3c) chạy lại sau khi lần 1 dừng giữa chừng: phải đi tiếp tới phần mới dù đoạn đầu toàn bài cũ.
    # Cố định khoảng cuộn (1000px) để số lần cuộn cần thiết là xác định, không phụ thuộc ngẫu nhiên.
    real_randint = crawl.random.randint
    crawl.random.randint = lambda a, b: 1000
    try:
        c3 = dict(state_db=str(tmp / "state3.db"), output_dir=str(tmp / "out3"))
        crawl.run_crawl(cfg(limits={"max_images_per_group": 17}, **c3), check_login=False)
        n_first = len(list((tmp / "out3" / "fake").glob("*.jpg")))
        crawl.run_crawl(cfg(limits={"stop_after_idle_scrolls": 4}, **c3), check_login=False)
        n_second = len(list((tmp / "out3" / "fake").glob("*.jpg")))
    finally:
        crawl.random.randint = real_randint
    check(n_first < 20 and n_second == 20,
          f"lần chạy 2 đi tiếp qua bài cũ tới phần mới ({n_first} → {n_second} ảnh, kỳ vọng 20)")

    # 4) giới hạn số ảnh
    rc = crawl.run_crawl(cfg(limits={"max_images_per_group": 5}, state_db=str(tmp / "state2.db"),
                              output_dir=str(tmp / "out2")), check_login=False)
    n2 = len(list((tmp / "out2" / "fake").glob("*.jpg")))
    check(5 <= n2 <= 6, f"dừng gần giới hạn max_images_per_group=5 (thực tế {n2})")

    srv.shutdown()
    print("\nKẾT QUẢ:", "TẤT CẢ ĐẠT" if not failures else f"{len(failures)} LỖI")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
