"""Điều khiển trình duyệt trên server từ xa (cho bước đăng nhập khi server không có màn hình).

Chạy một trình duyệt Chromium (dưới Xvfb) và một trang web nhỏ chỉ nghe ở 127.0.0.1. Trang này hiển thị
ảnh chụp màn hình của trình duyệt và chuyển click/phím của bạn vào đó. Dùng được trên mọi trình duyệt
(Firefox, Chrome, ...). Bạn truy cập qua SSH port-forward; đường dẫn chứa token ngẫu nhiên.

Chỉ dùng để đăng nhập tay. Không tự động hóa gì trên trang.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import secrets
from pathlib import Path

from aiohttp import WSMsgType, web
from playwright.async_api import async_playwright

NAMED_KEYS = {
    "Enter", "Backspace", "Tab", "Escape", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
    "Home", "End", "PageUp", "PageDown",
}
CTRL_KEYS = {"a", "c", "x", "z", "y"}  # Ctrl+V xử lý riêng qua sự kiện paste
FRAME_INTERVAL_S = 0.25

INDEX = r"""<!doctype html>
<html lang="vi"><meta charset="utf-8"><title>Điều khiển trình duyệt từ xa</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  body{margin:0;font:14px system-ui,sans-serif;background:#1e1e1e;color:#eee}
  header{display:flex;gap:12px;align-items:center;padding:8px 12px;background:#2b2b2b}
  button{padding:6px 14px;font-size:14px;cursor:pointer}
  #status{opacity:.7}
  #wrap{padding:8px}
  #v{max-width:100%;display:block;background:#000;cursor:default;user-select:none;-webkit-user-drag:none}
</style>
<header>
  <button id="done">Xong, lưu phiên đăng nhập</button>
  <span id="status">đang kết nối…</span>
  <span style="opacity:.6">Click vào ảnh rồi gõ phím như bình thường. Ctrl+V để dán.</span>
</header>
<div id="wrap"><img id="v" alt=""></div>
<script>
const token = location.pathname.split('/').pop();
const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/' + token);
ws.binaryType = 'blob';
const v = document.getElementById('v'), st = document.getElementById('status');
let prev = null, vw = 1280, vh = 900, lastMove = 0;
const send = o => ws.readyState === 1 && ws.send(JSON.stringify(o));
ws.onopen = () => st.textContent = 'đã kết nối';
ws.onclose = () => st.textContent = 'đã ngắt kết nối';
ws.onmessage = ev => {
  if (typeof ev.data === 'string') { const m = JSON.parse(ev.data); if (m.vw) { vw = m.vw; vh = m.vh; } if (m.closed) st.textContent = 'đã lưu phiên, có thể đóng tab'; return; }
  const url = URL.createObjectURL(ev.data); v.onload = () => { if (prev) URL.revokeObjectURL(prev); prev = url; }; v.src = url;
};
const pos = e => { const r = v.getBoundingClientRect(); return {x: (e.clientX - r.left) * vw / r.width, y: (e.clientY - r.top) * vh / r.height}; };
v.addEventListener('mousemove', e => { const n = Date.now(); if (n - lastMove > 60) { lastMove = n; send({t: 'move', ...pos(e)}); } });
v.addEventListener('mousedown', e => { e.preventDefault(); send({t: 'down', b: e.button, ...pos(e)}); });
v.addEventListener('mouseup', e => { e.preventDefault(); send({t: 'up', b: e.button, ...pos(e)}); });
v.addEventListener('contextmenu', e => e.preventDefault());
v.addEventListener('wheel', e => { e.preventDefault(); send({t: 'wheel', dy: e.deltaY}); }, {passive: false});
document.addEventListener('keydown', e => {
  if (e.target.tagName === 'BUTTON') return;
  if (e.ctrlKey || e.metaKey) { if (e.key.toLowerCase() !== 'v') { e.preventDefault(); send({t: 'combo', key: e.key.toLowerCase()}); } return; }
  if (e.key.length === 1) { e.preventDefault(); send({t: 'text', text: e.key}); }
  else { e.preventDefault(); send({t: 'key', key: e.key}); }
});
document.addEventListener('paste', e => { e.preventDefault(); send({t: 'paste', text: e.clipboardData.getData('text')}); });
document.getElementById('done').onclick = () => { send({t: 'done'}); st.textContent = 'đang lưu…'; };
</script></html>"""


async def run(profile: Path, start_url: str, port: int, viewport=None, locale="vi-VN",
              on_ready=None, announce=print) -> None:
    """Chạy cho đến khi bạn bấm "Xong". `on_ready(page, url)` chỉ dành cho kiểm thử."""
    viewport = viewport or {"width": 1280, "height": 900}
    token = secrets.token_urlsafe(16)
    done = asyncio.Event()
    clients: set[web.WebSocketResponse] = set()

    async with async_playwright() as p:
        profile.mkdir(parents=True, exist_ok=True)
        ctx = await p.chromium.launch_persistent_context(
            str(profile), headless=False, viewport=viewport, locale=locale,
        )
        page = ctx.pages[0] if ctx.pages else await ctx.new_page()
        await page.goto(start_url, wait_until="domcontentloaded", timeout=60000)

        async def index(request: web.Request) -> web.Response:
            if request.match_info["token"] != token:
                raise web.HTTPNotFound()
            return web.Response(text=INDEX, content_type="text/html")

        async def handle_input(m: dict) -> None:
            t = m.get("t")
            btn = {0: "left", 1: "middle", 2: "right"}.get(m.get("b", 0), "left")
            if t == "move":
                await page.mouse.move(m["x"], m["y"])
            elif t == "down":
                await page.mouse.move(m["x"], m["y"])
                await page.mouse.down(button=btn)
            elif t == "up":
                await page.mouse.move(m["x"], m["y"])
                await page.mouse.up(button=btn)
            elif t == "wheel":
                await page.mouse.wheel(0, max(-1000, min(1000, float(m["dy"]))))
            elif t == "text":
                await page.keyboard.type(str(m["text"])[:1])
            elif t == "key" and m.get("key") in NAMED_KEYS:
                await page.keyboard.press(m["key"])
            elif t == "combo" and m.get("key") in CTRL_KEYS:
                await page.keyboard.press("Control+" + m["key"])
            elif t == "paste":
                await page.keyboard.insert_text(str(m["text"])[:2000])
            elif t == "done":
                done.set()

        async def ws_handler(request: web.Request) -> web.WebSocketResponse:
            if request.match_info["token"] != token:
                raise web.HTTPNotFound()
            ws = web.WebSocketResponse(max_msg_size=64 * 1024, heartbeat=20)
            await ws.prepare(request)
            clients.add(ws)
            await ws.send_str(json.dumps({"vw": viewport["width"], "vh": viewport["height"]}))
            try:
                async for msg in ws:
                    if msg.type == WSMsgType.TEXT:
                        try:
                            await handle_input(json.loads(msg.data))
                        except Exception as e:  # một sự kiện lỗi không được làm sập phiên điều khiển
                            announce(f"[remote] bỏ qua sự kiện lỗi: {e!r}")
            finally:
                clients.discard(ws)
            return ws

        async def pump() -> None:
            last = None
            while not done.is_set():
                if clients:
                    try:
                        shot = await page.screenshot(type="jpeg", quality=60)
                        h = hashlib.md5(shot).digest()
                        if h != last:
                            last = h
                            for ws in list(clients):
                                await ws.send_bytes(shot)
                    except Exception:
                        pass  # trang đang điều hướng; thử lại ở khung hình sau
                await asyncio.sleep(FRAME_INTERVAL_S)

        app = web.Application()
        app.add_routes([web.get("/ws/{token}", ws_handler), web.get("/{token}", index)])
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", port)  # CHỈ localhost
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        url = f"http://localhost:{port}/{token}"
        announce(f"\nTrang điều khiển từ xa: {url}\n"
                 f"(chỉ nghe ở 127.0.0.1 của server; chuyển tiếp cổng {port} về máy bạn rồi mở link trên)")
        if on_ready:
            await on_ready(page, url)
        pump_task = asyncio.create_task(pump())
        try:
            await done.wait()
        finally:
            pump_task.cancel()
            for ws in list(clients):
                await ws.send_str(json.dumps({"closed": True}))
            await runner.cleanup()
            await ctx.close()
        announce("Đã lưu phiên đăng nhập vào profile cục bộ. Tool không lưu mật khẩu của bạn.")
