-- Mỗi người dùng đã là một shop: bỏ trang shop riêng.
DROP INDEX IF EXISTS profiles_shop_slug_key;
ALTER TABLE profiles
    DROP COLUMN IF EXISTS shop_name,
    DROP COLUMN IF EXISTS shop_slug,
    DROP COLUMN IF EXISTS shop_description;
