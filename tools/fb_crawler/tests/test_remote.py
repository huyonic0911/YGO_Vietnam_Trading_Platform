#!/usr/bin/env python3
"""Kiểm thử trang điều khiển từ xa: dùng FIREFOX làm máy khách để khớp trình duyệt của người dùng.

Chạy (cần màn hình ảo vì trình duyệt phía server chạy có giao diện):
    xvfb-run -a .venv/bin/python tests/test_remote.py
Cần: .venv/bin/playwright install firefox
"""
import asyncio
import functools
import http.server
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import remote_login  # noqa: E402

FIXTURE = """<!doctype html><meta charset=utf-8><title>login</title>
<body style="margin:0;background:#fff">
<form onsubmit="document.title='submitted:'+u.value+'|'+p.value; return false">
<input id=u placeholder=user style="position:absolute;left:100px;top:200px;width:300px;height:40px">
<input id=p type=password placeholder=pass style="position:absolute;left:100px;top:300px;width:300px;height:40px">
<button type=submit style="position:absolute;left:100px;top:400px;width:120px;height:40px">Login</button>
</form></body>"""


async def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="remote_login_test_"))
    (tmp / "site").mkdir()
    (tmp / "site" / "index.html").write_text(FIXTURE, encoding="utf-8")
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(tmp / "site"))
    handler.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    site_url = f"http://127.0.0.1:{srv.server_address[1]}/index.html"

    failures = []

    def check(cond, msg):
        print(("PASS " if cond else "FAIL ") + msg)
        if not cond:
            failures.append(msg)

    result = {}

    async def on_ready(server_page, url):
        async def client():
            async with async_playwright() as p:
                fx = await p.firefox.launch(headless=True)
                pg = await fx.new_page(viewport={"width": 1400, "height": 1000})

                # token sai phải bị từ chối
                bad = url.rsplit("/", 1)[0] + "/not-the-token"
                def fetch_status():
                    try:
                        urllib.request.urlopen(bad, timeout=5)
                        return 200
                    except urllib.error.HTTPError as e:
                        return e.code

                result["bad_status"] = await asyncio.to_thread(fetch_status)

                await pg.goto(url)
                await pg.wait_for_function("document.getElementById('v').naturalWidth > 0", timeout=15000)
                box = await pg.locator("#v").bounding_box()
                sx = box["width"] / 1280
                sy = box["height"] / 900

                async def click_at(x, y):
                    await pg.mouse.click(box["x"] + x * sx, box["y"] + y * sy)

                await click_at(200, 220)          # ô user
                await pg.keyboard.type("hello")
                await pg.keyboard.press("Tab")    # sang ô password
                await pg.keyboard.type("s3cret")
                await pg.keyboard.press("Enter")  # submit form
                for _ in range(40):
                    result["title"] = await server_page.title()
                    if result["title"].startswith("submitted:"):
                        break
                    await asyncio.sleep(0.15)
                # khung hình mới phải phản ánh được trạng thái (ảnh đổi sau khi nhập)
                result["frames_ok"] = await pg.evaluate("document.getElementById('v').naturalWidth") > 0
                await pg.click("#done")
                await asyncio.sleep(1.0)
                await fx.close()

        async def guarded():
            try:
                await client()
            except Exception:
                import traceback
                traceback.print_exc()
                result["client_error"] = True

        asyncio.create_task(guarded())

    await asyncio.wait_for(
        remote_login.run(tmp / "profile", site_url, 0, on_ready=on_ready, announce=lambda *_: None), timeout=60,
    )
    srv.shutdown()

    check(result.get("bad_status") == 404, f"token sai bị từ chối (HTTP {result.get('bad_status')})")
    check(result.get("frames_ok") is True, "nhận được khung hình từ trình duyệt server")
    check(result.get("title") == "submitted:hello|s3cret",
          f"click + gõ phím + Tab + Enter từ Firefox đến được trang trên server (title={result.get('title')!r})")
    check((tmp / "profile").exists(), "profile được giữ lại sau khi bấm Xong")
    print("\nKẾT QUẢ:", "TẤT CẢ ĐẠT" if not failures else f"{len(failures)} LỖI")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
