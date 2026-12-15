import {
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Highlighter,
  LocateFixed,
  Maximize2,
  Network,
  PanelRightOpen,
  Plus,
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
} from "react";
import { cn } from "../../shared/ui";
import type { MindmapNodeLayout } from "./model/mindmap-layout";
import { looksLikeMarkdownOutline } from "./model/mindmap-ops";
import {
  MINDMAP_HIGHLIGHT_STRIPE_MAP,
  type MindmapCardPreview,
  type MindmapLayoutDirection,
  type MindmapNodeSize,
} from "./model/mindmap-types";

/** What the keyboard asked for next when a node edit was committed. */
export type MindmapEditFollowUp = "sibling" | "child" | "parent";

export type NativeMindmapNodeViewProps = {
  mindmapId: string;
  layoutDirection: MindmapLayoutDirection;
  nodeLayout: MindmapNodeLayout;
  hasChildren: boolean;
  collapsedCount: number;
  cardPreview?: MindmapCardPreview | null;
  isSelected: boolean;
  isEditing: boolean;
  initialEditText?: string | null;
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
  onFocusMindmap?: () => void;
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
  isSelected,
  isEditing,
  initialEditText,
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
  onFocusMindmap,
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
  const highlightTone = node.highlightColor ?? cardPreview?.highlightColor;
  const highlightColors = highlightTone ? MINDMAP_HIGHLIGHT_STRIPE_MAP[highlightTone] : null;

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

  const surfaceStyle = isLinkedCard
    ? {
        backgroundColor: highlightColors?.fill ?? undefined,
        borderColor: isSelected || isDropTarget ? undefined : highlightColors?.border ?? undefined,
      }
    : isRoot
      ? {
          backgroundColor: palette.fill,
          borderColor: palette.stroke,
        }
      : isMainBranch
        ? {
            borderColor: isSelected || isDropTarget ? undefined : palette.border,
          }
        : undefined;

  const displayTitle = isLinkedCard
    ? cardPreview?.title?.trim() || node.text.trim() || "Linked Card"
    : node.text.trim() || (isRoot ? "Central Topic" : "Topic");

  const handlePositionClass =
    growthEdge === "bottom"
      ? "left-1/2 top-full mt-1 -translate-x-1/2"
      : growthEdge === "left"
        ? "right-full top-1/2 mr-1.5 -translate-y-1/2"
        : "left-full top-1/2 ml-1.5 -translate-y-1/2";

  return (
    <div
      ref={rootRef}
      role="treeitem"
      tabIndex={isSelected ? 0 : -1}
      aria-selected={isSelected}
      aria-expanded={hasChildren ? !node.collapsed : undefined}
      data-mindmap-id={mindmapId}
      data-mindmap-node-id={node.id}
      data-mindmap-depth={depth}
      data-mindmap-selected={isSelected ? "true" : undefined}
      style={{
        position: "absolute",
        left: x,
        top: y,
        minWidth: isLinkedCard ? 200 : isRoot ? 160 : isMainBranch ? 130 : 110,
        maxWidth: isLinkedCard ? 270 : isRoot ? 280 : 260,
        width: isEditing ? Math.max(width, 160) : undefined,
        ...surfaceStyle,
      }}
      className={cn(
        "group pointer-events-auto select-none transition-colors duration-100 focus:outline-none",
        isRoot && "rounded-xl border-2 px-4 py-2.5 text-center text-base font-semibold text-ink",
        !isRoot && isMainBranch && !isLinkedCard && "relative rounded-lg border bg-surface px-3 py-2 text-nav font-medium text-ink",
        !isRoot && !isMainBranch && !isLinkedCard && "rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-ink",
        isLinkedCard && "relative rounded-lg border border-line bg-surface px-3 py-2 text-left text-sm text-ink",
        isSelected && "ring-2 ring-accent ring-offset-1 ring-offset-canvas",
        isDropTarget && "border-accent bg-tint ring-2 ring-accent",
        isDragging && "opacity-50",
        !isEditing && !readOnly && "cursor-grab active:cursor-grabbing",
      )}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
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
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-2xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
              onClick={(e) => {
                e.stopPropagation();
                onCycleLayout();
              }}
            >
              <Network className="size-3" />
              <span>{LAYOUT_LABELS[layoutDirection]}</span>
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
          {onFocusMindmap && (
            <button
              type="button"
              title="Focus Mindmap"
              aria-label="Focus Mindmap"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-accent"
              onClick={(e) => {
                e.stopPropagation();
                onFocusMindmap();
              }}
            >
              <Maximize2 className="size-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Main branch colored accent bar */}
      {isMainBranch && !isLinkedCard && (
        <span
          aria-hidden="true"
          style={{ backgroundColor: palette.stroke }}
          className={cn(
            "pointer-events-none absolute rounded-full",
            layoutDirection === "down"
              ? "inset-x-2 top-0.5 h-0.5"
              : "inset-y-1.5 left-0.5 w-0.5",
          )}
        />
      )}

      {/* Linked card / PDF highlight left stripe */}
      {isLinkedCard && highlightColors && (
        <span
          aria-hidden="true"
          style={{ backgroundColor: highlightColors.stripe }}
          className="pointer-events-none absolute inset-y-1 left-0.5 w-1 rounded-full"
        />
      )}

      {/* Body content: inline editor vs card preview vs text label */}
      {isEditing ? (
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
      ) : isLinkedCard ? (
        <div className={cn("grid gap-1", highlightColors && "pl-1.5")}>
          <div className="flex items-start justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <CardKindGlyph kind={cardPreview?.kind} />
              <span className="line-clamp-2 break-words text-sm font-medium leading-snug text-ink">
                {displayTitle}
              </span>
            </div>
            {(onOpenCard || (onLocateCardInPdf && cardPreview?.sourceLocationLabel)) && (
              <div
                className={cn(
                  "flex shrink-0 items-center gap-0.5 transition-opacity",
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
          </div>
          {cardPreview?.excerpt && (
            <p className="line-clamp-2 break-words text-xs leading-snug text-muted">
              {cardPreview.excerpt}
            </p>
          )}
          {(cardPreview?.sourceLocationLabel || (cardPreview?.tags && cardPreview.tags.length > 0)) && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {cardPreview?.sourceLocationLabel && (
                <span className="inline-flex items-center rounded bg-tint px-1.5 py-0.5 text-2xs font-medium text-muted">
                  {cardPreview.sourceLocationLabel}
                </span>
              )}
              {cardPreview?.tags?.slice(0, 2).map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded border border-line bg-surface px-1 py-0.5 text-2xs text-muted"
                >
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="whitespace-pre-wrap break-words leading-snug">{displayTitle}</div>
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
