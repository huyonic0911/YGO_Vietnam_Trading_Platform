-- Tra cứu tin nhắn theo id (báo cáo tin nhắn). Bảng partition nên khóa chính nằm ở (created_at, id).
CREATE INDEX messages_id_idx ON messages (id);
