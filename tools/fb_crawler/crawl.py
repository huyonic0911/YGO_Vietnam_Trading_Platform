#!/usr/bin/env python3
"""Thu thập ảnh từ các bài viết trong group Facebook mà tài khoản của bạn đã là thành viên.

Dùng để lấy ảnh card thật làm dữ liệu gán nhãn (task 0.1). Xem README.md trước khi chạy.

    python crawl.py login                 # mở trình duyệt để bạn tự đăng nhập (tool không lưu mật khẩu)
    python crawl.py crawl --dry-run       # chạy thử, chỉ đếm bài/ảnh, không tải
    python crawl.py crawl                 # cuộn và tải ảnh
    python crawl.py stats                 # thống kê đã thu thập
    python crawl.py diagnose              # in cấu trúc trang tool nhìn thấy (khi dry-run ra 0 bài)
"""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import hashlib
import json
import random
import re
import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

import yaml
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent

DEFAULTS = {
    "groups": [],
    "limits": {
        "max_posts_per_group": 200,
        "max_images_per_group": 500,
        "max_scrolls_per_group": 150,
        "stop_after_idle_scrolls": 6,
        "max_minutes_per_run": 30,
    },
    "delay": {
        "scroll_min_s": 2.5,
        "scroll_max_s": 6.0,
        "between_groups_min_s": 60,
        "between_groups_max_s": 180,
        "download_min_s": 0.4,
        "download_max_s": 1.2,
    },
    "filters": {
        "min_side_px": 300,
        "min_bytes": 15000,
        "image_host_patterns": ["fbcdn.net", "scontent"],
        "skip_url_substrings": ["emoji", "/rsrc.php", "s40x40", "p50x50", "p32x32", "s60x60"],
    },
    "browser": {"profile_dir": ".profile", "headless": False},
    "facebook_home": "https://www.facebook.com/",
    "output_dir": "output",
    "state_db": "state.db",
}

# Dấu hiệu Facebook đang chặn/giới hạn: gặp là dừng ngay toàn bộ lượt chạy, không thử lại.
BLOCK_TEXT = (
    "temporarily blocked",
    "tạm thời bị chặn",
    "we limit how often",
    "bạn tạm thời không thể",
    "you can't use this feature right now",
)
BLOCK_URL = ("checkpoint", "/login", "/recover")

# Chạy trong trang: lấy các bài ở cấp cao nhất cùng ảnh của riêng bài đó (bỏ ảnh trong bình luận).
# Chủ ý KHÔNG lấy tên tác giả hay nội dung bài viết.
EXTRACT_JS = r"""
() => {
  const re = /\/(?:posts|permalink)\/(pfbid\w+|\d+)|[?&]story_fbid=(pfbid\w+|\d+)|[?&]multi_permalinks=(\d+)/;
  const top = (sel) => [...document.querySelectorAll(sel)].filter(el => !(el.parentElement && el.parentElement.closest(sel)));
  // Giao diện hiện tại: mỗi bài trong feed là một phần tử có aria-posinset. Dự phòng: div[role="article"].
  let items = top('[aria-posinset]');
  if (!items.length) items = top('div[role="article"]');
  // Số phần tử role=article bao quanh ảnh (tính đến hết item). Ảnh bài viết có độ sâu thấp nhất; ảnh trong bình luận sâu hơn.
  const depthOf = (img, item) => {
    let d = 0;
    for (let e = img.parentElement; e; e = e.parentElement) {
      if (e.getAttribute && e.getAttribute('role') === 'article') d++;
      if (e === item) break;
    }
    return d;
  };
  const out = [];
  for (const item of items) {
    let postId = null;
    for (const a of item.querySelectorAll('a[href]')) {
      const m = a.href.match(re);
      if (m) { postId = m[1] || m[2] || m[3]; break; }
    }
    const imgs = [];
    for (const img of item.querySelectorAll('img')) {
      const src = img.currentSrc || img.src;
      if (!src || src.startsWith('data:')) continue;
      imgs.push({src, w: img.naturalWidth, h: img.naturalHeight, d: depthOf(img, item)});
    }
    const minD = imgs.length ? Math.min(...imgs.map(i => i.d)) : 0;
    out.push({pos: item.getAttribute('aria-posinset'), postId, images: imgs.filter(i => i.d === minD).map(({src, w, h}) => ({src, w, h}))});
  }
  return out;
}
"""


# Chẩn đoán: chỉ thống kê cấu trúc trang (số lượng, host, kích thước). KHÔNG in URL ảnh, tên người, nội dung bài.
DIAG_JS = r"""
() => {
  const kind = s => {
    try { const h = new URL(s).hostname;
      if (h.includes('fbcdn')) return 'fbcdn'; if (h.includes('scontent')) return 'scontent';
      if (h.includes('static')) return 'static'; return 'other:' + h.split('.').slice(-2).join('.');
    } catch (e) { return s.startsWith('data:') ? 'data-uri' : 'invalid'; }
  };
  const bucket = i => (!i.naturalWidth ? 'chua-tai(0)' : Math.min(i.naturalWidth, i.naturalHeight) >= 300 ? '>=300' : '<300');
  const top = (sel) => [...document.querySelectorAll(sel)].filter(el => !(el.parentElement && el.parentElement.closest(sel)));
  const count = (list) => { const o = {}; for (const i of list) { const k = kind(i.currentSrc || i.src) + ' ' + bucket(i); o[k] = (o[k] || 0) + 1; } return o; };
  const arts = [...document.querySelectorAll('div[role="article"]')];
  const posinset = top('[aria-posinset]');
  const articlesTop = top('div[role="article"]');
  const allImgs = [...document.querySelectorAll('img')];
  const txt = (document.body.innerText || '').toLowerCase();
  const linkRe = /\/(posts|permalink)\/|story_fbid=/;
  const summarize = (el) => {
    const imgs = [...el.querySelectorAll('img')];
    return {
      imgs: imgs.length, imgs_ge300: imgs.filter(i => i.naturalWidth && Math.min(i.naturalWidth, i.naturalHeight) >= 300).length,
      has_post_link: !![...el.querySelectorAll('a[href]')].find(x => linkRe.test(x.href)),
      nested_articles: el.querySelectorAll('div[role="article"]').length,
    };
  };
  return {
    url_path: location.pathname, title: document.title,
    feed_roles: document.querySelectorAll('[role="feed"]').length,
    articles_all: arts.length, articles_top_level: articlesTop.length,
    posinset_items_all: document.querySelectorAll('[aria-posinset]').length, posinset_top_level: posinset.length,
    imgs_in_page: allImgs.length, imgs_page_breakdown: count(allImgs),
    first_posinset_items: posinset.slice(0, 10).map(summarize),
    first_articles: articlesTop.slice(0, 5).map(summarize),
    hints: {
      join_group_text: /(join group|tham gia nhóm)/.test(txt),
      login_text: /(log in|đăng nhập)/.test(txt) && !!document.querySelector('input[name="email"]'),
    },
  };
}
"""


class Blocked(Exception):
    """Facebook yêu cầu xác minh hoặc đang giới hạn tài khoản."""


def deep_merge(base: dict, extra: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (extra or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config(path: Path) -> dict:
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return deep_merge(DEFAULTS, data)


def rel(base: Path, p: str) -> Path:
    q = Path(p)
    return q if q.is_absolute() else base / q


def sleep_jitter(lo: float, hi: float) -> None:
    time.sleep(random.uniform(lo, hi))


def url_key(src: str) -> str:
    return Path(urlparse(src).path).name


def open_db(path: Path) -> sqlite3.Connection:
    db = sqlite3.connect(path)
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS posts (grp TEXT, post_id TEXT, PRIMARY KEY (grp, post_id));
        CREATE TABLE IF NOT EXISTS urls (url_key TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS images (
            sha256 TEXT PRIMARY KEY, grp TEXT, post_id TEXT, path TEXT,
            w INTEGER, h INTEGER, crawled_at TEXT
        );
        """
    )
    return db


def check_blocked(page) -> None:
    url = page.url.lower()
    if any(s in url for s in BLOCK_URL):
        raise Blocked(f"Bị chuyển hướng tới trang xác minh/đăng nhập: {page.url}")
    try:
        text = page.inner_text("body", timeout=5000).lower()
    except PlaywrightError:
        return
    for s in BLOCK_TEXT:
        if s in text:
            raise Blocked(f"Facebook báo giới hạn/chặn ({s!r}).")


def want_image(im: dict, f: dict) -> bool:
    src = im["src"]
    if not any(p in src for p in f["image_host_patterns"]):
        return False
    if any(s in src for s in f["skip_url_substrings"]):
        return False
    return min(im["w"], im["h"]) >= f["min_side_px"]


def ext_for(content_type: str) -> str:
    ct = content_type.split(";")[0].strip().lower()
    return {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}.get(ct, ".jpg")


def crawl_group(ctx, page, db, cfg, grp: dict, dry_run: bool, deadline: float) -> dict:
    lim, dly, flt = cfg["limits"], cfg["delay"], cfg["filters"]
    name = grp["name"]
    out_dir = rel(HERE, cfg["output_dir"]) / name
    stats = {"posts": 0, "images": 0, "dup": 0, "skipped": 0, "errors": 0, "scrolls": 0}
    if not dry_run:
        out_dir.mkdir(parents=True, exist_ok=True)
    manifest = out_dir / "manifest.jsonl"

    print(f"[{name}] mở {grp['url']}")
    page.goto(grp["url"], wait_until="domcontentloaded", timeout=60000)
    sleep_jitter(3, 5)
    check_blocked(page)
    try:
        page.wait_for_selector('div[role="article"]', timeout=20000)
    except PlaywrightError:
        print(f"[{name}] không thấy bài viết nào (chưa là thành viên, group riêng tư, hoặc giao diện đã đổi).")
        return stats

    retries: dict[str, int] = {}
    progress_seen: set[str] = set()  # mọi bài đã thấy trong lượt chạy này (kể cả bài đã tải ở lần trước)
    seen_dry: set[str] = set()  # dry-run không ghi DB nên cần tự nhớ bài đã đếm
    idle = 0
    page.mouse.move(600, 400)
    while True:
        if time.time() > deadline:
            print(f"[{name}] hết thời gian tối đa của lượt chạy.")
            break
        if stats["scrolls"] >= lim["max_scrolls_per_group"]:
            print(f"[{name}] đạt giới hạn số lần cuộn.")
            break
        if stats["posts"] >= lim["max_posts_per_group"] or stats["images"] >= lim["max_images_per_group"]:
            print(f"[{name}] đạt giới hạn bài/ảnh.")
            break

        new_posts = 0
        progressed = False
        for post in page.evaluate(EXTRACT_JS):
            # Tiến triển = gặp bài chưa từng thấy TRONG LƯỢT NÀY, dù bài đó đã tải ở lần chạy trước.
            # Nếu không, chạy lại sẽ dừng sớm vì cả đoạn đầu group đều là bài cũ.
            mark = post.get("pos") or post["postId"] or (post["images"] and url_key(post["images"][0]["src"]))
            if mark and mark not in progress_seen:
                progress_seen.add(mark)
                progressed = True
            if stats["posts"] >= lim["max_posts_per_group"] or stats["images"] >= lim["max_images_per_group"]:
                break
            cands = [im for im in post["images"] if want_image(im, flt)]
            if not cands:
                continue
            pid = post["postId"] or "img-" + hashlib.sha1(url_key(cands[0]["src"]).encode()).hexdigest()[:12]
            if pid in seen_dry or db.execute("SELECT 1 FROM posts WHERE grp=? AND post_id=?", (name, pid)).fetchone():
                continue
            # Ảnh lazy-load có thể chưa có kích thước thật; chờ vài vòng cuộn rồi mới xử lý.
            pending = [im for im in post["images"] if im["w"] == 0 and any(p in im["src"] for p in flt["image_host_patterns"])]
            if pending and retries.get(pid, 0) < 3:
                retries[pid] = retries.get(pid, 0) + 1
                continue

            new_posts += 1
            stats["posts"] += 1
            if dry_run:
                seen_dry.add(pid)
            for im in cands:
                key = url_key(im["src"])
                if db.execute("SELECT 1 FROM urls WHERE url_key=?", (key,)).fetchone():
                    stats["dup"] += 1
                    continue
                if dry_run:
                    stats["images"] += 1
                    continue
                sleep_jitter(dly["download_min_s"], dly["download_max_s"])
                try:
                    resp = ctx.request.get(im["src"], timeout=30000)
                    body = resp.body() if resp.ok else b""
                    ctype = resp.headers.get("content-type", "")
                except PlaywrightError:
                    stats["errors"] += 1
                    continue
                if not body or not ctype.startswith("image/") or len(body) < flt["min_bytes"]:
                    stats["skipped"] += 1
                    continue
                sha = hashlib.sha256(body).hexdigest()
                db.execute("INSERT OR IGNORE INTO urls(url_key) VALUES (?)", (key,))
                if db.execute("SELECT 1 FROM images WHERE sha256=?", (sha,)).fetchone():
                    stats["dup"] += 1
                    continue
                path = out_dir / f"{sha[:16]}{ext_for(ctype)}"
                path.write_bytes(body)
                row = {
                    "file": path.name, "sha256": sha, "post_id": pid,
                    "w": im["w"], "h": im["h"], "url_key": key,
                    "crawled_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                }
                with manifest.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(row, ensure_ascii=False) + "\n")
                db.execute(
                    "INSERT INTO images VALUES (?,?,?,?,?,?,?)",
                    (sha, name, pid, str(path), im["w"], im["h"], row["crawled_at"]),
                )
                stats["images"] += 1
            if not dry_run:
                db.execute("INSERT OR IGNORE INTO posts VALUES (?,?)", (name, pid))
                db.commit()

        idle = 0 if (new_posts or progressed) else idle + 1
        if idle >= lim["stop_after_idle_scrolls"]:
            print(f"[{name}] không còn bài mới sau {idle} lần cuộn.")
            break

        page.mouse.wheel(0, random.randint(700, 1100))
        stats["scrolls"] += 1
        sleep_jitter(dly["scroll_min_s"], dly["scroll_max_s"])
        if stats["scrolls"] % 10 == 0:
            check_blocked(page)
            print(f"[{name}] đã cuộn {stats['scrolls']} lần · {stats['posts']} bài · {stats['images']} ảnh")
    return stats


def launch(p, cfg, headless: bool | None = None):
    profile = rel(HERE, cfg["browser"]["profile_dir"])
    profile.mkdir(parents=True, exist_ok=True)
    return p.chromium.launch_persistent_context(
        str(profile),
        headless=cfg["browser"]["headless"] if headless is None else headless,
        viewport={"width": 1280, "height": 900},
        locale="vi-VN",
        channel=cfg["browser"].get("channel") or None,  # "chrome" = dùng Google Chrome đã cài sẵn
    )


def cmd_login(cfg, remote_port: int | None = None) -> int:
    """Mở trình duyệt để bạn đăng nhập tay.

    Với --remote (server không có màn hình): chạy dưới `xvfb-run`; tool mở một trang điều khiển từ xa
    chỉ nghe ở 127.0.0.1, bạn chuyển tiếp cổng về máy mình và đăng nhập qua trình duyệt bất kỳ (xem README).
    """
    if remote_port:
        import asyncio

        import remote_login

        asyncio.run(remote_login.run(
            profile=rel(HERE, cfg["browser"]["profile_dir"]), start_url=cfg["facebook_home"], port=remote_port,
        ))
        return 0
    with sync_playwright() as p:
        ctx = launch(p, cfg, headless=False)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.goto(cfg["facebook_home"])
        input("Đăng nhập Facebook trong cửa sổ vừa mở (kể cả xác minh 2 bước), xong thì nhấn Enter ở đây... ")
        ctx.close()
    print("Đã lưu phiên đăng nhập vào profile cục bộ. Tool không lưu mật khẩu của bạn.")
    return 0


def run_crawl(cfg: dict, only: str | None = None, dry_run: bool = False, check_login: bool = True) -> int:
    groups = [g for g in cfg["groups"] if not only or g["name"] == only]
    if not groups:
        print("Không có group nào để chạy (kiểm tra config.yaml hoặc tham số --group).")
        return 2
    db = open_db(rel(HERE, cfg["state_db"]))
    deadline = time.time() + cfg["limits"]["max_minutes_per_run"] * 60
    totals = {"posts": 0, "images": 0, "dup": 0, "skipped": 0, "errors": 0}
    code = 0
    with sync_playwright() as p:
        ctx = launch(p, cfg)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            if check_login:
                page.goto(cfg["facebook_home"], wait_until="domcontentloaded", timeout=60000)
                sleep_jitter(2, 4)
                check_blocked(page)
                if page.query_selector('input[name="email"]'):
                    print("Chưa đăng nhập. Chạy `python crawl.py login` trước.")
                    return 3
            for i, grp in enumerate(groups):
                if i:
                    sleep_jitter(cfg["delay"]["between_groups_min_s"], cfg["delay"]["between_groups_max_s"])
                s = crawl_group(ctx, page, db, cfg, grp, dry_run, deadline)
                for k in totals:
                    totals[k] += s.get(k, 0)
                print(f"[{grp['name']}] xong: {s}")
        except Blocked as e:
            print(f"\nDỪNG: {e}\nĐừng chạy lại ngay. Mở Facebook bằng tay, xử lý yêu cầu xác minh (nếu có) và chờ ít nhất vài giờ.")
            code = 4
        finally:
            ctx.close()
            db.close()
    print(("[dry-run] " if dry_run else "") + f"Tổng: {totals}")
    return code


def run_diagnose(cfg: dict, only: str | None = None) -> int:
    """Mở group đầu tiên, cuộn vài lần rồi in cấu trúc trang tool nhìn thấy (để chỉnh bộ chọn)."""
    groups = [g for g in cfg["groups"] if not only or g["name"] == only]
    if not groups:
        print("Không có group nào để chạy.")
        return 2
    grp = groups[0]
    out = rel(HERE, cfg["output_dir"])
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        ctx = launch(p, cfg)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        try:
            page.goto(grp["url"], wait_until="domcontentloaded", timeout=60000)
            sleep_jitter(4, 6)
            check_blocked(page)
            page.mouse.move(600, 400)
            for _ in range(4):
                page.mouse.wheel(0, random.randint(700, 1100))
                sleep_jitter(2.5, 4)
            info = page.evaluate(DIAG_JS)
            shot = out / "diagnose.png"
            page.screenshot(path=str(shot))
            print(json.dumps(info, ensure_ascii=False, indent=2))
            print(f"\nẢnh chụp màn hình: {shot}  (chứa nội dung trang, chỉ xem trên máy bạn, đừng gửi đi)")
        except Blocked as e:
            print(f"DỪNG: {e}")
            return 4
        finally:
            ctx.close()
    return 0


def cmd_stats(cfg) -> int:
    db = open_db(rel(HERE, cfg["state_db"]))
    rows = db.execute("SELECT grp, COUNT(*), MIN(crawled_at), MAX(crawled_at) FROM images GROUP BY grp").fetchall()
    if not rows:
        print("Chưa có ảnh nào.")
    for grp, n, first, last in rows:
        posts = db.execute("SELECT COUNT(*) FROM posts WHERE grp=?", (grp,)).fetchone()[0]
        print(f"{grp}: {n} ảnh từ {posts} bài ({first} → {last})")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["login", "crawl", "stats", "diagnose"])
    ap.add_argument("--config", default=str(HERE / "config.yaml"))
    ap.add_argument("--group", help="chỉ chạy group có `name` này")
    ap.add_argument("--dry-run", action="store_true", help="chỉ đếm, không tải ảnh")
    ap.add_argument("--remote", nargs="?", const=8765, type=int, metavar="PORT",
                    help="(login) trang điều khiển từ xa khi server không có màn hình; mặc định cổng 8765")
    args = ap.parse_args()
    cfg_path = Path(args.config)
    if not cfg_path.exists():
        print(f"Chưa có {cfg_path}. Sao chép config.example.yaml thành config.yaml và điền danh sách group.")
        return 2
    cfg = load_config(cfg_path)
    if args.command == "login":
        return cmd_login(cfg, remote_port=args.remote)
    if args.command == "stats":
        return cmd_stats(cfg)
    if args.command == "diagnose":
        return run_diagnose(cfg, only=args.group)
    return run_crawl(cfg, only=args.group, dry_run=args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
