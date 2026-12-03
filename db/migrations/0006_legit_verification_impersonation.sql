-- Task 2.6: legit_links, xác minh chủ sở hữu Facebook (tùy chọn, moderator duyệt thủ công), khiếu nại mạo danh, strike.
-- Rollback thủ công: DROP TABLE user_strikes, impersonation_reports, verification_requests, legit_links;
--                    ALTER TABLE trust_profiles DROP COLUMN owner_verified_at, DROP COLUMN owner_verified_key;
ALTER TABLE trust_profiles
    ADD COLUMN owner_verified_at  timestamptz,
    ADD COLUMN owner_verified_key text,   -- khóa Facebook lúc được xác minh; đổi link thì huy hiệu tự mất
    ADD CONSTRAINT trust_owner_verified_pair CHECK ((owner_verified_at IS NULL) = (owner_verified_key IS NULL));

CREATE TABLE legit_links (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    link_key    text NOT NULL,
    url         text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, link_key)
);

CREATE TABLE verification_requests (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    code             text NOT NULL,
    code_expires_at  timestamptz NOT NULL,
    status           text NOT NULL DEFAULT 'issued'
        CHECK (status IN ('issued', 'pending', 'approved', 'rejected', 'expired')),
    proof_url        text,
    facebook_key     text,                 -- link Facebook của user lúc nộp bằng chứng
    submitted_at     timestamptz,
    reviewed_by      uuid,
    reviewed_at      timestamptz,
    review_note      text,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX verification_requests_code_uq ON verification_requests (code);
CREATE UNIQUE INDEX verification_requests_one_active_uq ON verification_requests (user_id) WHERE status IN ('issued', 'pending');
CREATE INDEX verification_requests_queue_idx ON verification_requests (status, submitted_at);

CREATE TABLE impersonation_reports (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    target_user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    target_facebook_key text,              -- link mà tài khoản bị tố đang giữ lúc nhận báo cáo
    description      text NOT NULL CHECK (char_length(description) BETWEEN 10 AND 1000),
    evidence_url     text,
    status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'upheld', 'rejected')),
    handled_by       uuid,
    handled_at       timestamptz,
    resolution_note  text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (reporter_id <> target_user_id)
);
CREATE UNIQUE INDEX impersonation_one_open_uq ON impersonation_reports (reporter_id, target_user_id) WHERE status = 'open';
CREATE INDEX impersonation_queue_idx ON impersonation_reports (status, created_at);

CREATE TABLE user_strikes (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    reason       text NOT NULL,
    source_type  text NOT NULL,            -- 'impersonation_report', sau này 'deal', 'dispute'...
    source_id    text,
    created_by   uuid,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_strikes_user_idx ON user_strikes (user_id);
