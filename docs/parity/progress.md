# Heptabase parity: progress

Branch `feat/workspace-hierarchy`, uncommitted working tree on 2026-12-04. Gaps and decisions: [gap-matrix.md](gap-matrix.md).

| Slice | Prerequisites | Status | Evidence | Verification | Remaining gap |
|---|---|---|---|---|---|
| Backend: tags, search, references, duplicate, batch | — | Verified (Go) | `apps/server` | `go vet`, `go test -p 2 ./...` pass; `-race` not run | — |
| Shell, navigation, events | — | Implemented | `app/shell`, `shared/browser` | typecheck, lint, node tests | Browser journeys; dev hydration warning on `/tags` |
| Whiteboard core and spatial | — | Implemented | `modules/canvas` | typecheck, lint, node tests | Browser journeys |
| Relationships, conflicts, cross-tab sync | Backend | Implemented | `modules/note-editor` | typecheck, lint, node tests | Browser journeys |
| Card library bulk actions, per-card Duplicate | Backend | Implemented | `CardsPage.tsx`, `NoteCardPreview.tsx` | typecheck, lint | Browser journeys; bulk Place |
| Tag Database UI | Backend | Implemented | `TagsPage.tsx`, `TagTreeList.tsx`, `TagBulkActionBar.tsx` | typecheck, lint, helper tests; `/tags` Table and empty Kanban rendered | Nesting, drag order and bulk actions not exercised with cards |
| Waves E (phases 09–11) | — | Deferred | — | — | Not started |

Last full run: web `bun run test` 505/505, `bun run typecheck`, `bun run lint`, web build. WebdriverIO E2E and desktop checks not run. `check-gofmt.mjs` reports `internal/domain/document_test.go`, which this work did not modify.
