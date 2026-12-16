import { useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  GitBranch,
  History,
  Info,
  Link2,
  Maximize2,
  Minimize2,
  Pencil,
  RotateCcw,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "../../../../shared/ui";
import { NOTE_CARD_COLORS, NOTE_CARD_SHAPES, type NoteCardColor, type NoteCardShape, type NoteKind } from "../../../../entities/note";
import {
  MenuActionRow,
  MenuDivider,
  MenuSectionHeader,
  segmentedBtnClass,
} from "../../selection/ContextMenuPrimitives";

export type CanvasContextMenuNoteProps = {
  noteKind?: NoteKind;
  folded: boolean;
  fixedHeight?: boolean;
  color: NoteCardColor;
  shape: NoteCardShape;
  width?: number;
  height?: number;
  onEdit: () => void;
  onCreateMindmapFromCard?: () => void;
  onDrawConnection?: () => void;
  onResetDefaultSize?: () => void;
  onCustomResize?: (width: number, height: number) => void;
  onCopyLink?: () => void;
  onManageTags?: () => void;
  onLocateHighlight?: () => void;
  locateHighlightLabel?: string;
  locateHighlightSourceTitle?: string;
  locateHighlightTitle?: string;
  onToggleFold: () => void;
  onColorChange: (color: NoteCardColor) => void;
  onShapeChange: (shape: NoteCardShape) => void;
  onOpenInfo?: () => void;
  onOpenHistory?: () => void;
  onOpenSidePanel?: () => void;
  onOpenFullPage?: () => void;
  onCopyMarkdown?: () => void;
  onFitContent: () => void;
  onPlaceLinked: () => void;
  onDuplicate: () => void;
  onTrash: () => void;
  onDelete: () => void;
};

export function NoteCardContextMenu({ note, onClose }: { note: CanvasContextMenuNoteProps; onClose: () => void }) {
  const [resizeOpen, setResizeOpen] = useState(false);
  const [draftWidth, setDraftWidth] = useState(() => String(Math.round(note.width ?? 320)));
  const [draftHeight, setDraftHeight] = useState(() => String(Math.round(note.height ?? 200)));

  return (
    <>
      <div className="grid gap-1.5 px-1.5 pt-1 pb-1.5">
        <MenuSectionHeader title={note.noteKind === "highlight" ? "Highlight card" : "Note card"} />
        {note.noteKind !== "highlight" && (
          <div className="grid gap-1">
            <span className="text-2xs font-medium text-muted">Color</span>
            <div className="flex items-center gap-1" role="group" aria-label="Card color">
              {NOTE_CARD_COLORS.map((swatch) => {
                const active = note.color === swatch;
                return (
                  <button
                    key={swatch}
                    type="button"
                    data-note-color-swatch={swatch}
                    aria-label={`Card color ${swatch}`}
                    aria-pressed={active}
                    title={swatch}
                    className={cn(
                      "size-5 shrink-0 rounded-md border transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-accent",
                      active && "ring-2 ring-accent ring-offset-1 ring-offset-surface",
                    )}
                    onClick={() => note.onColorChange(swatch)}
                  />
                );
              })}
            </div>
          </div>
        )}
        <div className="grid gap-1">
          <span className="text-2xs font-medium text-muted">Corners</span>
          <div className="grid grid-cols-2 gap-1" role="group" aria-label="Card shape">
            {NOTE_CARD_SHAPES.map((option) => {
              const active = note.shape === option;
              return (
                <button
                  key={option}
                  type="button"
                  data-note-shape-option={option}
                  aria-label={`Card shape ${option}`}
                  aria-pressed={active}
                  className={cn(
                    segmentedBtnClass,
                    "capitalize",
                    active ? "border-accent bg-tint text-accent" : "border-line bg-canvas text-ink hover:bg-tint hover:text-accent",
                  )}
                  onClick={() => note.onShapeChange(option)}
                >
                  <span className={cn("size-3 border-[1.5px] border-current", option === "rounded" ? "rounded-sm" : "rounded-none")} aria-hidden="true" />
                  {option}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <MenuDivider />

      <MenuActionRow icon={<Pencil className="size-3.5" />} label="Edit" shortcut="Enter" onClick={() => { onClose(); note.onEdit(); }} />
      {note.onLocateHighlight && (
        <button
          type="button"
          role="menuitem"
          title={note.locateHighlightTitle}
          onClick={() => { onClose(); note.onLocateHighlight?.(); }}
          className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-tint"
        >
          <ExternalLink className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium text-ink">
              {note.locateHighlightLabel ?? "Show in source"}
            </span>
            {note.locateHighlightSourceTitle && (
              <span className="block truncate text-2xs text-muted">
                {note.locateHighlightSourceTitle}
              </span>
            )}
          </span>
        </button>
      )}
      <MenuActionRow
        icon={note.folded ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
        label={note.folded ? "Unfold" : "Fold"}
        onClick={() => { note.onToggleFold(); onClose(); }}
      />
      {note.onOpenInfo && (
        <MenuActionRow icon={<Info className="size-3.5" />} label="Info & backlinks" onClick={() => { onClose(); note.onOpenInfo?.(); }} />
      )}
      {note.onOpenHistory && (
        <MenuActionRow icon={<History className="size-3.5" />} label="Version history" onClick={() => { onClose(); note.onOpenHistory?.(); }} />
      )}
      {(note.onOpenSidePanel || note.onOpenFullPage || note.onCopyMarkdown) && (
        <>
          <MenuDivider />
          {note.onOpenSidePanel && (
            <MenuActionRow icon={<BookOpen className="size-3.5" />} label="Open in Side Panel" shortcut="Alt+Enter" onClick={() => { onClose(); note.onOpenSidePanel?.(); }} />
          )}
          {note.onOpenFullPage && (
            <MenuActionRow icon={<ExternalLink className="size-3.5" />} label="Open full page" shortcut="Ctrl+Shift+Enter" onClick={() => { onClose(); note.onOpenFullPage?.(); }} />
          )}
          {note.onCopyMarkdown && (
            <MenuActionRow icon={<Copy className="size-3.5" />} label="Copy Markdown" onClick={() => { onClose(); note.onCopyMarkdown?.(); }} />
          )}
        </>
      )}
      {note.onManageTags && (
        <MenuActionRow icon={<Tags className="size-3.5" />} label="Manage tags" shortcut="Ctrl+T" onClick={() => { onClose(); note.onManageTags?.(); }} />
      )}
      {note.onCopyLink && (
        <MenuActionRow icon={<Link2 className="size-3.5" />} label="Copy link" shortcut="Ctrl+L" onClick={() => { onClose(); note.onCopyLink?.(); }} />
      )}
      {note.onDrawConnection && (
        <MenuActionRow icon={<ArrowUpRight className="size-3.5" />} label="Draw connection" onClick={() => { onClose(); note.onDrawConnection?.(); }} />
      )}
      {note.onResetDefaultSize && (
        <MenuActionRow icon={<RotateCcw className="size-3.5" />} label="Default size" onClick={() => { note.onResetDefaultSize?.(); onClose(); }} />
      )}
      {note.onCustomResize && (
        <div>
          <MenuActionRow
            icon={<Maximize2 className="size-3.5" />}
            label="Custom resize"
            onClick={() => setResizeOpen((prev) => !prev)}
          />
          {resizeOpen && (
            <form
              className="flex items-center gap-1 px-2 py-1"
              onSubmit={(event) => {
                event.preventDefault();
                const w = Number.parseInt(draftWidth, 10);
                const h = Number.parseInt(draftHeight, 10);
                if (Number.isFinite(w) && Number.isFinite(h)) {
                  note.onCustomResize?.(Math.max(180, Math.min(1600, w)), Math.max(48, Math.min(1600, h)));
                  onClose();
                }
              }}
            >
              <input
                type="number"
                aria-label="Card width"
                value={draftWidth}
                onChange={(e) => setDraftWidth(e.target.value)}
                className="h-6 w-14 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
              />
              <span className="text-xs text-muted">×</span>
              <input
                type="number"
                aria-label="Card height"
                value={draftHeight}
                onChange={(e) => setDraftHeight(e.target.value)}
                className="h-6 w-14 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
              />
              <button
                type="submit"
                className="h-6 rounded-md border border-accent/40 bg-tint px-2 text-xs font-medium text-accent hover:bg-tint/80"
              >
                Apply
              </button>
            </form>
          )}
        </div>
      )}
      {note.fixedHeight && (
        <MenuActionRow icon={<Minimize2 className="size-3.5" />} label="Fit content" onClick={() => { note.onFitContent(); onClose(); }} />
      )}

      <MenuDivider />

      <MenuActionRow icon={<Copy className="size-3.5" />} label="Duplicate" shortcut="Ctrl+D" onClick={() => { note.onDuplicate(); onClose(); }} />
      <MenuActionRow icon={<Link2 className="size-3.5" />} label="Place linked" onClick={() => { note.onPlaceLinked(); onClose(); }} />
      {note.onCreateMindmapFromCard && (
        <MenuActionRow
          icon={<GitBranch className="size-3.5" />}
          label="Create Mindmap from card"
          onClick={() => { note.onCreateMindmapFromCard?.(); onClose(); }}
        />
      )}

      <MenuDivider />

      <MenuActionRow icon={<X className="size-3.5" />} label="Remove instance" shortcut="Del" onClick={() => { note.onDelete(); onClose(); }} />

      <MenuDivider />

      <MenuActionRow icon={<Trash2 className="size-3.5 text-danger" />} label="Move to Trash" danger onClick={() => { note.onTrash(); onClose(); }} />
    </>
  );
}

export type NoteCardsBatchContextMenuProps = {
  count: number;
  onColorChange: (color: NoteCardColor) => void;
  onFoldAll: () => void;
  onUnfoldAll: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClose: () => void;
};

export function NoteCardsBatchContextMenu({
  count,
  onColorChange,
  onFoldAll,
  onUnfoldAll,
  onDuplicate,
  onDelete,
  onClose,
}: NoteCardsBatchContextMenuProps) {
  return (
    <>
      <div className="grid gap-1.5 px-1.5 pt-1 pb-1.5">
        <MenuSectionHeader title={`${count} Note cards`} />
        <div className="grid gap-1">
          <span className="text-2xs font-medium text-muted">Color</span>
          <div className="flex items-center gap-1" role="group" aria-label="Cards color">
            {NOTE_CARD_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                data-note-color-swatch={swatch}
                aria-label={`Card color ${swatch}`}
                title={swatch}
                className="size-5 shrink-0 rounded-md border transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-accent"
                onClick={() => onColorChange(swatch)}
              />
            ))}
          </div>
        </div>
      </div>

      <MenuDivider />

      <MenuActionRow
        icon={<ChevronsDownUp className="size-3.5" />}
        label="Fold all"
        onClick={() => {
          onFoldAll();
          onClose();
        }}
      />
      <MenuActionRow
        icon={<ChevronsUpDown className="size-3.5" />}
        label="Unfold all"
        onClick={() => {
          onUnfoldAll();
          onClose();
        }}
      />

      <MenuDivider />

      <MenuActionRow
        icon={<Copy className="size-3.5" />}
        label="Duplicate"
        shortcut="Ctrl+D"
        onClick={() => {
          onDuplicate();
          onClose();
        }}
      />

      <MenuDivider />

      <MenuActionRow
        icon={<X className="size-3.5" />}
        label="Remove instances"
        shortcut="Del"
        onClick={() => {
          onDelete();
          onClose();
        }}
      />
    </>
  );
}
