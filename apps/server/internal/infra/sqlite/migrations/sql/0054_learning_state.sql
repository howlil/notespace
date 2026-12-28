-- Migration 0054: Stateful Agentic Learning System (FSRS-5/6 items & review logs).
-- Persisted in local SQLite only; intentionally excluded from portable ZIP backup v11
-- (consistent with 0051_ai_conversations.sql and 0053_ai_memory.sql).

CREATE TABLE IF NOT EXISTS learning_items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT '',
  note_id TEXT NOT NULL REFERENCES canvas_notes(id) ON DELETE CASCADE,
  block_id TEXT NOT NULL DEFAULT '',
  highlight_id TEXT NOT NULL DEFAULT '',
  concept_title TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  expected_key_points_json TEXT NOT NULL DEFAULT '[]',
  item_kind TEXT NOT NULL DEFAULT 'recall' CHECK (item_kind IN ('recall', 'feynman', 'compare', 'apply')),
  state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'learning', 'review', 'relearning')),
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 5.0,
  elapsed_days REAL NOT NULL DEFAULT 0,
  scheduled_days REAL NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  due_at TEXT NOT NULL,
  last_review_at TEXT NOT NULL DEFAULT '',
  deadline_at TEXT NOT NULL DEFAULT '',
  suspended INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_learning_items_due
  ON learning_items(suspended, due_at ASC, workspace_id);

CREATE INDEX IF NOT EXISTS idx_learning_items_note
  ON learning_items(note_id, block_id);

CREATE TABLE IF NOT EXISTS learning_review_logs (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES learning_items(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating IN (1, 2, 3, 4)),
  error_kind TEXT NOT NULL DEFAULT '' CHECK (error_kind IN ('', 'retrieval_slip', 'conceptual_gap', 'application_gap', 'careless')),
  learner_response TEXT NOT NULL DEFAULT '',
  ai_feedback_summary TEXT NOT NULL DEFAULT '',
  conversation_id TEXT NOT NULL DEFAULT '',
  stability_before REAL NOT NULL DEFAULT 0,
  stability_after REAL NOT NULL DEFAULT 0,
  difficulty_after REAL NOT NULL DEFAULT 5.0,
  reviewed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_learning_review_logs_item
  ON learning_review_logs(item_id, reviewed_at DESC);
