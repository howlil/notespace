import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  BookmarkPlus,
  Clock,
  ExternalLink,
  FilePlus2,
  GitBranch,
  ListChecks,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Sparkles,
  Trash2,
} from "lucide-react";
import { NOTE_HIGHLIGHT_TONES, type NoteHighlightTone } from "../../../entities/note";
import { notifyEntityEvent } from "../../../platform/api/library-invalidation";
import { getNote, type Note, type NoteBacklinkInfo } from "../../../platform/api/note-api";
import { uploadNoteMediaAsset } from "../../../platform/api/media-asset-api";
import {
  createNoteHighlight,
  deleteNoteHighlight,
  listNoteHighlights,
  updateNoteHighlight,
  type NoteHighlight as ApiNoteHighlight,
  type NoteHighlightKind,
} from "../../../platform/api/note-highlight-api";
import { AnchoredPopover, Button, IconButton, Input, MenuDivider, MenuItem, cn } from "../../../shared/ui";
import {
  emitHighlightSyncEvent,
  hydrateHighlightTones,
  subscribeHighlightSync,
} from "../store/highlight-sync";
import { AudioPlayerBar } from "../blocks/MediaPlayerControls";
import { NoteTranscriptPanel } from "./NoteTranscriptPanel";
import { PdfInteractiveReader } from "./PdfInteractiveReader";
import {
  extractAnnotationFromHighlightSummary,
  formatHighlightsAsRecallToggles,
  formatHighlightsForNotes,
  updateHighlightNoteAnnotation,
} from "../model/pdf/highlight-annotation";
import {
  markdownToNoteDocument,
  noteDocumentToMarkdown,
} from "../model/doc/note-markdown-codec";
import {
  PDF_HIGHLIGHT_SWATCHES,
  createOptimisticHighlightId,
  isOptimisticHighlightId,
  type NormalizedRect,
  type NoteHighlight as PdfReaderHighlight,
} from "../model/pdf/pdf-geometry";
import { PDF_STUDY_COLOR_MEANINGS } from "../model/pdf/pdf-study-presets";
import {
  formatTimestamp,
  parseTimestampSeconds,
  type NoteMediaItem,
} from "../model/doc/note-media";
import type { SideCardOpenOptions } from "../surfaces/note-surface-actions";
import { useSharedNoteStore } from "../store/use-note-store";

export type SourceHighlightsMindmapInput = {
  sourceNoteId: string;
  sourceTitle: string;
  highlights: Array<{
    highlightNoteId: string;
    quote: string;
    annotation?: string;
    page?: number;
    color?: NoteHighlightTone;
  }>;
  groupBy?: "page" | "color" | "flat";
};

export type NoteSourcePanelProps = {
  sourceNoteId: string;
  sourceTitle: string;
  media: NoteMediaItem;
  initialPage?: number;
  initialHighlightId?: string | null;
  initialTimestamp?: number;
  locateToken?: number;
  compact?: boolean;
  /** "split" renders Heptabase full-height split PDF workspace (reader left, collapsible Highlights/Notes right). */
  layout?: "stacked" | "split";
  /** Optional left slot merged into the single unified 40px top bar in split layout. */
  headerLeftSlot?: ReactNode;
  /** Optional right slot merged into the single unified 40px top bar in split layout. */
  headerRightSlot?: ReactNode;
  /** Optional Notes slot rendered inside the right pane ("split") or as a "Notes" tab ("compact"). */
  notesSlot?: ReactNode;
  /** Optional embedded AI slot rendered as an "AI" tab in the right pane ("split") scoped to this PDF. */
  aiSlot?: ReactNode;
  /** Optional callback when the user clicks "Ask AI" on a PDF text selection or highlight. */
  onAskAIFromSelection?: (quote: string, page: number) => void;
  /** Optional callback whenever the active PDF reading page changes. */
  onActivePageChange?: (page: number) => void;
  highlights: NoteBacklinkInfo[];
  onHighlightCreated: (note: Note) => void;
  onHighlightDeleted?: (highlightId: string) => void;
  onOpenCard: (noteId: string) => void;
  onOpenInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onPlaceNote?: (noteId: string, options?: { clientPoint?: { x: number; y: number } }) => void;
  onPlaceOnWorkspace?: (noteId: string) => void;
  /** Appends formatted Markdown highlights into the source card's Notes body. */
  onInsertHighlightsToNotes?: (markdown: string) => void;
  /** Creates a Native Mindmap on the active Whiteboard Canvas from these highlights. */
  onCreateMindmapFromHighlights?: (input: SourceHighlightsMindmapInput) => void;
};

type DisplayHighlight = {
  key: string;
  highlightId?: string;
  noteId: string;
  kind?: NoteHighlightKind;
  color?: NoteHighlightTone;
  label: string;
  annotation?: string;
  excerpt?: string;
  cropAssetSrc?: string;
  page?: number;
  timestampSeconds?: number;
};

type CompactPdfTab = "reader" | "highlights" | "notes";
type SplitPdfTab = "highlights" | "notes" | "ai";
type HighlightGroupMode = "page" | "color";

const PDF_SPLIT_WIDTH_STORAGE_KEY = "notespace-pdf-split-width";
const PDF_SPLIT_MIN_WIDTH = 340;
const PDF_SPLIT_MAX_WIDTH = 560;
const PDF_SPLIT_DEFAULT_WIDTH = 360;
const PDF_READER_SYNC_ORIGIN = "pdf-interactive-reader";

function clampPdfSplitWidth(width: number): number {
  if (!Number.isFinite(width)) return PDF_SPLIT_DEFAULT_WIDTH;
  return Math.round(Math.min(PDF_SPLIT_MAX_WIDTH, Math.max(PDF_SPLIT_MIN_WIDTH, width)));
}

function readSavedPdfSplitWidth(): number {
  if (typeof window === "undefined") return PDF_SPLIT_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(PDF_SPLIT_WIDTH_STORAGE_KEY);
    if (!raw) return PDF_SPLIT_DEFAULT_WIDTH;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? clampPdfSplitWidth(parsed) : PDF_SPLIT_DEFAULT_WIDTH;
  } catch {
    return PDF_SPLIT_DEFAULT_WIDTH;
  }
}

function savePdfSplitWidth(width: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PDF_SPLIT_WIDTH_STORAGE_KEY, String(clampPdfSplitWidth(width)));
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
}

function applyAnnotationToHighlightExcerpt(item: ApiNoteHighlight, nextAnnotation: string): string {
  const trimmed = nextAnnotation.trim();
  const leading = item.kind === "area" ? "Area highlight" : item.quote.trim();
  return [leading, trimmed].filter(Boolean).join("\n\n");
}

function parseLocateTargetFromBacklink(backlink: NoteBacklinkInfo): { page?: number; timestampSeconds?: number } {
  const combined = `${backlink.label} ${backlink.excerpt ?? ""}`;
  const pageMatch = /\bp\.\s*(\d+)\b/i.exec(combined);
  if (pageMatch) {
    const page = Number.parseInt(pageMatch[1], 10);
    if (Number.isFinite(page) && page > 0) return { page };
  }
  const tsMatch = /\b(\d{1,2}:\d{2}(?::\d{2})?)\b/.exec(combined);
  if (tsMatch) {
    const secs = parseTimestampSeconds(tsMatch[1]);
    if (secs !== null) return { timestampSeconds: secs };
  }
  return {};
}

const INTERACTIVE_HIGHLIGHT_TARGET = "button, input, textarea, a, [role='menu'], [role='menuitem']";

type HighlightListItemProps = {
  highlight: DisplayHighlight;
  itemRef?: (el: HTMLDivElement | null) => void;
  compact: boolean;
  isSplit: boolean;
  canLocate: boolean;
  isLocated: boolean;
  allowNotes: boolean;
  isEditingNote: boolean;
  editingAnnotationDraft: string;
  isSavingNote: boolean;
  isDeleting: boolean;
  menuOpen: boolean;
  canDragToCanvas: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onLocate: (highlight: DisplayHighlight) => void;
  onStartEditNote: (highlight: DisplayHighlight) => void;
  onChangeAnnotationDraft: (value: string) => void;
  onCancelEditNote: () => void;
  onSaveEditNote: (highlight: DisplayHighlight) => void;
  onPlaceCard?: (noteId: string) => void;
  onOpenCard: (noteId: string) => void;
  onInsertToNotes?: (highlight: DisplayHighlight) => void;
  onInsertRecallToggle?: (highlight: DisplayHighlight) => void;
  onDeleteHighlight: (highlightId: string) => Promise<void>;
  onCardPointerDown?: (
    event: ReactPointerEvent<HTMLElement>,
    noteId: string,
    label: string,
    onDragStart: () => void,
    onDragFinish: (didDrag: boolean) => void,
  ) => void;
};

const HighlightListItem = memo(function HighlightListItem({
  highlight,
  itemRef,
  compact,
  isSplit,
  canLocate,
  isLocated,
  allowNotes,
  isEditingNote,
  editingAnnotationDraft,
  isSavingNote,
  isDeleting,
  menuOpen,
  canDragToCanvas,
  onToggleMenu,
  onCloseMenu,
  onLocate,
  onStartEditNote,
  onChangeAnnotationDraft,
  onCancelEditNote,
  onSaveEditNote,
  onPlaceCard,
  onOpenCard,
  onInsertToNotes,
  onInsertRecallToggle,
  onDeleteHighlight,
  onCardPointerDown,
}: HighlightListItemProps) {
  const menuAnchorRef = useRef<HTMLButtonElement>(null);
  const annotationTextareaRef = useRef<HTMLTextAreaElement>(null);
  const didDragRef = useRef(false);
  const [expandedQuote, setExpandedQuote] = useState(false);
  const locationBadge = highlight.page !== undefined
    ? `Page ${highlight.page}`
    : highlight.timestampSeconds !== undefined
      ? formatTimestamp(highlight.timestampSeconds)
      : null;
  const swatch = highlight.color ? PDF_HIGHLIGHT_SWATCHES[highlight.color] : null;
  const studyMeaning = highlight.color ? PDF_STUDY_COLOR_MEANINGS[highlight.color] : null;
  const metaLabel = [locationBadge, studyMeaning].filter(Boolean).join(" · ");
  const isLongQuote = !highlight.cropAssetSrc && highlight.label.length > 180;

  const trimmedInitialAnnotation = (highlight.annotation ?? "").trim();
  const isAnnotationUnchanged = editingAnnotationDraft.trim() === trimmedInitialAnnotation;

  useEffect(() => {
    if (!isEditingNote) return;
    const el = annotationTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [editingAnnotationDraft, isEditingNote]);

  const menuHeight = 40
    + (onInsertToNotes ? 34 : 0)
    + (onInsertRecallToggle ? 34 : 0)
    + (highlight.highlightId ? 38 : 0);

  return (
    <div
      ref={itemRef}
      tabIndex={canLocate ? 0 : undefined}
      data-highlight-card-tone={highlight.color}
      onPointerDown={(event) => {
        didDragRef.current = false;
        if (!onCardPointerDown) return;
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_HIGHLIGHT_TARGET)) {
          return;
        }
        onCardPointerDown(
          event,
          highlight.noteId,
          highlight.label,
          () => {
            didDragRef.current = true;
          },
          (didDrag) => {
            if (!didDrag) return;
            window.setTimeout(() => {
              didDragRef.current = false;
            }, 0);
          },
        );
      }}
      onClick={(event) => {
        if (didDragRef.current) {
          didDragRef.current = false;
          return;
        }
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_HIGHLIGHT_TARGET)) {
          return;
        }
        if (canLocate) {
          onLocate(highlight);
        }
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || !canLocate) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onLocate(highlight);
        }
      }}
      className={cn(
        "group relative rounded-lg border bg-surface transition-colors hover:border-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        compact || isSplit ? "px-3 py-2.5" : "px-3.5 py-3",
        (canLocate || canDragToCanvas) && "cursor-pointer",
        canDragToCanvas && !isEditingNote && "select-none",
        isLocated ? "border-accent/60" : "border-line/80",
      )}
    >
      <div className="min-w-0">
        {highlight.cropAssetSrc ? (
          <img
            src={highlight.cropAssetSrc}
            alt={highlight.label}
            className="max-h-32 rounded-md border border-line/70 object-contain"
          />
        ) : (
          <>
            <p
              className={cn(
                "m-0 text-nav leading-relaxed font-normal text-ink",
                !expandedQuote && "line-clamp-4",
              )}
            >
              {highlight.label}
            </p>
            {isLongQuote && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  setExpandedQuote((prev) => !prev);
                }}
                className="mt-1 inline-block text-2xs font-medium text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {expandedQuote ? "Show less" : "Show more"}
              </button>
            )}
          </>
        )}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {swatch && (
            <span
              className="size-2 shrink-0 rounded-full border"
              style={{ backgroundColor: swatch.swatch, borderColor: swatch.border }}
              aria-hidden="true"
            />
          )}
          {metaLabel && (
            <span className="truncate text-2xs font-medium tabular-nums text-muted">
              {metaLabel}
            </span>
          )}
        </div>

        <div
          className={cn(
            "flex shrink-0 items-center gap-0.5 transition-opacity",
            menuOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          {onPlaceCard && (
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              aria-label="Place highlight on Canvas"
              title="Add to Whiteboard"
              onClick={(event) => {
                event.stopPropagation();
                onPlaceCard(highlight.noteId);
              }}
            >
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </IconButton>
          )}
          {highlight.highlightId && !isOptimisticHighlightId(highlight.highlightId) && (
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              disabled={isDeleting}
              aria-label="Delete highlight"
              title="Delete highlight"
              className="hover:text-danger"
              onClick={(event) => {
                event.stopPropagation();
                const targetId = highlight.highlightId;
                if (targetId) {
                  void onDeleteHighlight(targetId).catch(() => undefined);
                }
              }}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </IconButton>
          )}
          <IconButton
            ref={menuAnchorRef}
            type="button"
            variant="ghost"
            size="xs"
            active={menuOpen}
            aria-label="Highlight actions"
            title="Highlight actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              event.stopPropagation();
              onToggleMenu();
            }}
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
          </IconButton>
          <AnchoredPopover
            open={menuOpen}
            anchorRef={menuAnchorRef}
            onClose={onCloseMenu}
            width={184}
            height={menuHeight}
            horizontalAlignment="end"
            role="menu"
            aria-label="Highlight actions"
            className="p-1"
          >
            <div className="grid gap-0.5">
              <MenuItem
                icon={<ExternalLink size={13} aria-hidden="true" />}
                label="Open as card"
                onClick={() => {
                  onCloseMenu();
                  onOpenCard(highlight.noteId);
                }}
              />
              {onInsertToNotes && (
                <MenuItem
                  icon={<FilePlus2 size={13} aria-hidden="true" />}
                  label="Insert into Notes"
                  onClick={() => {
                    onCloseMenu();
                    onInsertToNotes(highlight);
                  }}
                />
              )}
              {onInsertRecallToggle && (
                <MenuItem
                  icon={<ListChecks size={13} aria-hidden="true" />}
                  label="Study Q&A toggle"
                  onClick={() => {
                    onCloseMenu();
                    onInsertRecallToggle(highlight);
                  }}
                />
              )}
              {highlight.highlightId && !isOptimisticHighlightId(highlight.highlightId) && (
                <>
                  <MenuDivider />
                  <MenuItem
                    icon={<Trash2 size={13} aria-hidden="true" />}
                    label="Delete highlight"
                    danger
                    disabled={isDeleting}
                    onClick={() => {
                      const targetId = highlight.highlightId;
                      onCloseMenu();
                      if (targetId) {
                        void onDeleteHighlight(targetId).catch(() => undefined);
                      }
                    }}
                  />
                </>
              )}
            </div>
          </AnchoredPopover>
        </div>
      </div>

      {allowNotes && !isEditingNote && highlight.highlightId && (
        highlight.annotation ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onStartEditNote(highlight);
            }}
            className="mt-1.5 -mx-1 block w-[calc(100%+8px)] cursor-text rounded px-1 py-0.5 text-left text-xs leading-relaxed text-muted transition-colors hover:bg-tint/60 hover:text-ink"
          >
            <span className="line-clamp-4 whitespace-pre-line">{highlight.annotation}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onStartEditNote(highlight);
            }}
            className="mt-1.5 block text-left text-xs text-muted/55 transition-colors hover:text-muted focus-visible:text-ink"
          >
            Add a note…
          </button>
        )
      )}

      {allowNotes && !isEditingNote && !highlight.highlightId && highlight.excerpt && (
        <p className="mt-1.5 mb-0 line-clamp-3 text-xs leading-relaxed text-muted">
          {highlight.excerpt}
        </p>
      )}

      {allowNotes && isEditingNote && highlight.highlightId && (
        <div
          className="mt-2 space-y-1.5"
          onClick={(event) => event.stopPropagation()}
        >
          <textarea
            ref={annotationTextareaRef}
            rows={2}
            value={editingAnnotationDraft}
            disabled={isSavingNote}
            onChange={(event) => onChangeAnnotationDraft(event.target.value)}
            onBlur={() => {
              if (isAnnotationUnchanged && !isSavingNote) {
                onCancelEditNote();
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (isAnnotationUnchanged) {
                  onCancelEditNote();
                  return;
                }
                onSaveEditNote(highlight);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onCancelEditNote();
              }
            }}
            placeholder="Write a note… (Enter to save, Shift+Enter for newline)"
            aria-label="Highlight note"
            autoFocus
            className="w-full resize-none rounded-md border border-line bg-canvas px-2 py-1.5 text-xs leading-relaxed text-ink outline-none placeholder:text-muted focus:border-accent disabled:opacity-50"
          />
          {!isAnnotationUnchanged && (
            <div className="flex items-center justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onCancelEditNote}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={isSavingNote}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSaveEditNote(highlight)}
              >
                {isSavingNote ? "Saving…" : "Save"}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export function NoteSourcePanel({
  sourceNoteId,
  sourceTitle,
  media,
  initialPage,
  initialHighlightId = null,
  initialTimestamp,
  locateToken,
  compact = false,
  layout = "stacked",
  headerLeftSlot,
  headerRightSlot,
  notesSlot,
  aiSlot,
  onAskAIFromSelection,
  onActivePageChange,
  highlights,
  onHighlightCreated,
  onHighlightDeleted,
  onOpenCard,
  onPlaceNote,
  onPlaceOnWorkspace,
  onInsertHighlightsToNotes,
  onCreateMindmapFromHighlights,
}: NoteSourcePanelProps) {
  const store = useSharedNoteStore();
  const instanceId = useId();
  const syncOrigin = `note-source-panel:${instanceId}`;
  const isPdf = media.mediaType === "pdf";
  const isYoutube = media.mediaType === "youtube";

  const [page, setPage] = useState<number>(() => Math.max(1, initialPage ?? media.page ?? 1));
  const [locatedHighlightId, setLocatedHighlightId] = useState<string | null>(() => initialHighlightId ?? null);
  const [selectedSidebarHighlightId, setSelectedSidebarHighlightId] = useState<string | null>(() => initialHighlightId ?? null);
  const [internalLocateToken, setInternalLocateToken] = useState<number>(0);
  const [structuredHighlights, setStructuredHighlights] = useState<ApiNoteHighlight[]>([]);
  const structuredHighlightsRef = useRef<ApiNoteHighlight[]>([]);
  const pendingHighlightLocateRef = useRef<string | null>(initialHighlightId && initialPage === undefined ? initialHighlightId : null);
  const lastOwnCreatedAtRef = useRef<number>(0);
  const refreshInFlightRef = useRef<boolean>(false);

  const [colorFilter, setColorFilter] = useState<NoteHighlightTone | null>(null);
  const [groupMode, setGroupMode] = useState<HighlightGroupMode>("page");
  const [mediaTab, setMediaTab] = useState<"highlights" | "transcript">("highlights");
  const [rightPaneCollapsed, setRightPaneCollapsed] = useState<boolean>(false);
  const [splitTab, setSplitTab] = useState<SplitPdfTab>("highlights");
  const [hasOpenedSplitAI, setHasOpenedSplitAI] = useState<boolean>(false);
  const [splitWidth, setSplitWidth] = useState<number>(readSavedPdfSplitWidth);
  const [resizingSplitWidth, setResizingSplitWidth] = useState<number | null>(null);
  const [compactTab, setCompactTab] = useState<CompactPdfTab>("reader");
  const highlightItemRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const [editingHighlightId, setEditingHighlightId] = useState<string | null>(null);
  const [editingAnnotationDraft, setEditingAnnotationDraft] = useState<string>("");
  const [savingHighlightNoteId, setSavingHighlightNoteId] = useState<string | null>(null);
  const [deletingHighlightId, setDeletingHighlightId] = useState<string | null>(null);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);

  const startSecs = initialTimestamp ?? media.startSeconds ?? 0;
  const [currentTime, setCurrentTime] = useState<number>(startSecs);
  const [ytSeek, setYtSeek] = useState<{ start: number; key: number }>({ start: startSecs, key: 0 });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [quote, setQuote] = useState("");
  const [annotation, setAnnotation] = useState("");
  const [locationInput, setLocationInput] = useState<string>(() => {
    if (isPdf) return String(Math.max(1, initialPage ?? media.page ?? 1));
    return startSecs > 0 ? formatTimestamp(startSecs) : "";
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<{ noteId: string; label: string; x: number; y: number } | null>(null);

  const seekMediaTo = useCallback((seconds: number) => {
    const safe = Math.max(0, Math.floor(seconds));
    setCurrentTime(safe);
    setLocationInput(formatTimestamp(safe));
    if (isYoutube) {
      setYtSeek((prev) => ({ start: safe, key: prev.key + 1 }));
      return;
    }
    const el = videoRef.current ?? audioRef.current;
    if (el) {
      el.currentTime = safe;
      void el.play().catch(() => {});
    }
  }, [isYoutube]);

  // Reset per-source transient UI state and fetch structured highlights when switching sources
  useEffect(() => {
    setColorFilter(null);
    setGroupMode("page");
    setSplitTab("highlights");
    setHasOpenedSplitAI(false);
    setEditingHighlightId(null);
    setEditingAnnotationDraft("");
    setOpenMenuKey(null);
    setError(null);
    setPage(Math.max(1, initialPage ?? media.page ?? 1));
    setLocatedHighlightId(initialHighlightId ?? null);
    setSelectedSidebarHighlightId(initialHighlightId ?? null);
    pendingHighlightLocateRef.current = initialHighlightId && initialPage === undefined ? initialHighlightId : null;

    let cancelled = false;
    void listNoteHighlights(sourceNoteId)
      .then((items) => {
        if (cancelled) return;
        hydrateHighlightTones(items);
        structuredHighlightsRef.current = items;
        setStructuredHighlights(items);
        const pendingId = pendingHighlightLocateRef.current;
        if (pendingId) {
          const match = items.find((item) => item.id === pendingId);
          if (match) {
            if (isPdf && match.page > 0) {
              setPage(match.page);
            }
            setLocatedHighlightId(match.id);
            setInternalLocateToken((prev) => prev + 1);
            if (compact) {
              setCompactTab("reader");
            }
          }
          pendingHighlightLocateRef.current = null;
        }
      })
      .catch(() => {
        if (cancelled) return;
        structuredHighlightsRef.current = [];
        setStructuredHighlights([]);
      });
    return () => {
      cancelled = true;
    };
    // Only re-fetch when the source note itself changes; incoming locate props are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceNoteId]);

  useEffect(() => {
    structuredHighlightsRef.current = structuredHighlights;
  }, [structuredHighlights]);

  useEffect(() => {
    if (isPdf && page > 0) {
      onActivePageChange?.(page);
    }
  }, [isPdf, onActivePageChange, page]);

  // Live cross-surface sync (CanvasInlinePdfReader, HighlightsPage, Side Cards, other tabs)
  useEffect(() => {
    if (!sourceNoteId) return undefined;
    let active = true;
    const unsubscribe = subscribeHighlightSync(
      (event) => {
        if (event.origin === syncOrigin) return;

        if (event.type === "updated" && event.color) {
          const nextColor = event.color;
          setStructuredHighlights((prev) => {
            let changed = false;
            const next = prev.map((item) => {
              const matches = (event.highlightId && item.id === event.highlightId)
                || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId);
              if (!matches || item.color === nextColor) return item;
              changed = true;
              return { ...item, color: nextColor };
            });
            return changed ? next : prev;
          });
          return;
        }

        if (event.type === "annotation-updated" && event.annotation !== undefined) {
          const nextAnnotation = event.annotation;
          setStructuredHighlights((prev) => {
            let changed = false;
            const next = prev.map((item) => {
              const matches = (event.highlightId && item.id === event.highlightId)
                || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId);
              if (!matches) return item;
              const nextExcerpt = applyAnnotationToHighlightExcerpt(item, nextAnnotation);
              if (item.excerpt === nextExcerpt) return item;
              changed = true;
              return { ...item, excerpt: nextExcerpt };
            });
            return changed ? next : prev;
          });
          return;
        }

        if (event.type === "deleted") {
          setStructuredHighlights((prev) => {
            const next = prev.filter((item) => !(
              (event.highlightId && item.id === event.highlightId)
              || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId)
            ));
            return next.length === prev.length ? prev : next;
          });
          if (event.highlightId) {
            setLocatedHighlightId((prev) => (prev === event.highlightId ? null : prev));
            setSelectedSidebarHighlightId((prev) => (prev === event.highlightId ? null : prev));
            setEditingHighlightId((prev) => (prev === event.highlightId ? null : prev));
            setOpenMenuKey((prev) => (prev === event.highlightId ? null : prev));
          }
          return;
        }

        if (event.type === "created") {
          if (event.highlightId && structuredHighlightsRef.current.some((item) => item.id === event.highlightId)) {
            return;
          }
          if (event.origin === PDF_READER_SYNC_ORIGIN && Date.now() - lastOwnCreatedAtRef.current < 400) {
            return;
          }
          if (refreshInFlightRef.current) return;
          refreshInFlightRef.current = true;
          void listNoteHighlights(sourceNoteId)
            .then((items) => {
              if (!active) return;
              hydrateHighlightTones(items);
              structuredHighlightsRef.current = items;
              setStructuredHighlights(items);
            })
            .catch(() => undefined)
            .finally(() => {
              refreshInFlightRef.current = false;
            });
        }
      },
      { sourceNoteId },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [sourceNoteId, syncOrigin]);

  // Sync external locate props (`initialPage`, `initialHighlightId`, `initialTimestamp`, `locateToken`)
  useEffect(() => {
    const hasPdfLocate =
      (initialPage !== undefined && Number.isFinite(initialPage) && initialPage > 0)
      || Boolean(initialHighlightId)
      || locateToken !== undefined;

    if (isPdf) {
      if (!hasPdfLocate) return;
      let resolvedPage =
        initialPage !== undefined && Number.isFinite(initialPage) && initialPage > 0
          ? Math.max(1, Math.floor(initialPage))
          : undefined;

      if (initialHighlightId) {
        const match = structuredHighlightsRef.current.find((item) => item.id === initialHighlightId);
        if (match && match.page > 0) {
          resolvedPage = resolvedPage ?? match.page;
          pendingHighlightLocateRef.current = null;
        } else if (resolvedPage === undefined) {
          pendingHighlightLocateRef.current = initialHighlightId;
        } else {
          pendingHighlightLocateRef.current = null;
        }
        setLocatedHighlightId(initialHighlightId);
        setSelectedSidebarHighlightId(initialHighlightId);
      } else {
        pendingHighlightLocateRef.current = null;
      }

      if (resolvedPage !== undefined) {
        setPage(resolvedPage);
      }
      setInternalLocateToken((prev) => prev + 1);
      if (compact) {
        setCompactTab("reader");
      }
      return;
    }

    if (initialTimestamp !== undefined && Number.isFinite(initialTimestamp) && initialTimestamp >= 0) {
      seekMediaTo(initialTimestamp);
    }
  }, [compact, initialHighlightId, initialPage, initialTimestamp, isPdf, locateToken, seekMediaTo]);

  useEffect(() => {
    if (isPdf) {
      setLocationInput(String(page));
    }
  }, [isPdf, page]);

  const handleCaptureCurrentTime = () => {
    const el = videoRef.current ?? audioRef.current;
    const liveSecs = el ? Math.floor(el.currentTime) : Math.floor(currentTime);
    setCurrentTime(liveSecs);
    setLocationInput(formatTimestamp(liveSecs));
  };

  const pdfHighlights = useMemo<PdfReaderHighlight[]>(() => {
    return structuredHighlights
      .filter((item) => item.kind === "text" || item.kind === "area")
      .map((item) => ({
        id: item.id,
        sourceNoteId: item.sourceNoteId,
        highlightNoteId: item.highlightNoteId,
        kind: item.kind,
        page: item.page,
        color: item.color,
        quote: item.quote,
        annotation: extractAnnotationFromHighlightSummary(item),
        cropAssetSrc: item.cropAssetSrc || undefined,
        quotePrefix: item.quotePrefix || undefined,
        quoteSuffix: item.quoteSuffix || undefined,
        sourceRevision: item.sourceRevision || undefined,
        rects: item.kind === "text" ? item.rects : undefined,
        rect: item.kind === "area" ? item.rects[0] : undefined,
      }));
  }, [structuredHighlights]);

  const displayHighlights = useMemo<DisplayHighlight[]>(() => {
    const items: DisplayHighlight[] = structuredHighlights.map((item) => {
      const parsedAnnotation = extractAnnotationFromHighlightSummary(item);
      const quoteLabel = item.quote?.trim();
      const label = item.kind === "area"
        ? (item.label && !/^Area highlight$/i.test(item.label) ? item.label : "Area highlight")
        : (quoteLabel || item.label || "Highlight");
      return {
        key: item.id,
        highlightId: item.id,
        noteId: item.highlightNoteId,
        kind: item.kind,
        color: item.color,
        label,
        annotation: parsedAnnotation,
        excerpt: parsedAnnotation,
        cropAssetSrc: item.cropAssetSrc || undefined,
        page: item.page > 0 ? item.page : undefined,
        timestampSeconds: item.kind === "timestamp" ? item.timestampSeconds : undefined,
      };
    });

    const representedNoteIds = new Set(structuredHighlights.map((item) => item.highlightNoteId));
    for (const backlink of highlights) {
      if (representedNoteIds.has(backlink.noteId)) continue;
      const target = parseLocateTargetFromBacklink(backlink);
      items.push({
        key: `legacy-${backlink.noteId}`,
        noteId: backlink.noteId,
        label: backlink.label,
        excerpt: backlink.excerpt,
        page: target.page,
        timestampSeconds: target.timestampSeconds,
      });
    }
    return items;
  }, [highlights, structuredHighlights]);

  const colorCounts = useMemo(() => {
    const counts: Record<NoteHighlightTone, number> = {
      yellow: 0,
      red: 0,
      orange: 0,
      green: 0,
      blue: 0,
      purple: 0,
      pink: 0,
    };
    for (const item of displayHighlights) {
      if (item.color) {
        counts[item.color] += 1;
      }
    }
    return counts;
  }, [displayHighlights]);

  const presentTones = useMemo(
    () => NOTE_HIGHLIGHT_TONES.filter((tone) => colorCounts[tone] > 0),
    [colorCounts],
  );

  const effectiveColorFilter = presentTones.length >= 2 && colorFilter && colorCounts[colorFilter] > 0
    ? colorFilter
    : null;

  const effectiveGroupMode: HighlightGroupMode = isPdf && presentTones.length >= 2 && !effectiveColorFilter
    ? groupMode
    : "page";

  const filteredHighlights = useMemo(() => {
    const matching = effectiveColorFilter
      ? displayHighlights.filter((item) => item.color === effectiveColorFilter)
      : displayHighlights;
    if (!isPdf) return matching;
    return [...matching]
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const pageA = a.item.page ?? Number.POSITIVE_INFINITY;
        const pageB = b.item.page ?? Number.POSITIVE_INFINITY;
        if (pageA !== pageB) return pageA - pageB;
        return a.idx - b.idx;
      })
      .map(({ item }) => item);
  }, [displayHighlights, effectiveColorFilter, isPdf]);

  const colorGroupedHighlights = useMemo(() => {
    if (effectiveGroupMode !== "color") return null;
    const groups: Array<{
      key: string;
      tone?: NoteHighlightTone;
      label: string;
      items: DisplayHighlight[];
    }> = [];
    for (const tone of NOTE_HIGHLIGHT_TONES) {
      const items = filteredHighlights.filter((item) => item.color === tone);
      if (items.length > 0) {
        groups.push({
          key: tone,
          tone,
          label: PDF_HIGHLIGHT_SWATCHES[tone].label,
          items,
        });
      }
    }
    const untoned = filteredHighlights.filter((item) => !item.color);
    if (untoned.length > 0) {
      groups.push({ key: "other", label: "Other", items: untoned });
    }
    return groups;
  }, [effectiveGroupMode, filteredHighlights]);

  const formatHighlightApiError = useCallback((err: unknown, fallback: string) => {
    const msg = err instanceof Error ? err.message : fallback;
    if (/not found|\b404\b/i.test(msg)) {
      return "Highlights API unavailable — please restart the Notespace Go server to apply the latest backend migration.";
    }
    return msg;
  }, []);

  const handleCreateTextHighlight = useCallback(async (input: {
    page: number;
    quote: string;
    rects: NormalizedRect[];
    color: NoteHighlightTone;
    annotation?: string;
    placeOnCanvas?: boolean;
    sourceAssetId?: string;
    quotePrefix?: string;
    quoteSuffix?: string;
  }) => {
    setError(null);
    const optimisticId = createOptimisticHighlightId();
    const trimmedAnnotation = input.annotation?.trim() || "";
    const optimisticHighlight: ApiNoteHighlight = {
      id: optimisticId,
      sourceNoteId,
      highlightNoteId: "",
      kind: "text",
      color: input.color,
      page: input.page,
      rects: input.rects,
      timestampSeconds: 0,
      quote: input.quote,
      cropAssetSrc: "",
      sourceAssetId: input.sourceAssetId,
      quotePrefix: input.quotePrefix,
      quoteSuffix: input.quoteSuffix,
      label: input.quote,
      excerpt: [input.quote.trim(), trimmedAnnotation].filter(Boolean).join("\n\n"),
      createdAt: new Date().toISOString(),
    };
    setStructuredHighlights((prev) => [...prev, optimisticHighlight]);
    try {
      const result = await createNoteHighlight(sourceNoteId, {
        kind: "text",
        page: input.page,
        quote: input.quote,
        rects: input.rects,
        color: input.color,
        annotation: input.annotation,
        sourceAssetId: input.sourceAssetId,
        quotePrefix: input.quotePrefix,
        quoteSuffix: input.quoteSuffix,
      });
      store.seed(result.note);
      lastOwnCreatedAtRef.current = Date.now();
      if (input.placeOnCanvas) {
        onPlaceNote?.(result.note.id);
      }
      setStructuredHighlights((prev) => {
        const replaced = prev.map((h) => (h.id === optimisticId ? result.highlight : h));
        return replaced.some((h) => h.id === result.highlight.id)
          ? replaced
          : [...replaced.filter((h) => h.id !== optimisticId), result.highlight];
      });
      emitHighlightSyncEvent({
        type: "created",
        sourceNoteId,
        highlightId: result.highlight.id,
        highlightNoteId: result.note.id,
        color: result.highlight.color,
        annotation: trimmedAnnotation || undefined,
        page: result.highlight.page > 0 ? result.highlight.page : undefined,
        origin: syncOrigin,
      });
      onHighlightCreated(result.note);
    } catch (err) {
      setStructuredHighlights((prev) => prev.filter((h) => h.id !== optimisticId));
      setError(formatHighlightApiError(err, "Could not save highlight."));
      throw err;
    }
  }, [formatHighlightApiError, onHighlightCreated, onPlaceNote, sourceNoteId, store, syncOrigin]);

  const handleCreateAreaHighlight = useCallback(async (input: {
    page: number;
    rect: NormalizedRect;
    cropBlob: Blob;
    color: NoteHighlightTone;
    annotation?: string;
    placeOnCanvas?: boolean;
    sourceAssetId?: string;
  }) => {
    setError(null);
    const optimisticId = createOptimisticHighlightId();
    const trimmedAnnotation = input.annotation?.trim() || "";
    const optimisticHighlight: ApiNoteHighlight = {
      id: optimisticId,
      sourceNoteId,
      highlightNoteId: "",
      kind: "area",
      color: input.color,
      page: input.page,
      rects: [input.rect],
      timestampSeconds: 0,
      quote: "",
      cropAssetSrc: "",
      sourceAssetId: input.sourceAssetId,
      label: "Area highlight",
      excerpt: ["Area highlight", trimmedAnnotation].filter(Boolean).join("\n\n"),
      createdAt: new Date().toISOString(),
    };
    setStructuredHighlights((prev) => [...prev, optimisticHighlight]);
    try {
      const cropFile = new File([input.cropBlob], `area-p${input.page}.png`, { type: "image/png" });
      const uploaded = await uploadNoteMediaAsset(sourceNoteId, cropFile);
      const result = await createNoteHighlight(sourceNoteId, {
        kind: "area",
        page: input.page,
        rects: [input.rect],
        color: input.color,
        cropAssetSrc: uploaded.src,
        annotation: input.annotation,
        sourceAssetId: input.sourceAssetId,
      });
      store.seed(result.note);
      lastOwnCreatedAtRef.current = Date.now();
      if (input.placeOnCanvas) {
        onPlaceNote?.(result.note.id);
      }
      setStructuredHighlights((prev) => {
        const replaced = prev.map((h) => (h.id === optimisticId ? result.highlight : h));
        return replaced.some((h) => h.id === result.highlight.id)
          ? replaced
          : [...replaced.filter((h) => h.id !== optimisticId), result.highlight];
      });
      emitHighlightSyncEvent({
        type: "created",
        sourceNoteId,
        highlightId: result.highlight.id,
        highlightNoteId: result.note.id,
        color: result.highlight.color,
        annotation: trimmedAnnotation || undefined,
        page: result.highlight.page > 0 ? result.highlight.page : undefined,
        origin: syncOrigin,
      });
      onHighlightCreated(result.note);
    } catch (err) {
      setStructuredHighlights((prev) => prev.filter((h) => h.id !== optimisticId));
      setError(formatHighlightApiError(err, "Could not save area highlight."));
      throw err;
    }
  }, [formatHighlightApiError, onHighlightCreated, onPlaceNote, sourceNoteId, store, syncOrigin]);

  const handleUpdateHighlightColor = useCallback(async (highlightId: string, color: NoteHighlightTone) => {
    if (isOptimisticHighlightId(highlightId)) return;
    setError(null);
    const previous = structuredHighlightsRef.current;
    const matched = previous.find((item) => item.id === highlightId);
    setStructuredHighlights((prev) => prev.map((item) => (
      item.id === highlightId ? { ...item, color } : item
    )));
    try {
      const updated = await updateNoteHighlight(sourceNoteId, highlightId, { color });
      setStructuredHighlights((prev) => prev.map((item) => (
        item.id === updated.id ? updated : item
      )));
      emitHighlightSyncEvent({
        type: "updated",
        sourceNoteId,
        highlightId: updated.id,
        highlightNoteId: updated.highlightNoteId ?? matched?.highlightNoteId,
        color: updated.color,
        page: updated.page > 0 ? updated.page : undefined,
        origin: syncOrigin,
      });
    } catch (err) {
      setStructuredHighlights(previous);
      setError(formatHighlightApiError(err, "Could not update highlight color."));
      throw err;
    }
  }, [formatHighlightApiError, sourceNoteId, syncOrigin]);

  const handleDeleteHighlight = useCallback(async (highlightId: string) => {
    if (isOptimisticHighlightId(highlightId)) return;
    setError(null);
    setDeletingHighlightId(highlightId);
    const previous = structuredHighlightsRef.current;
    const matched = previous.find((item) => item.id === highlightId);
    const highlightNoteId = matched?.highlightNoteId;
    // Optimistically remove immediately so deletion feels instant with zero blocking popups.
    setStructuredHighlights((prev) => prev.filter((item) => item.id !== highlightId));
    setLocatedHighlightId((prev) => (prev === highlightId ? null : prev));
    setSelectedSidebarHighlightId((prev) => (prev === highlightId ? null : prev));
    setEditingHighlightId((prev) => (prev === highlightId ? null : prev));
    setOpenMenuKey((prev) => (prev === highlightId ? null : prev));
    try {
      await deleteNoteHighlight(sourceNoteId, highlightId);
      if (highlightNoteId) {
        notifyEntityEvent({ kind: "card-deleted", noteId: highlightNoteId });
      }
      emitHighlightSyncEvent({
        type: "deleted",
        sourceNoteId,
        highlightId,
        highlightNoteId,
        page: matched?.page && matched.page > 0 ? matched.page : undefined,
        origin: syncOrigin,
      });
      onHighlightDeleted?.(highlightId);
    } catch (err) {
      setStructuredHighlights(previous);
      setError(formatHighlightApiError(err, "Could not delete highlight."));
      throw err;
    } finally {
      setDeletingHighlightId((prev) => (prev === highlightId ? null : prev));
    }
  }, [formatHighlightApiError, onHighlightDeleted, sourceNoteId, syncOrigin]);

  const handleUpdateHighlightNote = useCallback(async (
    highlight: Pick<PdfReaderHighlight, "id" | "highlightNoteId">,
    nextAnnotation: string,
  ) => {
    const matched = structuredHighlightsRef.current.find((item) => item.id === highlight.id);
    const highlightNoteId = highlight.highlightNoteId ?? matched?.highlightNoteId;
    if (!highlightNoteId) return;

    const normalizedAnnotation = nextAnnotation.trim();
    const previous = structuredHighlightsRef.current;

    setError(null);
    setSavingHighlightNoteId(highlight.id);
    // Optimistically update local list immediately without a jarring full refetch.
    setStructuredHighlights((prev) => prev.map((item) => (
      item.id === highlight.id
        ? { ...item, excerpt: applyAnnotationToHighlightExcerpt(item, normalizedAnnotation) }
        : item
    )));
    try {
      const cachedDoc = store.readDocument(highlightNoteId);
      let currentText = cachedDoc ? noteDocumentToMarkdown(cachedDoc) : undefined;
      if (currentText === undefined) {
        const loaded = await getNote(highlightNoteId);
        store.seed(loaded);
        if (loaded.deletedAt) {
          throw new Error("Cannot edit a trashed highlight card.");
        }
        currentText = noteDocumentToMarkdown(loaded.document);
      }
      const nextText = updateHighlightNoteAnnotation(currentText, normalizedAnnotation);
      store.queue(highlightNoteId, markdownToNoteDocument(nextText));
      await store.flush(highlightNoteId);
      emitHighlightSyncEvent({
        type: "annotation-updated",
        sourceNoteId,
        highlightId: highlight.id,
        highlightNoteId,
        color: matched?.color,
        annotation: normalizedAnnotation,
        page: matched?.page && matched.page > 0 ? matched.page : undefined,
        origin: syncOrigin,
      });
    } catch (err) {
      setStructuredHighlights(previous);
      setError(formatHighlightApiError(err, "Could not update highlight note."));
      throw err;
    } finally {
      setSavingHighlightNoteId((prev) => (prev === highlight.id ? null : prev));
    }
  }, [formatHighlightApiError, sourceNoteId, store, syncOrigin]);

  const handleLocateHighlight = useCallback((item: DisplayHighlight) => {
    if (isPdf) {
      if (item.page !== undefined) {
        setPage(item.page);
      }
      const nextId = item.highlightId ?? null;
      setLocatedHighlightId(nextId);
      setSelectedSidebarHighlightId(nextId);
      setInternalLocateToken((prev) => prev + 1);
      if (compact) {
        setCompactTab("reader");
      }
      return;
    }
    if (item.timestampSeconds !== undefined) {
      seekMediaTo(item.timestampSeconds);
    }
  }, [compact, isPdf, seekMediaTo]);

  const revealPdfNotesTab = useCallback(() => {
    if (!isPdf || !notesSlot) return;
    if (layout === "split") {
      setRightPaneCollapsed(false);
      setSplitTab("notes");
    } else if (compact) {
      setCompactTab("notes");
    }
  }, [compact, isPdf, layout, notesSlot]);

  const handleInsertHighlightsToNotes = useCallback((items: readonly DisplayHighlight[]) => {
    if (!onInsertHighlightsToNotes || items.length === 0) return;
    const markdown = formatHighlightsForNotes(
      items.map((item) => ({
        id: item.highlightId,
        kind: item.kind,
        quote: item.kind === "area" ? undefined : item.label,
        annotation: item.annotation,
        page: item.page,
        cropAssetSrc: item.cropAssetSrc,
        highlightNoteId: item.noteId,
        sourceNoteId,
        color: item.color,
      })),
      sourceTitle,
    );
    if (!markdown.trim()) return;
    onInsertHighlightsToNotes(markdown);
    revealPdfNotesTab();
  }, [onInsertHighlightsToNotes, revealPdfNotesTab, sourceNoteId, sourceTitle]);

  const handleInsertRecallToggles = useCallback((items: readonly DisplayHighlight[]) => {
    if (!onInsertHighlightsToNotes || items.length === 0) return;
    const markdown = formatHighlightsAsRecallToggles(
      items.map((item) => ({
        id: item.highlightId,
        kind: item.kind,
        quote: item.kind === "area" ? undefined : item.label,
        annotation: item.annotation,
        page: item.page,
        cropAssetSrc: item.cropAssetSrc,
        highlightNoteId: item.noteId,
        sourceNoteId,
        color: item.color,
      })),
      sourceTitle,
    );
    if (!markdown.trim()) return;
    onInsertHighlightsToNotes(markdown);
    revealPdfNotesTab();
  }, [onInsertHighlightsToNotes, revealPdfNotesTab, sourceNoteId, sourceTitle]);

  const handleCreateMindmap = useCallback(() => {
    if (!onCreateMindmapFromHighlights || filteredHighlights.length === 0) return;
    onCreateMindmapFromHighlights({
      sourceNoteId,
      sourceTitle,
      highlights: filteredHighlights.map((item) => ({
        highlightNoteId: item.noteId,
        quote: item.label,
        annotation: item.annotation,
        page: item.page,
        color: item.color,
      })),
      groupBy: effectiveGroupMode === "color" ? "color" : "page",
    });
  }, [effectiveGroupMode, filteredHighlights, onCreateMindmapFromHighlights, sourceNoteId, sourceTitle]);

  const startSplitResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = splitWidth;
    const maxAllowed = typeof window !== "undefined"
      ? Math.max(PDF_SPLIT_MIN_WIDTH, Math.min(PDF_SPLIT_MAX_WIDTH, window.innerWidth - 360))
      : PDF_SPLIT_MAX_WIDTH;
    let latestWidth = startWidth;

    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.min(maxAllowed, clampPdfSplitWidth(startWidth + (startX - moveEvent.clientX)));
      latestWidth = next;
      setResizingSplitWidth(next);
      setSplitWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setResizingSplitWidth(null);
      savePdfSplitWidth(latestWidth);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, [splitWidth]);

  const handleHighlightPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>, noteId: string, label: string) => {
    if (event.button !== 0 || !onPlaceNote) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
    };

    const onMove = (moveEvent: PointerEvent) => {
      const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
      if (!dragging && distance >= 6) {
        dragging = true;
      }
      if (dragging) {
        setDragGhost({ noteId, label, x: moveEvent.clientX, y: moveEvent.clientY });
      }
    };

    const onCancel = () => {
      cleanup();
      setDragGhost(null);
    };

    const onUp = (upEvent: PointerEvent) => {
      cleanup();
      setDragGhost(null);
      if (!dragging) return;
      const target = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
      if (target instanceof Element && target.closest("[data-notespace-canvas-surface]")) {
        onPlaceNote(noteId, { clientPoint: { x: upEvent.clientX, y: upEvent.clientY } });
      }
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
  }, [onPlaceNote]);

  const handleCardPointerDown = useCallback((
    event: ReactPointerEvent<HTMLElement>,
    noteId: string,
    label: string,
    onDragStart: () => void,
    onDragFinish: (didDrag: boolean) => void,
  ) => {
    if (event.button !== 0 || !onPlaceNote) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
    };

    const onMove = (moveEvent: PointerEvent) => {
      const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
      if (!dragging && distance >= 6) {
        dragging = true;
        onDragStart();
      }
      if (dragging) {
        setDragGhost({ noteId, label, x: moveEvent.clientX, y: moveEvent.clientY });
      }
    };

    const onCancel = () => {
      cleanup();
      setDragGhost(null);
      onDragFinish(false);
    };

    const onUp = (upEvent: PointerEvent) => {
      cleanup();
      setDragGhost(null);
      const didDrag = dragging;
      onDragFinish(didDrag);
      if (!didDrag) return;
      const target = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
      if (target instanceof Element && target.closest("[data-notespace-canvas-surface]")) {
        onPlaceNote(noteId, { clientPoint: { x: upEvent.clientX, y: upEvent.clientY } });
      }
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
  }, [onPlaceNote]);

  const handleSaveHighlight = async () => {
    const trimmedQuote = quote.trim();
    if (!trimmedQuote || saving) return;
    setSaving(true);
    setError(null);
    try {
      const parsedTimestamp = !isPdf && locationInput.trim()
        ? parseTimestampSeconds(locationInput.trim())
        : null;

      const result = await createNoteHighlight(sourceNoteId, {
        kind: "timestamp",
        timestampSeconds: parsedTimestamp ?? 0,
        quote: trimmedQuote,
        annotation: annotation.trim() || undefined,
        color: "yellow",
      });
      store.seed(result.note);
      lastOwnCreatedAtRef.current = Date.now();
      setStructuredHighlights((prev) => (prev.some((h) => h.id === result.highlight.id) ? prev : [...prev, result.highlight]));
      emitHighlightSyncEvent({
        type: "created",
        sourceNoteId,
        highlightId: result.highlight.id,
        highlightNoteId: result.note.id,
        color: result.highlight.color,
        annotation: annotation.trim() || undefined,
        origin: syncOrigin,
      });
      onHighlightCreated(result.note);
      setQuote("");
      setAnnotation("");
    } catch (err) {
      setError(formatHighlightApiError(err, "Could not save highlight card."));
    } finally {
      setSaving(false);
    }
  };

  const basePdfSrc = media.src.split("#")[0];
  const effectiveLocateToken = (locateToken ?? 0) + internalLocateToken;
  const effectiveInsertHighlightsToNotes = onInsertHighlightsToNotes;
  const effectiveSplitTab: SplitPdfTab =
    splitTab === "ai" && aiSlot
      ? "ai"
      : splitTab === "notes" && notesSlot
        ? "notes"
        : "highlights";
  const effectiveCompactTab: CompactPdfTab = compactTab === "notes" && !notesSlot ? "reader" : compactTab;
  const placeHighlightAction = onPlaceNote
    ? (noteId: string) => onPlaceNote(noteId)
    : onPlaceOnWorkspace;

  const isHighlightsListVisible = isPdf
    ? layout === "split"
      ? !rightPaneCollapsed && effectiveSplitTab === "highlights"
      : compact
        ? effectiveCompactTab === "highlights"
        : true
    : mediaTab === "highlights";

  const activeSidebarHighlightId = selectedSidebarHighlightId ?? locatedHighlightId;

  useEffect(() => {
    if (!activeSidebarHighlightId || !isHighlightsListVisible) return;
    const el = highlightItemRefs.current.get(activeSidebarHighlightId);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [activeSidebarHighlightId, isHighlightsListVisible]);

  const handleSelectReaderHighlight = useCallback((highlight: PdfReaderHighlight) => {
    setSelectedSidebarHighlightId(highlight.id);
  }, []);

  const handleUpdateReaderAnnotation = useCallback(
    (highlightId: string, nextAnnotation: string) =>
      handleUpdateHighlightNote({ id: highlightId }, nextAnnotation),
    [handleUpdateHighlightNote],
  );

  const handlePlaceReaderHighlight = useMemo(
    () => (onPlaceNote ? (noteId: string) => onPlaceNote(noteId) : undefined),
    [onPlaceNote],
  );

  const splitHeaderRightSlot =
    layout === "split" && headerRightSlot ? (
      <div
        className="flex shrink-0 items-center"
        style={
          rightPaneCollapsed
            ? { paddingRight: "var(--desktop-top-right-inset, 0px)" }
            : undefined
        }
      >
        {headerRightSlot}
      </div>
    ) : undefined;

  const handleAskAIFromReader = useCallback(
    (quote: string, pageNum: number) => {
      if (!aiSlot || !onAskAIFromSelection) return;
      setRightPaneCollapsed(false);
      setSplitTab("ai");
      setHasOpenedSplitAI(true);
      onAskAIFromSelection(quote, pageNum);
    },
    [aiSlot, onAskAIFromSelection],
  );

  const renderPdfReader = () => (
    <PdfInteractiveReader
      src={basePdfSrc}
      sourceNoteId={sourceNoteId}
      sourceTitle={sourceTitle}
      page={page}
      onPageChange={setPage}
      highlights={pdfHighlights}
      locatedHighlightId={locatedHighlightId}
      locateToken={effectiveLocateToken}
      compact={compact}
      canPlaceOnCanvas={Boolean(onPlaceNote)}
      hasExplicitInitialPage={initialPage !== undefined}
      headerLeftSlot={layout === "split" ? headerLeftSlot : undefined}
      headerRightSlot={splitHeaderRightSlot}
      onCreateTextHighlight={handleCreateTextHighlight}
      onCreateAreaHighlight={handleCreateAreaHighlight}
      onSelectHighlight={handleSelectReaderHighlight}
      onUpdateHighlightColor={handleUpdateHighlightColor}
      onUpdateHighlightAnnotation={handleUpdateReaderAnnotation}
      onDeleteHighlight={handleDeleteHighlight}
      onOpenHighlightCard={onOpenCard}
      onPlaceHighlightOnCanvas={handlePlaceReaderHighlight}
      onAskAIFromSelection={aiSlot && onAskAIFromSelection ? handleAskAIFromReader : undefined}
      onDragHighlightPointerDown={onPlaceNote ? handleHighlightPointerDown : undefined}
    />
  );

  const renderColorFilterRow = () => {
    if (!isPdf || presentTones.length < 2) return null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div
          role="group"
          aria-label="Filter highlights by color"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            aria-pressed={effectiveColorFilter === null}
            onClick={() => setColorFilter(null)}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors",
              effectiveColorFilter === null
                ? "border-accent bg-tint text-accent"
                : "border-line bg-canvas text-muted hover:text-ink",
            )}
          >
            <span>All</span>
            <span className="tabular-nums opacity-75">{displayHighlights.length}</span>
          </button>
          {presentTones.map((tone) => {
            const swatch = PDF_HIGHLIGHT_SWATCHES[tone];
            const meaning = PDF_STUDY_COLOR_MEANINGS[tone];
            const count = colorCounts[tone];
            const isActive = effectiveColorFilter === tone;
            return (
              <button
                key={tone}
                type="button"
                aria-label={`Filter by ${swatch.label} · ${meaning} (${count})`}
                aria-pressed={isActive}
                title={`${swatch.label} · ${meaning} (${count})`}
                onClick={() => setColorFilter((prev) => (prev === tone ? null : tone))}
                className={cn(
                  "inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-xs font-medium tabular-nums transition-colors",
                  isActive
                    ? "border-accent bg-tint text-accent"
                    : "border-line bg-canvas text-muted hover:text-ink",
                )}
              >
                <span
                  className="size-2.5 shrink-0 rounded-full border"
                  style={{ backgroundColor: swatch.swatch, borderColor: swatch.border }}
                  aria-hidden="true"
                />
                <span>{count}</span>
              </button>
            );
          })}
        </div>

        {!effectiveColorFilter && (
          <div
            role="group"
            aria-label="Group highlights"
            className="inline-flex h-6 shrink-0 items-center rounded-md border border-line bg-canvas p-0.5 text-2xs font-medium"
          >
            <button
              type="button"
              aria-pressed={effectiveGroupMode === "page"}
              onClick={() => setGroupMode("page")}
              className={cn(
                "rounded-sm px-1.5 py-0.5 transition-colors",
                effectiveGroupMode === "page"
                  ? "bg-surface text-ink"
                  : "text-muted hover:text-ink",
              )}
            >
              Page
            </button>
            <button
              type="button"
              aria-pressed={effectiveGroupMode === "color"}
              onClick={() => setGroupMode("color")}
              className={cn(
                "rounded-sm px-1.5 py-0.5 transition-colors",
                effectiveGroupMode === "color"
                  ? "bg-surface text-ink"
                  : "text-muted hover:text-ink",
              )}
            >
              Color
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderHighlightCard = (highlight: DisplayHighlight) => {
    const canLocate = isPdf
      ? (highlight.page !== undefined || Boolean(highlight.highlightId))
      : highlight.timestampSeconds !== undefined;
    const isLocated = Boolean(highlight.highlightId && activeSidebarHighlightId === highlight.highlightId);
    const isEditingNote = Boolean(highlight.highlightId && editingHighlightId === highlight.highlightId);
    const isSavingNote = Boolean(highlight.highlightId && savingHighlightNoteId === highlight.highlightId);
    const isDeleting = Boolean(highlight.highlightId && deletingHighlightId === highlight.highlightId);

    return (
      <HighlightListItem
        key={highlight.key}
        highlight={highlight}
        itemRef={(el) => {
          const refKey = highlight.highlightId ?? highlight.key;
          if (el) {
            highlightItemRefs.current.set(refKey, el);
          } else {
            highlightItemRefs.current.delete(refKey);
          }
        }}
        compact={compact}
        isSplit={layout === "split"}
        canLocate={canLocate}
        isLocated={isLocated}
        allowNotes={true}
        isEditingNote={isEditingNote}
        editingAnnotationDraft={editingAnnotationDraft}
        isSavingNote={isSavingNote}
        isDeleting={isDeleting}
        menuOpen={openMenuKey === highlight.key}
        canDragToCanvas={Boolean(onPlaceNote)}
        onToggleMenu={() => setOpenMenuKey((prev) => (prev === highlight.key ? null : highlight.key))}
        onCloseMenu={() => setOpenMenuKey((prev) => (prev === highlight.key ? null : prev))}
        onLocate={handleLocateHighlight}
        onStartEditNote={(target) => {
          if (!target.highlightId) return;
          setEditingHighlightId(target.highlightId);
          setEditingAnnotationDraft(target.annotation ?? "");
        }}
        onChangeAnnotationDraft={setEditingAnnotationDraft}
        onCancelEditNote={() => setEditingHighlightId(null)}
        onSaveEditNote={(target) => {
          if (!target.highlightId) return;
          void handleUpdateHighlightNote(
            { id: target.highlightId, highlightNoteId: target.noteId },
            editingAnnotationDraft,
          ).then(() => setEditingHighlightId(null)).catch(() => undefined);
        }}
        onPlaceCard={placeHighlightAction}
        onOpenCard={onOpenCard}
        onInsertToNotes={effectiveInsertHighlightsToNotes ? (target) => handleInsertHighlightsToNotes([target]) : undefined}
        onInsertRecallToggle={effectiveInsertHighlightsToNotes ? (target) => handleInsertRecallToggles([target]) : undefined}
        onDeleteHighlight={handleDeleteHighlight}
        onCardPointerDown={onPlaceNote ? handleCardPointerDown : undefined}
      />
    );
  };

  const hasBulkActions = filteredHighlights.length > 0
    && Boolean(effectiveInsertHighlightsToNotes || onCreateMindmapFromHighlights);

  const renderHighlightsActions = () => {
    if (!hasBulkActions) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {effectiveInsertHighlightsToNotes && (
          <>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              aria-label="Insert all into Notes"
              title="Insert all visible highlights into Notes"
              onClick={() => handleInsertHighlightsToNotes(filteredHighlights)}
            >
              <FilePlus2 className="size-3" aria-hidden="true" />
              <span>{isPdf ? "To Notes" : "Insert all into Notes"}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              aria-label="Insert Study Q&A toggles"
              title="Generate active-recall Q&A toggles from visible highlights"
              onClick={() => handleInsertRecallToggles(filteredHighlights)}
            >
              <ListChecks className="size-3" aria-hidden="true" />
              <span>Study Q&A</span>
            </Button>
          </>
        )}
        {onCreateMindmapFromHighlights && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            aria-label="Create Mindmap from highlights"
            title="Create a Mindmap on the active Whiteboard from these highlights"
            onClick={handleCreateMindmap}
          >
            <GitBranch className="size-3" aria-hidden="true" />
            <span>{isPdf ? "Mindmap" : "To Mindmap"}</span>
          </Button>
        )}
      </div>
    );
  };

  const renderHighlightsList = (showHeading: boolean, options?: { hideBulkActions?: boolean }) => (
    <div className="space-y-3">
      {showHeading ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <h3 className="m-0 text-xs font-semibold uppercase tracking-wide text-muted">
            Highlights ({displayHighlights.length})
          </h3>
          {!options?.hideBulkActions && renderHighlightsActions()}
        </div>
      ) : (
        !options?.hideBulkActions && hasBulkActions && (
          <div className="flex flex-wrap items-center gap-1.5">
            {renderHighlightsActions()}
          </div>
        )
      )}

      {error && isPdf && (
        <div role="alert" className="rounded-md border border-danger/30 bg-canvas px-2.5 py-1.5 text-xs text-danger">
          {error}
        </div>
      )}

      {renderColorFilterRow()}

      {displayHighlights.length === 0 ? (
        <div className="py-10 text-center">
          <p className="m-0 text-xs font-medium text-ink">No highlights yet</p>
          <p className="mt-1 mb-0 text-xs text-muted">
            {isPdf
              ? "Select text or drag an area on the PDF to save a highlight."
              : "Capture highlights while reviewing this source."}
          </p>
        </div>
      ) : filteredHighlights.length === 0 ? (
        <p className="m-0 py-8 text-center text-xs text-muted">
          No highlights match this color filter.
        </p>
      ) : colorGroupedHighlights ? (
        <div className="space-y-4">
          {colorGroupedHighlights.map((group) => {
            const swatch = group.tone ? PDF_HIGHLIGHT_SWATCHES[group.tone] : null;
            const meaning = group.tone ? PDF_STUDY_COLOR_MEANINGS[group.tone] : null;
            const headingLabel = meaning ? `${group.label} · ${meaning}` : group.label;
            return (
              <section key={group.key} className="space-y-2" aria-label={`${headingLabel} highlights`}>
                <div className="flex items-center gap-1.5 px-0.5 text-2xs font-medium text-muted">
                  {swatch && (
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: swatch.border }}
                      aria-hidden="true"
                    />
                  )}
                  <span>{headingLabel}</span>
                  <span className="tabular-nums opacity-70">{group.items.length}</span>
                </div>
                <div className="space-y-2">
                  {group.items.map(renderHighlightCard)}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="space-y-2">
          {filteredHighlights.map(renderHighlightCard)}
        </div>
      )}
    </div>
  );

  const renderDragGhost = () => (
    dragGhost ? (
      <div
        className="pointer-events-none fixed z-[var(--z-popover)] w-52 rounded-lg border border-accent bg-surface p-2.5"
        style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}
      >
        <div className="truncate text-xs font-semibold text-ink">
          {dragGhost.label}
        </div>
        <div className="text-xs text-muted">Drop on Canvas to place linked</div>
      </div>
    ) : null
  );

  // Full-Page Heptabase Split PDF Workspace
  if (isPdf && layout === "split") {
    return (
      <div className="flex h-full min-h-0 w-full overflow-hidden">
        <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          {renderPdfReader()}
          {rightPaneCollapsed && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => setRightPaneCollapsed(false)}
              aria-label="Open Highlights panel"
              className="absolute top-12 right-3 z-[var(--z-sticky)]"
            >
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
              <span>Highlights ({displayHighlights.length})</span>
            </Button>
          )}
        </div>

        {!rightPaneCollapsed && (
          <aside
            aria-label="PDF highlights and notes"
            style={{ width: splitWidth }}
            className="relative flex h-full shrink-0 border-l border-line bg-surface"
          >
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize highlights panel"
              className="w-1.5 -ml-[3px] shrink-0 cursor-col-resize transition-colors hover:bg-accent/50"
              onPointerDown={startSplitResize}
            />
            {resizingSplitWidth !== null && (
              <span className="pointer-events-none absolute left-2 top-2 z-[var(--z-popover)] rounded bg-button px-1.5 py-0.5 text-xs font-medium tabular-nums text-button-text">
                {resizingSplitWidth}px
              </span>
            )}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
              <div
                data-tauri-drag-region
                className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 pl-3"
                style={{ paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))" }}
              >
                {notesSlot || aiSlot ? (
                  <div
                    role="tablist"
                    aria-label="PDF side panel views"
                    className="inline-flex shrink-0 items-center rounded-md border border-line/70 bg-canvas p-0.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={effectiveSplitTab === "highlights"}
                      onClick={() => setSplitTab("highlights")}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                        effectiveSplitTab === "highlights"
                          ? "bg-surface text-ink"
                          : "text-muted hover:text-ink",
                      )}
                    >
                      <span>Highlights</span>
                      {displayHighlights.length > 0 && (
                        <span className="text-2xs tabular-nums text-muted">
                          {displayHighlights.length}
                        </span>
                      )}
                    </button>
                    {notesSlot && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={effectiveSplitTab === "notes"}
                        onClick={() => setSplitTab("notes")}
                        className={cn(
                          "rounded-sm px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                          effectiveSplitTab === "notes"
                            ? "bg-surface text-ink"
                            : "text-muted hover:text-ink",
                        )}
                      >
                        Notes
                      </button>
                    )}
                    {aiSlot && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={effectiveSplitTab === "ai"}
                        onClick={() => {
                          setSplitTab("ai");
                          setHasOpenedSplitAI(true);
                        }}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-sm px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                          effectiveSplitTab === "ai"
                            ? "bg-surface text-accent"
                            : "text-muted hover:text-ink",
                        )}
                      >
                        <Sparkles size={11} aria-hidden="true" />
                        <span>AI</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="text-xs font-semibold text-ink">Highlights</span>
                    {displayHighlights.length > 0 && (
                      <span className="rounded-full bg-canvas px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted">
                        {displayHighlights.length}
                      </span>
                    )}
                  </div>
                )}
                <div className="flex shrink-0 items-center gap-1">
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label="Collapse side panel"
                    title="Collapse side panel"
                    onClick={() => setRightPaneCollapsed(true)}
                  >
                    <PanelRightClose className="size-3.5" aria-hidden="true" />
                  </IconButton>
                </div>
              </div>

              {aiSlot && (hasOpenedSplitAI || effectiveSplitTab === "ai") && (
                <div
                  className={cn(
                    "min-h-0 flex-1 overflow-hidden",
                    effectiveSplitTab !== "ai" && "hidden",
                  )}
                >
                  {aiSlot}
                </div>
              )}

              {effectiveSplitTab === "notes" && notesSlot ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 no-scrollbar">
                  {notesSlot}
                </div>
              ) : effectiveSplitTab === "highlights" ? (
                <div className="min-h-0 flex-1 overflow-y-auto p-3 no-scrollbar">
                  {renderHighlightsList(false)}
                </div>
              ) : null}
            </div>
          </aside>
        )}

        {renderDragGhost()}
      </div>
    );
  }

  // Compact PDF Workspace (Side Cards next to Whiteboard)
  if (isPdf && compact) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col bg-surface">
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-surface px-2.5">
          <div className="flex min-w-0 items-center gap-2">
            {headerLeftSlot}
            <div
              role="tablist"
              aria-label="PDF side card views"
              className="inline-flex shrink-0 items-center rounded-md border border-line/70 bg-canvas p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveCompactTab === "reader"}
                onClick={() => setCompactTab("reader")}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                  effectiveCompactTab === "reader"
                    ? "bg-surface text-ink"
                    : "text-muted hover:text-ink",
                )}
              >
                Reader
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveCompactTab === "highlights"}
                onClick={() => setCompactTab("highlights")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                  effectiveCompactTab === "highlights"
                    ? "bg-surface text-ink"
                    : "text-muted hover:text-ink",
                )}
              >
                <span>Highlights</span>
                {displayHighlights.length > 0 && (
                  <span className="text-2xs tabular-nums text-muted">
                    {displayHighlights.length}
                  </span>
                )}
              </button>
              {notesSlot && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveCompactTab === "notes"}
                  onClick={() => setCompactTab("notes")}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors",
                    effectiveCompactTab === "notes"
                      ? "bg-surface text-ink"
                      : "text-muted hover:text-ink",
                  )}
                >
                  Notes
                </button>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {headerRightSlot}
          </div>
        </div>

        {effectiveCompactTab === "reader" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 overflow-hidden">
              {renderPdfReader()}
            </div>
            {error && (
              <p role="alert" className="m-0 shrink-0 border-t border-line bg-surface px-3 py-1.5 text-xs text-danger">
                {error}
              </p>
            )}
          </div>
        )}

        {effectiveCompactTab === "highlights" && (
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 no-scrollbar">
            {renderHighlightsList(false)}
          </div>
        )}

        {effectiveCompactTab === "notes" && notesSlot && (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 no-scrollbar">
            {notesSlot}
          </div>
        )}

        {renderDragGhost()}
      </div>
    );
  }

  // Stacked fallback (non-PDF video/audio/YouTube sources, or non-compact stacked PDF)
  return (
    <div className={compact ? "space-y-3" : "space-y-5"}>
      {/* Primary Media Reader */}
      <div className="space-y-2.5">
        {isPdf && (
          <div className="h-[70vh] min-h-[520px] overflow-hidden rounded-lg border border-line">
            {renderPdfReader()}
          </div>
        )}

        {isYoutube && media.youtubeId && (
          <div className="overflow-hidden rounded-lg border border-line bg-canvas">
            <div className="aspect-video w-full">
              <iframe
                key={ytSeek.key}
                src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(media.youtubeId)}?start=${ytSeek.start}`}
                title={sourceTitle}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="h-full w-full border-0"
              />
            </div>
          </div>
        )}

        {media.mediaType === "video" && (
          <video
            ref={videoRef}
            controls
            preload="metadata"
            src={media.src}
            onLoadedMetadata={() => {
              if (startSecs > 0 && videoRef.current) {
                videoRef.current.currentTime = startSecs;
              }
            }}
            onTimeUpdate={() => {
              if (videoRef.current) setCurrentTime(Math.floor(videoRef.current.currentTime));
            }}
            className={cn(
              "w-full rounded-lg border border-line bg-canvas",
              compact ? "max-h-[260px]" : "max-h-[420px]",
            )}
          />
        )}

        {media.mediaType === "audio" && (
          <AudioPlayerBar
            src={media.src}
            label={sourceTitle}
            initialSeconds={startSecs}
            audioRef={audioRef}
            onTimeUpdate={(secs) => setCurrentTime(secs)}
            onGenerateTranscript={() => setMediaTab("transcript")}
          />
        )}

        {!isPdf && (
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5 font-mono">
              <Clock className="size-3.5" aria-hidden="true" />
              <span>{formatTimestamp(currentTime)}</span>
            </span>
            {!isYoutube && (
              <Button type="button" variant="secondary" size="xs" onClick={handleCaptureCurrentTime}>
                Capture current time
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Capture Highlight & Transcript Tabs (Video & Audio) */}
      {!isPdf && (
        <div role="tablist" aria-label="Media source panels" className="flex items-center gap-1 border-b border-line pb-1.5">
          <button
            type="button"
            role="tab"
            aria-selected={mediaTab === "highlights"}
            onClick={() => setMediaTab("highlights")}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              mediaTab === "highlights" ? "bg-tint text-accent" : "text-muted hover:bg-tint hover:text-ink",
            )}
          >
            Highlights ({displayHighlights.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mediaTab === "transcript"}
            onClick={() => setMediaTab("transcript")}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              mediaTab === "transcript" ? "bg-tint text-accent" : "text-muted hover:bg-tint hover:text-ink",
            )}
          >
            Transcript
          </button>
        </div>
      )}

      {!isPdf && mediaTab === "transcript" && (
        <NoteTranscriptPanel
          sourceNoteId={sourceNoteId}
          sourceTitle={sourceTitle}
          compact={compact}
          currentTimeSeconds={currentTime}
          existingHighlightTimestamps={displayHighlights
            .map((h) => h.timestampSeconds)
            .filter((ts): ts is number => typeof ts === "number" && Number.isFinite(ts))}
          onSeek={seekMediaTo}
          onCreateTimestampHighlight={async (seconds, segQuote) => {
            const result = await createNoteHighlight(sourceNoteId, {
              kind: "timestamp",
              timestampSeconds: seconds,
              quote: segQuote,
              color: "yellow",
            });
            store.seed(result.note);
            lastOwnCreatedAtRef.current = Date.now();
            setStructuredHighlights((prev) => (prev.some((h) => h.id === result.highlight.id) ? prev : [...prev, result.highlight]));
            emitHighlightSyncEvent({
              type: "created",
              sourceNoteId,
              highlightId: result.highlight.id,
              highlightNoteId: result.note.id,
              color: result.highlight.color,
              origin: syncOrigin,
            });
            onHighlightCreated(result.note);
          }}
        />
      )}

      {/* Capture Highlight Panel (Video & Audio timestamp capture) */}
      {!isPdf && mediaTab === "highlights" && (
        <div className={cn("space-y-3 rounded-lg border border-line bg-surface", compact ? "p-3" : "p-4")}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-medium text-ink">
              <BookmarkPlus className="size-4 text-accent" aria-hidden="true" />
              <span>Capture Highlight</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted">Timestamp</span>
              <Input
                inputSize="sm"
                value={locationInput}
                onChange={(event) => setLocationInput(event.target.value)}
                placeholder="00:00"
                className="w-24 font-mono"
                aria-label="Highlight timestamp"
              />
            </div>
          </div>

          <textarea
            rows={compact ? 2 : 3}
            value={quote}
            onChange={(event) => setQuote(event.target.value)}
            placeholder="Paste or type a quote from this source..."
            className="w-full resize-y rounded-md border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-accent"
          />

          <Input
            inputSize="sm"
            value={annotation}
            onChange={(event) => setAnnotation(event.target.value)}
            placeholder="Add an annotation or note (optional)..."
          />

          {error && <p className="m-0 text-xs text-danger">{error}</p>}

          <div className="flex justify-end">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={!quote.trim() || saving}
              onClick={() => {
                void handleSaveHighlight();
              }}
            >
              {saving ? "Saving..." : "Save Highlight Card"}
            </Button>
          </div>
        </div>
      )}

      {/* Source Highlights List */}
      {(isPdf || mediaTab === "highlights") && renderHighlightsList(true)}

      {renderDragGhost()}
    </div>
  );
}
