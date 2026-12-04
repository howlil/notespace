ALTER TABLE canvas_notes ADD COLUMN kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','journal','source','highlight'));
ALTER TABLE workspace_trash ADD COLUMN trash_group_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS workspace_trash_group ON workspace_trash(trash_group_id, deleted_at DESC, id);
