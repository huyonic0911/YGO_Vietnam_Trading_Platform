-- Task 2.4: hồ sơ, địa điểm giao dịch, trang shop. Ảnh đại diện/nền gắn ở task 2.8 (media).
-- Rollback thủ công: DROP TABLE profile_locations, profiles;
CREATE TABLE profiles (
    user_id          uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    bio              text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 500),
    ship_only        boolean NOT NULL DEFAULT false,             -- chỉ ship, không gặp trực tiếp
    carriers         text[] NOT NULL DEFAULT '{}'
        CHECK (carriers <@ ARRAY['ghn','ghtk','viettel_post','vnpost','jt','ninja_van','grab','ahamove','self','other']
               AND cardinality(carriers) <= 10),
    shop_name        text CHECK (shop_name IS NULL OR char_length(shop_name) BETWEEN 1 AND 60),
    shop_slug        text CHECK (shop_slug IS NULL OR shop_slug ~ '^[a-z0-9-]{3,40}$'),
    shop_description text NOT NULL DEFAULT '' CHECK (char_length(shop_description) <= 1000),
    avatar_media_id  uuid,
    cover_media_id   uuid,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX profiles_shop_slug_key ON profiles (shop_slug) WHERE shop_slug IS NOT NULL;

CREATE TABLE profile_locations (
    id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    position  smallint NOT NULL,
    province  text NOT NULL CHECK (char_length(province) BETWEEN 1 AND 60),
    district  text CHECK (district IS NULL OR char_length(district) BETWEEN 1 AND 60),
    UNIQUE (user_id, position)
);
