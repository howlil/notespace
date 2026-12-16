-- Migration 0045: Canonical Block Document JSON v2, block-level note references,
-- legacy Markdown archival table, and Doc JSON v2 compatible workspace_asset_references view.

CREATE TABLE IF NOT EXISTS canvas_note_markdown_legacy_documents (
  note_id TEXT PRIMARY KEY REFERENCES canvas_notes(id) ON DELETE CASCADE,
  document_state TEXT NOT NULL,
  migrated_at TEXT NOT NULL
);

ALTER TABLE note_references ADD COLUMN source_block_id TEXT NOT NULL DEFAULT '';
ALTER TABLE note_references ADD COLUMN target_block_id TEXT NOT NULL DEFAULT '';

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
  ON instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || ')') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || ' ') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || '#') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || '?') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || '"') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || '''') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || ']') > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || char(10)) > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || char(13)) > 0
  OR instr(COALESCE(json_extract(n.document_state, '$.text'), n.document_state) || ' ', '/assets/' || a.id || char(9)) > 0
  OR instr(n.document_state, '"assetId":"' || a.id || '"') > 0
UNION
SELECT a.workspace_id, a.id
FROM note_revisions nr
JOIN workspace_assets a
  ON instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || ')') > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || ' ') > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || '#') > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || '?') > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || '"') > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || '''') > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || ']') > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || char(10)) > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || char(13)) > 0
  OR instr(COALESCE(json_extract(nr.document_state, '$.text'), nr.document_state) || ' ', '/assets/' || a.id || char(9)) > 0
  OR instr(nr.document_state, '"assetId":"' || a.id || '"') > 0
UNION
SELECT a.workspace_id, a.id
FROM note_highlights nh
JOIN workspace_assets a
  ON instr(nh.crop_asset_src || ' ', '/assets/' || a.id || ' ') > 0
  OR instr(nh.crop_asset_src || ' ', '/assets/' || a.id || '?') > 0
  OR instr(nh.crop_asset_src || ' ', '/assets/' || a.id || '#') > 0;
