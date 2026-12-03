-- Task 2.8: media lõi. Upload trực tiếp lên quarantine bằng presigned PUT, worker kiểm tra/re-encode rồi chuyển sang public.
-- Rollback thủ công: DROP TABLE media_jobs, media;
CREATE TABLE media (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose            text NOT NULL CHECK (purpose IN ('avatar', 'cover', 'listing', 'chat')),
    status             text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'uploaded', 'processing', 'ready', 'rejected')),
    declared_type      text NOT NULL CHECK (declared_type IN ('image/jpeg', 'image/png', 'image/webp')),
    declared_size      bigint NOT NULL CHECK (declared_size BETWEEN 1 AND 10485760),
    quarantine_key     text NOT NULL,
    public_key         text,
    thumb_key          text,
    width              integer,
    height             integer,
    size               bigint,
    reject_reason      text,
    expires_at         timestamptz NOT NULL,           -- hạn hoàn tất upload; quá hạn thì dọn quarantine
    created_at         timestamptz NOT NULL DEFAULT now(),
    uploaded_at        timestamptz,
    ready_at           timestamptz
);
CREATE INDEX media_owner_idx ON media (owner_id, created_at DESC);
CREATE INDEX media_pending_expiry_idx ON media (expires_at) WHERE status = 'pending';

CREATE TABLE media_jobs (
    id          bigserial PRIMARY KEY,
    media_id    uuid NOT NULL UNIQUE REFERENCES media (id) ON DELETE CASCADE,   -- mỗi media đúng một job
    state       text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed')),
    attempts    integer NOT NULL DEFAULT 0,
    run_after   timestamptz NOT NULL DEFAULT now(),
    locked_at   timestamptz,
    last_error  text,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_jobs_queue_idx ON media_jobs (run_after, id) WHERE state = 'queued';
