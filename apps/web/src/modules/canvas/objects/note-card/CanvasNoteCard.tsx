import { ArrowUpRight, BookOpen, ChevronsDownUp, ChevronsUpDown, ExternalLink, MapPin, MoreHorizontal } from "lucide-react";
import { IconButton } from "../../../../shared/ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { notifyEntityEvent } from "../../../../platform/api/library-invalidation";
import { getNote, type Note } from "../../../../platform/api/note-api";
import { uploadNoteMediaAsset } from "../../../../platform/api/media-asset-api";
import {
  createNoteHighlight,
  deleteNoteHighlight,
  listNoteHighlights,
  updateNoteHighlight,
  type NoteHighlight as ApiNoteHighlight,
} from "../../../../platform/api/note-highlight-api";
import type { NotePropertyDisplay, Tag } from "../../../../platform/api/tag-api";
import {
  noteFirstLine,
  notePlainText,
  type CanvasNoteReference,
  type NoteDocument,
  type NoteHighlightTone,
} from "../../../../entities/note";
import {
  emitHighlightSyncEvent,
  ensureNoteDocument,
  extractAnnotationFromHighlightSummary,
  extractPrimaryMediaFromDoc,
  findBlockById,
  formatPropertyDisplayValue,
  formatTimestamp,
  getSharedNoteStore,
  hydrateHighlightTones,
  markdownToNoteDocument,
  MarkdownNoteEditor,
  NoteConflictBanner,
  noteDocumentToMarkdown,
  NoteReadView,
  parseSourceLocationFromHref,
  PDF_HIGHLIGHT_SWATCHES,
  PdfInteractiveReader,
  readCachedHighlightTone,
  subscribeHighlightSync,
  updateHighlightNoteAnnotation,
  useNoteSurfaceActions,
  type CanvasNoteEntry,
  type NoteActivationPoint,
  type NoteSaveState,
} from "../../../note-editor";
import {
  NOTE_CARD_MIN_HEIGHT,
  noteCardBodyMaxHeight,
  noteCardDetail,
  noteCardFrame,
  noteCardLabelFontSize,
  type NoteCardDetail,
} from "./model/note-card-layout";

export type CanvasViewport = { zoom: number; scrollX: number; scrollY: number };

const MARKDOWN_LINK_RE = /\[[^\]]+\]\(([^)\s]+)\)/g;
const PDF_READER_SYNC_ORIGIN = "pdf-interactive-reader";

function applyAnnotationToHighlightExcerpt(item: ApiNoteHighlight, nextAnnotation: string): string {
  const trimmed = nextAnnotation.trim();
  const leading = item.kind === "area" ? "Area highlight" : item.quote.trim();
  return [leading, trimmed].filter(Boolean).join("\n\n");
}

function findFirstSourceLocation(text: string) {
  let fallback: ReturnType<typeof parseSourceLocationFromHref> = null;
  MARKDOWN_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_LINK_RE.exec(text)) !== null) {
    if (match.index > 0 && text[match.index - 1] === "!") continue;
    const parsed = parseSourceLocationFromHref(match[1]);
    if (!parsed) continue;
    if (
      parsed.page !== undefined
      || parsed.highlightId !== undefined
      || parsed.timestampSeconds !== undefined
    ) {
      return parsed;
    }
    if (!fallback) fallback = parsed;
  }
  return fallback;
}

export function NoteCardStatus({
  entry,
  onRetry,
  onRemoveMissing,
  onRestore,
}: {
  entry: Exclude<CanvasNoteEntry, { status: "ready" }>;
  onRetry: () => void;
  onRemoveMissing?: () => void;
  onRestore?: () => void;
}) {
  if (entry.status === "trashed") {
    return (
      <div className="flex flex-col items-start gap-1.5 px-3.5 py-2.5 text-nav leading-5 text-muted" role="status">
        <span>This Note is in Trash.</span>
        <div className="flex flex-wrap gap-1.5">
          {onRestore && (
            <button type="button" className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-accent hover:bg-tint" onClick={onRestore}>
              Restore
            </button>
          )}
          {onRemoveMissing && (
            <button type="button" className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-danger hover:bg-tint" onClick={onRemoveMissing}>
              Remove from canvas
            </button>
          )}
        </div>
      </div>
    );
  }
  if (entry.status === "loading") {
    return (
      <div className="grid content-start gap-2 px-3.5 py-3" aria-busy="true" aria-label="Loading Note">
        <span className="h-2.5 w-3/5 rounded bg-tint" />
        <span className="h-2.5 w-4/5 rounded bg-tint" />
        <span className="h-2.5 w-2/5 rounded bg-tint" />
      </div>
    );
  }
  if (entry.status === "missing") {
    return (
      <div className="flex flex-col items-start gap-1.5 px-3.5 py-2.5 text-nav leading-5 text-muted" role="status">
        <span>This Note is no longer available.</span>
        {onRemoveMissing && (
          <button
            type="button"
            className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-danger hover:bg-tint"
            onClick={onRemoveMissing}
          >
            Remove from canvas
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1.5 px-3.5 py-2.5 text-nav leading-5 text-muted" role="alert">
      <span>{entry.message}</span>
      <button type="button" className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-accent hover:bg-tint" onClick={onRetry}>Retry</button>
    </div>
  );
}

const saveIndicatorLabel: Partial<Record<NoteSaveState, string>> = {
  pending: "Unsaved changes",
  saving: "Saving",
  error: "Save failed",
  conflict: "Save conflict",
};

function NoteSaveIndicator({ state }: { state: NoteSaveState | undefined }) {
  const label = state ? saveIndicatorLabel[state] : undefined;
  if (!state || !label) return null;
  const failed = state === "error" || state === "conflict";
  return <span className={"notespace-note-ui pointer-events-none absolute right-2 top-2 size-1.5 rounded-full " + (failed ? "bg-danger" : "bg-muted/50")} data-note-save={state} title={label} {...(failed ? { role: "img", "aria-label": label } : { "aria-hidden": true })} />;
}

function NoteLabel({ document, zoom, lines }: { document: NoteDocument; zoom: number; lines: 1 | 2 | "full" }) {
  const label = noteFirstLine(document);
  const clampClass = lines === 1 ? "truncate" : lines === 2 ? "line-clamp-2" : "line-clamp-3 break-words";
  return <p className={"m-0 px-3.5 py-2.5 font-semibold leading-tight text-ink " + clampClass} style={{ fontSize: noteCardLabelFontSize(zoom, lines === 1) }} data-note-label="">{label}</p>;
}

export type CanvasNoteCardFloatingActions = {
  onToggleFold: () => void;
  onOpenSidePanel?: () => void;
  onOpenFullPage: () => void;
  onDrawConnection: () => void;
  onOpenMoreMenu: (point: { x: number; y: number }) => void;
};

export type CanvasNoteCardProps = {
  element: OrderedExcalidrawElement;
  reference: CanvasNoteReference;
  entry: CanvasNoteEntry;
  saveState: NoteSaveState | undefined;
  workspaceId: string;
  viewport: CanvasViewport;
  selected: boolean;
  editing: boolean;
  fullFoldedTitle?: boolean;
  activationPoint?: NoteActivationPoint | null;
  highlightBlockId?: string | null;
  tags?: readonly Tag[];
  properties?: readonly NotePropertyDisplay[];
  cardActions?: CanvasNoteCardFloatingActions;
  onEditingChange: (elementId: string | null) => void;
  onDocumentChange: (noteId: string, document: NoteDocument) => void;
  readDocument: (noteId: string) => NoteDocument | undefined;
  onRetry: (noteId: string) => void;
  onRestore?: (noteId: string) => void;
  onRemoveMissing?: (elementId: string) => void;
  onAutoResize: (elementId: string, height: number) => void;
  onMoveNote?: (elementId: string, x: number, y: number, commit: boolean) => void;
  onNotifySuccess?: (message: string) => void;
  onError: (message: string) => void;
};

function NoteCardBody({
  elementId,
  entry,
  editable,
  folded,
  fullFoldedTitle,
  detail,
  zoom,
  bodyMaxHeight,
  highlightBlockId,
  tags,
  properties,
  onDocumentChange,
  onAutoResize,
  onNotifySuccess,
  onRetry,
  onRemoveMissing,
  onRestore,
  renderEditor,
}: {
  elementId: string;
  entry: CanvasNoteEntry;
  editable: boolean;
  folded: boolean;
  fullFoldedTitle?: boolean;
  detail: NoteCardDetail;
  zoom: number;
  bodyMaxHeight?: number;
  highlightBlockId?: string | null;
  tags?: readonly Tag[];
  properties?: readonly NotePropertyDisplay[];
  onDocumentChange: (noteId: string, document: NoteDocument) => void;
  onAutoResize: (elementId: string, height: number) => void;
  onNotifySuccess?: (message: string) => void;
  onRetry: () => void;
  onRemoveMissing?: () => void;
  onRestore?: () => void;
  renderEditor: (note: Note) => ReactNode;
}) {
  const readScrollRef = useRef<HTMLDivElement>(null);
  const surfaceActions = useNoteSurfaceActions();
  const noteId = entry.status === "ready" ? entry.note.id : "";
  const readyDocument = useMemo(
    () => (entry.status === "ready" ? ensureNoteDocument(entry.note.document) : null),
    [entry],
  );
  const noteKind = entry.status === "ready" ? entry.note.kind : undefined;
  const highlightSourceLoc = useMemo(
    () => (noteKind === "highlight" && readyDocument ? findFirstSourceLocation(noteDocumentToMarkdown(readyDocument)) : null),
    [noteKind, readyDocument],
  );
  // Interactive task checkboxes, toggles, and inline marks write Canonical Doc JSON v2 straight to the shared store.
  const handleReadDocumentChange = useCallback((nextDoc: NoteDocument) => {
    if (!noteId) return;
    onDocumentChange(noteId, nextDoc);
  }, [noteId, onDocumentChange]);
  const onCopyBlockLink = useCallback((blockIndex: number, existingBlockId?: string) => {
    if (!noteId || !readyDocument) return;
    const targetBlock = existingBlockId
      ? findBlockById(readyDocument, existingBlockId)?.node
      : readyDocument.content[blockIndex];
    const blockId = existingBlockId || targetBlock?.attrs.blockId;
    if (!blockId) return;
    const rawExcerpt = targetBlock
      ? notePlainText({ type: "doc", version: 2, content: [targetBlock] }).replace(/\s+/g, " ").trim()
      : "";
    const excerpt = rawExcerpt.length > 80 ? `${rawExcerpt.slice(0, 79).trimEnd()}…` : rawExcerpt;
    const label = (excerpt || noteFirstLine(readyDocument) || "Block").replace(/[[\]]/g, "\\$&");
    const href = `/cards/${encodeURIComponent(noteId)}?blockId=${encodeURIComponent(blockId)}`;
    void navigator.clipboard?.writeText(`[${label}](${href})`).then(() => {
      onNotifySuccess?.("Block link copied.");
    }).catch(() => undefined);
  }, [noteId, readyDocument, onNotifySuccess]);
  const readAutoFitActive = !editable && !folded && detail !== "label" && entry.status === "ready";

  useEffect(() => {
    if (!readAutoFitActive || typeof ResizeObserver === "undefined") return;
    const contentNode = readScrollRef.current?.querySelector<HTMLElement>("[data-note-card-content]")
      ?? readScrollRef.current?.querySelector<HTMLElement>(".notespace-note-content");
    if (!contentNode) return;
    const reportSize = () => {
      onAutoResize(elementId, Math.max(NOTE_CARD_MIN_HEIGHT, Math.ceil(contentNode.scrollHeight + 24)));
    };
    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(contentNode);
    return () => observer.disconnect();
  }, [readAutoFitActive, elementId, onAutoResize, readyDocument, tags, highlightSourceLoc]);

  if (entry.status !== "ready") return <NoteCardStatus entry={entry} onRetry={onRetry} onRemoveMissing={onRemoveMissing} onRestore={onRestore} />;
  if (editable) return renderEditor(entry.note);
  if (folded) return <NoteLabel document={entry.note.document} zoom={zoom} lines={fullFoldedTitle ? "full" : 1} />;
  if (detail === "label") return <NoteLabel document={entry.note.document} zoom={zoom} lines={2} />;
  const visibleTags = tags?.slice(0, 3) ?? [];
  const hiddenTagCount = tags && tags.length > 3 ? tags.length - 3 : 0;
  const visibleProps = (properties ?? [])
    .map((prop) => ({
      id: prop.propertyId,
      name: prop.propertyName,
      display: formatPropertyDisplayValue({ kind: prop.kind, options: prop.options }, prop.value),
    }))
    .filter((item) => item.display !== "")
    .slice(0, 3);
  const openInSideCards = surfaceActions.openInSideCards;
  return (
    <div
      ref={readScrollRef}
      data-note-scroll=""
      className="no-scrollbar overflow-y-auto overscroll-contain"
      style={bodyMaxHeight ? { maxHeight: bodyMaxHeight } : undefined}
    >
      <div data-note-card-content="">
        <NoteReadView
          noteId={entry.note.id}
          document={entry.note.document}
          highlightBlockId={highlightBlockId}
          onDocumentChange={handleReadDocumentChange}
          onCopyBlockLink={onCopyBlockLink}
        />
        {highlightSourceLoc && openInSideCards && (
          <div className={"pointer-events-none flex flex-wrap items-center gap-1 px-3.5 pt-0.5 " + (visibleTags.length > 0 ? "pb-1" : "pb-2.5")}>
            <button
              type="button"
              data-highlight-locate=""
              className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-line bg-canvas/80 px-2 py-0.5 text-xs font-medium text-muted transition-colors hover:border-accent hover:bg-tint hover:text-ink"
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openInSideCards(highlightSourceLoc.noteId, {
                  page: highlightSourceLoc.page,
                  highlightId: highlightSourceLoc.highlightId,
                  timestampSeconds: highlightSourceLoc.timestampSeconds,
                });
              }}
            >
              <MapPin className="size-3 shrink-0" aria-hidden="true" />
              <span>
                {highlightSourceLoc.page
                  ? `Locate in PDF · p. ${highlightSourceLoc.page}`
                  : highlightSourceLoc.timestampSeconds !== undefined
                    ? `Locate · ${formatTimestamp(highlightSourceLoc.timestampSeconds)}`
                    : "Locate in source"}
              </span>
            </button>
          </div>
        )}
        {(visibleTags.length > 0 || visibleProps.length > 0) && (
          <div className="pointer-events-none flex flex-wrap items-center gap-1 px-3.5 pb-2.5 pt-0.5" data-note-card-tags="">
            {visibleTags.map((tag) => (
              <span
                key={tag.id}
                className="pointer-events-none rounded-full border border-line/70 bg-canvas/70 px-1.5 py-0.5 text-2xs leading-tight text-muted"
              >
                #{tag.name}
              </span>
            ))}
            {hiddenTagCount > 0 && (
              <span className="pointer-events-none rounded-full border border-line/70 bg-canvas/70 px-1.5 py-0.5 text-2xs leading-tight text-muted">
                +{hiddenTagCount}
              </span>
            )}
            {visibleProps.map((prop) => (
              <span
                key={prop.id}
                className="pointer-events-none max-w-[140px] truncate rounded border border-line/70 bg-tint/60 px-1.5 py-0.5 text-2xs leading-tight text-ink"
              >
                {prop.name}: {prop.display}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function CanvasInlinePdfReader({
  note,
  src,
  height,
  onError,
  onEscape,
}: {
  note: Note;
  src: string;
  height: number;
  onError: (message: string) => void;
  onEscape: () => void;
}) {
  const store = getSharedNoteStore();
  const surfaceActions = useNoteSurfaceActions();
  const syncOrigin = `canvas-inline-pdf:${useId()}`;
  const [page, setPage] = useState(1);
  const [highlights, setHighlights] = useState<ApiNoteHighlight[]>([]);
  const highlightsRef = useRef<ApiNoteHighlight[]>([]);
  const lastOwnCreatedAtRef = useRef<number>(0);
  const refreshInFlightRef = useRef<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const baseSrc = src.split("#")[0]?.trim() ?? "";

  useEffect(() => {
    highlightsRef.current = highlights;
  }, [highlights]);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    void listNoteHighlights(note.id)
      .then((items) => {
        if (cancelled) return;
        hydrateHighlightTones(items);
        highlightsRef.current = items;
        setHighlights(items);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error && error.message ? error.message : "Could not load PDF highlights.";
        setLoadError(message);
      });
    return () => {
      cancelled = true;
    };
  }, [note.id, reloadNonce]);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeHighlightSync(
      (event) => {
        if (event.origin === syncOrigin) return;

        if (event.type === "updated" && event.color) {
          const nextColor = event.color;
          setHighlights((prev) => {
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
          setHighlights((prev) => {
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
          setHighlights((prev) => {
            const next = prev.filter((item) => !(
              (event.highlightId && item.id === event.highlightId)
              || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId)
            ));
            return next.length === prev.length ? prev : next;
          });
          return;
        }

        if (event.type === "created") {
          if (event.highlightId && highlightsRef.current.some((item) => item.id === event.highlightId)) {
            return;
          }
          if (event.origin === PDF_READER_SYNC_ORIGIN && Date.now() - lastOwnCreatedAtRef.current < 400) {
            return;
          }
          if (refreshInFlightRef.current) return;
          refreshInFlightRef.current = true;
          void listNoteHighlights(note.id)
            .then((items) => {
              if (!active) return;
              hydrateHighlightTones(items);
              highlightsRef.current = items;
              setHighlights(items);
            })
            .catch(() => undefined)
            .finally(() => {
              refreshInFlightRef.current = false;
            });
        }
      },
      { sourceNoteId: note.id },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [note.id, syncOrigin]);

  const readerHighlights = useMemo(() => highlights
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
      rects: item.kind === "text" ? item.rects : undefined,
      rect: item.kind === "area" ? item.rects[0] : undefined,
    })), [highlights]);

  const reportPdfError = (error: unknown, fallback: string) => {
    const message = error instanceof Error && error.message ? error.message : fallback;
    setActionError(message);
    onError(message);
  };

  if (!baseSrc) {
    return (
      <div
        className="pointer-events-auto flex flex-col items-start justify-center gap-2 rounded-lg p-4 text-sm text-danger"
        style={{ height: Math.max(200, height) }}
        role="alert"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span className="font-medium">Could not open PDF document.</span>
        <span className="text-xs text-muted">The PDF source link on this card is missing or invalid.</span>
      </div>
    );
  }

  const visibleError = actionError ?? loadError;

  return (
    <div
      className="pointer-events-auto flex flex-col overflow-hidden rounded-lg"
      style={{ height: Math.max(320, height) }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onEscape();
        }
      }}
    >
      {visibleError && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-danger/30 bg-tint px-3 py-1.5 text-xs text-danger"
        >
          <span className="truncate">{visibleError}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            {loadError && (
              <button
                type="button"
                className="rounded border border-line bg-surface px-1.5 py-0.5 text-2xs font-medium text-ink hover:bg-tint"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className="rounded border border-line bg-surface px-1.5 py-0.5 text-2xs font-medium text-muted hover:text-ink"
              onClick={() => {
                setActionError(null);
                setLoadError(null);
              }}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      <PdfInteractiveReader
        src={baseSrc}
        sourceNoteId={note.id}
        sourceTitle={noteFirstLine(note.document) || "PDF"}
        page={page}
        onPageChange={setPage}
        highlights={readerHighlights}
        compact
        canPlaceOnCanvas={Boolean(surfaceActions.placeNoteOnCanvas)}
        onPlaceHighlightOnCanvas={surfaceActions.placeNoteOnCanvas
          ? (highlightNoteId) => surfaceActions.placeNoteOnCanvas?.(highlightNoteId)
          : undefined}
        onOpenHighlightCard={surfaceActions.openInSideCards
          ? (highlightNoteId) => surfaceActions.openInSideCards?.(highlightNoteId)
          : undefined}
        onCreateTextHighlight={async (input) => {
          setActionError(null);
          try {
            const created = await createNoteHighlight(note.id, {
              kind: "text",
              page: input.page,
              quote: input.quote,
              rects: input.rects,
              color: input.color,
              annotation: input.annotation,
            });
            store.seed(created.note);
            lastOwnCreatedAtRef.current = Date.now();
            if (input.placeOnCanvas) {
              surfaceActions.placeNoteOnCanvas?.(created.note.id);
            }
            setHighlights((prev) => (prev.some((h) => h.id === created.highlight.id) ? prev : [...prev, created.highlight]));
            emitHighlightSyncEvent({
              type: "created",
              sourceNoteId: note.id,
              highlightId: created.highlight.id,
              highlightNoteId: created.note.id,
              color: created.highlight.color,
              annotation: input.annotation?.trim() || undefined,
              page: created.highlight.page > 0 ? created.highlight.page : undefined,
              origin: syncOrigin,
            });
          } catch (error) {
            reportPdfError(error, "Could not save text highlight.");
            throw error;
          }
        }}
        onCreateAreaHighlight={async (input) => {
          setActionError(null);
          try {
            const cropFile = new File([input.cropBlob], `area-p${input.page}.png`, { type: "image/png" });
            const uploaded = await uploadNoteMediaAsset(note.id, cropFile);
            const created = await createNoteHighlight(note.id, {
              kind: "area",
              page: input.page,
              rects: [input.rect],
              color: input.color,
              cropAssetSrc: uploaded.src,
              annotation: input.annotation,
            });
            store.seed(created.note);
            lastOwnCreatedAtRef.current = Date.now();
            if (input.placeOnCanvas) {
              surfaceActions.placeNoteOnCanvas?.(created.note.id);
            }
            setHighlights((prev) => (prev.some((h) => h.id === created.highlight.id) ? prev : [...prev, created.highlight]));
            emitHighlightSyncEvent({
              type: "created",
              sourceNoteId: note.id,
              highlightId: created.highlight.id,
              highlightNoteId: created.note.id,
              color: created.highlight.color,
              annotation: input.annotation?.trim() || undefined,
              page: created.highlight.page > 0 ? created.highlight.page : undefined,
              origin: syncOrigin,
            });
          } catch (error) {
            reportPdfError(error, "Could not save area highlight.");
            throw error;
          }
        }}
        onUpdateHighlightColor={async (highlightId, color) => {
          setActionError(null);
          const previous = highlightsRef.current;
          const matched = previous.find((h) => h.id === highlightId);
          setHighlights((prev) => prev.map((h) => (h.id === highlightId ? { ...h, color } : h)));
          try {
            const updated = await updateNoteHighlight(note.id, highlightId, { color });
            setHighlights((prev) => prev.map((h) => (h.id === updated.id ? updated : h)));
            emitHighlightSyncEvent({
              type: "updated",
              sourceNoteId: note.id,
              highlightId: updated.id,
              highlightNoteId: updated.highlightNoteId ?? matched?.highlightNoteId,
              color: updated.color,
              page: updated.page > 0 ? updated.page : undefined,
              origin: syncOrigin,
            });
          } catch (error) {
            setHighlights(previous);
            reportPdfError(error, "Could not update highlight color.");
            throw error;
          }
        }}
        onUpdateHighlightNote={async (highlight, nextAnnotation) => {
          const matched = highlightsRef.current.find((h) => h.id === highlight.id);
          const highlightNoteId = highlight.highlightNoteId ?? matched?.highlightNoteId;
          if (!highlightNoteId) return;

          setActionError(null);
          const normalizedAnnotation = nextAnnotation.trim();
          const previous = highlightsRef.current;
          setHighlights((prev) => prev.map((h) => (
            h.id === highlight.id
              ? { ...h, excerpt: applyAnnotationToHighlightExcerpt(h, normalizedAnnotation) }
              : h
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
              sourceNoteId: note.id,
              highlightId: highlight.id,
              highlightNoteId,
              color: matched?.color,
              annotation: normalizedAnnotation,
              page: matched?.page && matched.page > 0 ? matched.page : undefined,
              origin: syncOrigin,
            });
          } catch (error) {
            setHighlights(previous);
            reportPdfError(error, "Could not update highlight note.");
            throw error;
          }
        }}
        onDeleteHighlight={async (highlightId) => {
          setActionError(null);
          const matched = highlightsRef.current.find((h) => h.id === highlightId);
          const highlightNoteId = matched?.highlightNoteId;
          try {
            await deleteNoteHighlight(note.id, highlightId);
            if (highlightNoteId) {
              notifyEntityEvent({ kind: "card-deleted", noteId: highlightNoteId });
            }
            setHighlights((prev) => prev.filter((h) => h.id !== highlightId));
            emitHighlightSyncEvent({
              type: "deleted",
              sourceNoteId: note.id,
              highlightId,
              highlightNoteId,
              page: matched?.page && matched.page > 0 ? matched.page : undefined,
              origin: syncOrigin,
            });
          } catch (error) {
            reportPdfError(error, "Could not delete highlight.");
            throw error;
          }
        }}
      />
    </div>
  );
}

export function CanvasNoteCard({
  element,
  reference,
  entry,
  saveState,
  workspaceId,
  viewport,
  selected,
  editing,
  fullFoldedTitle = false,
  activationPoint,
  highlightBlockId,
  tags,
  properties,
  cardActions,
  onEditingChange,
  onDocumentChange,
  readDocument,
  onRetry,
  onRestore,
  onRemoveMissing,
  onAutoResize,
  onMoveNote,
  onNotifySuccess,
  onError,
}: CanvasNoteCardProps) {
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    dragCleanupRef.current?.();
  }, []);

  const handleDragHandlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !onMoveNote) return;
    event.preventDefault();
    event.stopPropagation();
    dragCleanupRef.current?.();

    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const originX = element.x;
    const originY = element.y;
    const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
    let lastX = originX;
    let lastY = originY;
    let moved = false;

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - startClientX) / zoom;
      const dy = (moveEvent.clientY - startClientY) / zoom;
      if (!moved && Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      moved = true;
      lastX = originX + dx;
      lastY = originY + dy;
      onMoveNote(element.id, lastX, lastY, false);
    };

    const onPointerUp = () => {
      cleanup();
      if (moved) {
        onMoveNote(element.id, lastX, lastY, true);
      }
    };

    const onPointerCancel = () => {
      cleanup();
      if (moved) {
        onMoveNote(element.id, originX, originY, false);
      }
    };

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      keyEvent.stopImmediatePropagation();
      cleanup();
      if (moved) {
        onMoveNote(element.id, originX, originY, false);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
  }, [element.id, element.x, element.y, onMoveNote, viewport.zoom]);

  const isHighlightCard = (entry.status === "ready" || entry.status === "trashed")
    && entry.note.kind === "highlight";
  const highlightNoteId = isHighlightCard ? entry.note.id : null;
  const [highlightTone, setHighlightTone] = useState<NoteHighlightTone | undefined>(() => (
    highlightNoteId ? (readCachedHighlightTone(highlightNoteId) ?? "yellow") : undefined
  ));

  useEffect(() => {
    if (!highlightNoteId) {
      setHighlightTone(undefined);
      return undefined;
    }
    setHighlightTone(readCachedHighlightTone(highlightNoteId) ?? "yellow");
    return subscribeHighlightSync(
      (event) => {
        if (event.type === "deleted") {
          setHighlightTone(undefined);
        } else if (event.color) {
          setHighlightTone(event.color);
        }
      },
      { highlightNoteId },
    );
  }, [highlightNoteId]);

  const highlightSwatch = isHighlightCard && highlightTone
    ? PDF_HIGHLIGHT_SWATCHES[highlightTone]
    : null;

  const folded = reference.compact === true;
  const editable = editing && entry.status === "ready";
  const detail = noteCardDetail(viewport.zoom, editable);
  const zoomCollapsed = detail === "label" && !editable;
  const collapsed = (folded || zoomCollapsed) && !editable;
  const frame = noteCardFrame(element, viewport, collapsed);
  const bodyMaxHeight = noteCardBodyMaxHeight(element.height, collapsed, reference.heightMode);
  const style = {
    ...frame,
    ...(!collapsed && (reference.heightMode === "fixed" || !editable) ? { height: element.height } : {}),
  } as CSSProperties;
  const frameClass = "absolute border bg-surface text-ink transition-[height,min-height] duration-200 ease-out motion-reduce:transition-none "
    + (reference.shape === "square" ? "rounded-none " : "rounded-lg ")
    + (collapsed ? "overflow-hidden " : "overflow-visible ")
    + (selected || editable ? "border-accent/70 ring-2 ring-accent/15" : "border-line")
    + (editable ? " pointer-events-auto" : " pointer-events-none");

  return (
    <article
      className={frameClass}
      style={style}
      data-note-element={element.id}
      data-note-compact={folded || undefined}
      data-note-height-mode={reference.heightMode ?? "auto"}
      data-note-color={reference.color && reference.color !== "default" ? reference.color : undefined}
      data-note-shape={reference.shape === "square" ? "square" : undefined}
      data-note-selected={selected ? "true" : undefined}
      data-note-editing={editable ? "true" : undefined}
      data-note-state={entry.status}
      data-highlight-card-tone={isHighlightCard ? highlightTone : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={editable ? (event) => event.stopPropagation() : undefined}
      onPointerUp={editable ? (event) => event.stopPropagation() : undefined}
      onMouseDown={editable ? (event) => event.stopPropagation() : undefined}
      onDoubleClick={editable ? (event) => event.stopPropagation() : undefined}
      onDragStart={editable ? (event) => event.stopPropagation() : undefined}
      onDragOver={editable ? (event) => event.stopPropagation() : undefined}
      onDrop={editable ? (event) => event.stopPropagation() : undefined}
      onWheel={editable ? (event) => event.stopPropagation() : undefined}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) onEditingChange(null); }}
    >
      {editable && (
        <div
          data-note-drag-handle="true"
          aria-label="Drag card"
          title="Drag to move card"
          className={
            "flex h-4 w-full shrink-0 cursor-grab items-center justify-center border-b border-line/60 bg-tint/40 transition-colors hover:bg-tint active:cursor-grabbing "
            + (reference.shape === "square" ? "rounded-none" : "rounded-t-lg")
          }
          onPointerDown={handleDragHandlePointerDown}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <span className="h-0.5 w-7 rounded-full bg-muted/40" aria-hidden="true" />
        </div>
      )}
      {highlightSwatch && (
        <span
          className="pointer-events-none absolute inset-y-2 left-0 z-10 w-[3px] rounded-r-full"
          style={{ backgroundColor: highlightSwatch.border }}
          aria-hidden="true"
        />
      )}
      {selected && !editable && cardActions && (
        <div
          className="pointer-events-auto absolute -top-9 left-0 z-[var(--z-popover)] flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 shadow-[var(--shadow-float)]"
          style={{
            transform: `scale(${1 / Math.max(0.5, viewport.zoom)})`,
            transformOrigin: "bottom left",
          }}
          role="toolbar"
          aria-label="Selected card actions"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <IconButton
            size="sm"
            aria-label={folded ? "Unfold card" : "Fold card"}
            title={folded ? "Unfold (Ctrl+Alt+Enter)" : "Fold (Ctrl+Alt+Enter)"}
            onClick={cardActions.onToggleFold}
          >
            {folded ? <ChevronsUpDown className="size-3.5" aria-hidden="true" /> : <ChevronsDownUp className="size-3.5" aria-hidden="true" />}
          </IconButton>
          {cardActions.onOpenSidePanel && (
            <IconButton
              size="sm"
              aria-label="Add to side panel"
              title="Open in Side Panel (Alt+Enter)"
              onClick={cardActions.onOpenSidePanel}
            >
              <BookOpen className="size-3.5" aria-hidden="true" />
            </IconButton>
          )}
          <IconButton
            size="sm"
            aria-label="Open in new tab"
            title="Open full page (Ctrl+Shift+Enter)"
            onClick={cardActions.onOpenFullPage}
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </IconButton>
          <IconButton
            size="sm"
            aria-label="Draw connection"
            title="Draw connection (C)"
            onClick={cardActions.onDrawConnection}
          >
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </IconButton>
          <IconButton
            size="sm"
            aria-label="More card actions"
            title="More actions"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              cardActions.onOpenMoreMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      )}
      {saveState === "conflict" && (
        <div
          className="pointer-events-auto px-2 pt-2"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <NoteConflictBanner
            variant="compact"
            serverNote={getSharedNoteStore().getSnapshot().conflicts[reference.noteId] ?? null}
            onKeepServer={() => getSharedNoteStore().resolveConflictKeepServer(reference.noteId)}
            onKeepLocal={() => getSharedNoteStore().resolveConflictKeepLocal(reference.noteId)}
          />
        </div>
      )}
      <NoteCardBody
        elementId={element.id}
        entry={entry}
        editable={editable}
        folded={collapsed}
        fullFoldedTitle={fullFoldedTitle && folded}
        detail={detail}
        zoom={viewport.zoom}
        bodyMaxHeight={bodyMaxHeight}
        highlightBlockId={highlightBlockId}
        tags={tags}
        properties={properties}
        onDocumentChange={onDocumentChange}
        onAutoResize={onAutoResize}
        onNotifySuccess={onNotifySuccess}
        onRetry={() => onRetry(reference.noteId)}
        onRemoveMissing={onRemoveMissing ? () => onRemoveMissing(element.id) : undefined}
        onRestore={onRestore ? () => onRestore(reference.noteId) : undefined}
        renderEditor={(note) => {
          const pdfMedia = note.kind === "source"
            ? extractPrimaryMediaFromDoc(ensureNoteDocument(note.document))
            : null;
          if (pdfMedia?.mediaType === "pdf") {
            return (
              <CanvasInlinePdfReader
                note={note}
                src={pdfMedia.src}
                height={Math.max(360, element.height)}
                onError={onError}
                onEscape={() => onEditingChange(null)}
              />
            );
          }
          return (
            <div
              className="no-scrollbar overflow-y-auto overscroll-contain [&_[data-notespace-block-editor]]:overscroll-contain"
              style={bodyMaxHeight ? { maxHeight: bodyMaxHeight } : undefined}
              onWheel={(event) => event.stopPropagation()}
            >
              <MarkdownNoteEditor
                noteId={note.id}
                workspaceId={workspaceId}
                document={note.document}
                minHeight={NOTE_CARD_MIN_HEIGHT}
                activationPoint={activationPoint}
                bodyMaxHeight={bodyMaxHeight}
                onDocumentChange={(document) => onDocumentChange(note.id, document)}
                readDocument={readDocument}
                onResize={(height) => onAutoResize(element.id, height)}
                onError={onError}
                onEscape={() => onEditingChange(null)}
              />
            </div>
          );
        }}
      />
      <NoteSaveIndicator state={saveState} />
    </article>
  );
}
