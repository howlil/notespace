-- Migration 0050: Derived knowledge chunks + FTS5 index for Hybrid RAG retrieval
-- and backward-compatible per-page PDF storage on note_source_texts.
-- knowledge_chunks and its sync tables are strictly derived, repairable projections
-- excluded from portable ZIP backups.

ALTER TABLE note_source_texts ADD COLUMN pages_json TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL CHECK (source_kind IN (
    'card', 'journal', 'source_pdf', 'transcript', 'highlight', 'canvas_text', 'mindmap', 'connection'
  )),
  workspace_id TEXT NOT NULL DEFAULT '',
  note_id TEXT NOT NULL DEFAULT '',
  element_id TEXT NOT NULL DEFAULT '',
  block_ids_json TEXT NOT NULL DEFAULT '[]',
  heading_path_json TEXT NOT NULL DEFAULT '[]',
  page_number INTEGER NOT NULL DEFAULT 0,
  start_seconds REAL NOT NULL DEFAULT 0,
  end_seconds REAL NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_revision INTEGER NOT NULL DEFAULT 0,
  source_sha256 TEXT NOT NULL DEFAULT '',
  ordinal INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_note ON knowledge_chunks(note_id, ordinal ASC);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_workspace ON knowledge_chunks(workspace_id, source_kind, ordinal ASC);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_hash ON knowledge_chunks(content_hash);

CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_chunks_fts USING fts5(
  chunk_id UNINDEXED,
  title,
  heading_path,
  content,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS knowledge_note_sync_meta (
  note_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_workspace_sync_meta (
  workspace_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  synced_at TEXT NOT NULL
);
