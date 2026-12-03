-- Địa chỉ giao dịch theo kiểu Shopee: Tỉnh/Thành phố → Phường/Xã → địa chỉ cụ thể, có một địa chỉ mặc định.
-- (Việt Nam từ 07/2025 chỉ còn 2 cấp hành chính nên bỏ Quận/Huyện.)
ALTER TABLE profile_locations
    DROP COLUMN IF EXISTS district,
    ADD COLUMN ward       text    NOT NULL DEFAULT '' CHECK (char_length(ward) <= 80),
    ADD COLUMN street     text    NOT NULL DEFAULT '' CHECK (char_length(street) <= 200),
    ADD COLUMN is_default boolean NOT NULL DEFAULT false;
-- Mỗi người dùng tối đa một địa chỉ mặc định.
CREATE UNIQUE INDEX profile_locations_one_default ON profile_locations (user_id) WHERE is_default;
UPDATE profile_locations pl SET is_default = true
 WHERE position = (SELECT min(position) FROM profile_locations x WHERE x.user_id = pl.user_id);
