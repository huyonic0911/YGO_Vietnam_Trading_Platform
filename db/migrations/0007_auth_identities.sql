-- Task 2.2: định danh đăng nhập qua Google/Facebook. Mỗi tài khoản tối đa một định danh cho mỗi nhà cung cấp.
-- Rollback thủ công: DROP TABLE auth_identities;
CREATE TABLE auth_identities (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider          text NOT NULL CHECK (provider IN ('google', 'facebook')),
    provider_user_id  text NOT NULL,
    email             text,                          -- chỉ để tham khảo; KHÔNG dùng để liên kết tài khoản
    email_verified    boolean NOT NULL DEFAULT false,
    display_name      text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    last_login_at     timestamptz,
    UNIQUE (provider, provider_user_id),
    UNIQUE (user_id, provider)
);
