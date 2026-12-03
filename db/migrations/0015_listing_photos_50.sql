-- Một tin đăng được tối đa 50 ảnh (trước đây 8).
-- Rollback thủ công: xóa các dòng listing_media có position > 7 rồi trả CHECK về BETWEEN 0 AND 7.
ALTER TABLE listing_media DROP CONSTRAINT listing_media_position_check;
ALTER TABLE listing_media ADD CONSTRAINT listing_media_position_check CHECK (position BETWEEN 0 AND 49);
