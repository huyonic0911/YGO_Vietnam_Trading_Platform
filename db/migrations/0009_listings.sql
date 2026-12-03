-- Task 3.2/3.3: tin đăng bán. Mỗi dòng là MỘT thẻ vật lý; trạng thái chuyển bằng UPDATE có điều kiện để chống bán trùng.
-- Rollback thủ công: DROP TABLE listing_media, listing_items;
CREATE TABLE listing_items (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seller_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    card_id            uuid NOT NULL REFERENCES cards (id),
    printing_entry_id  uuid,
    printing_locale    text,
    printing_edition   text,
    condition          text NOT NULL CHECK (condition IN ('NM', 'LP', 'MP', 'HP', 'DMG')),
    price              bigint NOT NULL CHECK (price BETWEEN 1000 AND 1000000000),   -- VND, không dùng float
    note               text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
    status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'reserved', 'sold')),
    channel            text CHECK (channel IN ('fixed', 'auction')),                -- kênh bán hiện tại
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    published_at       timestamptz,
    sold_at            timestamptz,
    FOREIGN KEY (printing_entry_id, printing_locale, printing_edition)
        REFERENCES printings (entry_id, locale, edition),
    -- printing: cả ba cột cùng có hoặc cùng không
    CONSTRAINT listing_printing_all_or_none CHECK (
        (printing_entry_id IS NULL) = (printing_locale IS NULL) AND (printing_locale IS NULL) = (printing_edition IS NULL)),
    -- draft chưa thuộc kênh nào; mọi trạng thái khác phải có đúng một kênh => không thể ở hai kênh cùng lúc
    CONSTRAINT listing_channel_matches_status CHECK ((status = 'draft') = (channel IS NULL)),
    CONSTRAINT listing_sold_has_time CHECK ((status = 'sold') = (sold_at IS NOT NULL))
);
CREATE INDEX listing_items_seller_idx ON listing_items (seller_id, created_at DESC, id DESC);
CREATE INDEX listing_items_active_new_idx ON listing_items (published_at DESC, id DESC) WHERE status = 'active';
CREATE INDEX listing_items_active_price_idx ON listing_items (price, id) WHERE status = 'active';
CREATE INDEX listing_items_active_card_idx ON listing_items (card_id) WHERE status = 'active';

CREATE TABLE listing_media (
    item_id   uuid NOT NULL REFERENCES listing_items (id) ON DELETE CASCADE,
    position  smallint NOT NULL CHECK (position BETWEEN 0 AND 7),
    media_id  uuid NOT NULL UNIQUE,            -- một ảnh chỉ thuộc một tin
    PRIMARY KEY (item_id, position)
);
