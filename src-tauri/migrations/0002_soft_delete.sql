ALTER TABLE clipboard_items ADD COLUMN deleted_at TEXT;

CREATE INDEX idx_clipboard_items_deleted_at ON clipboard_items (deleted_at);
