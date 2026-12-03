-- Thêm xuất xứ: JK, AE, KR (ngoài US, UK, JP). Mặc định vẫn là UK.
-- Rollback thủ công: đổi các dòng JK/AE/KR về 'UK' rồi trả CHECK về ('US','UK','JP').
ALTER TABLE listing_items DROP CONSTRAINT listing_items_origin_check;
ALTER TABLE listing_items ADD CONSTRAINT listing_items_origin_check CHECK (origin IN ('US', 'UK', 'JP', 'JK', 'AE', 'KR'));
