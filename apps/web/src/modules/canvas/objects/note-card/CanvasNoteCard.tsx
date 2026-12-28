import { createPortal } from "react-dom";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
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
import {
  noteFirstLine,
  notePlainText,
  type CanvasNoteReference,
  type NoteBlockNode,
  type NoteDocument,
  type NoteHighlightTone,
} from "../../../../entities/note";
import {
  createOptimisticHighlightId,
  emitHighlightSyncEvent,
  ensureNoteDocument,
  extractAnnotationFromHighlightSummary,
  extractPrimaryMediaFromDoc,
  findBlockById,
  getSharedNoteStore,
  hydrateHighlightTones,
  isOptimisticHighlightId,
  BlockNoteEditor,
  markdownToNoteDocument,
  NoteConflictBanner,
  noteDocumentToMarkdown,
  NoteReadView,
  parseSourceLocationFromHref,
  PdfCleanPreview,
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
  noteCardWorldFrame,
  type NoteCardDetail,
} from "./model/note-card-layout";

export type CanvasViewport = { zoom: number; scrollX: number; scrollY: number };

const PDF_READER_SYNC_ORIGIN = "pdf-interactive-reader";

function applyAnnotationToHighlightExcerpt(item: ApiNoteHighlight, nextAnnotation: string): string {
  const trimmed = nextAnnotation.trim();
  const leading = item.kind === "area" ? "Area highlight" : item.quote.trim();
  return [leading, trimmed].filter(Boolean).join("\n\n");
}

type HighlightCardView = {
  bodyDocument: NoteDocument;
  sourceBlock: NoteBlockNode | null;
  sourceBlockIndex: number;
};

function extractHighlightCardView(doc: NoteDocument): HighlightCardView {
  let sourceBlock: NoteBlockNode | null = null;
  let sourceBlockIndex = -1;

  for (let i = doc.content.length - 1; i >= 0; i -= 1) {
    const block = doc.content[i];
    if (!block || block.type !== "paragraph") continue;
    const plain = notePlainText({ type: "doc", version: 2, content: [block] }).trim();
    if (!/^source:\s*/i.test(plain)) continue;
    for (const inline of block.content ?? []) {
      if (inline.type === "text") {
        const linkMark = inline.marks?.find((m) => m.type === "link");
        if (linkMark && linkMark.type === "link" && parseSourceLocationFromHref(linkMark.attrs.href)) {
          sourceBlock = block;
          sourceBlockIndex = i;
          break;
        }
      } else if (inline.type === "noteReference" && inline.attrs.targetType === "note" && inline.attrs.targetId) {
        sourceBlock = block;
        sourceBlockIndex = i;
        break;
      }
    }
    if (sourceBlock) break;
  }

  const remainingContent = sourceBlockIndex >= 0
    ? doc.content.filter((_, idx) => idx !== sourceBlockIndex)
    : doc.content;
  const bodyDocument: NoteDocument = remainingContent.length > 0
    ? { type: "doc", version: 2, content: remainingContent }
    : doc;

  return {
    bodyDocument,
    sourceBlock,
    sourceBlockIndex,
  };
}

export function NoteCardStatus({
  entry,
  onRetry,
  onRemoveMissing,
}: {
  entry: Exclude<CanvasNoteEntry, { status: "ready" }>;
  onRetry: () => void;
  onRemoveMissing?: () => void;
}) {
  if (entry.status === "trashed") {
    return null;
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

function NoteSummaryPreview({ document, isPdf }: { document: NoteDocument; isPdf: boolean }) {
  const title = noteFirstLine(document) || (isPdf ? "PDF Document" : "Untitled");
  const plain = notePlainText(document).trim();
  const excerpt = plain.startsWith(title)
    ? plain.slice(title.length).trim()
    : plain;
  const trimmedExcerpt = excerpt.length > 220 ? `${excerpt.slice(0, 219).trimEnd()}…` : excerpt;
  return (
    <div className="flex flex-col gap-1.5 overflow-hidden px-3.5 py-2.5" data-note-summary="">
      <p className="m-0 line-clamp-2 text-sm font-semibold leading-snug text-ink">{title}</p>
      {isPdf ? (
        <span className="inline-flex w-fit items-center rounded border border-line bg-tint/70 px-1.5 py-0.5 text-2xs font-medium text-muted">
          PDF · zoom in or click to view
        </span>
      ) : trimmedExcerpt ? (
        <p className="m-0 line-clamp-5 text-xs leading-relaxed text-muted">{trimmedExcerpt}</p>
      ) : null}
    </div>
  );
}

export type CanvasNoteCardProps = {
  element: OrderedExcalidrawElement;
  reference: CanvasNoteReference;
  entry: CanvasNoteEntry;
  saveState: NoteSaveState | undefined;
  workspaceId: string;
  viewport?: CanvasViewport;
  /** When true, card is mounted inside a `worldLayerTransform` GPU container and positioned in scene units. */
  worldPositioned?: boolean;
  /** Zoom level used for LOD/label sizing (can be stabilized to 1 while unfolded and above LOD threshold). */
  zoom?: number;
  /** True when many cards are visible in the viewport simultaneously to trigger lightweight summary LOD. */
  dense?: boolean;
  selected: boolean;
  editing: boolean;
  dropTarget?: boolean;
  dropIndicatorTop?: number | null;
  fullFoldedTitle?: boolean;
  activationPoint?: NoteActivationPoint | null;
  highlightBlockId?: string | null;
  onEditingChange: (elementId: string | null) => void;
  onDocumentChange: (noteId: string, document: NoteDocument) => void;
  readDocument: (noteId: string) => NoteDocument | undefined;
  onRetry: (noteId: string) => void;
  onRemoveMissing?: (elementId: string) => void;
  onAutoResize: (elementId: string, height: number) => void;
  onMoveNote?: (elementId: string, x: number, y: number, commit: boolean) => void;
  onNotifySuccess?: (message: string) => void;
  onError: (message: string) => void;
};

const NoteCardBody = memo(function NoteCardBody({
  elementId,
  entry,
  editable,
  folded,
  fullFoldedTitle,
  detail,
  zoom,
  cardHeight,
  bodyMaxHeight,
  highlightBlockId,
  pdfPage,
  onPdfPageChange,
  onDocumentChange,
  onAutoResize,
  onNotifySuccess,
  onRetry,
  onRemoveMissing,
  renderEditor,
}: {
  elementId: string;
  entry: CanvasNoteEntry;
  editable: boolean;
  folded: boolean;
  fullFoldedTitle?: boolean;
  detail: NoteCardDetail;
  zoom: number;
  cardHeight: number;
  bodyMaxHeight?: number;
  highlightBlockId?: string | null;
  pdfPage?: number | null;
  onPdfPageChange?: (page: number) => void;
  onDocumentChange: (noteId: string, document: NoteDocument) => void;
  onAutoResize: (elementId: string, height: number) => void;
  onNotifySuccess?: (message: string) => void;
  onRetry: () => void;
  onRemoveMissing?: () => void;
  renderEditor: (note: Note) => ReactNode;
}) {
  const readScrollRef = useRef<HTMLDivElement>(null);
  const noteId = entry.status === "ready" ? entry.note.id : "";
  const readyDocument = useMemo(
    () => (entry.status === "ready" ? ensureNoteDocument(entry.note.document) : null),
    [entry],
  );
  const noteKind = entry.status === "ready" ? entry.note.kind : undefined;
  const highlightView = useMemo(
    () => (noteKind === "highlight" && readyDocument ? extractHighlightCardView(readyDocument) : null),
    [noteKind, readyDocument],
  );
  const pdfSourceMedia = useMemo(() => {
    if (noteKind !== "source" || !readyDocument) return null;
    const primary = extractPrimaryMediaFromDoc(readyDocument);
    return primary?.mediaType === "pdf" ? primary : null;
  }, [noteKind, readyDocument]);
  // Interactive task checkboxes, toggles, and inline marks write Canonical Doc JSON v2 straight to the shared store.
  const handleReadDocumentChange = useCallback((nextDoc: NoteDocument) => {
    if (!noteId) return;
    if (highlightView?.sourceBlock && highlightView.sourceBlockIndex >= 0) {
      const content = [...nextDoc.content];
      const insertAt = Math.min(highlightView.sourceBlockIndex, content.length);
      content.splice(insertAt, 0, highlightView.sourceBlock);
      onDocumentChange(noteId, { ...nextDoc, content });
      return;
    }
    onDocumentChange(noteId, nextDoc);
  }, [highlightView, noteId, onDocumentChange]);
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
  const readAutoFitActive = !editable && !folded && detail === "content" && entry.status === "ready" && !pdfSourceMedia;

  useEffect(() => {
    if (!readAutoFitActive || typeof ResizeObserver === "undefined") return;
    const contentNode = readScrollRef.current?.querySelector<HTMLElement>("[data-note-card-content]")
      ?? readScrollRef.current?.querySelector<HTMLElement>(".notespace-note-content");
    if (!contentNode) return;
    const reportSize = () => {
      onAutoResize(elementId, Math.max(NOTE_CARD_MIN_HEIGHT, Math.ceil(contentNode.scrollHeight + 6)));
    };
    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(contentNode);
    return () => observer.disconnect();
  }, [readAutoFitActive, elementId, onAutoResize, readyDocument]);

  if (entry.status !== "ready") return <NoteCardStatus entry={entry} onRetry={onRetry} onRemoveMissing={onRemoveMissing} />;
  if (editable) return renderEditor(entry.note);
  if (folded) return <NoteLabel document={entry.note.document} zoom={zoom} lines={fullFoldedTitle ? "full" : 1} />;
  if (detail === "label") return <NoteLabel document={entry.note.document} zoom={zoom} lines={2} />;
  if (detail === "summary") return <NoteSummaryPreview document={entry.note.document} isPdf={Boolean(pdfSourceMedia)} />;
  if (pdfSourceMedia) {
    const baseSrc = pdfSourceMedia.src.split("#")[0] ?? pdfSourceMedia.src;
    const initialPage = pdfPage ?? (pdfSourceMedia.page ?? 1);
    const previewHeight = Math.max(360, cardHeight);
    return (
      <div className="h-full w-full overflow-hidden rounded-[inherit]">
        <PdfCleanPreview
          item={pdfSourceMedia}
          baseSrc={baseSrc}
          pdfSrc={`${baseSrc}#page=${initialPage}`}
          initialPage={initialPage}
          sourceNoteId={entry.note.id}
          onPageChange={onPdfPageChange}
          fullBleed
          maxHeight={previewHeight}
        />
      </div>
    );
  }
  return (
    <div
      ref={readScrollRef}
      data-note-scroll=""
      className={bodyMaxHeight ? "no-scrollbar overflow-y-auto overscroll-contain" : "overflow-visible"}
      style={bodyMaxHeight ? { maxHeight: bodyMaxHeight } : undefined}
    >
      <div data-note-card-content="" data-highlight-card-body={highlightView ? "" : undefined}>
        <NoteReadView
          noteId={entry.note.id}
          document={highlightView ? highlightView.bodyDocument : entry.note.document}
          highlightBlockId={highlightBlockId}
          onDocumentChange={handleReadDocumentChange}
          onCopyBlockLink={onCopyBlockLink}
        />
      </div>
    </div>
  );
});

function CanvasInlinePdfReader({
  note,
  src,
  height,
  initialPage,
  onPageChange,
  onError,
  onEscape,
}: {
  note: Note;
  src: string;
  height: number;
  initialPage?: number;
  onPageChange?: (page: number) => void;
  onError: (message: string) => void;
  onEscape: () => void;
}) {
  const store = getSharedNoteStore();
  const surfaceActions = useNoteSurfaceActions();
  const syncOrigin = `canvas-inline-pdf:${useId()}`;
  const resolvedInitialPage = Math.max(1, initialPage ?? 1);
  const [page, setPage] = useState(resolvedInitialPage);
  const handlePageChange = useCallback((nextPage: number) => {
    setPage(nextPage);
    onPageChange?.(nextPage);
  }, [onPageChange]);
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
      quotePrefix: item.quotePrefix || undefined,
      quoteSuffix: item.quoteSuffix || undefined,
      sourceRevision: item.sourceRevision || undefined,
      rects: item.kind === "text" ? item.rects : undefined,
      rect: item.kind === "area" ? item.rects[0] : undefined,
    })), [highlights]);

  const [dragGhost, setDragGhost] = useState<{ noteId: string; label: string; x: number; y: number } | null>(null);

  const handleDragHighlightPointerDown = useCallback((
    event: ReactPointerEvent<HTMLElement>,
    highlightNoteId: string,
    label: string,
  ) => {
    const placeNote = surfaceActions.placeNoteOnCanvas;
    if (event.button !== 0 || !placeNote) return;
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
      if (!dragging && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= 6) {
        dragging = true;
      }
      if (dragging) {
        setDragGhost({ noteId: highlightNoteId, label, x: moveEvent.clientX, y: moveEvent.clientY });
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
      if (
        target instanceof Element
        && target.closest("[data-notespace-canvas-surface]")
        && !target.closest("[data-canvas-inline-pdf]")
      ) {
        placeNote(highlightNoteId, { clientPoint: { x: upEvent.clientX, y: upEvent.clientY } });
      }
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
  }, [surfaceActions]);

  const reportPdfError = useCallback((error: unknown, fallback: string) => {
    const message = error instanceof Error && error.message ? error.message : fallback;
    setActionError(message);
    onError(message);
  }, [onError]);

  const handleCreateTextHighlight = useCallback(async (input: {
    page: number;
    quote: string;
    rects: Array<{ x: number; y: number; width: number; height: number }>;
    color: NoteHighlightTone;
    annotation?: string;
    placeOnCanvas?: boolean;
    sourceAssetId?: string;
    quotePrefix?: string;
    quoteSuffix?: string;
  }) => {
    setActionError(null);
    const optimisticId = createOptimisticHighlightId();
    const trimmedAnnotation = input.annotation?.trim() || "";
    const optimisticHighlight: ApiNoteHighlight = {
      id: optimisticId,
      sourceNoteId: note.id,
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
    setHighlights((prev) => [...prev, optimisticHighlight]);
    try {
      const created = await createNoteHighlight(note.id, {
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
      store.seed(created.note);
      lastOwnCreatedAtRef.current = Date.now();
      if (input.placeOnCanvas) {
        surfaceActions.placeNoteOnCanvas?.(created.note.id);
      }
      setHighlights((prev) => {
        const replaced = prev.map((h) => (h.id === optimisticId ? created.highlight : h));
        return replaced.some((h) => h.id === created.highlight.id)
          ? replaced
          : [...replaced.filter((h) => h.id !== optimisticId), created.highlight];
      });
      emitHighlightSyncEvent({
        type: "created",
        sourceNoteId: note.id,
        highlightId: created.highlight.id,
        highlightNoteId: created.note.id,
        color: created.highlight.color,
        annotation: trimmedAnnotation || undefined,
        page: created.highlight.page > 0 ? created.highlight.page : undefined,
        origin: syncOrigin,
      });
    } catch (error) {
      setHighlights((prev) => prev.filter((h) => h.id !== optimisticId));
      reportPdfError(error, "Could not save text highlight.");
      throw error;
    }
  }, [note.id, reportPdfError, store, surfaceActions, syncOrigin]);

  const handleCreateAreaHighlight = useCallback(async (input: {
    page: number;
    rect: { x: number; y: number; width: number; height: number };
    cropBlob: Blob;
    color: NoteHighlightTone;
    annotation?: string;
    placeOnCanvas?: boolean;
    sourceAssetId?: string;
  }) => {
    setActionError(null);
    const optimisticId = createOptimisticHighlightId();
    const trimmedAnnotation = input.annotation?.trim() || "";
    const optimisticHighlight: ApiNoteHighlight = {
      id: optimisticId,
      sourceNoteId: note.id,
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
    setHighlights((prev) => [...prev, optimisticHighlight]);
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
        sourceAssetId: input.sourceAssetId,
      });
      store.seed(created.note);
      lastOwnCreatedAtRef.current = Date.now();
      if (input.placeOnCanvas) {
        surfaceActions.placeNoteOnCanvas?.(created.note.id);
      }
      setHighlights((prev) => {
        const replaced = prev.map((h) => (h.id === optimisticId ? created.highlight : h));
        return replaced.some((h) => h.id === created.highlight.id)
          ? replaced
          : [...replaced.filter((h) => h.id !== optimisticId), created.highlight];
      });
      emitHighlightSyncEvent({
        type: "created",
        sourceNoteId: note.id,
        highlightId: created.highlight.id,
        highlightNoteId: created.note.id,
        color: created.highlight.color,
        annotation: trimmedAnnotation || undefined,
        page: created.highlight.page > 0 ? created.highlight.page : undefined,
        origin: syncOrigin,
      });
    } catch (error) {
      setHighlights((prev) => prev.filter((h) => h.id !== optimisticId));
      reportPdfError(error, "Could not save area highlight.");
      throw error;
    }
  }, [note.id, reportPdfError, store, surfaceActions, syncOrigin]);

  const handleUpdateHighlightColor = useCallback(async (highlightId: string, color: NoteHighlightTone) => {
    if (isOptimisticHighlightId(highlightId)) return;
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
  }, [note.id, reportPdfError, syncOrigin]);

  const handleUpdateHighlightAnnotation = useCallback(async (highlightId: string, annotation: string) => {
    if (isOptimisticHighlightId(highlightId)) return;
    setActionError(null);
    const previous = highlightsRef.current;
    const matched = previous.find((h) => h.id === highlightId);
    const highlightNoteId = matched?.highlightNoteId;
    if (!highlightNoteId) return;
    const normalizedAnnotation = annotation.trim();
    setHighlights((prev) => prev.map((h) => (
      h.id === highlightId ? { ...h, excerpt: applyAnnotationToHighlightExcerpt(h, normalizedAnnotation) } : h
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
        highlightId,
        highlightNoteId,
        annotation: normalizedAnnotation,
        page: matched?.page && matched.page > 0 ? matched.page : undefined,
        origin: syncOrigin,
      });
    } catch (error) {
      setHighlights(previous);
      reportPdfError(error, "Could not update highlight note.");
      throw error;
    }
  }, [note.id, reportPdfError, store, syncOrigin]);

  const handleDeleteHighlight = useCallback(async (highlightId: string) => {
    if (isOptimisticHighlightId(highlightId)) return;
    setActionError(null);
    const previous = highlightsRef.current;
    const matched = previous.find((h) => h.id === highlightId);
    const highlightNoteId = matched?.highlightNoteId;
    setHighlights((prev) => prev.filter((h) => h.id !== highlightId));
    try {
      await deleteNoteHighlight(note.id, highlightId);
      if (highlightNoteId) {
        notifyEntityEvent({ kind: "card-deleted", noteId: highlightNoteId });
      }
      emitHighlightSyncEvent({
        type: "deleted",
        sourceNoteId: note.id,
        highlightId,
        highlightNoteId,
        page: matched?.page && matched.page > 0 ? matched.page : undefined,
        origin: syncOrigin,
      });
    } catch (error) {
      setHighlights(previous);
      reportPdfError(error, "Could not delete highlight.");
      throw error;
    }
  }, [note.id, reportPdfError, syncOrigin]);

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
      data-canvas-inline-pdf=""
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
        hasExplicitInitialPage={Boolean(initialPage && initialPage > 1)}
        onPageChange={handlePageChange}
        highlights={readerHighlights}
        compact
        canPlaceOnCanvas={Boolean(surfaceActions.placeNoteOnCanvas)}
        onPlaceHighlightOnCanvas={surfaceActions.placeNoteOnCanvas
          ? (highlightNoteId) => surfaceActions.placeNoteOnCanvas?.(highlightNoteId)
          : undefined}
        onDragHighlightPointerDown={surfaceActions.placeNoteOnCanvas ? handleDragHighlightPointerDown : undefined}
        onOpenHighlightCard={surfaceActions.openInSideCards
          ? (highlightNoteId) => surfaceActions.openInSideCards?.(highlightNoteId)
          : undefined}
        onCreateTextHighlight={handleCreateTextHighlight}
        onCreateAreaHighlight={handleCreateAreaHighlight}
        onUpdateHighlightColor={handleUpdateHighlightColor}
        onUpdateHighlightAnnotation={handleUpdateHighlightAnnotation}
        onDeleteHighlight={handleDeleteHighlight}
      />
      {dragGhost && typeof document !== "undefined" && createPortal(
        <div
          className="pointer-events-none fixed z-[var(--z-popover)] w-52 rounded-lg border border-accent bg-surface p-2.5"
          style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}
        >
          <div className="truncate text-xs font-semibold text-ink">
            {dragGhost.label}
          </div>
          <div className="text-xs text-muted">Drop on Canvas to place linked</div>
        </div>,
        document.body,
      )}
    </div>
  );
}

export const CanvasNoteCard = memo(function CanvasNoteCard({
  element,
  reference,
  entry,
  saveState,
  workspaceId,
  viewport,
  worldPositioned = false,
  zoom,
  dense = false,
  selected,
  editing,
  dropTarget = false,
  dropIndicatorTop = null,
  fullFoldedTitle = false,
  activationPoint,
  highlightBlockId,
  onEditingChange,
  onDocumentChange,
  readDocument,
  onRetry,
  onRemoveMissing,
  onAutoResize,
  onNotifySuccess,
  onError,
}: CanvasNoteCardProps) {
  const isHighlightCard = entry.status === "ready"
    && entry.note.kind === "highlight";
  const highlightNoteId = isHighlightCard ? entry.note.id : null;
  const [highlightTone, setHighlightTone] = useState<NoteHighlightTone | undefined>(() => (
    highlightNoteId ? (readCachedHighlightTone(highlightNoteId) ?? "yellow") : undefined
  ));
  const [pdfPage, setPdfPage] = useState<number | null>(null);

  useEffect(() => {
    setPdfPage(null);
  }, [reference.noteId]);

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

  const effectiveZoom = zoom ?? viewport?.zoom ?? 1;
  const folded = reference.compact === true;
  const editable = editing && entry.status === "ready";
  const detail = noteCardDetail(effectiveZoom, editable, { dense, selected });
  const zoomCollapsed = detail === "label" && !editable;
  const collapsed = (folded || zoomCollapsed) && !editable;
  const frame = worldPositioned
    ? noteCardWorldFrame(element, collapsed)
    : noteCardFrame(element, viewport ?? { zoom: effectiveZoom, scrollX: 0, scrollY: 0 }, collapsed);
  const isPdfSourceCard = entry.status === "ready"
    && entry.note.kind === "source"
    && extractPrimaryMediaFromDoc(ensureNoteDocument(entry.note.document))?.mediaType === "pdf";
  const bodyMaxHeight = noteCardBodyMaxHeight(element.height, collapsed, reference.heightMode);
  const style = {
    ...frame,
    ...(!collapsed && (reference.heightMode === "fixed" || (!editable && isPdfSourceCard)) ? { height: element.height } : {}),
    ...(editable ? {} : detail === "summary" || collapsed ? { contain: "layout style paint" } : { contain: "layout style" }),
  } as CSSProperties;
  const frameClass = "absolute border bg-surface text-ink transition-[height,min-height] duration-200 ease-out motion-reduce:transition-none "
    + (reference.shape === "square" ? "rounded-none " : "rounded-lg ")
    + (collapsed ? "overflow-hidden " : "overflow-visible ")
    + (dropTarget ? "border-dashed border-accent bg-tint/40" : selected || editable ? "border-accent/70" : "border-line")
    + (editable ? " pointer-events-auto" : " pointer-events-none");

  const handleRetry = useCallback(() => onRetry(reference.noteId), [onRetry, reference.noteId]);
  const handleRemoveMissing = useMemo(
    () => (onRemoveMissing ? () => onRemoveMissing(element.id) : undefined),
    [element.id, onRemoveMissing],
  );
  const handleEscape = useCallback(() => onEditingChange(null), [onEditingChange]);
  const renderEditor = useCallback((note: Note) => {
    const pdfMedia = note.kind === "source"
      ? extractPrimaryMediaFromDoc(ensureNoteDocument(note.document))
      : null;
    if (pdfMedia?.mediaType === "pdf") {
      return (
        <CanvasInlinePdfReader
          note={note}
          src={pdfMedia.src}
          height={Math.max(360, element.height)}
          initialPage={pdfPage ?? (pdfMedia.page ?? 1)}
          onPageChange={setPdfPage}
          onError={onError}
          onEscape={handleEscape}
        />
      );
    }
    const noteDoc = ensureNoteDocument(note.document);
    const editHighlightView = note.kind === "highlight" ? extractHighlightCardView(noteDoc) : null;
    return (
      <div
        data-note-scroll=""
        data-highlight-card-body={editHighlightView ? "" : undefined}
        className={
          bodyMaxHeight
            ? "no-scrollbar overflow-y-auto overscroll-contain px-3.5 pt-2.5 pb-3 [&_[data-notespace-block-editor]]:overscroll-contain"
            : "overflow-visible px-3.5 pt-2.5 pb-3 [&_[data-notespace-block-editor]]:overscroll-contain"
        }
        style={bodyMaxHeight ? { maxHeight: bodyMaxHeight } : undefined}
        onWheel={(event) => event.stopPropagation()}
      >
        <BlockNoteEditor
          noteId={note.id}
          workspaceId={workspaceId}
          compactGutter
          document={editHighlightView ? editHighlightView.bodyDocument : noteDoc}
          minHeight={NOTE_CARD_MIN_HEIGHT - 22}
          activationPoint={activationPoint}
          onDocumentChange={(document) => {
            if (editHighlightView?.sourceBlock && editHighlightView.sourceBlockIndex >= 0) {
              const content = [...document.content];
              const insertAt = Math.min(editHighlightView.sourceBlockIndex, content.length);
              content.splice(insertAt, 0, editHighlightView.sourceBlock);
              onDocumentChange(note.id, { ...document, content });
              return;
            }
            onDocumentChange(note.id, document);
          }}
          readDocument={(id) => {
            const live = readDocument(id);
            return live && editHighlightView ? extractHighlightCardView(ensureNoteDocument(live)).bodyDocument : live;
          }}
          // +28 = wrapper pt-2.5 (10px) + pb-3 (12px) + 6px breathing room, matching NoteReadView's exact auto-fit height.
          onResize={(height) => onAutoResize(element.id, Math.max(NOTE_CARD_MIN_HEIGHT, Math.ceil(height + 28)))}
          onError={onError}
          onEscape={handleEscape}
        />
      </div>
    );
  }, [
    activationPoint,
    bodyMaxHeight,
    element.height,
    element.id,
    handleEscape,
    onAutoResize,
    onDocumentChange,
    onError,
    pdfPage,
    readDocument,
    workspaceId,
  ]);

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
      data-note-drop-target={dropTarget ? "true" : undefined}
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
      {dropTarget && dropIndicatorTop !== null && (
        <div
          aria-hidden="true"
          data-note-drop-indicator=""
          className="notespace-drop-indicator"
          style={{
            top: dropIndicatorTop,
            left: 14,
            right: 14,
          }}
        />
      )}
      {dropTarget && dropIndicatorTop === null && (
        <div className="pointer-events-none absolute top-1.5 right-1.5 z-10 rounded-full border border-accent/40 bg-surface px-2 py-0.5 text-2xs font-medium text-accent">
          Drop to add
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
        zoom={effectiveZoom}
        cardHeight={element.height}
        bodyMaxHeight={bodyMaxHeight}
        highlightBlockId={highlightBlockId}
        pdfPage={pdfPage}
        onPdfPageChange={setPdfPage}
        onDocumentChange={onDocumentChange}
        onAutoResize={onAutoResize}
        onNotifySuccess={onNotifySuccess}
        onRetry={handleRetry}
        onRemoveMissing={handleRemoveMissing}
        renderEditor={renderEditor}
      />
      <NoteSaveIndicator state={saveState} />
    </article>
  );
});
