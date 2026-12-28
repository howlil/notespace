-- Migration 0051: Local AI conversation history and grounded citations.
-- Persisted in local SQLite only; intentionally excluded from portable ZIP backup v11.
-- Durable knowledge authored from AI answers is promoted explicitly via "Save as Card".

CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  scope_mode TEXT NOT NULL DEFAULT 'library',
  workspace_id TEXT NOT NULL DEFAULT '',
  selected_note_ids_json TEXT NOT NULL DEFAULT '[]',
  provider_id TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_updated ON ai_conversations(updated_at DESC, id ASC);

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  status TEXT NOT NULL DEFAULT 'supported' CHECK (status IN ('supported', 'partial', 'insufficient', 'general', 'error')),
  content_text TEXT NOT NULL DEFAULT '',
  structured_json TEXT NOT NULL DEFAULT '{}',
  provider_id TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  scope_snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_conv ON ai_messages(conversation_id, created_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS ai_citations (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES ai_messages(id) ON DELETE CASCADE,
  evidence_label TEXT NOT NULL,
  chunk_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  workspace_id TEXT NOT NULL DEFAULT '',
  note_id TEXT NOT NULL DEFAULT '',
  element_id TEXT NOT NULL DEFAULT '',
  block_ids_json TEXT NOT NULL DEFAULT '[]',
  page_number INTEGER NOT NULL DEFAULT 0,
  start_seconds REAL NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  quote TEXT NOT NULL DEFAULT '',
  source_revision INTEGER NOT NULL DEFAULT 0,
  source_sha256 TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_ai_citations_msg ON ai_citations(message_id, evidence_label ASC);
