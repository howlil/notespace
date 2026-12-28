import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { ExternalLink, File, FileText, Film, Globe, Music, Trash2, Upload } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useRouter } from "@tanstack/react-router";
import { emptyNoteDocument } from "../../../entities/note";
import { Button, Input } from "../../../shared/ui";
import { createNote, deleteNote, getNote, updateNote } from "../../../platform/api/note-api";
import { uploadNoteMediaAsset } from "../../../platform/api/media-asset-api";
import { listNoteHighlights, type NoteHighlight as ApiNoteHighlight } from "../../../platform/api/note-highlight-api";
import { fetchMediaMetadata } from "../../../platform/api/note-transcript-api";
import { AudioPlayerBar } from "./MediaPlayerControls";
import { hydrateHighlightTones, subscribeHighlightSync } from "../store/highlight-sync";
import { extractAnnotationFromHighlightSummary } from "../model/pdf/highlight-annotation";
import { markdownToNoteDocument, noteDocumentToMarkdown } from "../model/doc/note-markdown-codec";
import {
  formatSourceMediaMarkdown,
  parseYouTubeVideoId,
  withMediaWidth,
  type NoteMediaItem,
} from "../model/doc/note-media";
import { PDF_HIGHLIGHT_SWATCHES } from "../model/pdf/pdf-geometry";
import { useNoteSurfaceActions } from "../surfaces/note-surface-actions";
import { useSharedNoteStore } from "../store/use-note-store";

export type MediaSeekContextValue = {
  seekTo: (seconds: number) => void;
  registerSeekHandler: (handler: (seconds: number) => void) => () => void;
};

const NOOP_SEEK_CONTEXT: MediaSeekContextValue = {
  seekTo: () => {},
  registerSeekHandler: () => () => {},
};

export const MediaSeekContext = createContext<MediaSeekContextValue>(NOOP_SEEK_CONTEXT);

export function MediaSeekProvider({ children }: { children: ReactNode }) {
  const handlersRef = useRef<Set<(seconds: number) => void>>(new Set());

  const registerSeekHandler = useCallback((handler: (seconds: number) => void) => {
    handlersRef.current.add(handler);
    return () => {
      handlersRef.current.delete(handler);
    };
  }, []);

  const seekTo = useCallback((seconds: number) => {
    const safe = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
    for (const handler of handlersRef.current) {
      handler(safe);
    }
  }, []);

  const value = useMemo(
    () => ({ seekTo, registerSeekHandler }),
    [seekTo, registerSeekHandler],
  );

  return <MediaSeekContext.Provider value={value}>{children}</MediaSeekContext.Provider>;
}

export function useMediaSeek(): MediaSeekContextValue {
  return useContext(MediaSeekContext);
}

function stopCanvasPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

function isSameOriginUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  if (typeof window === "undefined") return false;
  try {
    return new URL(trimmed, window.location.origin).origin === window.location.origin;
  } catch {
    return false;
  }
}

const PDF_DOC_CACHE_MAX = 8;
type CachedPdfEntry = {
  promise: Promise<PDFDocumentProxy>;
  destroy: () => Promise<void>;
};
const pdfDocCache = new Map<string, CachedPdfEntry>();
const pdfAspectRatioCache = new Map<string, number>();

async function loadCachedPdfDocument(baseSrc: string): Promise<PDFDocumentProxy> {
  const existing = pdfDocCache.get(baseSrc);
  if (existing) {
    pdfDocCache.delete(baseSrc);
    pdfDocCache.set(baseSrc, existing);
    return existing.promise;
  }

  let loadingTask: ReturnType<typeof import("pdfjs-dist")["getDocument"]> | null = null;
  const promise = (async () => {
    const [{ default: workerUrl }, pdfjs] = await Promise.all([
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
      import("pdfjs-dist"),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    loadingTask = pdfjs.getDocument({ url: baseSrc, withCredentials: isSameOriginUrl(baseSrc) });
    return loadingTask.promise;
  })();

  const entry: CachedPdfEntry = {
    promise,
    destroy: async () => {
      if (loadingTask) await loadingTask.destroy();
    },
  };

  if (pdfDocCache.size >= PDF_DOC_CACHE_MAX) {
    const oldestKey = pdfDocCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = pdfDocCache.get(oldestKey);
      pdfDocCache.delete(oldestKey);
      void oldest?.destroy().catch(() => undefined);
    }
  }
  pdfDocCache.set(baseSrc, entry);

  try {
    return await promise;
  } catch (err) {
    if (pdfDocCache.get(baseSrc) === entry) {
      pdfDocCache.delete(baseSrc);
    }
    throw err;
  }
}

function PdfContinuousPage({
  pdfDoc,
  pageNumber,
  scrollRoot,
  defaultAspectRatio,
  eager,
  highlights,
  onVisible,
  onAspectRatio,
}: {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scrollRoot: HTMLDivElement | null;
  defaultAspectRatio: number;
  eager: boolean;
  highlights?: readonly ApiNoteHighlight[];
  onVisible: (pageNumber: number, ratio: number) => void;
  onAspectRatio?: (ratio: number) => void;
}) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [inBuffer, setInBuffer] = useState(eager);
  const [rendered, setRendered] = useState(false);
  const [aspectRatio, setAspectRatio] = useState(defaultAspectRatio);

  useEffect(() => {
    setAspectRatio((prev) => (prev === defaultAspectRatio ? prev : defaultAspectRatio));
  }, [defaultAspectRatio]);

  useEffect(() => {
    const el = slotRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInBuffer(true);
      return undefined;
    }

    const bufferObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setInBuffer(entry.isIntersecting);
      },
      { root: scrollRoot, rootMargin: "320px 0px", threshold: 0 },
    );
    bufferObserver.observe(el);

    const visibleObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        onVisible(pageNumber, entry.isIntersecting ? entry.intersectionRatio : 0);
      },
      { root: scrollRoot, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    visibleObserver.observe(el);

    return () => {
      bufferObserver.disconnect();
      visibleObserver.disconnect();
    };
  }, [onVisible, pageNumber, scrollRoot]);

  useEffect(() => {
    if (!inBuffer) {
      setRendered(false);
      return undefined;
    }
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async () => {
      try {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        if (baseViewport.width > 0 && baseViewport.height > 0) {
          const ratio = baseViewport.height / baseViewport.width;
          setAspectRatio(ratio);
          if (pageNumber === 1) onAspectRatio?.(ratio);
        }

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        // Render crisp retina-scale bitmaps (720–1400px) while keeping per-PDF GPU memory bounded on large canvases.
        const slotWidth = slotRef.current?.clientWidth || 420;
        const dpr = typeof window !== "undefined" ? Math.max(1.75, Math.min(window.devicePixelRatio || 1, 2.25) * 1.25) : 1.75;
        const targetBitmapWidth = Math.max(720, Math.min(1400, Math.round(slotWidth * dpr)));
        const renderScale = baseViewport.width > 0 ? targetBitmapWidth / baseViewport.width : 1.75;
        const clampedScale = Math.max(1, Math.min(3, renderScale));
        const viewport = pdfPage.getViewport({ scale: clampedScale });

        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));

        renderTask = pdfPage.render({ canvas, viewport });
        await renderTask.promise;
        if (!cancelled) {
          setRendered(true);
        }
      } catch {
        // Ignore cancelled renders or transient page errors
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
    };
  }, [inBuffer, onAspectRatio, pageNumber, pdfDoc]);

  return (
    <div
      ref={slotRef}
      data-pdf-page={pageNumber}
      className="relative w-full shrink-0 bg-surface"
      style={{ aspectRatio: `${1 / Math.max(0.25, aspectRatio)}` }}
    >
      {inBuffer ? (
        <canvas
          ref={canvasRef}
          className="block h-full w-full bg-surface transition-opacity duration-150"
          style={{ opacity: rendered ? 1 : 0 }}
        />
      ) : null}
      {rendered && highlights && highlights.length > 0 && (
        <div className="pointer-events-none absolute inset-0 mix-blend-multiply">
          {highlights.map((highlight) => {
            const swatch = PDF_HIGHLIGHT_SWATCHES[highlight.color] ?? PDF_HIGHLIGHT_SWATCHES.yellow;
            const isArea = highlight.kind === "area";
            const rects = isArea ? highlight.rects.slice(0, 1) : highlight.rects;
            const hasAnnotation = Boolean(extractAnnotationFromHighlightSummary(highlight));
            return rects.map((rect, idx) => (
              <div
                key={`${highlight.id}-${idx}`}
                className="absolute rounded-xs"
                style={{
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.width * 100}%`,
                  height: `${rect.height * 100}%`,
                  backgroundColor: swatch.fill,
                  boxShadow: isArea ? `inset 0 0 0 1.5px ${swatch.border}` : undefined,
                }}
              >
                {hasAnnotation && idx === rects.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-1 -right-1 size-2 rounded-full border border-surface"
                    style={{ backgroundColor: swatch.swatch }}
                  />
                )}
              </div>
            ));
          })}
        </div>
      )}
    </div>
  );
}

export function PdfCleanPreview({
  item,
  baseSrc,
  pdfSrc,
  initialPage,
  sourceNoteId,
  onPageChange,
  fullBleed = false,
  maxHeight,
}: {
  item: NoteMediaItem;
  baseSrc: string;
  pdfSrc: string;
  initialPage: number;
  sourceNoteId?: string;
  onPageChange?: (page: number) => void;
  fullBleed?: boolean;
  maxHeight?: number;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [defaultAspectRatio, setDefaultAspectRatio] = useState(() => pdfAspectRatioCache.get(baseSrc) ?? 1.414);
  const [activePage, setActivePage] = useState(() => Math.max(1, initialPage));
  const [scrolling, setScrolling] = useState(false);
  const [highlights, setHighlights] = useState<ApiNoteHighlight[]>([]);
  const visibleRatiosRef = useRef<Map<number, number>>(new Map());
  const scrollTimerRef = useRef<number | null>(null);
  const initialPageRef = useRef(Math.max(1, initialPage));
  const latestInitialPageRef = useRef(Math.max(1, initialPage));
  const scrolledInitialRef = useRef(false);
  const onPageChangeRef = useRef(onPageChange);
  const lastReportedPageRef = useRef(Math.max(1, initialPage));
  const refreshHighlightsInFlightRef = useRef(false);

  latestInitialPageRef.current = Math.max(1, initialPage);
  onPageChangeRef.current = onPageChange;

  const assignScrollRef = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollRoot(el);
  }, []);

  useEffect(() => {
    let cancelled = false;
    initialPageRef.current = latestInitialPageRef.current;
    scrolledInitialRef.current = false;
    setStatus("loading");
    setPdfDoc(null);
    setNumPages(0);
    visibleRatiosRef.current.clear();

    void loadCachedPdfDocument(baseSrc)
      .then((doc) => {
        if (cancelled) return;
        const clampedInitial = Math.min(Math.max(1, initialPageRef.current), Math.max(1, doc.numPages));
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setActivePage(clampedInitial);
        lastReportedPageRef.current = clampedInitial;
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [baseSrc]);

  useEffect(() => {
    if (!sourceNoteId) {
      setHighlights([]);
      return undefined;
    }
    let active = true;
    const loadHighlights = () => {
      if (refreshHighlightsInFlightRef.current) return;
      refreshHighlightsInFlightRef.current = true;
      void listNoteHighlights(sourceNoteId)
        .then((items) => {
          if (!active) return;
          hydrateHighlightTones(items);
          setHighlights(items);
        })
        .catch(() => undefined)
        .finally(() => {
          refreshHighlightsInFlightRef.current = false;
        });
    };
    loadHighlights();
    const unsubscribe = subscribeHighlightSync(
      (event) => {
        if (event.type === "updated" && event.color) {
          const nextColor = event.color;
          setHighlights((prev) =>
            prev.map((item) => {
              const matches = (event.highlightId && item.id === event.highlightId)
                || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId);
              return matches ? { ...item, color: nextColor } : item;
            }),
          );
          return;
        }
        if (event.type === "deleted") {
          setHighlights((prev) =>
            prev.filter((item) => !(
              (event.highlightId && item.id === event.highlightId)
              || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId)
            )),
          );
          return;
        }
        if (event.type === "created" || event.type === "annotation-updated") {
          loadHighlights();
        }
      },
      { sourceNoteId },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [sourceNoteId]);

  useEffect(() => {
    if (status !== "ready" || scrolledInitialRef.current || !scrollRef.current) return;
    scrolledInitialRef.current = true;
    const targetPage = Math.max(1, initialPageRef.current);
    if (targetPage <= 1) return;
    const target = scrollRef.current.querySelector<HTMLElement>(`[data-pdf-page="${targetPage}"]`);
    if (target) {
      scrollRef.current.scrollTop = target.offsetTop;
    }
  }, [status]);

  useEffect(() => () => {
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
  }, []);

  const handlePageVisible = useCallback((pageNumber: number, ratio: number) => {
    const map = visibleRatiosRef.current;
    if (ratio <= 0) map.delete(pageNumber);
    else map.set(pageNumber, ratio);

    let bestPage = pageNumber;
    let bestRatio = -1;
    for (const [p, r] of map.entries()) {
      if (r > bestRatio || (r === bestRatio && p < bestPage)) {
        bestRatio = r;
        bestPage = p;
      }
    }
    if (bestRatio > 0) {
      setActivePage(bestPage);
      if (bestPage !== lastReportedPageRef.current) {
        lastReportedPageRef.current = bestPage;
        onPageChangeRef.current?.(bestPage);
      }
    }
  }, []);

  const handleFirstPageAspectRatio = useCallback((ratio: number) => {
    pdfAspectRatioCache.set(baseSrc, ratio);
    setDefaultAspectRatio(ratio);
  }, [baseSrc]);

  const handleScroll = useCallback(() => {
    setScrolling(true);
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      setScrolling(false);
    }, 1100);
  }, []);

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, ApiNoteHighlight[]>();
    for (const item of highlights) {
      if ((item.kind !== "text" && item.kind !== "area") || item.rects.length === 0) continue;
      const list = map.get(item.page);
      if (list) list.push(item);
      else map.set(item.page, [item]);
    }
    return map;
  }, [highlights]);

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, idx) => idx + 1),
    [numPages],
  );

  const containerStyle = fullBleed
    ? { height: maxHeight ? `${maxHeight}px` : "100%" }
    : { maxHeight: `${maxHeight ?? 540}px` };

  return (
    <div
      className={
        fullBleed
          ? "group/pdf relative h-full w-full overflow-hidden bg-canvas/40"
          : "group/pdf relative my-1.5 overflow-hidden rounded-md border border-line/70 bg-canvas/40 first:mt-0 last:mb-0"
      }
      data-pdf-preview=""
      aria-label={item.label}
    >
      {status === "ready" && pdfDoc && numPages > 0 ? (
        <div
          ref={assignScrollRef}
          data-note-scroll=""
          onScroll={handleScroll}
          className="no-scrollbar flex h-full w-full flex-col gap-1.5 overflow-y-auto overscroll-contain bg-canvas/60"
          style={containerStyle}
        >
          {pageNumbers.map((pageNumber) => (
            <PdfContinuousPage
              key={`${baseSrc}#${pageNumber}`}
              pdfDoc={pdfDoc}
              pageNumber={pageNumber}
              scrollRoot={scrollRoot}
              defaultAspectRatio={defaultAspectRatio}
              eager={Math.abs(pageNumber - Math.max(1, initialPageRef.current)) <= 1}
              highlights={highlightsByPage.get(pageNumber)}
              onVisible={handlePageVisible}
              onAspectRatio={pageNumber === 1 ? handleFirstPageAspectRatio : undefined}
            />
          ))}
        </div>
      ) : (
        <div
          className="flex min-h-[180px] flex-col items-center justify-center gap-1.5 bg-canvas/50 px-4 py-8 text-muted"
          style={fullBleed && maxHeight ? { height: `${maxHeight}px` } : undefined}
        >
          <FileText className="size-5 opacity-55" aria-hidden="true" />
          <span className="text-xs">
            {status === "error" ? "PDF preview unavailable" : "Loading PDF…"}
          </span>
          {status === "error" && (
            <a
              href={pdfSrc}
              target="_blank"
              rel="noopener noreferrer"
              onPointerDown={stopCanvasPropagation}
              onClick={stopCanvasPropagation}
              className="pointer-events-auto mt-1 text-xs font-medium text-accent underline-offset-2 hover:underline"
            >
              Open PDF
            </a>
          )}
        </div>
      )}
      {numPages > 1 && status === "ready" && (
        <div
          className={
            scrolling
              ? "pointer-events-none absolute right-2 bottom-2 rounded-full border border-line/70 bg-surface/90 px-2 py-0.5 font-mono text-2xs tabular-nums text-muted opacity-100 transition-opacity duration-150"
              : "pointer-events-none absolute right-2 bottom-2 rounded-full border border-line/70 bg-surface/90 px-2 py-0.5 font-mono text-2xs tabular-nums text-muted opacity-0 transition-opacity duration-150 group-hover/pdf:opacity-100"
          }
        >
          {Math.min(activePage, numPages)} / {numPages}
        </div>
      )}
    </div>
  );
}

export function InlinePdfCardChip({
  title,
  targetNoteId,
}: {
  title: string;
  targetNoteId: string;
}) {
  return (
    <CompactResourceRow
      mediaType="pdf"
      title={title}
      src={`/cards/${encodeURIComponent(targetNoteId)}`}
      mimeType="application/pdf"
      targetNoteId={targetNoteId}
    />
  );
}

function compactDomainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

export function CompactResourceRow({
  mediaType,
  src,
  title,
  mimeType,
  targetNoteId,
  selected = false,
  onDelete,
}: {
  mediaType: "pdf" | "file" | "embed" | "video" | "audio";
  src: string;
  title: string;
  mimeType?: string;
  targetNoteId?: string;
  selected?: boolean;
  onDelete?: () => void;
}) {
  const router = useRouter({ warn: false });
  const surfaceActions = useNoteSurfaceActions();

  const normalizedMime = (mimeType ?? "").trim().toLowerCase();
  const trimmedSrc = src.trim();
  const isImage = normalizedMime.startsWith("image/")
    || /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|jfif)(?:$|\?|#)/i.test(trimmedSrc);
  const isPdfCard = Boolean(targetNoteId && (mediaType === "pdf" || normalizedMime === "application/pdf"));
  const isPdf = isPdfCard || mediaType === "pdf" || normalizedMime === "application/pdf" || /\.pdf(?:$|\?|#)/i.test(trimmedSrc);
  const isVideo = mediaType === "video" || normalizedMime.startsWith("video/");
  const isWebLink = !isImage && !isPdf && !isVideo && (
    normalizedMime === "text/uri-list"
    || mediaType === "embed"
    || /^https?:\/\//i.test(trimmedSrc)
  );
  const domain = isWebLink ? compactDomainFromUrl(trimmedSrc) : "";
  const showDomain = Boolean(domain && !title.toLowerCase().includes(domain.toLowerCase()));

  if (isImage && trimmedSrc) {
    return (
      <figure
        className="group/res relative my-2"
        onPointerDown={stopCanvasPropagation}
        onDoubleClick={stopCanvasPropagation}
      >
        <img
          src={trimmedSrc}
          alt={title}
          referrerPolicy="no-referrer"
          draggable={false}
          className="block h-auto max-w-full rounded-lg"
        />
        {onDelete && (
          <div
            className={
              selected
                ? "absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md border border-line/80 bg-surface/90 p-0.5 opacity-100 transition-opacity"
                : "absolute top-1.5 right-1.5 flex items-center gap-0.5 rounded-md border border-line/80 bg-surface/90 p-0.5 opacity-0 transition-opacity group-hover/res:opacity-100 focus-within:opacity-100"
            }
          >
            <button
              type="button"
              aria-label={`Remove ${title}`}
              title="Remove"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                onDelete();
              }}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted hover:bg-tint hover:text-ink"
            >
              <Trash2 className="size-3" aria-hidden="true" />
            </button>
          </div>
        )}
      </figure>
    );
  }

  const handlePrimaryClick = (event: React.MouseEvent) => {
    if (isPdfCard && targetNoteId) {
      event.preventDefault();
      event.stopPropagation();
      if (event.altKey && surfaceActions.openInSideCards) {
        surfaceActions.openInSideCards(targetNoteId);
        return;
      }
      void router?.navigate({ to: "/cards/$noteId", params: { noteId: targetNoteId } });
    }
  };

  const rowClass = selected
    ? "group/res pointer-events-auto my-1 flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-accent bg-tint/55 px-2 text-xs text-ink transition-colors"
    : "group/res pointer-events-auto my-1 flex h-8 w-full min-w-0 items-center gap-2 rounded-md border border-line/80 bg-canvas/55 px-2 text-xs text-ink transition-colors hover:bg-tint/70";

  const iconEl = isPdf ? (
    <FileText className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
  ) : isVideo ? (
    <Film className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
  ) : isWebLink ? (
    <Globe className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
  ) : (
    <File className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
  );

  const labelContent = (
    <>
      {iconEl}
      <span className="min-w-0 flex-1 truncate font-medium text-ink">{title}</span>
      {isPdf && (
        <span className="shrink-0 font-mono text-2xs uppercase text-muted">PDF</span>
      )}
      {showDomain && (
        <span className="shrink-0 max-w-[110px] truncate text-2xs text-muted">{domain}</span>
      )}
    </>
  );

  return (
    <div
      className={rowClass}
      data-compact-resource=""
      onPointerDown={stopCanvasPropagation}
      onDoubleClick={stopCanvasPropagation}
    >
      {isPdfCard ? (
        <button
          type="button"
          title="Click to open PDF Card · Alt+Click for Side Panel"
          onClick={handlePrimaryClick}
          className="flex min-w-0 flex-1 items-center gap-2 bg-transparent p-0 text-left text-xs text-ink"
        >
          {labelContent}
        </button>
      ) : (
        <a
          href={trimmedSrc}
          target="_blank"
          rel="noopener noreferrer"
          title={trimmedSrc}
          onClick={(event) => event.stopPropagation()}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs text-ink no-underline"
        >
          {labelContent}
          <ExternalLink className="size-3 shrink-0 text-muted opacity-0 transition-opacity group-hover/res:opacity-100" aria-hidden="true" />
        </a>
      )}
      {onDelete && (
        <button
          type="button"
          aria-label={`Remove ${title}`}
          title="Remove"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted opacity-0 transition-opacity hover:bg-tint hover:text-ink group-hover/res:opacity-100 focus-visible:opacity-100"
        >
          <Trash2 className="size-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function InlineMediaPlaceholderBlock({
  mediaType,
  noteId,
}: {
  mediaType: "video" | "audio";
  noteId?: string;
}) {
  const store = useSharedNoteStore();
  const [urlInput, setUrlInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const replacePlaceholderInNote = useCallback(async (markup: string) => {
    if (!noteId) return;
    let currentDoc = store.readDocument(noteId);
    if (currentDoc === undefined) {
      const loaded = await getNote(noteId);
      store.seed(loaded);
      currentDoc = loaded.document;
    }
    const current = noteDocumentToMarkdown(currentDoc);
    const token = `[${mediaType}-placeholder]()`;
    const nextText = current.includes(token)
      ? current.replace(token, markup)
      : `${current.trimEnd()}\n\n${markup}`;
    store.queue(noteId, markdownToNoteDocument(nextText));
    await store.flush(noteId);
  }, [mediaType, noteId, store]);

  const handleSubmitUrl = async () => {
    const trimmed = urlInput.trim();
    if (!trimmed || !noteId || busy) return;
    setBusy(true);
    setError(null);
    try {
      let title = mediaType === "video" ? "Video" : "Audio";
      if (mediaType === "video" && parseYouTubeVideoId(trimmed)) {
        try {
          const meta = await fetchMediaMetadata(trimmed);
          if (meta.title) title = meta.title;
        } catch {
          // fallback title
        }
      }
      await replacePlaceholderInNote(`[${mediaType}: ${title}](${trimmed})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not embed media link.");
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFile = async (file: File) => {
    if (!noteId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const uploaded = await uploadNoteMediaAsset(noteId, file);
      const title = file.name.replace(/\.[^.]+$/, "").trim() || (mediaType === "video" ? "Video" : "Audio");
      await replacePlaceholderInNote(`[${mediaType}: ${title}](${uploaded.src})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload media file.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="pointer-events-auto my-2 rounded-lg border border-dashed border-line bg-surface p-3"
      onPointerDown={stopCanvasPropagation}
      onDoubleClick={stopCanvasPropagation}
    >
      <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
        {mediaType === "video" ? <Film className="size-3.5" aria-hidden="true" /> : <Music className="size-3.5" aria-hidden="true" />}
        <span>{mediaType === "video" ? "Paste a link or upload a video" : "Paste a link or upload an audio"}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Input
          inputSize="sm"
          value={urlInput}
          disabled={busy || !noteId}
          placeholder={mediaType === "video" ? "https://youtube.com/watch?v=..." : "https://example.com/audio.mp3"}
          onChange={(e) => setUrlInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleSubmitUrl();
            }
          }}
          className="min-w-[160px] flex-1"
        />
        <Button type="button" size="xs" variant="secondary" disabled={busy || !urlInput.trim() || !noteId} onClick={() => void handleSubmitUrl()}>
          Embed
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept={mediaType === "video" ? "video/mp4,video/webm,video/ogg,video/quicktime" : "audio/mpeg,audio/mp4,audio/ogg,audio/wav,audio/webm,audio/flac,audio/aac"}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void handleUploadFile(f);
          }}
        />
        <Button type="button" size="xs" variant="ghost" disabled={busy || !noteId} onClick={() => fileRef.current?.click()}>
          <Upload className="size-3" aria-hidden="true" />
          <span>{busy ? "Uploading…" : "Upload"}</span>
        </Button>
      </div>
      {error && <p className="mt-1.5 mb-0 text-xs text-danger">{error}</p>}
    </div>
  );
}

export function NoteMediaEmbed({ item, noteId }: { item: NoteMediaItem; noteId?: string }) {
  const router = useRouter({ warn: false });
  const store = useSharedNoteStore();
  const { registerSeekHandler } = useMediaSeek();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ytIframeRef = useRef<HTMLIFrameElement | null>(null);
  const initialStart = item.startSeconds ?? 0;
  const [ytSeek, setYtSeek] = useState<{ start: number; key: number }>({ start: initialStart, key: 0 });
  const [widthPx, setWidthPx] = useState<number | undefined>(item.widthPx);

  useEffect(() => {
    setWidthPx(item.widthPx);
  }, [item.widthPx]);

  useEffect(() => {
    if (item.mediaType === "youtube") {
      return registerSeekHandler((seconds) => {
        const win = ytIframeRef.current?.contentWindow;
        if (win) {
          win.postMessage(
            JSON.stringify({ event: "command", func: "seekTo", args: [seconds, true] }),
            "https://www.youtube-nocookie.com",
          );
          win.postMessage(
            JSON.stringify({ event: "command", func: "playVideo", args: [] }),
            "https://www.youtube-nocookie.com",
          );
          return;
        }
        setYtSeek((prev) => ({ start: seconds, key: prev.key + 1 }));
      });
    }
    if (item.mediaType === "video") {
      return registerSeekHandler((seconds) => {
        const el = videoRef.current;
        if (!el) return;
        el.currentTime = seconds;
        void el.play().catch(() => {});
      });
    }
    if (item.mediaType === "audio") {
      return registerSeekHandler((seconds) => {
        const el = audioRef.current;
        if (!el) return;
        el.currentTime = seconds;
        void el.play().catch(() => {});
      });
    }
    return undefined;
  }, [item.mediaType, registerSeekHandler]);

  const handleVideoResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !noteId) return;
    e.preventDefault();
    e.stopPropagation();
    const host = e.currentTarget.parentElement;
    if (!host) return;
    const startX = e.clientX;
    const startWidth = host.getBoundingClientRect().width;
    let latestWidth = startWidth;

    const onMove = (moveEv: PointerEvent) => {
      latestWidth = Math.max(200, Math.min(1000, Math.round(startWidth + (moveEv.clientX - startX))));
      setWidthPx(latestWidth);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const currentDoc = store.readDocument(noteId);
      if (!currentDoc) return;
      const currentText = noteDocumentToMarkdown(currentDoc);
      if (currentText.includes(item.src)) {
        const nextHref = withMediaWidth(item.src, latestWidth);
        store.queue(noteId, markdownToNoteDocument(currentText.replace(item.src, nextHref)));
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [item.src, noteId, store]);

  const handlePromoteAudioToLibrary = useCallback(() => {
    void (async () => {
      try {
        const created = await createNote(emptyNoteDocument(), { kind: "source" });
        let updated;
        try {
          const md = formatSourceMediaMarkdown({ title: item.label || "Audio", mediaType: "audio", src: item.src });
          updated = await updateNote(created.id, markdownToNoteDocument(md), created.revision);
        } catch (err) {
          await deleteNote(created.id).catch(() => undefined);
          throw err;
        }
        store.seed(updated);
        void router?.navigate({ to: "/cards/$noteId", params: { noteId: updated.id } });
      } catch {
        // ignore
      }
    })();
  }, [item.label, item.src, router, store]);

  if (item.mediaType === "youtube" && item.youtubeId) {
    const embedSrc = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(item.youtubeId)}?start=${ytSeek.start}&enablejsapi=1`;
    return (
      <div
        className="pointer-events-auto relative my-2 overflow-hidden rounded-lg border border-line bg-canvas"
        style={widthPx ? { width: widthPx, maxWidth: "100%" } : undefined}
        onPointerDown={stopCanvasPropagation}
        onDoubleClick={stopCanvasPropagation}
      >
        <div className="aspect-video w-full">
          <iframe
            ref={ytIframeRef}
            key={ytSeek.key}
            src={embedSrc}
            title={item.label}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
        </div>
        {noteId && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize video"
            onPointerDown={handleVideoResizePointerDown}
            className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-accent/40"
          />
        )}
      </div>
    );
  }

  if (item.mediaType === "video") {
    return (
      <div
        className="pointer-events-auto relative my-2 overflow-hidden rounded-lg border border-line bg-canvas"
        style={widthPx ? { width: widthPx, maxWidth: "100%" } : undefined}
        onPointerDown={stopCanvasPropagation}
        onDoubleClick={stopCanvasPropagation}
      >
        <video
          ref={videoRef}
          controls
          preload="metadata"
          src={item.src}
          onLoadedMetadata={() => {
            if (item.startSeconds && videoRef.current) {
              videoRef.current.currentTime = item.startSeconds;
            }
          }}
          className="max-h-[340px] w-full rounded-lg bg-canvas"
        />
        {noteId && (
          <div
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize video"
            onPointerDown={handleVideoResizePointerDown}
            className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-accent/40"
          />
        )}
      </div>
    );
  }

  if (item.mediaType === "audio") {
    return (
      <div className="my-2">
        <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-ink">
          <Music className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate">{item.label}</span>
        </div>
        <AudioPlayerBar
          src={item.src}
          label={item.label}
          initialSeconds={item.startSeconds ?? 0}
          audioRef={audioRef}
          onAddToLibrary={handlePromoteAudioToLibrary}
          onGenerateTranscript={noteId ? () => {
            void router?.navigate({ to: "/cards/$noteId", params: { noteId } });
          } : undefined}
        />
      </div>
    );
  }

  const page = item.page ?? 1;
  const baseSrc = item.src.split("#")[0];
  const pdfSrc = `${baseSrc}#page=${page}`;

  return (
    <PdfCleanPreview
      item={item}
      baseSrc={baseSrc}
      pdfSrc={pdfSrc}
      initialPage={page}
      sourceNoteId={noteId}
    />
  );
}
