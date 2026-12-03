-- Đăng bán tự do: người bán chỉ cần ảnh + tiêu đề + mô tả; không bắt buộc gắn card trong catalog.
-- Rollback thủ công: DELETE các tin card_id IS NULL; ALTER TABLE listing_items DROP COLUMN title, ALTER COLUMN card_id SET NOT NULL;
--                    rồi trả CHECK note về <= 500.
ALTER TABLE listing_items ALTER COLUMN card_id DROP NOT NULL;
ALTER TABLE listing_items ADD COLUMN title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 100);
ALTER TABLE listing_items ADD CONSTRAINT listing_has_card_or_title CHECK (card_id IS NOT NULL OR char_length(btrim(title)) >= 1);
ALTER TABLE listing_items DROP CONSTRAINT listing_items_note_check;
ALTER TABLE listing_items ADD CONSTRAINT listing_items_note_check CHECK (char_length(note) <= 2000);
CREATE INDEX listing_items_title_trgm_idx ON listing_items USING gin (ygo_norm(title) gin_trgm_ops) WHERE status = 'active';
