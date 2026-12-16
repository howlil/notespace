-- Migration 0048: extracted source text (PDF page text) for Global Search.
-- Derived, repairable projection written by the reader after extraction in the browser;
-- never the source of truth (the managed asset bytes are). Text only counts for search
-- while source_sha256 still equals the asset's current blob_sha256.

CREATE TABLE IF NOT EXISTS note_source_texts (
  note_id TEXT PRIMARY KEY REFERENCES canvas_notes(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  page_count INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
