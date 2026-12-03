-- Migration 0042: Canonical journal date index table without mutating existing canvas_notes rows.

CREATE TABLE IF NOT EXISTS journal_entries (
  journal_date TEXT PRIMARY KEY,
  note_id TEXT NOT NULL UNIQUE REFERENCES canvas_notes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_note_id
  ON journal_entries(note_id);
