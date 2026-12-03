-- Task 2.1: người dùng + refresh token (rotation, phát hiện dùng lại).
-- Chưa có migration "xuống" tự động; rollback thủ công: DROP TABLE refresh_tokens, users;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username       text NOT NULL CHECK (username ~ '^[a-z0-9_]{3,30}$'),   -- lưu chữ thường
    email          text CHECK (email IS NULL OR email = lower(email)),     -- tùy chọn, không verify
    password_hash  text,                                                    -- NULL nếu chỉ đăng nhập social (2.2)
    display_name   text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 60),
    role           text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'moderator', 'admin')),
    status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'banned')),
    token_version  integer NOT NULL DEFAULT 0,                              -- tăng khi revoke toàn bộ access token
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_username_key ON users (username);
CREATE UNIQUE INDEX users_email_key ON users (email) WHERE email IS NOT NULL;

CREATE TABLE refresh_tokens (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    family_id    uuid NOT NULL,                  -- một chuỗi rotation; dùng lại token cũ thì thu hồi cả họ
    token_hash   text NOT NULL,                  -- sha256 hex, không lưu token thô
    expires_at   timestamptz NOT NULL,
    used_at      timestamptz,                    -- đã đổi lấy token mới
    revoked_at   timestamptz,
    ip           inet,
    user_agent   text,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX refresh_tokens_hash_key ON refresh_tokens (token_hash);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);
