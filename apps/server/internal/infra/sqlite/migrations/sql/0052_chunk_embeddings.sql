-- Migration 0052: Derived local vector embeddings for knowledge_chunks (Phase 04).
-- Strictly derived & repairable projection excluded from portable ZIP backups.
-- Cascade-deleted when parent knowledge_chunks row is removed; content_hash pins
-- vector freshness so stale embeddings are never used after a chunk edit.

CREATE TABLE IF NOT EXISTS chunk_embeddings (
  chunk_id TEXT NOT NULL REFERENCES knowledge_chunks(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  vector BLOB NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (chunk_id, model)
);

CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_model_chunk
  ON chunk_embeddings(model, chunk_id);
