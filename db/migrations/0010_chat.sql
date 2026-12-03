-- Bước 4: chat 1-1. messages partition theo tháng; seq cấp tuần tự (gap-free) trong lúc khóa dòng conversation.
-- Rollback thủ công: DROP TABLE chat_reports, user_blocks, conversation_reads, message_dedup, messages, conversations;
--                    DROP FUNCTION chat_ensure_partitions(int);
CREATE TABLE conversations (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_a           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    user_b           uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_by       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    last_seq         bigint NOT NULL DEFAULT 0,
    last_message_at  timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT conversations_ordered CHECK (user_a < user_b),               -- một cặp chỉ có một hội thoại (thứ tự chuẩn)
    CONSTRAINT conversations_creator_is_member CHECK (created_by IN (user_a, user_b)),
    UNIQUE (user_a, user_b)
);
CREATE INDEX conversations_user_a_idx ON conversations (user_a, last_message_at DESC NULLS LAST);
CREATE INDEX conversations_user_b_idx ON conversations (user_b, last_message_at DESC NULLS LAST);
CREATE INDEX conversations_creator_idx ON conversations (created_by, created_at);

-- Không thể UNIQUE (conversation_id, seq) xuyên partition (ràng buộc phải chứa cột partition). Tính duy nhất của seq được
-- bảo đảm bằng cách cấp số trong transaction giữ khóa dòng conversations; index dưới đây chỉ có tác dụng trong từng partition.
CREATE TABLE messages (
    id               uuid NOT NULL DEFAULT gen_random_uuid(),
    conversation_id  uuid NOT NULL,
    seq              bigint NOT NULL,
    sender_id        uuid NOT NULL,
    body             text NOT NULL DEFAULT '' CHECK (char_length(body) <= 2000),
    media_ids        uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(media_ids) <= 4),
    created_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (body <> '' OR cardinality(media_ids) > 0),
    PRIMARY KEY (created_at, id)
) PARTITION BY RANGE (created_at);
CREATE TABLE messages_default PARTITION OF messages DEFAULT;   -- bắt mọi tin ngoài các partition đã tạo, không bao giờ lỗi
CREATE INDEX messages_conv_seq_idx ON messages (conversation_id, seq);

CREATE FUNCTION chat_ensure_partitions(months int DEFAULT 3) RETURNS int LANGUAGE plpgsql AS $$
DECLARE m date; made int := 0; part text;
BEGIN
  FOR i IN 0..months LOOP
    m := (date_trunc('month', now()) + make_interval(months => i))::date;
    part := 'messages_' || to_char(m, 'YYYY_MM');
    IF to_regclass(part) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF messages FOR VALUES FROM (%L) TO (%L)', part, m, (m + interval '1 month')::date);
      made := made + 1;
    END IF;
  END LOOP;
  RETURN made;
END $$;
SELECT chat_ensure_partitions(3);

-- Khóa idempotency: cùng (conversation, sender, client_msg_id) chỉ tạo một tin. Không partition nên unique hoạt động.
CREATE TABLE message_dedup (
    conversation_id  uuid NOT NULL,
    sender_id        uuid NOT NULL,
    client_msg_id    uuid NOT NULL,
    message_id       uuid NOT NULL,
    seq              bigint NOT NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, sender_id, client_msg_id)
);
CREATE INDEX message_dedup_created_idx ON message_dedup (created_at);   -- để dọn các khóa cũ

CREATE TABLE conversation_reads (
    conversation_id  uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    last_read_seq    bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, user_id)
);

CREATE TABLE user_blocks (
    blocker_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    blocked_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id <> blocked_id)
);
CREATE INDEX user_blocks_blocked_idx ON user_blocks (blocked_id);

-- Báo cáo từ chat; hàng đợi xử lý của moderator làm ở Bước 6.
CREATE TABLE chat_reports (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reporter_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    target_user_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    conversation_id  uuid REFERENCES conversations (id) ON DELETE SET NULL,
    message_id       uuid,
    reason           text NOT NULL CHECK (char_length(reason) BETWEEN 5 AND 1000),
    status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
    created_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (reporter_id <> target_user_id)
);
CREATE INDEX chat_reports_queue_idx ON chat_reports (status, created_at);
