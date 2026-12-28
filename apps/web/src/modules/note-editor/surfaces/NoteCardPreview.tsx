import { useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { ArrowUpRight, BookOpen, Check, Copy, CopyPlus, ExternalLink, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import type { NoteSummary } from "../../../platform/api/note-api";
import {
  AnchoredPopover,
  Badge,
  Button,
  CardEntityIcon,
  CardKindIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  MenuDivider,
  MenuItem,
  cn,
} from "../../../shared/ui";
import { useNoteSurfaceActions } from "./note-surface-actions";

export type NoteCardPreviewProps = {
  note: NoteSummary;
  layout?: "grid" | "list" | "compact";
  selected?: boolean;
  selectionVisible?: boolean;
  reserveTopRight?: boolean;
  onSelect: (note: NoteSummary) => void;
  onPlace?: (note: NoteSummary) => void;
  onOpenSideCard?: (note: NoteSummary) => void;
  onOpenNewTab?: (note: NoteSummary) => void;
  onCopyMarkdown?: (note: NoteSummary) => void;
  onDuplicate?: (note: NoteSummary) => void;
  onTrash?: (note: NoteSummary) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>, note: NoteSummary) => void;
  placeLabel?: string;
  hidePlacementBadge?: boolean;
  /** Card Library selection: Shift+Click or Ctrl/Cmd+Click adds or removes this card (Heptabase). */
  onToggleSelection?: (note: NoteSummary) => void;
};

function excerptText(note: NoteSummary): string {
  if (note.isEmpty) return "";
  const label = note.label.trim();
  const excerpt = note.excerpt.trim();
  if (!excerpt || excerpt === label) return "";
  if (label && excerpt.startsWith(label)) {
    return excerpt.slice(label.length).replace(/^\s+/, "");
  }
  return excerpt;
}

export function NoteCardPreview({
  note,
  layout = "grid",
  selected = false,
  selectionVisible = false,
  reserveTopRight = false,
  onSelect,
  onPlace,
  onOpenSideCard,
  onOpenNewTab,
  onCopyMarkdown,
  onDuplicate,
  onTrash,
  onPointerDown,
  placeLabel = "Place",
  hidePlacementBadge = false,
  onToggleSelection,
}: NoteCardPreviewProps) {
  const surfaceActions = useNoteSurfaceActions();
  const title = note.label.trim() || "Untitled card";
  const preview = excerptText(note);
  const placementLabel = note.placementCount > 0
    ? `${note.placementCount} ${note.placementCount === 1 ? "workspace" : "workspaces"}`
    : "Unplaced";
  const hasContextActions = Boolean(onOpenNewTab || onCopyMarkdown || onDuplicate || onTrash);
  const hasMoreActions = Boolean(onOpenNewTab || onCopyMarkdown || onDuplicate || onPlace || onTrash);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsTriggerRef = useRef<HTMLButtonElement>(null);

  const canOpenInBackgroundTab = Boolean(surfaceActions.onOpenNoteInBackgroundTab || onOpenNewTab);

  const openNoteInBackgroundTab = () => {
    if (surfaceActions.onOpenNoteInBackgroundTab) {
      surfaceActions.onOpenNoteInBackgroundTab(note.id);
    } else {
      onOpenNewTab?.(note);
    }
  };

  const handlePrimaryClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (onToggleSelection && (event.shiftKey || event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      onToggleSelection(note);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && canOpenInBackgroundTab) {
      event.preventDefault();
      event.stopPropagation();
      openNoteInBackgroundTab();
      return;
    }
    onSelect(note);
  };

  const handlePrimaryMouseDown = (event: MouseEvent<HTMLButtonElement>) => {
    // Shift+Click selects the card; keep the browser from also selecting page text.
    if (event.button === 0 && event.shiftKey && onToggleSelection) {
      event.preventDefault();
      return;
    }
    if (event.button === 1 && canOpenInBackgroundTab) {
      event.preventDefault();
    }
  };

  const handlePrimaryAuxClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button === 1 && canOpenInBackgroundTab) {
      event.preventDefault();
      event.stopPropagation();
      openNoteInBackgroundTab();
    }
  };

  const renderSelectionControl = () => {
    if (!onToggleSelection) return null;
    return (
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={`Select ${title}`}
        title={selected ? "Deselect card" : "Select card"}
        className={cn(
          "inline-flex size-6 shrink-0 items-center justify-center rounded-md transition-opacity duration-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
          selected || selectionVisible
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
        )}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onToggleSelection(note);
        }}
      >
        <span
          className={cn(
            "inline-flex size-4 items-center justify-center rounded border transition-colors duration-100",
            selected
              ? "border-accent bg-accent text-button-text"
              : "border-line bg-surface text-transparent hover:border-accent/60",
          )}
        >
          <Check size={11} strokeWidth={2.5} aria-hidden="true" />
        </span>
      </button>
    );
  };

  const renderMoreActions = () => {
    if (!hasMoreActions) return null;
    const hasNonTrashActions = Boolean(onOpenNewTab || onCopyMarkdown || onDuplicate || onPlace);
    return (
      <>
        <Button
          ref={actionsTriggerRef}
          type="button"
          size="icon-xs"
          variant="ghost"
          className={cn(
            "text-muted transition-opacity duration-100 hover:text-ink",
            actionsOpen
              ? "bg-tint/50 text-ink opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:opacity-100 [@media(hover:none)]:opacity-100",
          )}
          aria-label={`Card actions for ${title}`}
          aria-haspopup="menu"
          aria-expanded={actionsOpen}
          title="Card actions"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setActionsOpen((prev) => !prev);
          }}
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </Button>
        <AnchoredPopover
          open={actionsOpen}
          anchorRef={actionsTriggerRef}
          onClose={() => setActionsOpen(false)}
          width={196}
          height={210}
          preferredAxis="vertical"
          horizontalAlignment="end"
          role="menu"
          aria-label={`Card actions for ${title}`}
          className="w-48 p-1"
        >
          {onOpenNewTab && (
            <MenuItem
              icon={<ArrowUpRight size={13} aria-hidden="true" />}
              label="Open in new tab"
              onClick={() => {
                setActionsOpen(false);
                onOpenNewTab(note);
              }}
            />
          )}
          {onCopyMarkdown && (
            <MenuItem
              icon={<Copy size={13} aria-hidden="true" />}
              label="Copy Markdown"
              onClick={() => {
                setActionsOpen(false);
                onCopyMarkdown(note);
              }}
            />
          )}
          {onDuplicate && (
            <MenuItem
              icon={<CopyPlus size={13} aria-hidden="true" />}
              label="Duplicate"
              onClick={() => {
                setActionsOpen(false);
                onDuplicate(note);
              }}
            />
          )}
          {onPlace && (
            <MenuItem
              icon={<Plus size={13} aria-hidden="true" />}
              label="Place in workspace…"
              onClick={() => {
                setActionsOpen(false);
                onPlace(note);
              }}
            />
          )}
          {onTrash && hasNonTrashActions && <MenuDivider />}
          {onTrash && (
            <MenuItem
              danger
              icon={<Trash2 size={13} aria-hidden="true" />}
              label="Move to Trash"
              onClick={() => {
                setActionsOpen(false);
                onTrash(note);
              }}
            />
          )}
        </AnchoredPopover>
      </>
    );
  };

  const wrapWithContextMenu = (card: ReactNode) => {
    if (!hasContextActions) return card;
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => onSelect(note)}>
            <ExternalLink size={13} aria-hidden="true" />
            <span>Open</span>
          </ContextMenuItem>
          {onOpenNewTab && (
            <ContextMenuItem onSelect={() => onOpenNewTab(note)}>
              <ArrowUpRight size={13} aria-hidden="true" />
              <span>Open in new tab</span>
            </ContextMenuItem>
          )}
          {onCopyMarkdown && (
            <ContextMenuItem onSelect={() => onCopyMarkdown(note)}>
              <Copy size={13} aria-hidden="true" />
              <span>Copy Markdown</span>
            </ContextMenuItem>
          )}
          {onDuplicate && (
            <ContextMenuItem onSelect={() => onDuplicate(note)}>
              <CopyPlus size={13} aria-hidden="true" />
              <span>Duplicate</span>
            </ContextMenuItem>
          )}
          {onPlace && (
            <ContextMenuItem onSelect={() => onPlace(note)}>
              <Plus size={13} aria-hidden="true" />
              <span>Place in workspace…</span>
            </ContextMenuItem>
          )}
          {onTrash && (
            <ContextMenuItem className="text-danger" onSelect={() => onTrash(note)}>
              <Trash2 size={13} aria-hidden="true" />
              <span>Move to Trash</span>
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  if (layout === "compact") {
    const metaParts: string[] = hidePlacementBadge ? [] : [placementLabel];
    if (note.tags && note.tags.length > 0) {
      metaParts.push(note.tags.slice(0, 2).map((tag) => `#${tag.name}`).join(" "));
      if (note.tags.length > 2) metaParts.push(`+${note.tags.length - 2}`);
    }
    if (!hidePlacementBadge && note.relatedReason) metaParts.push(note.relatedReason);

    return (
      <article
        data-note-card-id={note.id}
        className={cn(
          "group relative flex items-start gap-1.5 rounded-lg border text-left transition-[border-color,background-color] duration-150",
          selected
            ? "border-accent bg-tint/45"
            : "border-line/85 bg-surface hover:border-accent/45 hover:bg-tint/20",
        )}
        onPointerDown={(event) => onPointerDown?.(event, note)}
      >
        <button
          type="button"
          className="min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          aria-label={`Open ${title}`}
          onClick={handlePrimaryClick}
          onMouseDown={handlePrimaryMouseDown}
          onAuxClick={handlePrimaryAuxClick}
        >
          <div className="flex items-center gap-1.5">
            {note.kind && note.kind !== "note" ? (
              <CardKindIcon kind={note.kind} size={13} className="shrink-0 text-muted" />
            ) : (
              <CardEntityIcon size={13} className="shrink-0 text-muted" />
            )}
            <div className="min-w-0 flex-1 truncate text-nav font-medium leading-snug text-ink">
              {title}
            </div>
          </div>
          {preview && (
            <p className="m-0 mt-1 line-clamp-2 pl-[19px] text-xs leading-relaxed text-muted">
              {preview}
            </p>
          )}
          {metaParts.length > 0 && (
            <div className="mt-1 truncate pl-[19px] text-xs text-muted/85 tabular-nums">
              {metaParts.join(" · ")}
            </div>
          )}
        </button>
        {(onOpenSideCard || onPlace) && (
          <div className="flex shrink-0 items-center gap-0.5 pt-1.5 pr-1.5 opacity-0 transition-opacity duration-100 group-hover:opacity-100 group-focus-within:opacity-100">
            {onOpenSideCard && (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="text-muted hover:text-accent"
                aria-label={`Open ${title} in Side Cards`}
                title="Open in Side Cards"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenSideCard(note);
                }}
              >
                <BookOpen size={11} aria-hidden="true" />
              </Button>
            )}
            {onPlace && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="text-muted hover:text-accent"
                aria-label={`${placeLabel} ${title}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onPlace(note);
                }}
              >
                <Plus size={11} aria-hidden="true" />
                <span>{placeLabel}</span>
              </Button>
            )}
          </div>
        )}
      </article>
    );
  }

  if (layout === "list") {
    return wrapWithContextMenu(
      <article
        data-note-card-id={note.id}
        className={cn(
          "group relative flex min-w-0 items-center justify-between gap-2 rounded-lg border text-left transition-[border-color,background-color] duration-150",
          selected
            ? "border-accent bg-tint/50"
            : "border-line/85 bg-surface hover:border-accent/45 hover:bg-tint/25",
        )}
        onPointerDown={(event) => onPointerDown?.(event, note)}
      >
        <button
          type="button"
          className="min-w-0 flex-1 rounded-lg px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          aria-label={`Open ${title}`}
          onClick={handlePrimaryClick}
          onMouseDown={handlePrimaryMouseDown}
          onAuxClick={handlePrimaryAuxClick}
        >
          <div className="flex items-center gap-1.5">
            {note.kind && note.kind !== "note" && (
              <CardKindIcon kind={note.kind} size={12} className="shrink-0 text-muted" />
            )}
            <div className="truncate text-nav font-medium text-ink">{title}</div>
            {note.relatedReason && (
              <Badge variant="subtle" className="max-w-[120px] truncate">
                {note.relatedReason}
              </Badge>
            )}
          </div>
          {preview && (
            <div className="mt-0.5 truncate text-xs text-muted">
              {preview}
            </div>
          )}
          {note.tags && note.tags.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {note.tags.slice(0, 3).map((tag) => (
                <Badge key={tag.id} variant="neutral">
                  #{tag.name}
                </Badge>
              ))}
              {note.tags.length > 3 && (
                <span className="text-xs text-muted">+{note.tags.length - 3}</span>
              )}
            </div>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-0.5 pr-2">
          {renderSelectionControl()}
          {renderMoreActions()}
        </div>
      </article>,
    );
  }

  const hasSelectionControl = Boolean(onToggleSelection);
  const titleRightPad = hasSelectionControl && hasMoreActions
    ? "pr-13"
    : (reserveTopRight || hasMoreActions || hasSelectionControl)
      ? "pr-6"
      : "";

  return wrapWithContextMenu(
    <article
      data-note-card-id={note.id}
      className={cn(
        "group relative flex min-h-[124px] flex-col rounded-lg border text-left transition-[border-color,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-accent/50 hover:bg-tint/20",
        selected
          ? "border-accent bg-tint/45 ring-1 ring-inset ring-accent/25"
          : "border-line/85 bg-surface",
      )}
      onPointerDown={(event) => onPointerDown?.(event, note)}
    >
      <button
        type="button"
        className="flex w-full min-w-0 flex-1 flex-col justify-start rounded-lg px-3.5 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        aria-label={`Open ${title}`}
        onClick={handlePrimaryClick}
        onMouseDown={handlePrimaryMouseDown}
        onAuxClick={handlePrimaryAuxClick}
      >
        <div className={cn("flex w-full items-start justify-between gap-1.5", titleRightPad)}>
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            {note.kind && note.kind !== "note" && (
              <CardKindIcon kind={note.kind} size={12} className="mt-[3px] shrink-0 text-muted" />
            )}
            <div className="min-w-0 flex-1 line-clamp-2 break-words text-nav font-semibold leading-snug tracking-[-0.006em] text-ink">{title}</div>
          </div>
          {note.relatedReason && (
            <Badge variant="subtle" className="shrink-0 max-w-[110px] truncate">
              {note.relatedReason}
            </Badge>
          )}
        </div>
        {preview && (
          <p className="m-0 mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted">
            {preview}
          </p>
        )}
        {note.tags && note.tags.length > 0 && (
          <div className="mt-auto flex flex-wrap items-center gap-1 pt-2.5">
            {note.tags.slice(0, 3).map((tag) => (
              <Badge key={tag.id} variant="neutral">
                #{tag.name}
              </Badge>
            ))}
            {note.tags.length > 3 && (
              <span className="text-xs text-muted">+{note.tags.length - 3}</span>
            )}
          </div>
        )}
      </button>
      {(hasSelectionControl || hasMoreActions) && (
        <div className="absolute top-2 right-2 flex items-center gap-0.5">
          {renderSelectionControl()}
          {renderMoreActions()}
        </div>
      )}
    </article>,
  );
}
