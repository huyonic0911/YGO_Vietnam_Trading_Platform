-- Xuất xứ của thẻ: US, UK hoặc JP (mặc định UK).
-- Rollback thủ công: ALTER TABLE listing_items DROP COLUMN origin;
ALTER TABLE listing_items ADD COLUMN origin text NOT NULL DEFAULT 'UK' CHECK (origin IN ('US', 'UK', 'JP'));
