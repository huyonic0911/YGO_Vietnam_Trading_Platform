#!/usr/bin/env python3
"""Nạp dữ liệu YGOJSON (bản aggregate) vào PostgreSQL.

    python migrate.py                                  # áp dụng db/migrations/*.sql (idempotent)
    python import_ygojson.py --data ~/ygojson/data-aggregate

Chạy lại được nhiều lần: upsert theo khóa chính. Lưu ý: dòng đã bị xóa khỏi nguồn KHÔNG tự bị xóa
khỏi DB (card đã có ảnh/embedding/giá gắn vào thì không nên mất đi âm thầm).
Kết nối lấy từ biến môi trường YGO_PG_DSN, hoặc infra/.env (YGO_PG_PASSWORD, YGO_PG_PORT).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[2]


def dsn() -> str:
    if os.environ.get("YGO_PG_DSN"):
        return os.environ["YGO_PG_DSN"]
    env = {}
    p = ROOT / "infra" / ".env"
    if p.exists():
        for line in p.read_text().splitlines():
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return f"postgresql://ygo:{env['YGO_PG_PASSWORD']}@127.0.0.1:{env.get('YGO_PG_PORT', '5442')}/ygo"


def upsert(cur, table: str, cols: list[str], pk: list[str], rows: list[tuple]) -> int:
    """COPY vào bảng tạm rồi INSERT ... ON CONFLICT: nhanh và chạy lại được."""
    if not rows:
        return 0
    tmp = f"_stg_{table}"
    quoted = ", ".join(f'"{c}"' for c in cols)
    cur.execute(f'CREATE TEMP TABLE {tmp} (LIKE {table} INCLUDING DEFAULTS) ON COMMIT DROP')
    with cur.copy(f"COPY {tmp} ({quoted}) FROM STDIN") as cp:
        for r in rows:
            cp.write_row(r)
    sets = ", ".join(f'"{c}" = EXCLUDED."{c}"' for c in cols if c not in pk)
    pkq = ", ".join(f'"{c}"' for c in pk)
    cur.execute(
        f"INSERT INTO {table} ({quoted}) SELECT {quoted} FROM {tmp} "
        f"ON CONFLICT ({pkq}) DO UPDATE SET {sets}" if sets else
        f"INSERT INTO {table} ({quoted}) SELECT {quoted} FROM {tmp} ON CONFLICT ({pkq}) DO NOTHING"
    )
    return len(rows)


def j(v):
    return Jsonb(v) if v is not None else None


def stat(v):
    """ATK/DEF: số nguyên hoặc "?" -> (giá trị, là_dấu_hỏi)"""
    if isinstance(v, int):
        return v, False
    return None, v == "?"


def load_cards(cur, cards: list[dict]) -> dict:
    card_rows, text_rows, img_rows, pw_rows = [], [], [], []
    seen_pw = set()
    for c in cards:
        atk, atk_q = stat(c.get("atk"))
        df, def_q = stat(c.get("def"))
        card_rows.append((
            c["id"], c["cardType"], c.get("subcategory"), c.get("attribute"), c.get("type"),
            c.get("classifications"), c.get("monsterCardTypes"), c.get("abilities"),
            c.get("level"), c.get("rank"), c.get("scale"), atk, atk_q, df, def_q,
            c.get("linkArrows"), c.get("passwords") or [], c.get("illegal"), c.get("character"), c.get("skillType"),
            c["text"]["en"]["name"],
            j(c.get("legality")), j(c.get("masterDuel")), j(c.get("duelLinks")), j(c.get("series")), j(c.get("externalIDs")),
        ))
        for lang, t in c["text"].items():
            text_rows.append((c["id"], lang, t["name"], t.get("effect"), t.get("pendulumEffect"), t.get("official")))
        for im in c.get("images") or []:
            img_rows.append((im["id"], c["id"], im.get("password"), im.get("art"), im.get("card")))
            if im.get("password") and (im["password"], c["id"]) not in seen_pw:
                seen_pw.add((im["password"], c["id"]))
                pw_rows.append((im["password"], c["id"], im["id"]))
        for pw in c.get("passwords") or []:
            if (pw, c["id"]) not in seen_pw:
                seen_pw.add((pw, c["id"]))
                pw_rows.append((pw, c["id"], None))
    cc = ["id", "card_type", "subcategory", "attribute", "monster_type", "classifications", "monster_card_types",
          "abilities", "level", "rank", "scale", "atk", "atk_unknown", "def", "def_unknown", "link_arrows",
          "passwords", "illegal", "character", "skill_type", "name_en", "legality", "master_duel", "duel_links",
          "series", "external_ids"]
    n = {}
    n["cards"] = upsert(cur, "cards", cc, ["id"], card_rows)
    n["card_texts"] = upsert(cur, "card_texts", ["card_id", "lang", "name", "effect", "pendulum_effect", "official"],
                             ["card_id", "lang"], text_rows)
    n["card_images"] = upsert(cur, "card_images", ["id", "card_id", "password", "art_url", "card_url"], ["id"], img_rows)
    n["card_passwords"] = upsert(cur, "card_passwords", ["password", "card_id", "image_id"], ["password", "card_id"], pw_rows)
    return n


def load_sets(cur, sets: list[dict], card_ids: set[str]) -> dict:
    set_rows, loc_rows = [], []
    printings: dict[tuple, tuple] = {}
    dup = missing_card = 0
    for s in sets:
        names = s["name"]
        set_rows.append((s["id"], names.get("en") or next(iter(names.values()), None), j(names), s.get("date"), j(s.get("externalIDs"))))
        locales = s.get("locales") or {}
        for lo, d in locales.items():
            loc_rows.append((s["id"], lo, d.get("language"), d.get("prefix"), d.get("date"), d.get("image")))
        for block in s["contents"]:
            for lo in (block.get("locales") or [""]):
                prefix = (locales.get(lo) or {}).get("prefix")
                for ed in (block.get("editions") or [""]):
                    for e in block["cards"]:
                        if e["card"] not in card_ids:
                            missing_card += 1
                            continue
                        suffix = e.get("suffix")
                        key = (e["id"], lo, ed)
                        if key in printings:
                            dup += 1
                        printings[key] = (
                            e["id"], lo, ed, s["id"], e["card"], block.get("formats"), suffix,
                            (prefix + suffix) if prefix and suffix else None,
                            e.get("rarity"), e.get("qty"), e.get("replica"),
                        )
    n = {}
    n["sets"] = upsert(cur, "sets", ["id", "name_en", "names", "date", "external_ids"], ["id"], set_rows)
    n["set_locales"] = upsert(cur, "set_locales", ["set_id", "locale", "language", "prefix", "date", "image"],
                              ["set_id", "locale"], loc_rows)
    n["printings"] = upsert(
        cur, "printings",
        ["entry_id", "locale", "edition", "set_id", "card_id", "formats", "suffix", "set_code", "rarity", "qty", "replica"],
        ["entry_id", "locale", "edition"], list(printings.values()),
    )
    n["_printing_duplicates_collapsed"] = dup
    n["_printing_unknown_card_skipped"] = missing_card
    return n


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True, help="thư mục chứa cards.json, sets.json (giải nén aggregate.zip)")
    args = ap.parse_args()
    data = Path(args.data).expanduser()
    t0 = time.time()
    cards = json.loads((data / "cards.json").read_text(encoding="utf-8"))
    sets = json.loads((data / "sets.json").read_text(encoding="utf-8"))
    meta = json.loads((data / "meta.json").read_text(encoding="utf-8"))
    print(f"Đọc xong: {len(cards)} card, {len(sets)} set (dữ liệu YGOJSON increment {meta.get('increment')}) "
          f"trong {time.time() - t0:.1f}s")
    with psycopg.connect(dsn()) as conn:
        with conn.cursor() as cur:
            n = load_cards(cur, cards)
            n.update(load_sets(cur, sets, {c["id"] for c in cards}))
        conn.commit()
    for k, v in n.items():
        print(f"  {k:34s} {v:>8}")
    print(f"Hoàn tất sau {time.time() - t0:.1f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
