-- Migration 0047: source-relative anchor context for highlights.
-- source_asset_id / source_sha256 pin the exact source bytes a highlight was made on;
-- quote_prefix / quote_suffix let a reader verify the quote still sits at the stored geometry.
-- Existing rows keep '' (legacy: no revision / context recorded) and are never remapped.

ALTER TABLE note_highlights ADD COLUMN source_asset_id TEXT NOT NULL DEFAULT '';
ALTER TABLE note_highlights ADD COLUMN source_sha256 TEXT NOT NULL DEFAULT '';
ALTER TABLE note_highlights ADD COLUMN quote_prefix TEXT NOT NULL DEFAULT '';
ALTER TABLE note_highlights ADD COLUMN quote_suffix TEXT NOT NULL DEFAULT '';
