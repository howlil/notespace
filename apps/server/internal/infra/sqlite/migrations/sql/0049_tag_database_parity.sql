-- Migration 0049: Tag Database parity (Gallery & List views, display config,
-- default card template per tag, and Rollup/Formula computed properties).

ALTER TABLE tags ADD COLUMN default_template_id TEXT;

CREATE TABLE tag_properties_new (
  id TEXT PRIMARY KEY,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'number', 'select', 'multi_select', 'date', 'checkbox', 'url', 'phone', 'email', 'relation', 'rollup', 'formula')),
  options_json TEXT NOT NULL DEFAULT '[]',
  config_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO tag_properties_new (id, tag_id, name, kind, options_json, config_json, sort_order, created_at, updated_at)
SELECT id, tag_id, name, kind, options_json, '{}', sort_order, created_at, updated_at
FROM tag_properties;

DROP TABLE tag_properties;
ALTER TABLE tag_properties_new RENAME TO tag_properties;

CREATE INDEX IF NOT EXISTS idx_tag_properties_tag_order
  ON tag_properties(tag_id, sort_order ASC, created_at ASC);

CREATE TABLE tag_views_new (
  id TEXT PRIMARY KEY,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('table', 'kanban', 'gallery', 'list')),
  group_by_property_id TEXT NOT NULL DEFAULT '',
  filter_json TEXT NOT NULL DEFAULT '{"conjunction":"and","rules":[]}',
  sort_json TEXT NOT NULL DEFAULT '[]',
  hidden_columns_json TEXT NOT NULL DEFAULT '[]',
  card_order_json TEXT NOT NULL DEFAULT '{}',
  display_config_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO tag_views_new (
  id, tag_id, name, kind, group_by_property_id, filter_json, sort_json,
  hidden_columns_json, card_order_json, display_config_json, sort_order, created_at, updated_at
)
SELECT
  id, tag_id, name, kind, group_by_property_id, filter_json, sort_json,
  hidden_columns_json, card_order_json, '{}', sort_order, created_at, updated_at
FROM tag_views;

DROP TABLE tag_views;
ALTER TABLE tag_views_new RENAME TO tag_views;

CREATE INDEX IF NOT EXISTS idx_tag_views_tag_order
  ON tag_views(tag_id, sort_order ASC, created_at ASC);
