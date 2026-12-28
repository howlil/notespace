-- Migration 0053: Local AI working-memory compaction summaries and multi-tier long-term memory.
-- Persisted in local SQLite only; intentionally excluded from portable ZIP backup v11
-- (consistent with 0051_ai_conversations.sql).

CREATE TABLE IF NOT EXISTS ai_conversation_summaries (
  conversation_id TEXT PRIMARY KEY REFERENCES ai_conversations(id) ON DELETE CASCADE,
  summary_json TEXT NOT NULL,
  covered_up_to_message_id TEXT NOT NULL,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_memories (
  id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('episodic', 'semantic', 'procedural')),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'workspace', 'note')),
  scope_id TEXT NOT NULL DEFAULT '',
  subject_key TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.7,
  importance REAL NOT NULL DEFAULT 0.5,
  stability REAL NOT NULL DEFAULT 1.0,
  pinned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'retracted')),
  superseded_by TEXT NOT NULL DEFAULT '',
  valid_from TEXT NOT NULL,
  valid_to TEXT NOT NULL DEFAULT '',
  source_conversation_id TEXT NOT NULL DEFAULT '',
  source_message_id TEXT NOT NULL DEFAULT '',
  source_note_id TEXT NOT NULL DEFAULT '',
  access_count INTEGER NOT NULL DEFAULT 0,
  last_accessed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_memories_scope_active
  ON ai_memories(scope_kind, scope_id, tier, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_memories_subject
  ON ai_memories(scope_kind, scope_id, subject_key, status);

CREATE VIRTUAL TABLE IF NOT EXISTS ai_memories_fts USING fts5(
  memory_id UNINDEXED,
  subject_key,
  content,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS ai_memory_embeddings (
  memory_id TEXT NOT NULL REFERENCES ai_memories(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector BLOB NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (memory_id, model)
);

CREATE INDEX IF NOT EXISTS idx_ai_memory_embeddings_model
  ON ai_memory_embeddings(model, memory_id);
