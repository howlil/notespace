-- Migration 0043: Tag Database schema (tag_properties, card_property_values, tag_views).

CREATE TABLE IF NOT EXISTS tag_properties (
  id TEXT PRIMARY KEY,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'number', 'select', 'multi_select', 'date', 'checkbox', 'url', 'phone', 'email', 'relation')),
  options_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tag_properties_tag_order
  ON tag_properties(tag_id, sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS card_property_values (
  note_id TEXT NOT NULL REFERENCES canvas_notes(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES tag_properties(id) ON DELETE CASCADE,
  value_json TEXT NOT NULL DEFAULT 'null',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (note_id, property_id)
);

CREATE INDEX IF NOT EXISTS idx_card_property_values_prop
  ON card_property_values(property_id);

CREATE TABLE IF NOT EXISTS tag_views (
  id TEXT PRIMARY KEY,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('table', 'kanban')),
  group_by_property_id TEXT NOT NULL DEFAULT '',
  filter_json TEXT NOT NULL DEFAULT '{"conjunction":"and","rules":[]}',
  sort_json TEXT NOT NULL DEFAULT '[]',
  hidden_columns_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tag_views_tag_order
  ON tag_views(tag_id, sort_order ASC, created_at ASC);
