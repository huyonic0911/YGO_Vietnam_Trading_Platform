-- Task 2.7: audit log (chỉ thêm, không sửa/xóa), 2FA TOTP, cờ mfa trên phiên đăng nhập.
-- Rollback thủ công: DROP TABLE audit_logs, user_totp; ALTER TABLE refresh_tokens DROP COLUMN mfa;
CREATE TABLE audit_logs (
    id           bigserial PRIMARY KEY,
    actor_id     uuid,                       -- không FK để bản ghi tồn tại độc lập với người dùng
    action       text NOT NULL,              -- ví dụ 'user.status_changed'
    target_type  text,
    target_id    text,
    metadata     jsonb NOT NULL DEFAULT '{}',
    ip           inet,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs (created_at DESC, id DESC);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id, created_at DESC);
CREATE INDEX audit_logs_target_idx ON audit_logs (target_type, target_id);

CREATE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_logs là append-only'; END $$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_immutable();

CREATE TABLE user_totp (
    user_id      uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    secret_enc   text NOT NULL,              -- AES-256-GCM, không lưu secret thô
    enabled_at   timestamptz,                -- NULL = mới setup, chưa xác nhận
    last_step    bigint NOT NULL DEFAULT 0,  -- bước 30s đã dùng gần nhất (chống replay)
    created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE refresh_tokens ADD COLUMN mfa boolean NOT NULL DEFAULT false;
