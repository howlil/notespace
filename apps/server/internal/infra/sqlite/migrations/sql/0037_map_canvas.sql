CREATE TABLE map_canvas (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  canvas_state TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
