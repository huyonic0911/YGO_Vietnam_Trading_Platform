-- Bước 6: holding, deal, uy tín, đánh giá, thông báo, báo cáo, giá.
-- Rollback thủ công: DROP TABLE price_candles_daily, price_trades, reports, notifications, ratings, user_stats, deal_events, deals, holding_items, holding_groups;
CREATE TABLE holding_groups (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    buyer_id      uuid NOT NULL REFERENCES users (id),
    seller_id     uuid NOT NULL REFERENCES users (id),
    status        text NOT NULL DEFAULT 'holding' CHECK (status IN ('holding', 'negotiating', 'completed', 'expired', 'cancelled')),
    shipping_fee  bigint CHECK (shipping_fee IS NULL OR shipping_fee BETWEEN 0 AND 100000000),   -- NULL = thương lượng sau
    created_at    timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz NOT NULL,
    reminded_at   timestamptz,
    negotiating_at timestamptz,
    closed_at     timestamptz,
    CHECK (buyer_id <> seller_id)
);
-- Mỗi cặp (người mua, người bán) chỉ có MỘT nhóm đang "giữ"; item mới tự gom vào đó.
CREATE UNIQUE INDEX holding_groups_one_open_uq ON holding_groups (buyer_id, seller_id) WHERE status = 'holding';
CREATE INDEX holding_groups_buyer_idx ON holding_groups (buyer_id, created_at DESC);
CREATE INDEX holding_groups_seller_idx ON holding_groups (seller_id, created_at DESC);
CREATE INDEX holding_groups_due_idx ON holding_groups (expires_at) WHERE status = 'holding';

CREATE TABLE holding_items (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id     uuid NOT NULL REFERENCES holding_groups (id) ON DELETE CASCADE,
    listing_id   uuid NOT NULL REFERENCES listing_items (id),
    price        bigint NOT NULL CHECK (price BETWEEN 1000 AND 1000000000),
    source       text NOT NULL CHECK (source IN ('auction', 'fixed')),
    source_ref   uuid,                       -- lot_id nếu từ đấu giá
    created_at   timestamptz NOT NULL DEFAULT now(),
    released_at  timestamptz
);
-- Một thẻ chỉ nằm trong MỘT holding đang hiệu lực (cấm bán trùng); sau khi giải phóng thì thẻ có thể vào holding khác.
CREATE UNIQUE INDEX holding_items_listing_active_uq ON holding_items (listing_id) WHERE released_at IS NULL;
CREATE INDEX holding_items_group_idx ON holding_items (group_id);

CREATE TABLE deals (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id            uuid NOT NULL UNIQUE REFERENCES holding_groups (id),
    buyer_id            uuid NOT NULL REFERENCES users (id),
    seller_id           uuid NOT NULL REFERENCES users (id),
    amount              bigint NOT NULL CHECK (amount >= 0),           -- tổng tiền card
    shipping_fee        bigint,
    status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'unconfirmed', 'bom_reported', 'bom_confirmed', 'disputed', 'cancelled', 'void')),
    buyer_confirmed_at  timestamptz,
    seller_confirmed_at timestamptz,
    first_confirmed_at  timestamptz,
    reminded_day2_at    timestamptz,
    reminded_day5_at    timestamptz,
    completed_at        timestamptz,
    reported_by         uuid REFERENCES users (id),
    reported_at         timestamptz,
    report_reason       text,
    contest_until       timestamptz,                                   -- hạn 48h để bên bị báo phản hồi
    response_text       text,
    bom_against         uuid REFERENCES users (id),                    -- bên bị xác định là có lỗi (khi bom_confirmed)
    resolution_note     text,
    resolved_by         uuid,
    voided_at           timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CHECK (buyer_id <> seller_id),
    CONSTRAINT deals_completed_needs_both CHECK (status <> 'completed' OR (buyer_confirmed_at IS NOT NULL AND seller_confirmed_at IS NOT NULL AND completed_at IS NOT NULL)),
    CONSTRAINT deals_bom_has_fault CHECK (status <> 'bom_confirmed' OR bom_against IS NOT NULL)
);
CREATE INDEX deals_buyer_idx ON deals (buyer_id, created_at DESC);
CREATE INDEX deals_seller_idx ON deals (seller_id, created_at DESC);
CREATE INDEX deals_status_idx ON deals (status, updated_at);
CREATE INDEX deals_pair_idx ON deals (buyer_id, seller_id, completed_at) WHERE status = 'completed';

CREATE TABLE deal_events (
    id          bigserial PRIMARY KEY,
    deal_id     uuid NOT NULL REFERENCES deals (id) ON DELETE CASCADE,
    actor_id    uuid,
    type        text NOT NULL,
    meta        jsonb NOT NULL DEFAULT '{}',
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deal_events_deal_idx ON deal_events (deal_id, id);

-- Số liệu tổng hợp theo vai trò; được dựng lại từ `deals` (nguồn sự thật) mỗi khi có thay đổi và đối soát hằng đêm.
CREATE TABLE user_stats (
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role         text NOT NULL CHECK (role IN ('buyer', 'seller')),
    completed    integer NOT NULL DEFAULT 0,
    bom          integer NOT NULL DEFAULT 0,
    unconfirmed  integer NOT NULL DEFAULT 0,
    partners     integer NOT NULL DEFAULT 0,
    completed_90d integer NOT NULL DEFAULT 0,
    bom_90d      integer NOT NULL DEFAULT 0,
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role)
);

CREATE TABLE ratings (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    deal_id     uuid NOT NULL REFERENCES deals (id) ON DELETE CASCADE,
    rater_id    uuid NOT NULL REFERENCES users (id),
    ratee_id    uuid NOT NULL REFERENCES users (id),
    ratee_role  text NOT NULL CHECK (ratee_role IN ('buyer', 'seller')),
    score       smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
    comment     text NOT NULL DEFAULT '' CHECK (char_length(comment) <= 500),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (deal_id, rater_id),
    CHECK (rater_id <> ratee_id)
);
CREATE INDEX ratings_ratee_idx ON ratings (ratee_id, ratee_role);

CREATE TABLE notifications (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    type        text NOT NULL,
    data        jsonb NOT NULL DEFAULT '{}',
    dedupe_key  text,                         -- cùng khóa thì chỉ tạo một thông báo (an toàn khi worker thử lại)
    read_at     timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX notifications_dedupe_uq ON notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC, id DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

CREATE TABLE reports (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    target_type   text NOT NULL CHECK (target_type IN ('user', 'listing', 'auction', 'deal', 'message')),
    target_id     text NOT NULL,
    target_user_id uuid REFERENCES users (id),
    reason        text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 1000),
    status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
    action        text,
    handled_by    uuid,
    handled_at    timestamptz,
    resolution_note text,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX reports_one_open_uq ON reports (reporter_id, target_type, target_id) WHERE status = 'open';
CREATE INDEX reports_queue_idx ON reports (status, created_at);

CREATE TABLE price_trades (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    deal_id       uuid NOT NULL REFERENCES deals (id),
    listing_id    uuid NOT NULL REFERENCES listing_items (id),
    price_key     text NOT NULL,                              -- card | entry | locale | edition | condition
    card_id       uuid NOT NULL,
    condition     text NOT NULL,
    price         bigint NOT NULL CHECK (price > 0),
    traded_at     timestamptz NOT NULL,
    excluded      boolean NOT NULL DEFAULT false,
    excluded_reason text,
    UNIQUE (deal_id, listing_id)
);
CREATE INDEX price_trades_key_idx ON price_trades (price_key, traded_at) WHERE excluded = false;

CREATE TABLE price_candles_daily (
    price_key  text NOT NULL,
    day        date NOT NULL,
    open       bigint NOT NULL,
    high       bigint NOT NULL,
    low        bigint NOT NULL,
    close      bigint NOT NULL,
    volume     integer NOT NULL,
    PRIMARY KEY (price_key, day)
);
