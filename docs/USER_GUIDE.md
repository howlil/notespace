# User guide

## Library and navigation

Home / Map (`/`, `/map`), Cards (`/cards`, `/cards/$noteId`), Journal (`/journal`), Highlights (`/highlights`), Tags (`/tags`), and Workspace (`/workspaces/:id`) share one persistent shell. Organize nested Workspaces in the Explorer sidebar, toggle Focus Mode (`Alt+Z`), and find workspaces or cards using Quick Open (`Ctrl/Cmd+K`). Browser and Windows desktop share the same core product behavior.

## Canvas

A workspace contains a canvas for spatial authoring. Use shapes, arrows, diagrams, images, code blocks and isolated HTML previews. Pan and zoom are local view state, not authored changes.

### Notes

Notes can be authored across four canonical Card surfaces: **Canvas Note cards**, **Side Cards** in the Right Dock, **Full-Page Card View** (`/cards/$noteId`), and **Card Popups**. Select a card on the canvas to move or resize it; press Enter or double-click to edit. A linked placement references the same note content, while Duplicate creates a separate note. Drop or paste an image into the editor to add it to the note. Removing a placement is not the same as deleting the note: use Trash for intentional note deletion and recovery. See the [product contract](../.agents/product.md) for detailed interaction semantics.

#### Rich-text authoring

Notes are stored as structured **Canonical Block Document JSON v2** and edited with a WYSIWYG rich-text editor (persistent formatting toolbar, selection popover, `/` slash commands, and familiar Markdown input shortcuts). Headings, emphasis, superscript/subscript, font size/family, alignment, lists, task lists, quotes, callouts, toggles, tables, code blocks, math (`$x^2$` / `$$`), links, embeds, and images render inline while you edit. Clicking a task or toggle on a card updates the document directly, and notes can be imported from or exported to Markdown cleanly.

Unsafe links and images from outside the library are sanitized and never execute. The first readable line of a note is its derived label. Workspace links can use `noteId` or `blockId` query parameters to focus canvas content.

## Save and consistency behavior

Edits update immediately and durable Canvas saves are coalesced through the granular Canvas boundary. Canvas Note content has its own save boundary. **Saved** appears only after pending authoring writes are acknowledged by SQLite. Normal autosave does not write periodic history checkpoints.

For the same Workspace opened in multiple tabs in one browser, Canvas element changes are exchanged directly through `BroadcastChannel` and reconciled with Excalidraw element version semantics. This local path is coalesced separately from server autosave, so sibling tabs can converge quickly without sending an HTTP request for every pointer movement.

Granular durable Canvas writes carry the version of the resource they mutate and use the Excalidraw-specific reconciliation boundary. The retired full-workspace update routes are not available.

Pan and zoom are per-tab view state and are not persisted as authored Canvas changes. This prevents ordinary navigation from generating unnecessary saves or false conflicts.

This is same-browser multi-tab synchronization, not cross-device multiplayer collaboration or offline CRDT synchronization.

Moving a Workspace to Trash captures its authored state and image assets inside one SQLite transaction before removing it from the active library. Full-library backup uses a consistent SQLite read transaction; restore is all-or-nothing.

## Search behavior

SQLite authored state remains authoritative. Granular Canvas saves acknowledge after the authored transaction commits and deliberately leave FTS repair to the next search. Lower-frequency create/move operations may refresh their projection eagerly. Search compares projection metadata with authored revisions and repairs stale rows lazily, so derived indexing never turns a successfully committed Canvas save into a failed save.

## Data ownership and recovery

The Library tools surface exposes:

- **Backup** — downloads a versioned `notespace-backup.zip` containing library data and deduplicated binary blobs;
- **Restore** — transactionally replaces the current library from a Notespace ZIP backup;
- **Trash** — restores deleted Workspaces and Notes or deletes them permanently.

The library backup contains nested workspaces, workspace snapshots, image assets, Canvas Notes (Block Document JSON v2), note placements, tags, highlights, journal entries, and learning state. Backups from earlier archive versions are accepted and legacy notes are upgraded on import; an invalid backup is rejected and your library is left unchanged. FTS/search projection rows are intentionally excluded because they are derived and rebuilt from authored state.

The application backup/restore path streams ZIP archives and is capped at **2 GiB**. For a larger installation, use infrastructure-level backup: stop the container and copy the complete SQLite volume, or use an equivalent SQLite-safe snapshot procedure. Do not copy a live database directory file-by-file as a substitute for a consistent SQLite snapshot.

Restore replaces the current library. Export a fresh backup first, keep it outside the application data directory, and verify the restored content before discarding the original copy.

## Compatibility

When a library from an earlier version opens for the first time, Notespace saves a verified recovery copy of the database and migrates legacy notes forward to Canonical Block Document JSON v2 in a transaction. Note identities, placements, links, and images are preserved, and historical originals from the earlier schema transition remain retained in the database. A backup exported in the current archive format can only be restored by a version that understands it.

Historical Capture, Task, Milestone and Activity interfaces are retired. Legacy archive and migration handling does not imply those HTTP routes or screens remain available.

## API compatibility

Workspace terminology is canonical for new clients:

```text
/workspaces/:id
/api/workspaces/*
```

Legacy `/api/projects/*`, full-workspace PATCH and retired planning, capture and activity endpoints are not available. Current note content uses `/api/notes/*`, with placements managed under `/api/workspaces/{id}/note-instances`.

For deployment-specific database paths and safe volume handling, see [Self-hosting](SELF_HOSTING.md). Report ordinary issues via [Support](../SUPPORT.md).
