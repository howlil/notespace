# Heptabase behavioral parity: gap matrix

Scope approved for this batch: waves A–D (shell/events, whiteboard core and spatial organization, relationships and sync, search and Tag Database). Wave E (phases 09–11) is deferred. Reference behavior comes from the source audits of 2026-12-03; no live Heptabase session was observed, so parity claims are limited to the rows below.

| Area | Gap found by audit | Change | Remaining gap |
|---|---|---|---|
| Shell (02) | Cold start wiped the active tab; dock state and history lost | Session, history and Right Dock persist and restore | Browser journey not run |
| Events (00) | Escape cascaded; editor focus blocked shell shortcuts; canvas single keys fired from sidebars | Central shortcut guards, top-most Escape, canvas-scoped keys, `Ctrl/Cmd+F` canvas search | Browser journey not run |
| Search (07) | Duplicate rows per placement; Card Library ignored FTS | One row per note with `placementCount`; FTS-backed `/api/notes?q=`; Quick Open Enter opens, Shift+Enter places | No dedicated search surface with facets |
| Whiteboard (04) | Cross-board paste collided; card removal skipped undo; mid-drag writes; wheel bleed | Fresh instance ids, unified spatial undo, drag/resize flush on release, Escape cancels, double-click creates a Card | Journal bulk placement and media paste are still multi-request |
| Spatial (06) | Section moves took two undo steps; guides off | Nested sections, auto-grow, single-step undo, alignment guides on, mindmap cohesion | Browser journey not run |
| Relationships (05) | Repeated block references collapsed; unresolved links were dead ends; conflicts only resolvable on the full page | All occurrences kept; recovery popover; conflict banner on full page and Side Cards; cross-tab sync | Check conflict UI on inline Canvas cards |
| Classification (08) | Client-side filter over one page; no card order; select-only Kanban; no bulk UI | Server validation/filter/sort, tag hierarchy, persisted card order, select/multi-select/checkbox Kanban, bulk tag/property/trash, per-card Duplicate | Bulk "Place on whiteboard" is missing |
| Sources, capture, platform (09–11) | General attachments, vault import/export, web clipper, quick capture, global to-do, CLI/MCP | Deferred | Not started |

## Data decisions

- Migration `0046` is append-only: `tags.parent_id` (`ON DELETE SET NULL`) and `tag_views.card_order_json`.
- Portable archive version 11 (schema 23) round-trips both and still reads `v2`–`v10`.
- While sort rules are active, manual Kanban order is neither applied nor overwritten.
