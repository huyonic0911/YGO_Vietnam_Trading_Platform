#!/usr/bin/env python3
"""Áp dụng db/migrations/*.sql theo thứ tự tên file, mỗi file một transaction, ghi nhận vào schema_migrations."""
import sys
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).parent))
from import_ygojson import ROOT, dsn  # noqa: E402


def main() -> int:
    with psycopg.connect(dsn()) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())")
        conn.commit()
        done = {r[0] for r in conn.execute("SELECT name FROM schema_migrations")}
        for f in sorted((ROOT / "db" / "migrations").glob("*.sql")):
            if f.name in done:
                print(f"bỏ qua (đã áp dụng): {f.name}")
                continue
            with conn.transaction():
                conn.execute(f.read_text(encoding="utf-8"))
                conn.execute("INSERT INTO schema_migrations (name) VALUES (%s)", (f.name,))
            print(f"đã áp dụng: {f.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
