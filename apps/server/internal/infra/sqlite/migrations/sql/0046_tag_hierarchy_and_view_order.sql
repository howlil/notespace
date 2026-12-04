-- Migration 0046: Tag hierarchy (parent_id) and persisted Tag View card order (card_order_json).

ALTER TABLE tags ADD COLUMN parent_id TEXT REFERENCES tags(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_tags_parent_id ON tags(parent_id);

ALTER TABLE tag_views ADD COLUMN card_order_json TEXT NOT NULL DEFAULT '{}';
