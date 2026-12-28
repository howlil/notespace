# Product

## Desktop

Notespace Desktop wraps the shared web/Go/SQLite product in a native single-instance window without requiring terminal knowledge.

```text
Open Desktop ─▶ local library exists? ─(yes)─▶ resume Workspace / Map / Explorer
                      │
                    (no) ─▶ empty state: Create first Workspace OR Restore ZIP backup
Runtime error ─▶ recoverable Retry + optional Diagnostics
Close while dirty ─▶ flush pending Canvas/Note/asset saves or block close clearly with Retry/Dismiss
```

- Desktop owns one local SQLite library (`<app-data>`, never auto-adopts/merges other stores) and keeps parity with browser behavior.
- Out of scope: tray resident mode, OS-wide hotkeys, multi-window sync, duplicate desktop-only CRUD, cloud sync.

## Workspace navigation, tabs & Wave 2 shortcuts

**J1:** Move across nested Workspaces, Cards, and knowledge tools without losing spatial context or active drafts.

- **Single persistent shell:** Persistent Fox links `/` Welcome. Explorer header owns Back/Forward (`Alt+ArrowLeft` / `Alt+ArrowRight`), Collapse (`Ctrl/Cmd+\`), and Global Quick Open (`Ctrl/Cmd+K` or `Ctrl/Cmd+O`, works inside Canvas too).
- **Upper App Nav:** Calm neutral navigation to `Map` (`/map`), `Cards` (`/cards`), `Journal` (`/journal`), `Highlights` (`/highlights`), and `Tags` (`/tags`). Visiting utility routes never spawns tabs.
- **Browser Tabs (`browserNavStore` v2):** Entity tabs only for opened Workspaces and Cards, with reorderable Tab Groups, protected Pinned Tabs/Folders (immune to `Ctrl/Cmd+W`), per-tab history, `Ctrl/Cmd+T` (New tab), `Ctrl/Cmd+W` (Close unpinned), `Ctrl/Cmd+Shift+T` (Reopen closed), `Ctrl/Cmd+1..9` (Switch tab), and `Ctrl/Cmd+Tab` / `Ctrl/Cmd+Shift+Tab` (Next/Previous tab).
- **Right Side Panel (5 contextual modes):** Hidden by default; opens as a resizable `300–760px` docked drawer toggled by `Ctrl/Cmd+Alt+\` or `Esc`:
  - `Cards` (`Alt+1` / `Ctrl/Cmd+Shift+2`), `Side Cards` (`Alt+2` / `Ctrl/Cmd+Shift+1`), `Info & Backlinks` (`Alt+3` / `Ctrl/Cmd+Shift+I`), `Outline` (`Alt+4` / `Ctrl/Cmd+Shift+3`), `AI` (`Alt+5`), and `Alt+Shift+I` (toggle expanded Note Info in Side Cards).
- **Canvas Shortcuts:** `G` Section tool, `Ctrl/Cmd+Shift+G` create Section around selection, `C` Connection tool, `M` Mindmap root, `Alt+Z` Focus mode, `Alt+Shift+Arrow` directional Card/Flowchart spawn (keeping `Alt+ArrowLeft/Right` unambiguous for global Back/Forward), `Ctrl/Cmd+P` in-Canvas search; on a selected Card: `Alt+Enter`/`Ctrl+Enter` opens Side Cards, `Ctrl+Shift+Enter` opens Full Page, `Ctrl+Alt+Enter` toggles fold, `Ctrl+L` copies link, `Ctrl+Delete`/`Backspace` trashes.

## Canvas tools & interactions

**J2:** Draw, connect, organize, and batch-edit Canvas objects predictably.

- Tool defaults sit beside active rail tools; idle Select hides property controls; selection toolbar sits above selection (up to 3 quick actions + `More`, showing `Mixed` on multi-select).
- Manipulation hides overlays without recreating them; `Esc` closes one open popup first, retaining selection.
- Semantic Sections (`frame`), Mindmaps (`notespaceMindmap`), Labeled Connections (`notespaceConnection` / `notespaceConnectionLabel`), Workspace Shortcuts, and Code Blocks persist in Canvas JSON and feed Outline & Global Search.

## Canvas Note Cards & 4 Canonical Surfaces

**J3:** Capture, link, tag, and organize rich-text knowledge across spatial Canvases and structured views without losing identity.

- **Four Canonical Card Surfaces (Heptabase parity):**
  1. **Inline Canvas Card:** Single-click select, double-click/`Enter` edit in `BlockNoteEditor` (Tiptap/ProseMirror), auto height following full content length (or user-resized `fixed` height), Fold collapses to first line per instance, removing an instance keeps the Card in Library.
  2. **Right Side Panel (`Side Cards`):** Opened directly from Canvas selection or Dock `Cards` without leaving the current board.
  3. **Full-Page Card (`/cards/$noteId`):** Dedicated tab for focused writing, Source/PDF/media annotation, Transcripts, Version History, Properties, and Backlinks.
  4. **Card Popup:** Edit one card over the current page (`Enter` on one selected Card Library card, `Ctrl/Cmd+N`, `+ Card`); `Ctrl/Cmd+Enter` → tab, `Alt+Enter` → Side Cards, `Ctrl/Cmd+Shift+Enter` → open whiteboard, `Esc` closes. Not URL-addressable.
- **Card Library (`/cards`) keyboard:** `Shift`/`Ctrl/Cmd+Click` select; `Enter` popup; `Ctrl/Cmd+Enter` first card as tab + rest to Side Cards; `Alt+Enter` Side Cards; `Ctrl/Cmd+Backspace/Delete` confirmed Trash; `Ctrl/Cmd+M` whiteboard; `Ctrl/Cmd+T` tags; `Ctrl/Cmd+L` copy link; `Alt+Shift+I` info. Global: `Alt+Shift+4` Card Library, `Ctrl/Cmd+2` Card Library panel, `Ctrl/Cmd+3` last other right panel.
- **Card editor (Heptabase parity):** the `/` menu is one flat list headed "Type to filter"; `Cmd+Alt+0–9` (Mac) / `Ctrl+Shift+0–9` convert blocks (0 text, 1–3 headings, 4 to-do, 5 bullet, 6 numbered, 7 toggle, 8 code, 9 math); `Shift+Enter` leaves a code block.
- **Card Library filters:** kind/placement/workspace/tags plus rule filters (All/Any) on Title, Created, Last edited, and Tag properties.
- **Rich-Text Block Editor (`DEC5`):** Single Tiptap/ProseMirror (`BlockNoteEditor`) authority over Canonical Block Doc JSON v2 with persistent rich-text toolbar (`NoteRichTextToolbar`: typography, alignment, line spacing, indent, colors/custom hex, sup/sub), clickable read-view checkboxes/toggles, slash menu, floating selection toolbar, gutter block menu, live table toolbar, KaTeX math, and version history diff.
- **Knowledge Workflows:** `/highlights` (7-color text/area/PDF/timestamp highlights), `/tags` (Tag Database with custom properties, filters, multi-sort, CSV/TSV/XML export, Table/Kanban views, nested tags, bulk actions), `/cards` & `/journal` (source upload, `ConfirmDialog`-guarded delete/Trash, daily Journal + due todos).

## Sections & spatial organization (target roadmap)

**J4:** Organize growing boards without manual layout repair (`frameId` + `notespaceParentFrameId`; drop adopts by center, smallest section wins; `Ctrl/Cmd+G` group / `Ctrl/Cmd+Shift+G` ungroup; sections grow without auto-shrinking; removing a Card removes its bound arrows; Tidy Up keeps 16px gaps with single undo; Sub-whiteboards move subtrees atomically; no new dependency/migration without approval).

## Canvas Code Module (#199)

**J-CODE-01:** Headerless code cards expose Language (searchable + Auto), Show/Hide Output, Run/Stop, Copy, and More (`theme`, `lineNumbers`, `wrap`, `autoHeight`, Duplicate, Delete). JS runs in a bounded Worker; HTML/XML preview uses an opt-in opaque-origin `srcdoc` sandbox; exports and persistence remain authored source only.

## Verification proof expectations

- Navigation/Explorer proofs: persistent Fox, global Back/Forward, tab groups/pin protection, collapsible sidebar, and reload continuity without Canvas flicker.
- Authoring/Durability proofs: optimistic conflict recovery, dirty-close protection, archive v11 round-trip, Trash/Restore preservation, Global FTS across Workspaces/Canvas/Notes/Transcripts/Tags/Properties, and cross-palette WCAG AA contrast (`Graphite`, `Paper`, `Stone`, `Sage`, `Amber`).
