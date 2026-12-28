import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Columns3,
  Copy,
  Merge,
  PaintBucket,
  Plus,
  Rows3,
  Split,
  TableProperties,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { NOTE_HIGHLIGHT_TONES, type NoteHighlightTone } from "../../../entities/note";
import { FloatingRectPortal, cn, type FloatingAnchorRect } from "../../../shared/ui";
import { HIGHLIGHT_SWATCH_COLORS } from "./InlineMarkPopover";

export type NoteTableToolbarProps = {
  anchor: FloatingAnchorRect | null;
  open?: boolean;
  canMerge?: boolean;
  canSplit?: boolean;
  hasHeaderRow?: boolean;
  hasHeaderCol?: boolean;
  activeCellBg?: string | null;
  onAddRowBefore: () => void;
  onAddRowAfter: () => void;
  onDuplicateRow: () => void;
  onMoveRowUp: () => void;
  onMoveRowDown: () => void;
  onDeleteRow: () => void;
  onAddColBefore: () => void;
  onAddColAfter: () => void;
  onDuplicateCol: () => void;
  onMoveColLeft: () => void;
  onMoveColRight: () => void;
  onDeleteCol: () => void;
  onToggleHeaderRow: () => void;
  onToggleHeaderCol: () => void;
  onMergeCells: () => void;
  onSplitCell: () => void;
  onSetCellBackground: (color: string | null) => void;
  onCopyTsv: () => void;
  onDeleteTable: () => void;
};

type ActiveTablePanel = "row" | "col" | "bg" | null;

function isPresetHighlightTone(value: string | null | undefined): value is NoteHighlightTone {
  return typeof value === "string" && (NOTE_HIGHLIGHT_TONES as readonly string[]).includes(value);
}

export function NoteTableToolbar({
  anchor,
  open = true,
  canMerge = false,
  canSplit = false,
  hasHeaderRow = false,
  hasHeaderCol = false,
  activeCellBg = null,
  onAddRowBefore,
  onAddRowAfter,
  onDuplicateRow,
  onMoveRowUp,
  onMoveRowDown,
  onDeleteRow,
  onAddColBefore,
  onAddColAfter,
  onDuplicateCol,
  onMoveColLeft,
  onMoveColRight,
  onDeleteCol,
  onToggleHeaderRow,
  onToggleHeaderCol,
  onMergeCells,
  onSplitCell,
  onSetCellBackground,
  onCopyTsv,
  onDeleteTable,
}: NoteTableToolbarProps) {
  const [activePanel, setActivePanel] = useState<ActiveTablePanel>(null);
  const [copiedTsv, setCopiedTsv] = useState(false);

  useEffect(() => {
    if (!open || !anchor) {
      setActivePanel(null);
      setCopiedTsv(false);
    }
  }, [anchor, open]);

  if (!open || !anchor) {
    return null;
  }

  const activeBgSwatch = isPresetHighlightTone(activeCellBg)
    ? HIGHLIGHT_SWATCH_COLORS[activeCellBg]
    : activeCellBg && activeCellBg.startsWith("#")
      ? activeCellBg
      : null;

  const handleCopyTsvClick = () => {
    setActivePanel(null);
    onCopyTsv();
    setCopiedTsv(true);
    window.setTimeout(() => setCopiedTsv(false), 1200);
  };

  const runAction = (action: () => void) => {
    setActivePanel(null);
    action();
  };

  const panelHeight = activePanel === "row" || activePanel === "col"
    ? 92
    : activePanel === "bg"
      ? 66
      : 34;

  return (
    <FloatingRectPortal
      rect={anchor}
      width={396}
      height={panelHeight}
      gap={6}
      placement="above"
      role="toolbar"
      ariaLabel="Table actions"
      onMouseDown={(event) => event.preventDefault()}
      dataAttr={{ "data-note-table-toolbar": "" }}
      className="flex max-w-[calc(100vw-16px)] flex-col gap-1"
    >
      <div className="flex flex-wrap items-center gap-0.5">
        <button
          type="button"
          aria-label="Row actions"
          aria-expanded={activePanel === "row"}
          title="Row actions"
          className={cn(
            "flex h-6 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            activePanel === "row" && "bg-tint text-accent",
          )}
          onClick={() => setActivePanel((prev) => (prev === "row" ? null : "row"))}
        >
          <Rows3 size={12} className="shrink-0" aria-hidden="true" />
          <span>Row</span>
          <ChevronDown size={10} className="shrink-0 text-muted" aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-label="Column actions"
          aria-expanded={activePanel === "col"}
          title="Column actions"
          className={cn(
            "flex h-6 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            activePanel === "col" && "bg-tint text-accent",
          )}
          onClick={() => setActivePanel((prev) => (prev === "col" ? null : "col"))}
        >
          <Columns3 size={12} className="shrink-0" aria-hidden="true" />
          <span>Col</span>
          <ChevronDown size={10} className="shrink-0 text-muted" aria-hidden="true" />
        </button>

        <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />

        <button
          type="button"
          aria-label="Toggle header row"
          aria-pressed={hasHeaderRow}
          title="Toggle header row"
          className={cn(
            "flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs font-medium transition-colors duration-75",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            hasHeaderRow ? "bg-tint text-accent" : "text-ink hover:bg-tint",
          )}
          onClick={() => runAction(onToggleHeaderRow)}
        >
          <TableProperties size={11} aria-hidden="true" />
          <span>H-Row</span>
        </button>

        <button
          type="button"
          aria-label="Toggle header column"
          aria-pressed={hasHeaderCol}
          title="Toggle header column"
          className={cn(
            "flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs font-medium transition-colors duration-75",
            "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            hasHeaderCol ? "bg-tint text-accent" : "text-ink hover:bg-tint",
          )}
          onClick={() => runAction(onToggleHeaderCol)}
        >
          <span>H-Col</span>
        </button>

        <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />

        <button
          type="button"
          aria-label="Merge selected cells"
          title="Merge cells"
          disabled={!canMerge}
          className="flex h-6 w-6 items-center justify-center rounded-md text-ink transition-colors duration-75 hover:bg-tint disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => runAction(onMergeCells)}
        >
          <Merge size={12} aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-label="Split cell"
          title="Split cell"
          disabled={!canSplit}
          className="flex h-6 w-6 items-center justify-center rounded-md text-ink transition-colors duration-75 hover:bg-tint disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => runAction(onSplitCell)}
        >
          <Split size={12} aria-hidden="true" />
        </button>

        <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />

        <button
          type="button"
          aria-label="Cell background color"
          aria-expanded={activePanel === "bg"}
          title="Cell background color"
          className={cn(
            "flex h-6 w-7 flex-col items-center justify-center gap-0.5 rounded-md text-ink transition-colors duration-75",
            "hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
            (activePanel === "bg" || Boolean(activeBgSwatch)) && "bg-tint",
          )}
          onClick={() => setActivePanel((prev) => (prev === "bg" ? null : "bg"))}
        >
          <PaintBucket size={12} aria-hidden="true" />
          <span
            className="h-0.5 w-3.5 rounded-full bg-line"
            style={activeBgSwatch ? { backgroundColor: activeBgSwatch } : undefined}
            aria-hidden="true"
          />
        </button>

        <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />

        <button
          type="button"
          aria-label="Copy selection as TSV"
          title="Copy selection as TSV"
          className="flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs font-medium text-ink transition-colors duration-75 hover:bg-tint focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={handleCopyTsvClick}
        >
          {copiedTsv ? (
            <Check size={11} className="text-success" aria-hidden="true" />
          ) : (
            <Copy size={11} className="text-muted" aria-hidden="true" />
          )}
          <span>{copiedTsv ? "Copied" : "TSV"}</span>
        </button>

        <button
          type="button"
          aria-label="Delete table"
          title="Delete table"
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted transition-colors duration-75 hover:bg-danger/10 hover:text-danger focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          onClick={() => runAction(onDeleteTable)}
        >
          <Trash2 size={12} aria-hidden="true" />
        </button>
      </div>

      {activePanel === "row" && (
        <div
          role="menu"
          aria-label="Row operations"
          className="grid grid-cols-3 gap-0.5 border-t border-line pt-1"
        >
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onAddRowBefore)}
          >
            <Plus size={11} className="text-muted" aria-hidden="true" />
            <span>Insert above</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onAddRowAfter)}
          >
            <Plus size={11} className="text-muted" aria-hidden="true" />
            <span>Insert below</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onDuplicateRow)}
          >
            <Copy size={11} className="text-muted" aria-hidden="true" />
            <span>Duplicate row</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onMoveRowUp)}
          >
            <ArrowUp size={11} className="text-muted" aria-hidden="true" />
            <span>Move up</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onMoveRowDown)}
          >
            <ArrowDown size={11} className="text-muted" aria-hidden="true" />
            <span>Move down</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-danger transition-colors hover:bg-danger/10"
            onClick={() => runAction(onDeleteRow)}
          >
            <Trash2 size={11} aria-hidden="true" />
            <span>Delete row</span>
          </button>
        </div>
      )}

      {activePanel === "col" && (
        <div
          role="menu"
          aria-label="Column operations"
          className="grid grid-cols-3 gap-0.5 border-t border-line pt-1"
        >
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onAddColBefore)}
          >
            <Plus size={11} className="text-muted" aria-hidden="true" />
            <span>Insert left</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onAddColAfter)}
          >
            <Plus size={11} className="text-muted" aria-hidden="true" />
            <span>Insert right</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onDuplicateCol)}
          >
            <Copy size={11} className="text-muted" aria-hidden="true" />
            <span>Duplicate col</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onMoveColLeft)}
          >
            <ArrowLeft size={11} className="text-muted" aria-hidden="true" />
            <span>Move left</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-ink transition-colors hover:bg-tint"
            onClick={() => runAction(onMoveColRight)}
          >
            <ArrowRight size={11} className="text-muted" aria-hidden="true" />
            <span>Move right</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex items-center gap-1.5 rounded px-2 py-1 text-left text-2xs font-medium text-danger transition-colors hover:bg-danger/10"
            onClick={() => runAction(onDeleteCol)}
          >
            <Trash2 size={11} aria-hidden="true" />
            <span>Delete col</span>
          </button>
        </div>
      )}

      {activePanel === "bg" && (
        <div
          role="group"
          aria-label="Cell background colors"
          className="flex items-center justify-between gap-1 border-t border-line pt-1"
        >
          <div className="flex items-center gap-1.5 px-0.5">
            {NOTE_HIGHLIGHT_TONES.map((tone) => {
              const isActive = activeCellBg === tone;
              return (
                <button
                  key={tone}
                  type="button"
                  aria-label={`Cell background ${tone}`}
                  aria-pressed={isActive}
                  title={`Cell background ${tone}`}
                  className={cn(
                    "h-4 w-4 rounded-full border border-line transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent",
                    isActive && "ring-2 ring-accent",
                  )}
                  style={{ backgroundColor: HIGHLIGHT_SWATCH_COLORS[tone] }}
                  onClick={() => {
                    onSetCellBackground(tone);
                    setActivePanel(null);
                  }}
                />
              );
            })}
          </div>
          <button
            type="button"
            aria-label="Clear cell background"
            className="rounded px-1.5 py-0.5 text-2xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={() => {
              onSetCellBackground(null);
              setActivePanel(null);
            }}
          >
            None
          </button>
        </div>
      )}
    </FloatingRectPortal>
  );
}
