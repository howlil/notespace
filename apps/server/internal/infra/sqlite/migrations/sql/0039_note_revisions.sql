CREATE TABLE IF NOT EXISTS note_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id TEXT NOT NULL REFERENCES canvas_notes(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  document_state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(note_id, revision)
);
CREATE INDEX IF NOT EXISTS note_revisions_note_rev ON note_revisions(note_id, revision DESC);
