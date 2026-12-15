# Engineering

System contract for Notespace (ownership, boundaries, state, and key invariants). Source and tests are implementation truth; migrations are append-only and behavior-preserving.

## System & architecture

Browser product with an optional Windows Tauri shell around one Go HTTP server and one SQLite database.

```text
Browser / Tauri WebView ─(same-origin HTTP)─▶ internal/app (+ desktop) → internal/httpapi
                                                        ↓                        ↓
Tauri lifecycle → one Go sidecar on loopback     internal/infra/store     internal/infra/{eraser,transcript}
                                                        ↓                        ↓
                                                 internal/infra/sqlite    internal/domain (+ apperr, archive)
```

Product behaviors: `.agents/product.md`. UI tokens & interactions: `DESIGN.md`.

## Responsibilities (`R1–R8`)

- **R1 Desktop (`apps/desktop`):** Window, single-instance, sidecar lifecycle, loopback origin, updater, close/flush orchestration. No entity ownership.
- **R2 Web Shell (`routes/`, `app/`):** URL routes, `PersistentAppShell`, Quick Open, Settings, pages. Routes select data/pages without owning mutations or editor state.
- **R3 Modules (`modules/{library,workspace,canvas,note-editor}`):** Feature workflows and UI. `workspace` composes `canvas` and `note-editor`; sibling modules compose in `app/`.
- **R4 Entities (`entities/`):** Pure Workspace, shortcut, and Note models/rules (framework-, HTTP-, and browser-free).
- **R5 Platform (`platform/{api,assets,desktop,runtime}`):** Typed HTTP adapters, durable asset LRU caches, Tauri IPC, quiescence barriers.
- **R6 Go Domain & Store:** `internal/domain` (`+ apperr, archive, legacynote`) owns models, validation, Markdown/scene codecs, and `IconSource`/`TranscriptSource` interfaces (zero SQL/HTTP). `internal/infra/store` (`+ store/paging`) owns atomic cross-entity SQLite transactions.
- **R7 HTTP (`internal/httpapi`):** `router.go`, `middleware/`, `transport/`, and thin `handler/` functions. No `database/sql`, `infra/sqlite`, `infra/eraser`, or `infra/transcript` imports.
- **R8 SQLite (`internal/infra/sqlite`):** Dual-pool handles (writer `MaxOpenConns=1`, concurrent reader pool), PRAGMAs, `DBTX`/`WithTx`/`WithReadTx`, `VACUUM INTO` snapshots, migrations (zero domain imports).

## State & dependency direction

Web layer DAG (`apps/web/src`): `routes → app → modules → platform → entities → shared`. Outside callers use module `index.ts`; internals import relative paths directly; `CanvasEditor` loads lazily via `modules/workspace`.

- **S1 Workspaces & Canvas:** SQLite owns hierarchy (`projects.parent_id`), optimistic versions, and atomic Canvas+Note instance sync (`applyCanvasTx`).
- **S2 Drafts & close barrier:** `modules/workspace` flushes registered Canvas assets and dirty state before navigation or Desktop close.
- **S3 Shell & Docks:** `LibraryExplorerProvider`, `browserNavStore` (`localStorage` v2), and `RightDockPanel` stay single-mounted in `PersistentAppShell`.
- **S4 Derived projections:** SQLite owns repairable `note_references`, `journal_entries`, and lazy Global FTS (`workspace_search_meta`, `canvas_note_search_meta`).
- **S5 Desktop auth & data:** One-use session cookie, pinned loopback origin, single generation lock, `<app-data>` / `<app-data>/dev` root.
- **S6 Code blocks & caches:** JS runs in a bounded Worker; HTML/XML uses an opaque `srcdoc` sandbox + CSP; memory/disk asset caches clear on purge/restore.

## Contracts (`K1–K11`)

- **K1–K3 API & TX:** Relative `/api/...` JSON routes only (`GET /api/legacy/categories/{id}` preserves migrated category links; retired planning/capture/activity stay removed). Handlers decode/validate and invoke one `Store` method; cross-entity invariants commit atomically in one SQLite write tx.
- **K4–K7 Save, Desktop, Migrations & Backup:** Optimistic versions reject stale writes without silent overwrite. Migrations validate pre-upgrade `VACUUM INTO` snapshots; portable ZIP backups (`v2–v11`, exporting v11 with Doc v2, block-level `note_references`, tag hierarchy and view card order) remain authoritative alongside desktop snapshots.
- **K8–K9 Block Document v2 & 3 Card Surfaces:** `canvas_notes.document_state` (`{"type":"doc","version":2,"content":[...]}`) is sole content authority with unique `attrs.blockId` per block, strict server/client schema & URL allowlisting (`http:`, `https:`, `mailto:`, `/cards/`, `/workspaces/`, managed `/api/workspaces/{ws}/assets/{id}`), and pure HTML paste sanitization. Markdown is AST import/export only (`note-markdown-codec.ts`). Cards edit across **4 canonical surfaces** — Inline Canvas Card, Right Side Panel (`Side Cards`), Full-Page Card (`/cards/$noteId`), and the Card Popup (`app/shell/card-popup-store` + `CardPopupHost`, UI-local, no URL). `GET /api/notes` accepts `filterJson` (Tag Database rule group) + `utcOffset`; `GET /api/tag-properties` lists all Tag properties. Empty unplaced Cards delete directly (`DELETE /api/notes/{id}`); placed/non-empty Cards move to Trash (`deleted_at`). Migration `0033` archived v1 docs (`canvas_note_legacy_documents`); migration `0045` upgraded Markdown docs retaining `canvas_note_markdown_legacy_documents`, added `note_references.source_block_id`/`target_block_id`, and updated `workspace_asset_references` for Doc v2.
- **K10–K11 Hierarchy & Knowledge Graph:** `projects.parent_id` trees cascade-trash atomically (`trash_group_id`). Knowledge layer adds `note_references`, `tags`/`note_tags` (acyclic `parent_id`, `0046`), Tag Database (`tag_properties`, `card_property_values`, `tag_views`), 7-color `note_highlights`, `note_transcripts`, `journal_entries`, `canvas_notes.kind`, `map_canvas`, and `browserNavStore` v2.

## Critical decisions (`DEC1–DEC9`)

- **DEC1–DEC4 [one-way]:** Modular Go+SQLite monolith and thin Tauri HTTP shell (`DEC1–DEC3`); retired schemas contracted (`DEC4`, `0031`/`0035`).
- **DEC5 [one-way, user-authorized]:** Canonical Block Doc JSON v2 (`{"type":"doc","version":2,"content":[...]}`) is the sole persisted Note format and Tiptap/ProseMirror (`BlockNoteEditor`) is the sole Note editor across all 3 Card surfaces; Markdown is AST import/export only (`note-markdown-codec.ts`). Supported capabilities operate on structured Doc v2 nodes: slash menu (`NoteSlashPopover`), selection toolbar (`NoteSelectionToolbar` — marks, 7 highlight/text colors, inline math, turn-into, extract to card), block gutter & drag/multi-block selection (`NoteBlockGutterMenu`, `BlockSelectionExtension`), Find & Replace with collapsed-toggle auto-expansion (`FindReplaceExtension`), smart clipboard sanitization (`SmartClipboardExtension`), tables (`NoteTableToolbar`), lazy-loaded Mermaid (`securityLevel: "strict"`), KaTeX (`trust: false`), restricted media/YouTube embeds, version diff (`NoteVersionHistoryDialog`), 7-color highlights (`note_highlights`), and source transcripts (`note_transcripts`).
- **DEC6–DEC7 [two/one-way]:** Cross-Canvas Note freshness reloads on Canvas entry; Global FTS stays lazy via `workspace_search_meta` & `canvas_note_search_meta`, indexing Workspaces/Canvas elements (text, frames/sections, mindmap labels, connection labels, code blocks) and Notes (Doc JSON v2 plain text, transcripts, tags, property values).
- **DEC8–DEC9 [one-way]:** Reject `image/svg*` at upload/restore ingress; map only SQLite constraint errors to `ErrConflict` (409).

## Fitness & verification boundaries

- **Web (`F1–F3, F7, F10`):** `bun run lint` (`notespace/web-boundaries` & `ui-tokens`, `--max-warnings 0`), `bun run typecheck`, `bun run test`, affected WebdriverIO E2E (`scripts/verify/browser-e2e.mjs` + `browser-discovery.test.mjs`).
- **Server & Desktop (`F4–F6, F8`):** `go test ./tests -run TestServerDependencyBoundaries` (Go 4-tier DAG), `gofmt`, `go vet ./...`, focused tests / `go test -race ./...`; `cargo check` + native Windows WebDriver smoke when desktop changes.
- **Release (`F9`):** Exact-SHA `ci / gate` validates affected lanes; `release.yml` is manual-only on verified exact-master SHAs. Never claim `DEPLOYED`/`RELEASED` from branch edits.
