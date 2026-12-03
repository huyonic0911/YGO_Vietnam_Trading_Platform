# ADR 0001 – Lớp truy vấn DB: Kysely + migration SQL thuần

- Trạng thái: chấp nhận (2026-11-14)
- Bối cảnh: cần pgvector/HNSW, partition `messages`, `FOR UPDATE`, upsert phức tạp; backlog yêu cầu tránh ORM che SQL.
- Quyết định: dùng **Kysely** làm query builder. Schema do `db/migrations/*.sql` quản lý (một nguồn sự thật, dùng chung với `tools/catalog_import/migrate.py` qua bảng `schema_migrations`). Kiểu DB trong `services/core/src/db/schema.ts` viết/ sinh từ DB.
- Hệ quả: không có entity/relation tự động; mỗi truy vấn viết tường minh. Phải cập nhật `schema.ts` khi migration đổi schema.
