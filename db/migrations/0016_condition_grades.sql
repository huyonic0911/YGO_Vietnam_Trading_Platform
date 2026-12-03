-- Tình trạng thẻ theo thang 7 mức: MT, NM, EX, GD, LP, PL, PO (thay cho NM, LP, MP, HP, DMG).
-- Dữ liệu cũ quy đổi: MP -> PL, HP -> PO, DMG -> PO (NM, LP giữ nguyên).
-- Rollback thủ công: đổi PL -> MP, PO -> DMG; MT -> NM, EX -> NM, GD -> LP rồi trả CHECK cũ.
ALTER TABLE listing_items DROP CONSTRAINT listing_items_condition_check;
UPDATE listing_items SET condition = CASE condition WHEN 'MP' THEN 'PL' WHEN 'HP' THEN 'PO' WHEN 'DMG' THEN 'PO' ELSE condition END;
ALTER TABLE listing_items ADD CONSTRAINT listing_items_condition_check CHECK (condition IN ('MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'));

-- Giá tham chiếu: đổi cả cột condition lẫn phần cuối của price_key (…|condition).
UPDATE price_trades SET condition = CASE condition WHEN 'MP' THEN 'PL' WHEN 'HP' THEN 'PO' WHEN 'DMG' THEN 'PO' ELSE condition END,
  price_key = regexp_replace(regexp_replace(regexp_replace(price_key, '\|MP$', '|PL'), '\|HP$', '|PO'), '\|DMG$', '|PO');
-- Nến ngày được dựng lại từ trade; xóa nến cũ để job đối soát dựng lại theo khóa mới.
DELETE FROM price_candles_daily WHERE price_key ~ '\|(MP|HP|DMG)$';
