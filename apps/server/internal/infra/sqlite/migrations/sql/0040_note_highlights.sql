CREATE TABLE IF NOT EXISTS note_highlights (
  id TEXT PRIMARY KEY,
  source_note_id TEXT NOT NULL REFERENCES canvas_notes(id) ON DELETE CASCADE,
  highlight_note_id TEXT NOT NULL REFERENCES canvas_notes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'area', 'timestamp')),
  color TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow', 'green', 'blue', 'pink', 'purple', 'orange')),
  page INTEGER NOT NULL DEFAULT 0,
  rects_json TEXT NOT NULL DEFAULT '[]',
  timestamp_seconds REAL NOT NULL DEFAULT 0,
  quote TEXT NOT NULL DEFAULT '',
  crop_asset_src TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(highlight_note_id)
);
CREATE INDEX IF NOT EXISTS note_highlights_source_page ON note_highlights(source_note_id, page ASC, timestamp_seconds ASC, created_at ASC);
