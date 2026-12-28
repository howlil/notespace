import {
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  HelpCircle,
  Highlighter,
  LocateFixed,
  Network,
  PanelRightOpen,
  Plus,
  StickyNote,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { cn, type FloatingAnchorRect } from "../../shared/ui";
import type { MindmapNodeLayout } from "./model/mindmap-layout";
import { looksLikeMarkdownOutline } from "./model/mindmap-ops";
import {
  type MindmapCardPreview,
  type MindmapCardRenderOptions,
  type MindmapLayoutDirection,
  type MindmapNodeSize,
} from "./model/mindmap-types";

/** What the keyboard asked for next when a node edit was committed. */
export type MindmapEditFollowUp = "sibling" | "child" | "parent" | "note";

export type NativeMindmapNodeViewProps = {
  mindmapId: string;
  layoutDirection: MindmapLayoutDirection;
  nodeLayout: MindmapNodeLayout;
  hasChildren: boolean;
  collapsedCount: number;
  cardPreview?: MindmapCardPreview | null;
  renderCardBody?: (noteId: string, options: MindmapCardRenderOptions) => ReactNode;
  isSelected: boolean;
  isEditing: boolean;
  initialEditText?: string | null;
  editActivationPoint?: { clientX: number; clientY: number } | null;
  isDragging: boolean;
  isDropTarget: boolean;
  readOnly?: boolean;
  onMeasure?: (nodeId: string, size: MindmapNodeSize) => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onDoubleClick: (event: MouseEvent<HTMLDivElement>) => void;
  onContextMenu: (event: MouseEvent<HTMLDivElement>) => void;
  onCommitEdit: (text: string, then?: MindmapEditFollowUp) => void;
  onCancelEdit: () => void;
  onPasteMarkdownOutline: (markdown: string) => void;
  onAddChild: () => void;
  onToggleCollapse: () => void;
  onCycleLayout?: () => void;
  onCopyMarkdown?: () => void;
  onShowShortcuts?: (anchor: FloatingAnchorRect) => void;
  isNoteOpen?: boolean;
  onOpenHiddenNote?: (anchor: FloatingAnchorRect) => void;
  onOpenCard?: (noteId: string) => void;
  onLocateCardInPdf?: (noteId: string) => void;
};

const LAYOUT_LABELS: Record<MindmapLayoutDirection, string> = {
  right: "Right",
  balanced: "Balanced",
  left: "Left",
  down: "Down",
};

function CardKindGlyph({ kind }: { kind?: MindmapCardPreview["kind"] }) {
  if (kind === "highlight") return <Highlighter className="size-3 shrink-0 text-muted" aria-hidden="true" />;
  if (kind === "source") return <BookOpen className="size-3 shrink-0 text-muted" aria-hidden="true" />;
  if (kind === "journal") return <Calendar className="size-3 shrink-0 text-muted" aria-hidden="true" />;
  return <FileText className="size-3 shrink-0 text-muted" aria-hidden="true" />;
}

export function NativeMindmapNodeView({
  mindmapId,
  layoutDirection,
  nodeLayout,
  hasChildren,
  collapsedCount,
  cardPreview,
  renderCardBody,
  isSelected,
  isEditing,
  initialEditText,
  editActivationPoint,
  isDragging,
  isDropTarget,
  readOnly = false,
  onMeasure,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  onCommitEdit,
  onCancelEdit,
  onPasteMarkdownOutline,
  onAddChild,
  onToggleCollapse,
  onCycleLayout,
  onCopyMarkdown,
  onShowShortcuts,
  isNoteOpen = false,
  onOpenHiddenNote,
  onOpenCard,
  onLocateCardInPdf,
}: NativeMindmapNodeViewProps) {
  const { node, depth, side, x, y, width, palette } = nodeLayout;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const committedRef = useRef(false);
  const [draft, setDraft] = useState(node.text);
  const [hovered, setHovered] = useState(false);

  const isRoot = depth === 0;
  const isMainBranch = depth === 1;
  const isLinkedCard = Boolean(node.noteId);
  const hasHiddenNote = !isLinkedCard && Boolean(node.note && node.note.trim().length > 0);
  const highlightTone = node.highlightColor ?? cardPreview?.highlightColor;
  const isHighlightCard = cardPreview?.kind === "highlight" || Boolean(node.highlightColor);
  const resolvedHighlightTone = isHighlightCard ? (highlightTone ?? "yellow") : undefined;

  // Report live DOM dimensions back to layout engine for overlap-free dynamic reflow.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !onMeasure || typeof ResizeObserver === "undefined") return;
    const reportSize = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w > 0 && h > 0) {
        onMeasure(node.id, { width: w, height: h });
      }
    };
    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [node.id, onMeasure]);

  // Sync draft and auto-focus textarea whenever editing begins.
  useEffect(() => {
    if (!isEditing) return;
    committedRef.current = false;
    const startingText = initialEditText !== undefined && initialEditText !== null ? initialEditText : node.text;
    setDraft(startingText);
    const frame = requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      if (initialEditText !== undefined && initialEditText !== null) {
        ta.setSelectionRange(startingText.length, startingText.length);
      } else {
        ta.select();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [isEditing, initialEditText, node.text]);

  // Auto-grow textarea height smoothly while editing.
  useLayoutEffect(() => {
    if (!isEditing) return;
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight}px`;
  }, [isEditing, draft]);

  const finishCommit = (then?: MindmapEditFollowUp) => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommitEdit(draft, then);
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    // While an input method is composing, Enter, Tab and Escape belong to it.
    if (event.nativeEvent.isComposing) return;
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.key.toLowerCase() === "n" || event.code === "KeyN")
    ) {
      event.preventDefault();
      finishCommit("note");
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      finishCommit(draft.trim() ? "sibling" : undefined);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      finishCommit(event.shiftKey ? "parent" : "child");
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      // Leaving the editor keeps what was typed; an untouched blank node keeps its placeholder.
      if (draft.trim()) {
        finishCommit();
        return;
      }
      committedRef.current = true;
      onCancelEdit();
    }
  };

  const handleTextareaPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = event.clipboardData?.getData("text/plain") ?? "";
    if (!looksLikeMarkdownOutline(pasted)) return;
    event.preventDefault();
    event.stopPropagation();
    committedRef.current = true;
    if (draft !== node.text) {
      onCommitEdit(draft);
    } else {
      onCancelEdit();
    }
    onPasteMarkdownOutline(pasted);
  };

  const growthEdge: "left" | "right" | "bottom" =
    layoutDirection === "down"
      ? "bottom"
      : side === "left" || (isRoot && layoutDirection === "left")
        ? "left"
        : "right";

  const showControls = !readOnly && !isEditing && (hovered || isSelected);
  const showRootPill = isRoot && showControls;

  const displayTitle = isLinkedCard
    ? cardPreview?.title?.trim() || node.text.trim() || "Linked Card"
    : node.text.trim() || (isRoot ? "Central Topic" : "Topic");

  const handlePositionClass =
    growthEdge === "bottom"
      ? "left-1/2 top-full mt-1 -translate-x-1/2"
      : growthEdge === "left"
        ? "right-full top-1/2 mr-1.5 -translate-y-1/2"
        : "left-full top-1/2 ml-1.5 -translate-y-1/2";

  const isEditingLinkedCard = isLinkedCard && isEditing && Boolean(renderCardBody);

  return (
    <div
      ref={rootRef}
      role="treeitem"
      tabIndex={isSelected ? 0 : -1}
      aria-selected={isSelected}
      aria-expanded={hasChildren ? !node.collapsed : undefined}
      data-mindmap-id={mindmapId}
      data-mindmap-node-id={node.id}
      data-mindmap-note-id={node.noteId || undefined}
      data-mindmap-depth={depth}
      data-mindmap-selected={isSelected ? "true" : undefined}
      data-note-editing={isEditingLinkedCard ? "true" : undefined}
      data-highlight-card-tone={isLinkedCard ? resolvedHighlightTone : undefined}
      style={{
        position: "absolute",
        left: x,
        top: y,
        minWidth: isLinkedCard ? 320 : isRoot ? 160 : isMainBranch ? 130 : 110,
        maxWidth: isLinkedCard ? 320 : isRoot ? 280 : 260,
        minHeight: isLinkedCard && !isHighlightCard ? 180 : undefined,
        width: isLinkedCard ? 320 : isEditing ? Math.max(width, 160) : undefined,
      }}
      className={cn(
        "group pointer-events-auto transition-colors duration-100 focus:outline-none",
        !isEditingLinkedCard && "select-none",
        isRoot && "rounded-md bg-transparent px-2 py-1 text-center text-base font-semibold text-ink",
        !isRoot && isMainBranch && !isLinkedCard && "relative rounded-md bg-transparent px-2 py-1 text-nav font-medium text-ink",
        !isRoot && !isMainBranch && !isLinkedCard && "rounded-md bg-transparent px-2 py-0.5 text-sm text-ink",
        isLinkedCard && "relative overflow-visible rounded-lg border border-line bg-surface text-left text-ink",
        (isSelected || isEditingLinkedCard) && (isLinkedCard ? "border-accent/70" : "bg-tint/80"),
        isDropTarget && "border-accent bg-tint",
        isDragging && "opacity-50",
        !isEditing && !readOnly && "cursor-grab active:cursor-grabbing",
      )}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={onPointerDown}
      onPointerMove={isEditingLinkedCard ? (event) => event.stopPropagation() : undefined}
      onPointerUp={isEditingLinkedCard ? (event) => event.stopPropagation() : undefined}
      onMouseDown={(event) => {
        if (isEditingLinkedCard || !isEditing) event.stopPropagation();
      }}
      onDoubleClick={isEditingLinkedCard ? (event) => event.stopPropagation() : onDoubleClick}
      onDragStart={isEditingLinkedCard ? (event) => event.stopPropagation() : undefined}
      onDragOver={isEditingLinkedCard ? (event) => event.stopPropagation() : undefined}
      onDrop={isEditingLinkedCard ? (event) => event.stopPropagation() : undefined}
      onWheel={isEditingLinkedCard ? (event) => event.stopPropagation() : undefined}
      onKeyDown={isEditingLinkedCard ? (event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          onCancelEdit();
        }
      } : undefined}
      onContextMenu={onContextMenu}
    >
      {/* Floating Root Action Pill */}
      {showRootPill && (
        <div
          className="absolute bottom-full left-1/2 z-10 mb-2 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 text-ink"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title="Add child (Tab)"
            aria-label="Add child"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={(e) => {
              e.stopPropagation();
              onAddChild();
            }}
          >
            <Plus className="size-3.5" />
          </button>
          {onCycleLayout && (
            <button
              type="button"
              title={`Layout: ${LAYOUT_LABELS[layoutDirection]} (click to cycle)`}
              aria-label={`Change mindmap layout (${LAYOUT_LABELS[layoutDirection]})`}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
              onClick={(e) => {
                e.stopPropagation();
                onCycleLayout();
              }}
            >
              <Network className="size-3.5" aria-hidden="true" />
            </button>
          )}
          {onCopyMarkdown && (
            <button
              type="button"
              title="Copy as Markdown"
              aria-label="Copy as Markdown"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
              onClick={(e) => {
                e.stopPropagation();
                onCopyMarkdown();
              }}
            >
              <Copy className="size-3.5" />
            </button>
          )}
          {onShowShortcuts && (
            <button
              type="button"
              title="Keyboard shortcuts"
              aria-label="Mindmap keyboard shortcuts"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onShowShortcuts({ top: rect.top, bottom: rect.bottom, left: rect.left });
              }}
            >
              <HelpCircle className="size-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Body content: inline editor vs full linked card (read/edit) vs text label */}
      {isEditing && !isLinkedCard ? (
        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          aria-label="Mindmap node text"
          className={cn(
            "block w-full resize-none bg-transparent text-ink outline-none placeholder:text-muted",
            isRoot && "text-center font-semibold",
          )}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleTextareaKeyDown}
          onPaste={handleTextareaPaste}
          onBlur={() => finishCommit()}
        />
      ) : isLinkedCard ? (() => {
        const renderedCardBody = node.noteId && renderCardBody
          ? renderCardBody(node.noteId, {
              editing: isEditing,
              activationPoint: isEditing ? editActivationPoint : null,
              onEscapeEdit: onCancelEdit,
            })
          : null;
        return (
          <div className="relative">
            {!isEditing && (onOpenCard || (onLocateCardInPdf && cardPreview?.sourceLocationLabel)) && (
              <div
                className={cn(
                  "absolute top-1.5 right-1.5 z-10 flex shrink-0 items-center gap-0.5 rounded-md border border-line bg-surface p-0.5 transition-opacity",
                  hovered || isSelected ? "opacity-100" : "opacity-0",
                )}
                onPointerDown={(e) => e.stopPropagation()}
              >
                {onLocateCardInPdf && cardPreview?.sourceLocationLabel && node.noteId && (
                  <button
                    type="button"
                    title={`Locate in PDF (${cardPreview.sourceLocationLabel})`}
                    aria-label="Locate in PDF"
                    className="inline-flex size-5 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-accent"
                    onClick={(e) => {
                      e.stopPropagation();
                      onLocateCardInPdf(node.noteId!);
                    }}
                  >
                    <LocateFixed className="size-3" />
                  </button>
                )}
                {onOpenCard && node.noteId && (
                  <button
                    type="button"
                    title="Open in Side Cards"
                    aria-label="Open in Side Cards"
                    className="inline-flex size-5 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-accent"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenCard(node.noteId!);
                    }}
                  >
                    <PanelRightOpen className="size-3" />
                  </button>
                )}
              </div>
            )}
            {renderedCardBody ? (
              isEditing ? (
                <div className="overflow-visible">
                  {renderedCardBody}
                </div>
              ) : (
                <div
                  className="no-scrollbar max-h-[558px] overflow-y-auto overscroll-contain"
                  onWheel={(e) => {
                    const el = e.currentTarget;
                    if (el.scrollHeight > el.clientHeight) {
                      e.stopPropagation();
                    }
                  }}
                >
                  {renderedCardBody}
                </div>
              )
            ) : (
              <div className="grid gap-1 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-1.5 pr-10">
                  <CardKindGlyph kind={cardPreview?.kind} />
                  <span className="line-clamp-2 break-words text-sm font-medium leading-snug text-ink">
                    {displayTitle}
                  </span>
                </div>
                {cardPreview?.excerpt && (
                  <p className="line-clamp-4 break-words text-xs leading-relaxed text-muted">
                    {cardPreview.excerpt}
                  </p>
                )}
              </div>
            )}
            {(cardPreview?.sourceTitle || cardPreview?.sourceLocationLabel) && (
              <div className="flex items-center justify-between gap-2 border-t border-line/50 px-3.5 py-1.5 text-2xs text-muted">
                <button
                  type="button"
                  disabled={!onLocateCardInPdf || !node.noteId}
                  className={cn(
                    "inline-flex min-w-0 items-center gap-1.5 text-left text-2xs text-muted transition-colors disabled:cursor-default disabled:opacity-100",
                    onLocateCardInPdf && node.noteId && "cursor-pointer hover:text-ink",
                  )}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    if (!onLocateCardInPdf || !node.noteId) return;
                    e.stopPropagation();
                    onLocateCardInPdf(node.noteId);
                  }}
                >
                  <BookOpen className="size-3 shrink-0 opacity-70" aria-hidden="true" />
                  <span className="truncate">{cardPreview?.sourceTitle || "Source"}</span>
                </button>
                {cardPreview?.sourceLocationLabel && (
                  <span className="shrink-0 font-mono text-2xs tabular-nums text-muted/85">
                    {cardPreview.sourceLocationLabel}
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })() : (
        <div className="flex items-start gap-1.5">
          <div className={cn("min-w-0 flex-1 whitespace-pre-wrap break-words leading-snug", isRoot && "text-center")}>
            {displayTitle}
          </div>
          {hasHiddenNote && (
            <button
              type="button"
              title="Open hidden note (Alt+N)"
              aria-label="Open hidden note"
              aria-expanded={isNoteOpen}
              data-mindmap-note-indicator="true"
              className={cn(
                "mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-accent",
                isNoteOpen && "bg-tint text-accent",
              )}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onOpenHiddenNote?.({ top: rect.top, bottom: rect.bottom, left: rect.left });
              }}
            >
              <StickyNote className="size-3" />
            </button>
          )}
        </div>
      )}

      {/* Collapse count pill badge (always visible when collapsed) OR hover quick controls (+ / collapse) */}
      {(collapsedCount > 0 || showControls) && (
        <div
          className={cn(
            "absolute z-10 flex items-center gap-1",
            growthEdge === "bottom" && "flex-row",
            handlePositionClass,
          )}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {collapsedCount > 0 ? (
            <button
              type="button"
              title={`Expand ${collapsedCount} hidden node${collapsedCount === 1 ? "" : "s"}`}
              aria-label={`Expand ${collapsedCount} hidden nodes`}
              style={{
                backgroundColor: palette.fill,
                borderColor: palette.stroke,
                color: palette.stroke,
              }}
              className="inline-flex h-5 min-w-5 items-center justify-center rounded-full border px-1.5 text-2xs font-semibold transition-opacity hover:opacity-85"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse();
              }}
            >
              +{collapsedCount}
            </button>
          ) : (
            <>
              {hasChildren && (
                <button
                  type="button"
                  title="Collapse branch (Space)"
                  aria-label="Collapse branch"
                  className="inline-flex size-5 items-center justify-center rounded-full border border-line bg-surface text-muted transition-colors hover:border-accent hover:bg-tint hover:text-accent"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCollapse();
                  }}
                >
                  {growthEdge === "bottom" ? (
                    <ChevronDown className="size-3" />
                  ) : growthEdge === "left" ? (
                    <ChevronRight className="size-3" />
                  ) : (
                    <ChevronLeft className="size-3" />
                  )}
                </button>
              )}
              {!isLinkedCard && !hasHiddenNote && onOpenHiddenNote && (
                <button
                  type="button"
                  title="Add hidden note (Alt+N)"
                  aria-label="Add hidden note"
                  className="inline-flex size-5 items-center justify-center rounded-full border border-line bg-surface text-muted transition-colors hover:border-accent hover:bg-tint hover:text-accent"
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    onOpenHiddenNote({ top: rect.top, bottom: rect.bottom, left: rect.left });
                  }}
                >
                  <StickyNote className="size-2.5" />
                </button>
              )}
              <button
                type="button"
                title="Add child (Tab)"
                aria-label="Add child node"
                className="inline-flex size-5 items-center justify-center rounded-full border border-line bg-surface text-muted transition-colors hover:border-accent hover:bg-tint hover:text-accent"
                onClick={(e) => {
                  e.stopPropagation();
                  onAddChild();
                }}
              >
                <Plus className="size-3" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
