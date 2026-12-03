-- Migration 0041: Managed disk asset externalization, 7-color highlights, and note transcripts.
-- Additive columns on workspace_assets preserve existing row data digests for upgrade preservation.

ALTER TABLE workspace_assets ADD COLUMN blob_sha256 TEXT NOT NULL DEFAULT '';
ALTER TABLE workspace_assets ADD COLUMN byte_size INTEGER NOT NULL DEFAULT 0;

CREATE TABLE note_highlights_new (
  id TEXT PRIMARY KEY,
  source_note_id TEXT NOT NULL REFERENCES canvas_notes(id) ON DELETE CASCADE,
  highlight_note_id TEXT NOT NULL REFERENCES canvas_notes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('text', 'area', 'timestamp')),
  color TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow', 'red', 'orange', 'green', 'blue', 'purple', 'pink')),
  page INTEGER NOT NULL DEFAULT 0,
  rects_json TEXT NOT NULL DEFAULT '[]',
  timestamp_seconds REAL NOT NULL DEFAULT 0,
  quote TEXT NOT NULL DEFAULT '',
  crop_asset_src TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(highlight_note_id)
);

INSERT INTO note_highlights_new (
  id, source_note_id, highlight_note_id, kind, color, page, rects_json, timestamp_seconds, quote, crop_asset_src, created_at
)
SELECT
  id, source_note_id, highlight_note_id, kind, color, page, rects_json, timestamp_seconds, quote, crop_asset_src, created_at
FROM note_highlights;

DROP TABLE note_highlights;
ALTER TABLE note_highlights_new RENAME TO note_highlights;

CREATE INDEX IF NOT EXISTS note_highlights_source_page
  ON note_highlights(source_note_id, page ASC, timestamp_seconds ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS note_transcripts (
  note_id TEXT PRIMARY KEY REFERENCES canvas_notes(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('idle', 'processing', 'ready', 'failed')),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('youtube', 'whisper', 'manual')),
  language TEXT NOT NULL DEFAULT '',
  segments_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

DROP VIEW IF EXISTS workspace_asset_references;

CREATE VIEW workspace_asset_references AS
SELECT c.workspace_id, CAST(j.value AS TEXT) AS asset_id
FROM workspace_canvas c, json_tree(c.canvas_state) j
WHERE j.type='text' AND j.key IN ('assetId','fileId')
UNION
SELECT c.workspace_id, substr(CAST(j.value AS TEXT), length('notespace-asset://') + 1)
FROM workspace_canvas c, json_tree(c.canvas_state) j
WHERE j.type='text' AND j.key='src' AND CAST(j.value AS TEXT) LIKE 'notespace-asset://%'
UNION
SELECT a.workspace_id, a.id
FROM canvas_notes n
JOIN workspace_assets a
  ON instr(n.document_state, '/assets/' || a.id || ')') > 0
  OR instr(n.document_state, '/assets/' || a.id || ' ') > 0
  OR instr(n.document_state, '/assets/' || a.id || '#') > 0
  OR instr(n.document_state, '/assets/' || a.id || '?') > 0
UNION
SELECT a.workspace_id, a.id
FROM note_highlights nh
JOIN workspace_assets a
  ON instr(nh.crop_asset_src, '/assets/' || a.id) > 0;

DROP TRIGGER IF EXISTS canvas_note_assets_reconcile_after_note_insert;
DROP TRIGGER IF EXISTS canvas_note_assets_reconcile_after_note_update;
DROP TRIGGER IF EXISTS canvas_note_assets_reconcile_after_note_delete;

CREATE TRIGGER canvas_note_assets_reconcile_after_note_insert
AFTER INSERT ON canvas_notes
BEGIN
  UPDATE workspace_assets
  SET staged=0
  WHERE EXISTS (
    SELECT 1 FROM workspace_asset_references r
    WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
  );
END;

CREATE TRIGGER canvas_note_assets_reconcile_after_note_update
AFTER UPDATE OF document_state ON canvas_notes
BEGIN
  UPDATE workspace_assets
  SET staged=0
  WHERE EXISTS (
    SELECT 1 FROM workspace_asset_references r
    WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
  );

  INSERT INTO workspace_asset_tombstones(workspace_id,id,deleted_at)
  SELECT workspace_id,id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM workspace_assets
  WHERE staged=0
    AND NOT EXISTS (
      SELECT 1 FROM workspace_asset_references r
      WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
    )
  ON CONFLICT(workspace_id,id) DO UPDATE SET deleted_at=excluded.deleted_at;

  DELETE FROM workspace_assets
  WHERE staged=0
    AND NOT EXISTS (
      SELECT 1 FROM workspace_asset_references r
      WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
    );
END;

CREATE TRIGGER canvas_note_assets_reconcile_after_note_delete
AFTER DELETE ON canvas_notes
BEGIN
  INSERT INTO workspace_asset_tombstones(workspace_id,id,deleted_at)
  SELECT workspace_id,id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM workspace_assets
  WHERE staged=0
    AND NOT EXISTS (
      SELECT 1 FROM workspace_asset_references r
      WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
    )
  ON CONFLICT(workspace_id,id) DO UPDATE SET deleted_at=excluded.deleted_at;

  DELETE FROM workspace_assets
  WHERE staged=0
    AND NOT EXISTS (
      SELECT 1 FROM workspace_asset_references r
      WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
    );
END;
