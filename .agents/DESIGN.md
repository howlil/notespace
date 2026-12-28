---
colors: {primary: "var(--accent)", surface: "var(--surface)", text: "var(--ink)", muted: "var(--muted)"}
typography: {body: "var(--font-sans)", compact: "12px controls / 13px navigation / 11px minimum in shell"}
spacing: {control: "4px rhythm", panel: "16px"}
radius: {control: "6px", surface: "8px", dialog: "12px"}
motion: {interactive: "100ms ease-out", surface: "160ms ease-out"}
components: {settings: "compact dialog with task-oriented sections"}
---

## Direction

This is compact UI memory and a Settings/recovery ownership supplement.
[`DESIGN.md`](../DESIGN.md) is the canonical interaction/visual contract;
runtime semantic tokens in `apps/web/src/shared/styles/globals.css` are authoritative.
The metadata and summaries here do not override either source.

Notespace is a quiet, compact spatial workspace: the interface should feel like
focused tools around authored Canvas content, not a dashboard of cards.
Follow `DESIGN.md` → Color ownership and component rules for primary/selected
states; keep surfaces flat and let spacing, grouping, and clear verbs carry hierarchy.
Settings should read like a short control panel: one decision per row, one
purpose per section, and no explanatory copy that does not change the next move.

## Guardrails

- Follow strict UI composition order: **Global Tokens (`globals.css`) → Shared Blocks (`shared/ui/blocks/`) → Shared Primitives (`shared/ui/`) → custom markup only if unrepresented**.
- Use semantic Tailwind utilities (`bg-surface`, `text-ink`, `border-line`, `text-2xs`/`text-xs`/`text-sm`/`text-nav`/`text-base`/`text-title`), `no-scrollbar`, and `z-[var(--z-*)]` tokens; never add arbitrary `var()` classes, raw `[scrollbar-width:none]`, or magic numeric z-indices (`notespace/ui-tokens` enforces this).
- **Flat elevation & zero blur:** all `--shadow-*` tokens are `none`; popups, menus, and dialogs stay flat with crisp `1px solid var(--line)` borders and zero `backdrop-blur` (dialogs use a flat `bg-black/30` scrim and `rounded-xl`).
- **Navigation icons:** top-level navigation icons (`Map`, `Cards`, `Journal`, `Highlights`, `Tags`) use calm neutral semantic tokens (`border-line bg-surface text-muted` default; `border-accent/40 bg-tint text-accent` active), never `--success` / `--warning` status hues.
- Keep `LibraryPageShell` mounted once in `PersistentAppShell`; pages render content only. Avoid cross-module DOM scraping (`document.querySelector` into another module's internals) and remove dead UI flows immediately.
- Avoid repeated rounded cards, decorative gradients, and large empty modal areas.
- Distinguish portable library export/restore from device-local SQLite recovery.
- Keep destructive restore and permanent deletion behind explicit `ConfirmDialog` confirmation.

## Reusable UI Schema

- **Tokens (`apps/web/src/shared/styles/globals.css`)**: semantic colors, typography (`text-2xs`, `text-xs`, `text-sm`, `text-nav`, `text-base`, `text-title`), `--sidebar-width`, `--z-*` strata, and `@utility no-scrollbar`.
- **Shared Blocks (`shared/ui/blocks/`)**: `CommandListDialog`, `AsyncStateView`, `SettingSection`, `SettingRow`.
- **Shared Primitives (`shared/ui/`)**: `Button`, `IconButton`, `Input`, `SearchInput`, `Switch`, `SegmentedControl`, `ColorSwatchPicker`, `Badge`, `Kbd`, `SectionLabel`, `Dialog` + `DialogHeader`, `AnchoredPopover`, `MenuItem` / `MenuSection` / `MenuDivider`, `ContextMenu`, `Skeleton`.

## State

- Dialog tab and busy lock are UI-local state owned by `AppSettings`.
- Portable backup, restore, Trash and loading/mutation state stay in `LibraryTools`.
- Desktop snapshots, diagnostics and native backup state stay in
  `DesktopRecoveryTools`.

## Patterns

Use a compact Settings dialog (`rounded-xl`, narrow tab rail on wide screens, horizontal tab row on narrow screens). `Settings → General` exposes **Light mode** with **5 curated palettes** (`Graphite` default, `Paper`, `Stone`, `Sage`, `Amber`), all verified WCAG AA in `design-tokens.test.ts` (no Dark mode toggle), keeping the Fox Spirit mark fixed in Cobalt. `Settings → Data & backup` groups data actions by intent (portable backup/restore, device recovery, Trash) and is the **single Trash owner** with explicit `ConfirmDialog` (no unconfirmed inline Trash in `/cards`).

A genuinely empty Home library uses a centered outline folder/Canvas illustration, short “No workspaces yet” copy, Create Workspace and secondary Restore backup (semantic-token-colored, no sample records or gallery tabs). Loading and errors stay distinct from an empty library.

The sidebar-only single shell has no permanent top bar: Fox Home link (`/`), Explorer toggle (`Ctrl/Cmd+\`), and Quick Open (`Ctrl/Cmd+K` or `Ctrl/Cmd+O`, hint `⌘K`) live in the Explorer header; Settings stays in the Explorer footer and Quick Open. **Conflict-free shortcuts:** `Ctrl/Cmd+K`/`O` = Quick Open; `Ctrl/Cmd+1..9` = Browser Tabs; `Alt+1..5` = Right Dock modes (`Cards`, `Side Cards`, `Info & Backlinks`, `Outline`, `AI`); `Ctrl/Cmd+Alt+\` = Toggle Right Dock; `Ctrl/Cmd+\` = Toggle Explorer. Desktop collapse uses Arc Edge-Peek (zero floating top-left button; left-edge hover peeks Explorer); narrow viewports (`<=760px`) keep a quiet ghost `Show Explorer` trigger. Desktop (Tauri) overlays adaptive frameless window controls without a top bar. Dock width defaults to 248px (resizable 200–360px) or zero, persisted in `localStorage` without remounting Canvas or forms.

**Canonical Card surfaces (4 only):** Inline Canvas Card, Right Side Panel (`Side Cards`, opened directly from Right Dock `Cards` or Canvas), Full-Page Card (`/cards/$noteId`), and the UI-local Card Popup (`CardPopupHost`, no URL). Never add redundant Focus Modal, Info Modal, Quick Preview modal, or Note Picker modal overlays.

**Canvas Chrome:** Single upper-right borderless ghost **More canvas actions (`⋯`)** (`Canvas options`) owns View/Display (`Grid`, `Dotted grid`, `Object snapping`, `Full title for folded cards`, `Minimap`, `Focus mode`), Navigation mode (`Trackpad`/`Mouse`), Background, File & export, and Reset; bottom-right keeps only a compact flat Zoom Pill (`-`, `100%` reset, `+`, `Fit`). Object actions and styles open via right-click in a unified compact context menu (inline quick controls + max 1-level submenu) for Shapes, Frames, Note Cards, Code Blocks, and empty Canvas (`Alt+Z` Full mode). The left tool rail groups Navigate, Shapes, Lines, and Draw into compact flyouts, while Note, Code, Diagram, and More stay direct. Selection bounding boxes auto-hide while actively editing a Note or Code Block.

Code Blocks are the selection-toolbar exception: visible during source editing, hidden during manipulation/context menus, exposing Language (searchable 320px popup), Output (inline split/stack within native geometry), Run/Stop (bounded JS Worker; opt-in opaque-origin HTML/XML `srcdoc` preview), Copy, and More (lines/wrap/fit/duplicate/delete; exports remain headerless source-only). Selected source and output are focusable scroll regions; Escape closes popup before ending editing.

Canvas conflicts expose retry-merge, downloadable local draft (with images), and use-saved recovery with explicit local-discard confirmation; busy operations keep dialogs open and disable competing actions.

## Accessibility

Every settings action keeps a visible label, keyboard path, focus ring, and
recoverable error status. Busy backup/restore operations keep the dialog open
and disable competing actions until the workflow settles.
