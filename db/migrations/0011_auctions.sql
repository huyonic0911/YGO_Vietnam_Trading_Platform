-- Bước 5: đấu giá. Đơn vị đấu là LOT (một thẻ). Một phiên (auction) gồm 1..20 lot, mỗi lot có giá/bước giá/người dẫn đầu riêng
-- và tự gia hạn (soft-close) riêng. Trạng thái nóng nằm ở Redis-A; PG là nơi ghi bền (bids append-only) và nguồn dựng lại.
-- Rollback thủ công: DROP TABLE bid_confirmations, auction_comments, seller_payment_info, auction_results, bids, auction_lots, auctions;
CREATE TABLE auctions (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seller_id             uuid NOT NULL REFERENCES users (id),
    title                 text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
    status                text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'closed', 'cancelled')),
    starts_at             timestamptz NOT NULL,
    ends_at               timestamptz NOT NULL,                  -- hạn ban đầu; từng lot có thể được gia hạn riêng
    soft_close_window_sec integer NOT NULL DEFAULT 120 CHECK (soft_close_window_sec BETWEEN 0 AND 600),   -- 0 = tắt
    soft_close_ext_sec    integer NOT NULL DEFAULT 120 CHECK (soft_close_ext_sec BETWEEN 0 AND 600),
    max_ext               integer NOT NULL DEFAULT 10 CHECK (max_ext BETWEEN 0 AND 10),
    only_l2               boolean NOT NULL DEFAULT false,        -- chỉ nhận bid từ người đã khai Facebook
    shipping_fee          bigint NOT NULL DEFAULT 0 CHECK (shipping_fee BETWEEN 0 AND 100000000),
    created_at            timestamptz NOT NULL DEFAULT now(),
    opened_at             timestamptz,
    closed_at             timestamptz,
    cancelled_at          timestamptz,
    CHECK (ends_at > starts_at)
);
CREATE INDEX auctions_seller_idx ON auctions (seller_id, created_at DESC);
CREATE INDEX auctions_due_idx ON auctions (starts_at) WHERE status = 'scheduled';

CREATE TABLE auction_lots (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    auction_id    uuid NOT NULL REFERENCES auctions (id) ON DELETE CASCADE,
    listing_id    uuid NOT NULL UNIQUE REFERENCES listing_items (id),     -- một thẻ chỉ thuộc một lot
    position      smallint NOT NULL CHECK (position BETWEEN 1 AND 20),
    start_price   bigint NOT NULL CHECK (start_price BETWEEN 1000 AND 1000000000),
    step          bigint NOT NULL CHECK (step BETWEEN 1000 AND 100000000),
    status        text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'closing', 'closed', 'cancelled')),
    ends_at       timestamptz NOT NULL,                  -- bản sao bền; khi đang live, Redis mới là nguồn chính
    ext_count     integer NOT NULL DEFAULT 0,
    needs_review  boolean NOT NULL DEFAULT false,        -- lệch Redis/PG khi chốt: dừng để xử lý tay
    review_reason text,
    UNIQUE (auction_id, position)
);
CREATE INDEX auction_lots_open_idx ON auction_lots (status, ends_at) WHERE status IN ('live', 'closing');

-- Append-only về mặt nghiệp vụ: không sửa số tiền; chỉ có thể "void" (đánh dấu), dòng vẫn tồn tại để bid_count khớp Redis.
CREATE TABLE bids (
    id          bigserial PRIMARY KEY,
    bid_id      uuid NOT NULL UNIQUE,                    -- idempotency
    lot_id      uuid NOT NULL REFERENCES auction_lots (id),
    user_id     uuid NOT NULL REFERENCES users (id),
    amount      bigint NOT NULL CHECK (amount BETWEEN 1000 AND 1000000000),
    seq         integer NOT NULL CHECK (seq >= 1),       -- thứ tự trong lot, do Redis cấp
    created_at  timestamptz NOT NULL,                    -- giờ server Redis, không phải giờ client
    ip          inet,
    flags       text[] NOT NULL DEFAULT '{}',            -- cờ nghi shill bid
    voided_at   timestamptz,
    voided_by   uuid,
    void_reason text,
    UNIQUE (lot_id, seq)
);
CREATE INDEX bids_lot_rank_idx ON bids (lot_id, amount DESC, seq ASC) WHERE voided_at IS NULL;
CREATE INDEX bids_user_idx ON bids (user_id, created_at DESC);
CREATE INDEX bids_flagged_idx ON bids (lot_id) WHERE cardinality(flags) > 0;

CREATE TABLE auction_results (
    lot_id     uuid PRIMARY KEY REFERENCES auction_lots (id),
    outcome    text NOT NULL CHECK (outcome IN ('sold', 'no_bids')),
    winner_id  uuid REFERENCES users (id),
    price      bigint,
    bid_id     uuid,
    closed_at  timestamptz NOT NULL DEFAULT now(),
    CHECK ((outcome = 'sold') = (winner_id IS NOT NULL AND price IS NOT NULL AND bid_id IS NOT NULL))
);

-- Thông tin nhận tiền: mã hóa khi lưu, chỉ lộ cho người thắng sau khi chốt, mỗi lần xem ghi audit.
CREATE TABLE seller_payment_info (
    auction_id      uuid PRIMARY KEY REFERENCES auctions (id) ON DELETE CASCADE,
    bank            text NOT NULL CHECK (char_length(bank) BETWEEN 1 AND 60),
    holder_enc      text NOT NULL,
    account_enc     text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auction_comments (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lot_id      uuid NOT NULL REFERENCES auction_lots (id) ON DELETE CASCADE,
    user_id     uuid NOT NULL REFERENCES users (id),
    text        text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
    parse       jsonb NOT NULL,
    bid_id      uuid,                                    -- có giá trị khi comment đã sinh ra bid
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auction_comments_lot_idx ON auction_comments (lot_id, created_at DESC);

CREATE TABLE bid_confirmations (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    comment_id  uuid NOT NULL REFERENCES auction_comments (id) ON DELETE CASCADE,
    user_id     uuid NOT NULL REFERENCES users (id),
    lot_id      uuid NOT NULL REFERENCES auction_lots (id) ON DELETE CASCADE,
    amount      bigint NOT NULL,
    expires_at  timestamptz NOT NULL,
    used_at     timestamptz
);
