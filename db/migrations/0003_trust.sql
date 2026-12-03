-- Task 2.5: Trust & Legit. L0 = chưa đăng nhập, L1 = đã đăng nhập, L2 = đã khai Facebook (tự động, không duyệt).
-- Rollback thủ công: DROP TABLE facebook_blocklist, trust_profiles;
CREATE TABLE trust_profiles (
    user_id              uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    facebook_key         text,          -- khóa chuẩn hóa ('u:<username>' | 'id:<số>'), dùng để chống trùng
    facebook_url         text,          -- URL chuẩn hóa để hiển thị
    facebook_declared_at timestamptz,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    CHECK ((facebook_key IS NULL) = (facebook_url IS NULL))
);
CREATE UNIQUE INDEX trust_profiles_facebook_key_uq ON trust_profiles (facebook_key) WHERE facebook_key IS NOT NULL;

CREATE TABLE facebook_blocklist (
    facebook_key text PRIMARY KEY,
    reason       text,
    created_by   uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
