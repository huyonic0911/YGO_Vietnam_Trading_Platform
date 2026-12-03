-- Thêm đơn vị vận chuyển SPX (Shopee Express); nới giới hạn số lượng cho 11 đơn vị.
ALTER TABLE profiles DROP CONSTRAINT profiles_carriers_check;
ALTER TABLE profiles ADD CONSTRAINT profiles_carriers_check
    CHECK (carriers <@ ARRAY['ghn','ghtk','spx','viettel_post','vnpost','jt','ninja_van','grab','ahamove','self','other']
           AND cardinality(carriers) <= 11);
