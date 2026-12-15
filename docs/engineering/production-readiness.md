# Notespace production readiness (living evidence report)

Verdict: **NO-GO** (2026-12-07). Mandatory gates G05, G06, G09 and parts of G01/G02/G03/G07 are unverified, not failed. Nothing here is a release authorization.

## A. Baseline
- Repo `howlil/notespace`, branch `feat/workspace-hierarchy`, HEAD `51eb1982`, **68 uncommitted paths** (parent Search/Mind Map/Tag Database work + this session's Source/Reader work). App version `0.1.0` (Tauri MSI, Windows only). Bun 1.3.14 (`bun.lock`), Go 1.25 + SQLite (modernc, WAL, `synchronous=FULL`, `foreign_keys=1`, single writer), migrations `0001–0048`.
- Host: Windows 11 Home, 16 GB laptop, Chrome 158 + chromedriver for browser E2E. Hardware details for performance are NOT recorded (no benchmark run).

## B. Architecture (actual)
Web `routes → app → modules → platform → entities`; Go `httpapi → store → sqlite/domain` (boundary test `TestServerDependencyBoundaries` passes). Single authority per entity: Notes = `canvas_notes.document_state` (Doc v2); placements = `canvas_note_instances`; highlight = Note(kind highlight) + `note_highlights` anchor row; asset bytes = `workspace_assets` (+ blob, sha256, GC). Derived/repairable: FTS (`workspace_search`), `note_references`, `note_source_texts` (0048). Material risks: `PdfInteractiveReader.tsx` (~3.9k lines) and `NoteSourcePanel.tsx` (~2k) concentrate many responsibilities (S3 maintainability).

## C. Source/Reader/Highlight parity (this session's scope)
| ID | Capability | Status | Evidence |
|---|---|---|---|
| SR-asset | Managed asset, sha256, no abs paths, GC when unreferenced | Verified | Go store tests (`asset_test`, lifecycle test) |
| SR-reader | PDF.js reader: page nav, Ctrl+wheel zoom, Ctrl+F, area crop, rotation | Partial | Real-browser: PDF opens, text layer selectable by pointer drag; zoom/find/crop/rotation not driven in a browser (geometry unit tests only) |
| SR-keys | S highlight / A annotate / D place only with selection toolbar | S verified in browser; A/D unit only | `source-pdf.e2e` GW07 test (real drag + `s`); `pdf-highlight-shortcuts.test.ts` |
| SR-anchor | Page-relative rects + quote + prefix/suffix + source sha256; zoom/rotation never rewrite | Verified (unit+store) | `pdf-anchor.test.ts` (9), `TestHighlightAnchorPinsSourceRevision` |
| SR-revision | Changed bytes warn, never remap | Verified (browser) | e2e: replacing bytes flips `sourceRevision` to `changed`, sha and rects unchanged, banner shown on deep link; text-drift (`unresolved`) only unit-tested + popover |
| SR-unavail | Source Trash/permanent delete keeps highlight card; library shows state | Verified (browser) | e2e: trashed => `sourceState=trashed`; permanently deleted => card listed, "Source unavailable" on `/highlights` |
| SR-search | PDF body text searchable, retired when bytes change | Verified (browser, 2-page PDF) | e2e: client extraction indexes page text, `/api/search` finds the card by a body-only word, stale text leaves search after byte change; large-PDF cost unmeasured |
| SR-backup | Anchors + asset bytes + annotation survive backup/restore; integrity+FK checks | Verified | `TestSourceHighlightChainSurvivesBackupRestoreIntoFreshLibrary` |
| SR-ocr/image/av/web/readwise/zotero | Scanned PDF OCR, image reader, A/V timestamps UI, web capture, Readwise, Zotero | Missing/Deferred | not started |
Unknown reference behavior: Heptabase internals (anchor schema, trash semantics) are not observed; only documented behavior is used.

## D. Defects found
No S0/S1 found in the audited Source slice. Fixed gaps (not defects in shipped behavior): missing S/A shortcuts (S2), no source-revision pin (S1 for data trust, fixed by 0047), highlights hidden when source trashed / orphaned when deleted (S2, derived on read), PDF text not searchable (S2, 0048).
Open: (S2) anchor warning not shown on HighlightsPage and text-drift warning not shown for deep links (revision warning is); (S2) one extracted text per Source card; (S3) Tauri CSP allows `script-src 'unsafe-inline'`; `opener:allow-open-url` allows any `http(s)` URL; loopback capability scopes `http://127.0.0.1:*` (review whether any local origin can reach IPC); (S3) oversized components.

## E. Verification run in this session (actual)
| Command | Result |
|---|---|
| `go vet ./...`, `gofmt -l internal` | clean |
| `go test ./... -count=1` (after 0048) | all packages ok; later store/migration tests re-run green |
| `go test ./internal/infra/store -run SourceHighlightChainSurvives` | ok |
| `node scripts/verify/run-node-tests.mjs` | 541 pass, 0 fail |
| `bun run typecheck` | clean |
| ESLint (full `bun run lint` file set) | clean |
| `node --test scripts/verify/browser-discovery.test.mjs` | 13 pass |
| `bun run --filter @notespace/web build` | exit 0 (after parent's e2e run was stopped at the user's request) |
| `node --test tests/e2e/library/{source-pdf,search,cards-right-dock}.e2e.mjs` | 7/7 pass (source-pdf: 3 new; first run found 2 test bugs and the missing deep-link banner, all fixed) |
| `node scripts/verify/browser-e2e.mjs --mode full --concurrency 2` | 24 suites, 84 cases, 84 pass / 0 fail, exit 0, 227 s (real Chrome, isolated fixtures; includes canvas, library, settings, source-pdf) |
Not run: `go test -race ./...` (CI runs it), desktop WebDriver, installer, updater.

## F. Performance
Not measured. No fixtures (500-page PDF, 10k cards, 1k-object board) run. Source text extraction is bounded (2 MiB, page-by-page, 1.5 s delay) but its cost on large PDFs is unmeasured.

## G. Data integrity
- Applied migrations tested on fresh and upgrade fixtures (0047 legacy-row test). `integrity_check` + `foreign_key_check` verified on a populated source library and its restore (above).
- Not verified: upgrade from every released app version; interrupted-migration/fault-injection matrix; blob-write vs SQLite commit crash (asset `staged` flag + GC exist, no crash test); disk-full; live-DB backup of WAL under load.

## H. Security
Verified by tests: SVG/markup rejected at asset ingress, PDF text endpoint rejects foreign/missing assets, oversized text, trashed notes. Not audited this session: AI/MCP/CLI (not part of current product surface), ZIP traversal, installer signing, `security-audit.yml` output, dependency vulnerabilities.

## I. Gates
| Gate | Result |
|---|---|
| G01 functional | Partial (Source slice verified at unit/store/browser for the paths above) |
| G02 integration/golden workflows | Partial: GW07 core (import→select→S→search→reload→revision→source deletion) passes in browser; PDF import via UI file dialog, annotate (A), place (D), embed and Open Source navigation not driven; GW01–06, 08–11 not run here |
| G03 interaction conflicts | Unverified |
| G04 data integrity | No known loss in tested scope |
| G05 recovery/migration/backup | Partial |
| G06 performance | Unverified |
| G07 security | Partial, no critical finding in audited scope |
| G08 maintainability | Known S3 risks, no blocker identified |
| G09 distribution | Unverified |
| G10 evidence | This report; incomplete |
**NO-GO** until G02, G05, G06, G09 evidence exists. Release-owner decisions required: accept Windows-only MSI scope; accept deferral of OCR/image/web/Readwise/Zotero.
