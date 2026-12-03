-- Migration 0044: Revision-safe asset references, highlight/revision reconciliation triggers,
-- and persisted default Tag Database views.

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
UNION
SELECT a.workspace_id, a.id
FROM note_highlights nh
JOIN workspace_assets a
  ON instr(nh.crop_asset_src || ' ', '/assets/' || a.id || ' ') > 0
  OR instr(nh.crop_asset_src || ' ', '/assets/' || a.id || '?') > 0
  OR instr(nh.crop_asset_src || ' ', '/assets/' || a.id || '#') > 0;

CREATE TRIGGER IF NOT EXISTS note_highlights_assets_reconcile_after_insert
AFTER INSERT ON note_highlights
BEGIN
  UPDATE workspace_assets
  SET staged=0
  WHERE EXISTS (
    SELECT 1 FROM workspace_asset_references r
    WHERE r.workspace_id=workspace_assets.workspace_id AND r.asset_id=workspace_assets.id
  );
END;

CREATE TRIGGER IF NOT EXISTS note_highlights_assets_reconcile_after_delete
AFTER DELETE ON note_highlights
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

CREATE TRIGGER IF NOT EXISTS note_revisions_assets_reconcile_after_delete
AFTER DELETE ON note_revisions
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

INSERT OR IGNORE INTO tag_views (
  id, tag_id, name, kind, group_by_property_id, filter_json, sort_json, hidden_columns_json, sort_order, created_at, updated_at
)
SELECT
  'default-' || t.id, t.id, 'Table', 'table', '', '{"conjunction":"and","rules":[]}', '[]', '[]', 0, t.created_at, t.updated_at
FROM tags t
WHERE NOT EXISTS (SELECT 1 FROM tag_views v WHERE v.tag_id = t.id);
