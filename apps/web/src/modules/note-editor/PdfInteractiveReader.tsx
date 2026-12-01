import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crop,
  ExternalLink,
  FileText,
  GripVertical,
  Highlighter,
  List,
  MessageSquarePlus,
  PanelLeft,
  Pencil,
  Search,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { NOTE_HIGHLIGHT_TONES, type NoteHighlightTone } from "../../entities/note";
import { Button, Input, cn } from "../../shared/ui";
import {
  PDF_HIGHLIGHT_SWATCHES,
  clampRect01,
  findTextMatchesInPageSpans,
  getHighlightRects,
  normalizeClientRectsToPage,
  normalizeDragBoxToPage,
  type NormalizedRect,
  type NoteHighlight,
  type PageTextSpanGeometry,
  type Point2D,
} from "./model/pdf-geometry";

export type PdfInteractiveReaderProps = {
  src: string;
  sourceNoteId: string;
  sourceTitle: string;
  page: number;
  onPageChange: (page: number) => void;
  highlights: readonly NoteHighlight[];
  locatedHighlightId?: string | null;
  locateToken?: number;
  compact?: boolean;
  /** True when reading beside an active Whiteboard Canvas; enables 1-click "→ Canvas" actions. */
  canPlaceOnCanvas?: boolean;
  /** True when caller explicitly requested an initial page (e.g. via URL ?page= or Locate); skips localStorage restore. */
  hasExplicitInitialPage?: boolean;
  /** Optional left slot merged into the single unified 40px top bar (used by Full-Page PDF for back/forward + breadcrumb). */
  headerLeftSlot?: ReactNode;
  /** Optional right slot merged into the single unified 40px top bar (used by Full-Page PDF for Save status, panel toggle, overflow menu). */
  headerRightSlot?: ReactNode;
  onCreateTextHighlight: (input: {
    page: number;
    quote: string;
    rects: NormalizedRect[];
    color: NoteHighlightTone;
    annotation?: string;
    placeOnCanvas?: boolean;
  }) => Promise<void>;
  onCreateAreaHighlight: (input: {
    page: number;
    rect: NormalizedRect;
    cropBlob: Blob;
    color: NoteHighlightTone;
    annotation?: string;
    placeOnCanvas?: boolean;
  }) => Promise<void>;
  onSelectHighlight?: (highlight: NoteHighlight) => void;
  onUpdateHighlightColor?: (highlightId: string, color: NoteHighlightTone) => Promise<void>;
  onUpdateHighlightNote?: (highlight: NoteHighlight, annotation: string) => Promise<void>;
  onDeleteHighlight?: (highlightId: string) => Promise<void>;
  onOpenHighlightCard?: (highlightNoteId: string) => void;
  /** Places an already-created highlight card straight onto the active Whiteboard Canvas. */
  onPlaceHighlightOnCanvas?: (highlightNoteId: string) => void;
  onDragHighlightPointerDown?: (
    event: ReactPointerEvent<HTMLElement>,
    noteId: string,
    label: string,
  ) => void;
};

type PdfjsModule = typeof import("pdfjs-dist");
type PdfPageRefProxy = Parameters<PDFDocumentProxy["getPageIndex"]>[0];

type TextSpanItem = {
  key: string;
  text: string;
  left: number;
  top: number;
  fontSize: number;
  angle: number;
  scaleX: number;
  fontFamily: string;
};

type PendingHighlight =
  | {
      kind: "text";
      page: number;
      quote: string;
      rects: NormalizedRect[];
      anchor: NormalizedRect;
      bottomAnchor: NormalizedRect;
    }
  | {
      kind: "area";
      page: number;
      rect: NormalizedRect;
      cropBlob: Blob;
      anchor: NormalizedRect;
      bottomAnchor: NormalizedRect;
    };

type PdfOutlineNode = {
  id: string;
  title: string;
  page: number | null;
  items: PdfOutlineNode[];
};

type PdfSearchMatch = {
  id: string;
  globalIndex: number;
  page: number;
  rects: NormalizedRect[];
  matchedText: string;
};

type DragCropState = {
  pointerId: number;
  start: Point2D;
  current: Point2D;
  box: { left: number; top: number; width: number; height: number };
};

type LoadedPdfState = {
  src: string;
  doc: PDFDocumentProxy;
  pdfjs: PdfjsModule;
  numPages: number;
  defaultAspectRatio: number;
};

const MIN_SCALE_FACTOR = 0.5;
const MAX_SCALE_FACTOR = 2.5;
const SCALE_STEP = 0.25;
const DEFAULT_ASPECT_RATIO = 1.294;
const SEARCH_MATCH_FILL = "rgba(250, 204, 21, 0.36)";
const SEARCH_MATCH_BORDER = "rgba(217, 119, 6, 0.65)";
const ACTIVE_SEARCH_MATCH_FILL = "rgba(251, 146, 60, 0.52)";
const ACTIVE_SEARCH_MATCH_BORDER = "rgba(234, 88, 12, 0.9)";

const EMPTY_HIGHLIGHTS: readonly NoteHighlight[] = [];
const EMPTY_SEARCH_MATCHES: readonly PdfSearchMatch[] = [];

type SavedPdfView = {
  page: number;
  scaleFactor: number;
};

const PDF_VIEW_STORAGE_PREFIX = "notespace-pdf-view:";

function readSavedPdfView(sourceNoteId: string): Partial<SavedPdfView> | null {
  if (typeof window === "undefined" || !sourceNoteId) return null;
  try {
    const raw = window.localStorage.getItem(`${PDF_VIEW_STORAGE_PREFIX}${sourceNoteId}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const candidate = parsed as Record<string, unknown>;
    const result: Partial<SavedPdfView> = {};
    if (typeof candidate.page === "number" && Number.isFinite(candidate.page)) {
      result.page = Math.floor(candidate.page);
    }
    if (
      typeof candidate.scaleFactor === "number" &&
      Number.isFinite(candidate.scaleFactor) &&
      candidate.scaleFactor >= MIN_SCALE_FACTOR &&
      candidate.scaleFactor <= MAX_SCALE_FACTOR
    ) {
      result.scaleFactor = candidate.scaleFactor;
    }
    return result;
  } catch {
    return null;
  }
}

function writeSavedPdfView(sourceNoteId: string, view: SavedPdfView): void {
  if (typeof window === "undefined" || !sourceNoteId) return;
  try {
    window.localStorage.setItem(
      `${PDF_VIEW_STORAGE_PREFIX}${sourceNoteId}`,
      JSON.stringify({
        page: Math.max(1, Math.floor(view.page)),
        scaleFactor: Math.min(
          MAX_SCALE_FACTOR,
          Math.max(MIN_SCALE_FACTOR, Math.round(view.scaleFactor * 100) / 100),
        ),
      }),
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function isPageRefProxy(value: unknown): value is PdfPageRefProxy {
  return (
    typeof value === "object" &&
    value !== null &&
    "num" in value &&
    "gen" in value &&
    typeof (value as { num: unknown }).num === "number" &&
    typeof (value as { gen: unknown }).gen === "number"
  );
}

async function resolveDestinationPage(
  doc: PDFDocumentProxy,
  dest: unknown,
): Promise<number | null> {
  try {
    let resolved: unknown = dest;
    if (typeof dest === "string") {
      resolved = await doc.getDestination(dest);
    }
    if (!Array.isArray(resolved) || resolved.length === 0) {
      return null;
    }
    const target = resolved[0];
    if (typeof target === "number" && Number.isFinite(target)) {
      const pageNum = Math.floor(target) + 1;
      return pageNum >= 1 && pageNum <= doc.numPages ? pageNum : null;
    }
    if (isPageRefProxy(target)) {
      const idx = await doc.getPageIndex(target);
      const pageNum = idx + 1;
      return pageNum >= 1 && pageNum <= doc.numPages ? pageNum : null;
    }
    return null;
  } catch {
    return null;
  }
}

type RawOutlineEntry = {
  title?: string;
  dest?: unknown;
  items?: RawOutlineEntry[];
};

async function buildOutlineTree(
  doc: PDFDocumentProxy,
  entries: readonly RawOutlineEntry[],
  prefix: string,
): Promise<PdfOutlineNode[]> {
  const nodes: PdfOutlineNode[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const id = `${prefix}-${i}`;
    const page = entry.dest ? await resolveDestinationPage(doc, entry.dest) : null;
    const children =
      Array.isArray(entry.items) && entry.items.length > 0
        ? await buildOutlineTree(doc, entry.items, id)
        : [];
    nodes.push({
      id,
      title: (entry.title ?? "").trim() || "Untitled section",
      page,
      items: children,
    });
  }
  return nodes;
}

async function extractNormalizedPageTextSpans(
  doc: PDFDocumentProxy,
  pdfjs: PdfjsModule,
  pageNumber: number,
): Promise<PageTextSpanGeometry[]> {
  const pdfPage = await doc.getPage(pageNumber);
  const baseViewport = pdfPage.getViewport({ scale: 1 });
  const textContent = await pdfPage.getTextContent();
  const spans: PageTextSpanGeometry[] = [];

  if (baseViewport.width <= 0 || baseViewport.height <= 0) {
    return spans;
  }

  for (const rawItem of textContent.items) {
    if (!("str" in rawItem) || !rawItem.str) continue;
    const tx = pdfjs.Util.transform(baseViewport.transform, rawItem.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]);
    if (fontHeight < 0.5) continue;

    const approxWidth = rawItem.str.length * fontHeight * 0.52;
    const itemWidth = rawItem.width > 0 ? rawItem.width : approxWidth;
    const rect = clampRect01({
      x: tx[4] / baseViewport.width,
      y: (tx[5] - fontHeight) / baseViewport.height,
      width: itemWidth / baseViewport.width,
      height: fontHeight / baseViewport.height,
    });
    if (rect.width <= 0 || rect.height <= 0) continue;

    spans.push({
      text: rawItem.str,
      rect,
      hasEOL: Boolean("hasEOL" in rawItem && rawItem.hasEOL),
    });
  }

  return spans;
}

function computeAnchoredPopoverStyle(
  anchor: NormalizedRect,
  bottomAnchor: NormalizedRect,
  pageWidth: number,
  pageHeight: number,
  popoverWidth: number,
): { left: number; top?: number; bottom?: number } {
  const effectiveWidth = Math.max(200, pageWidth);
  const effectiveHeight = Math.max(200, pageHeight);
  const clampedPopoverWidth = Math.min(popoverWidth, effectiveWidth - 16);
  const anchorCenterX = (anchor.x + anchor.width / 2) * effectiveWidth;
  const left = Math.min(
    Math.max(8, anchorCenterX - clampedPopoverWidth / 2),
    Math.max(8, effectiveWidth - clampedPopoverWidth - 8),
  );

  const anchorTopPx = anchor.y * effectiveHeight;
  const anchorBottomPx = (bottomAnchor.y + bottomAnchor.height) * effectiveHeight;

  if (anchorTopPx >= 88) {
    return {
      left,
      bottom: Math.max(8, effectiveHeight - anchorTopPx + 8),
    };
  }
  return {
    left,
    top: Math.min(Math.max(8, anchorBottomPx + 8), Math.max(8, effectiveHeight - 56)),
  };
}

type PdfOutlineListProps = {
  nodes: readonly PdfOutlineNode[];
  activePage: number;
  depth?: number;
  onSelectPage: (page: number) => void;
};

function PdfOutlineList({ nodes, activePage, depth = 0, onSelectPage }: PdfOutlineListProps) {
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());

  const toggleCollapse = useCallback((id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  return (
    <ul className="m-0 list-none space-y-0.5 p-0">
      {nodes.map((node) => {
        const hasChildren = node.items.length > 0;
        const isCollapsed = collapsedIds.has(node.id);
        const isActive = node.page !== null && node.page === activePage;
        return (
          <li key={node.id}>
            <div
              className={cn(
                "flex items-center gap-0.5 rounded-md pr-1.5 transition-colors",
                isActive ? "bg-tint text-accent" : "text-ink hover:bg-tint",
              )}
              style={{ paddingLeft: `${depth * 10 + 4}px` }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  aria-label={isCollapsed ? `Expand ${node.title}` : `Collapse ${node.title}`}
                  onClick={() => toggleCollapse(node.id)}
                  className="flex h-5 w-4 shrink-0 items-center justify-center rounded text-muted hover:text-ink"
                >
                  {isCollapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                </button>
              ) : (
                <span className="h-5 w-4 shrink-0" aria-hidden="true" />
              )}
              <button
                type="button"
                disabled={node.page === null}
                title={node.title}
                onClick={() => {
                  if (node.page !== null) onSelectPage(node.page);
                }}
                className={cn(
                  "flex min-w-0 flex-1 items-center justify-between gap-1.5 py-1 text-left text-xs disabled:cursor-default disabled:opacity-60",
                  isActive ? "font-medium text-accent" : "text-ink",
                )}
              >
                <span className="truncate">{node.title}</span>
                {node.page !== null && (
                  <span className="shrink-0 text-2xs tabular-nums text-muted">{node.page}</span>
                )}
              </button>
            </div>
            {hasChildren && !isCollapsed && (
              <PdfOutlineList
                nodes={node.items}
                activePage={activePage}
                depth={depth + 1}
                onSelectPage={onSelectPage}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

type PdfThumbnailCardProps = {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  aspectRatio: number;
  isActive: boolean;
  isVisible: boolean;
  highlightCount: number;
  onSelectPage: (page: number) => void;
  onRegisterThumb: (pageNumber: number, el: HTMLButtonElement | null) => void;
};

const PdfThumbnailCard = memo(function PdfThumbnailCard({
  pdfDoc,
  pageNumber,
  width,
  aspectRatio,
  isActive,
  isVisible,
  highlightCount,
  onSelectPage,
  onRegisterThumb,
}: PdfThumbnailCardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const height = Math.max(40, Math.round(width * aspectRatio));

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async () => {
      try {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const scale = baseViewport.width > 0 ? width / baseViewport.width : 0.2;
        const viewport = pdfPage.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 1.5) : 1;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        renderTask = pdfPage.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : "";
        if (name === "RenderingCancelledException") return;
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, pageNumber, width, isVisible]);

  return (
    <button
      ref={(el) => onRegisterThumb(pageNumber, el)}
      type="button"
      data-pdf-thumb-page={pageNumber}
      aria-label={`Go to page ${pageNumber}`}
      aria-current={isActive ? "page" : undefined}
      onClick={() => onSelectPage(pageNumber)}
      className={cn(
        "group flex w-full flex-col items-center gap-1 rounded-lg border p-1.5 transition-colors",
        isActive
          ? "border-accent bg-tint/60 ring-1 ring-accent"
          : "border-line bg-surface hover:border-accent/50 hover:bg-tint/30",
      )}
    >
      <div
        className="relative overflow-hidden rounded border border-line/70 bg-surface"
        style={{ width: `${width}px`, height: `${height}px` }}
      >
        {isVisible ? (
          <canvas ref={canvasRef} className="block" />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-2xs tabular-nums text-muted">
            {pageNumber}
          </div>
        )}
      </div>
      <div className="flex w-full items-center justify-between gap-1 px-0.5">
        <span
          className={cn(
            "text-2xs tabular-nums",
            isActive ? "font-semibold text-accent" : "text-muted",
          )}
        >
          Page {pageNumber}
        </span>
        {highlightCount > 0 && (
          <span
            title={`${highlightCount} highlight${highlightCount === 1 ? "" : "s"} on page ${pageNumber}`}
            className="inline-flex items-center gap-0.5 rounded-full bg-tint px-1.5 py-0.5 text-2xs font-medium tabular-nums text-accent"
          >
            <Highlighter size={9} aria-hidden="true" />
            {highlightCount}
          </span>
        )}
      </div>
    </button>
  );
});

type PdfPageViewProps = {
  pdfDoc: PDFDocumentProxy;
  pdfjs: PdfjsModule;
  pageNumber: number;
  pageWidth: number;
  aspectRatio: number;
  shouldRender: boolean;
  highlights: readonly NoteHighlight[];
  locatedHighlightId: string | null;
  activeHighlightId: string | null;
  searchMatches: readonly PdfSearchMatch[];
  activeSearchMatchId: string | null;
  areaCropMode: boolean;
  modifierCropHeld: boolean;
  pendingAreaRect: NormalizedRect | null;
  popoverContent: ReactNode;
  onMeasureAspectRatio: (pageNumber: number, ratio: number) => void;
  onCachePageTextSpans: (pageNumber: number, spans: PageTextSpanGeometry[]) => void;
  onRegisterPageElement: (pageNumber: number, el: HTMLDivElement | null) => void;
  onRegisterHighlightElement: (highlightId: string, el: HTMLButtonElement | null) => void;
  onRegisterSearchMatchElement: (matchId: string, el: HTMLDivElement | null) => void;
  onTextSelected: (input: { page: number; quote: string; rects: NormalizedRect[] }) => void;
  onAreaCropped: (input: { page: number; rect: NormalizedRect; cropBlob: Blob }) => void;
  onClickHighlight: (highlight: NoteHighlight) => void;
  onClearPopovers: () => void;
};

const PdfPageView = memo(function PdfPageView({
  pdfDoc,
  pdfjs,
  pageNumber,
  pageWidth,
  aspectRatio,
  shouldRender,
  highlights,
  locatedHighlightId,
  activeHighlightId,
  searchMatches,
  activeSearchMatchId,
  areaCropMode,
  modifierCropHeld,
  pendingAreaRect,
  popoverContent,
  onMeasureAspectRatio,
  onCachePageTextSpans,
  onRegisterPageElement,
  onRegisterHighlightElement,
  onRegisterSearchMatchElement,
  onTextSelected,
  onAreaCropped,
  onClickHighlight,
  onClearPopovers,
}: PdfPageViewProps) {
  const pageWrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [textSpans, setTextSpans] = useState<TextSpanItem[]>([]);
  const [dragState, setDragState] = useState<DragCropState | null>(null);

  const measureRef = useRef(onMeasureAspectRatio);
  const cacheTextRef = useRef(onCachePageTextSpans);
  useEffect(() => {
    measureRef.current = onMeasureAspectRatio;
    cacheTextRef.current = onCachePageTextSpans;
  }, [onMeasureAspectRatio, onCachePageTextSpans]);

  const pageHeight = Math.max(120, Math.round(pageWidth * aspectRatio));

  const setWrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      pageWrapperRef.current = el;
      onRegisterPageElement(pageNumber, el);
    },
    [onRegisterPageElement, pageNumber],
  );

  // Render canvas & selectable text layer when virtualized page is visible
  useEffect(() => {
    if (!shouldRender || pageWidth <= 0) return;

    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async () => {
      try {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = pdfPage.getViewport({ scale: 1 });
        if (baseViewport.width > 0 && baseViewport.height > 0) {
          const measuredRatio = baseViewport.height / baseViewport.width;
          measureRef.current(pageNumber, measuredRatio);
        }

        const effectiveScale = baseViewport.width > 0 ? pageWidth / baseViewport.width : 1;
        const viewport = pdfPage.getViewport({ scale: Math.max(0.2, effectiveScale) });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2.5) : 1;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        renderTask = pdfPage.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (cancelled) return;

        const textContent = await pdfPage.getTextContent();
        if (cancelled) return;

        const styles = textContent.styles ?? {};
        const spans: TextSpanItem[] = [];
        const geometrySpans: PageTextSpanGeometry[] = [];

        for (let i = 0; i < textContent.items.length; i += 1) {
          const rawItem = textContent.items[i];
          if (!("str" in rawItem) || !rawItem.str) continue;

          const tx = pdfjs.Util.transform(viewport.transform, rawItem.transform);
          const fontHeight = Math.hypot(tx[2], tx[3]);
          if (fontHeight < 1) continue;

          const angle = Math.atan2(tx[1], tx[0]);
          const expectedWidth = rawItem.width * effectiveScale;
          const styleInfo = styles[rawItem.fontName];
          const fontFamily = styleInfo?.fontFamily ?? "sans-serif";

          const approxTextWidth = rawItem.str.length * fontHeight * 0.52;
          const scaleX =
            expectedWidth > 0 && approxTextWidth > 0
              ? Math.min(2.5, Math.max(0.4, expectedWidth / approxTextWidth))
              : 1;

          const top = tx[5] - fontHeight;
          spans.push({
            key: `${pageNumber}-${i}`,
            text: rawItem.str,
            left: tx[4],
            top,
            fontSize: fontHeight,
            angle,
            scaleX,
            fontFamily,
          });

          if (viewport.width > 0 && viewport.height > 0) {
            const spanWidth = expectedWidth > 0 ? expectedWidth : approxTextWidth;
            const normRect = clampRect01({
              x: tx[4] / viewport.width,
              y: top / viewport.height,
              width: spanWidth / viewport.width,
              height: fontHeight / viewport.height,
            });
            if (normRect.width > 0 && normRect.height > 0) {
              geometrySpans.push({
                text: rawItem.str,
                rect: normRect,
                hasEOL: Boolean("hasEOL" in rawItem && rawItem.hasEOL),
              });
            }
          }
        }

        cacheTextRef.current(pageNumber, geometrySpans);
        setTextSpans(spans);
      } catch (err) {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : "";
        if (name === "RenderingCancelledException") return;
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, pdfjs, pageNumber, pageWidth, shouldRender]);

  const handleTextMouseUp = useCallback(() => {
    if (areaCropMode || dragState) return;
    const selection = typeof window !== "undefined" ? window.getSelection() : null;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const quote = selection.toString().trim();
    if (!quote) return;

    const textLayerEl = textLayerRef.current;
    const pageWrapperEl = pageWrapperRef.current;
    if (!textLayerEl || !pageWrapperEl) return;

    const range = selection.getRangeAt(0);
    if (!textLayerEl.contains(range.commonAncestorContainer)) return;

    const pageBox = pageWrapperEl.getBoundingClientRect();
    const rects = normalizeClientRectsToPage(Array.from(range.getClientRects()), pageBox);
    if (rects.length === 0) return;

    onTextSelected({ page: pageNumber, quote, rects });
  }, [areaCropMode, dragState, onTextSelected, pageNumber]);

  const handlePointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!shouldRender || event.button !== 0) return;
      const targetEl = event.target instanceof Element ? event.target : null;
      if (targetEl?.closest("[data-pdf-popover]")) return;

      const isModifierDrag = event.metaKey || event.ctrlKey;
      if (!areaCropMode && !isModifierDrag) return;

      const wrapperEl = pageWrapperRef.current;
      if (!wrapperEl) return;

      event.preventDefault();
      event.stopPropagation();
      if (typeof window !== "undefined") {
        window.getSelection()?.removeAllRanges();
      }
      onClearPopovers();

      const rect = wrapperEl.getBoundingClientRect();
      event.currentTarget.setPointerCapture(event.pointerId);
      const point = { x: event.clientX, y: event.clientY };
      setDragState({
        pointerId: event.pointerId,
        start: point,
        current: point,
        box: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      });
    },
    [areaCropMode, onClearPopovers, shouldRender],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      setDragState((prev) =>
        prev ? { ...prev, current: { x: event.clientX, y: event.clientY } } : null,
      );
    },
    [dragState],
  );

  const handlePointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      setDragState(null);
    },
    [dragState],
  );

  const handlePointerUp = useCallback(
    async (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }

      const startPoint = dragState.start;
      const endPoint = { x: event.clientX, y: event.clientY };
      setDragState(null);

      const pageWrapperEl = pageWrapperRef.current;
      const canvasEl = canvasRef.current;
      if (!pageWrapperEl || !canvasEl || canvasEl.width <= 0 || canvasEl.height <= 0) return;

      const pageBox = pageWrapperEl.getBoundingClientRect();
      const rect = normalizeDragBoxToPage(startPoint, endPoint, pageBox);
      if (!rect) return;

      const sx = Math.round(rect.x * canvasEl.width);
      const sy = Math.round(rect.y * canvasEl.height);
      const sw = Math.max(1, Math.round(rect.width * canvasEl.width));
      const sh = Math.max(1, Math.round(rect.height * canvasEl.height));

      const offscreen = document.createElement("canvas");
      offscreen.width = sw;
      offscreen.height = sh;
      const ctx = offscreen.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(canvasEl, sx, sy, sw, sh, 0, 0, sw, sh);

      const cropBlob = await new Promise<Blob | null>((resolve) =>
        offscreen.toBlob((blob) => resolve(blob), "image/png"),
      );
      if (!cropBlob) return;

      onAreaCropped({ page: pageNumber, rect, cropBlob });
    },
    [dragState, onAreaCropped, pageNumber],
  );

  const liveDragRect = useMemo(() => {
    if (!dragState) return null;
    const { box, start, current } = dragState;
    if (box.width <= 0 || box.height <= 0) return null;
    const left = Math.max(0, Math.min(start.x, current.x) - box.left);
    const top = Math.max(0, Math.min(start.y, current.y) - box.top);
    const right = Math.min(box.width, Math.max(start.x, current.x) - box.left);
    const bottom = Math.min(box.height, Math.max(start.y, current.y) - box.top);
    return {
      left,
      top,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  }, [dragState]);

  const cropCursorActive = areaCropMode || modifierCropHeld || dragState !== null;

  return (
    <div
      ref={setWrapperRef}
      data-pdf-page={pageNumber}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerMove={handlePointerMove}
      onPointerCancel={handlePointerCancel}
      onPointerUp={(event) => {
        void handlePointerUp(event);
      }}
      className={cn(
        "relative shrink-0 select-none border border-line/80 bg-surface",
        cropCursorActive && "cursor-crosshair touch-none",
      )}
      style={{
        width: `${pageWidth}px`,
        height: `${pageHeight}px`,
      }}
    >
      {!shouldRender ? (
        <div className="flex h-full w-full items-center justify-center text-xs tabular-nums text-muted">
          Page {pageNumber}
        </div>
      ) : (
        <>
          <canvas ref={canvasRef} className="block" />

          {/* Search match highlights */}
          {searchMatches.length > 0 && (
            <div className="pointer-events-none absolute inset-0 z-10">
              {searchMatches.map((match) => {
                const isActiveMatch = activeSearchMatchId === match.id;
                return match.rects.map((rect, idx) => (
                  <div
                    key={`${match.id}-${idx}`}
                    ref={
                      idx === 0
                        ? (el) => onRegisterSearchMatchElement(match.id, el)
                        : undefined
                    }
                    className={cn(
                      "absolute rounded-xs border",
                      isActiveMatch && "ring-2 ring-accent",
                    )}
                    style={{
                      left: `${rect.x * 100}%`,
                      top: `${rect.y * 100}%`,
                      width: `${rect.width * 100}%`,
                      height: `${rect.height * 100}%`,
                      backgroundColor: isActiveMatch
                        ? ACTIVE_SEARCH_MATCH_FILL
                        : SEARCH_MATCH_FILL,
                      borderColor: isActiveMatch
                        ? ACTIVE_SEARCH_MATCH_BORDER
                        : SEARCH_MATCH_BORDER,
                    }}
                  />
                ));
              })}
            </div>
          )}

          {/* Selectable text layer */}
          <div
            ref={textLayerRef}
            onMouseUp={handleTextMouseUp}
            className={cn(
              "absolute inset-0 z-20 overflow-hidden",
              cropCursorActive ? "pointer-events-none" : "pointer-events-auto",
            )}
          >
            {textSpans.map((span) => (
              <span
                key={span.key}
                className="absolute origin-top-left select-text whitespace-pre leading-none text-transparent selection:bg-accent/25"
                style={{
                  left: `${span.left}px`,
                  top: `${span.top}px`,
                  fontSize: `${span.fontSize}px`,
                  fontFamily: span.fontFamily,
                  transform: `rotate(${span.angle}rad) scaleX(${span.scaleX})`,
                }}
              >
                {span.text}
              </span>
            ))}
          </div>

          {/* Permanent highlight overlays */}
          <div className="pointer-events-none absolute inset-0 z-30">
            {highlights.map((highlight) => {
              const swatch =
                PDF_HIGHLIGHT_SWATCHES[highlight.color] ?? PDF_HIGHLIGHT_SWATCHES.yellow;
              const rects = getHighlightRects(highlight);
              const isLocated = locatedHighlightId === highlight.id;
              const isSelected = activeHighlightId === highlight.id;

              return rects.map((rect, idx) => (
                <button
                  key={`${highlight.id}-${idx}`}
                  ref={
                    idx === 0
                      ? (el) => onRegisterHighlightElement(highlight.id, el)
                      : undefined
                  }
                  type="button"
                  data-pdf-highlight-id={highlight.id}
                  aria-label={
                    highlight.quote ? `Highlight: ${highlight.quote}` : "Area highlight"
                  }
                  title={highlight.annotation ?? highlight.quote ?? "PDF highlight"}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClickHighlight(highlight);
                  }}
                  className={cn(
                    "absolute rounded-xs border transition-shadow",
                    cropCursorActive ? "pointer-events-none" : "pointer-events-auto cursor-pointer",
                    isLocated && "animate-pulse ring-2 ring-accent",
                    !isLocated && isSelected && "ring-2 ring-accent",
                  )}
                  style={{
                    left: `${rect.x * 100}%`,
                    top: `${rect.y * 100}%`,
                    width: `${rect.width * 100}%`,
                    height: `${rect.height * 100}%`,
                    backgroundColor: swatch.fill,
                    borderColor: swatch.border,
                  }}
                />
              ));
            })}
          </div>

          {/* Live area crop drag marquee or pending area box preview */}
          {(liveDragRect || pendingAreaRect) && (
            <div className="pointer-events-none absolute inset-0 z-40">
              {liveDragRect && (
                <div
                  className="absolute border-2 border-dashed border-accent bg-accent/15"
                  style={{
                    left: `${liveDragRect.left}px`,
                    top: `${liveDragRect.top}px`,
                    width: `${liveDragRect.width}px`,
                    height: `${liveDragRect.height}px`,
                  }}
                />
              )}
              {!liveDragRect && pendingAreaRect && (
                <div
                  className="absolute rounded-xs border-2 border-dashed border-accent bg-accent/15"
                  style={{
                    left: `${pendingAreaRect.x * 100}%`,
                    top: `${pendingAreaRect.y * 100}%`,
                    width: `${pendingAreaRect.width * 100}%`,
                    height: `${pendingAreaRect.height * 100}%`,
                  }}
                />
              )}
            </div>
          )}

          {/* Anchored creation / existing-highlight popover */}
          {popoverContent}
        </>
      )}
    </div>
  );
});

export function PdfInteractiveReader({
  src,
  sourceNoteId,
  sourceTitle,
  page,
  onPageChange,
  highlights,
  locatedHighlightId = null,
  locateToken = 0,
  compact = false,
  canPlaceOnCanvas = false,
  hasExplicitInitialPage = false,
  headerLeftSlot,
  headerRightSlot,
  onCreateTextHighlight,
  onCreateAreaHighlight,
  onSelectHighlight,
  onUpdateHighlightColor,
  onUpdateHighlightNote,
  onDeleteHighlight,
  onOpenHighlightCard,
  onPlaceHighlightOnCanvas,
  onDragHighlightPointerDown,
}: PdfInteractiveReaderProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const thumbnailListRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingNoteInputRef = useRef<HTMLInputElement | null>(null);
  const activeNoteInputRef = useRef<HTMLInputElement | null>(null);

  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const thumbElementsRef = useRef<Map<number, HTMLButtonElement>>(new Map());
  const highlightElementsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const searchMatchElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pageTextCacheRef = useRef<Map<number, PageTextSpanGeometry[]>>(new Map());
  const pageObserverRef = useRef<IntersectionObserver | null>(null);
  const thumbObserverRef = useRef<IntersectionObserver | null>(null);

  const programmaticScrollRef = useRef<boolean>(false);
  const programmaticScrollTimerRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const searchMatchScrollRafRef = useRef<number | null>(null);
  const lastReportedPageRef = useRef<number>(Math.max(1, page));
  const restoredDocKeyRef = useRef<string | null>(null);
  const pendingInitialScrollPageRef = useRef<number | null>(null);
  const canvasBtnDraggedRef = useRef<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  const [loadedPdf, setLoadedPdf] = useState<LoadedPdfState | null>(null);
  const [docErrorState, setDocErrorState] = useState<{ src: string; message: string } | null>(null);
  const [pageAspectRatios, setPageAspectRatios] = useState<Record<number, number>>({});
  const [hydratedViewKey, setHydratedViewKey] = useState<string | null>(null);

  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [scaleFactor, setScaleFactor] = useState<number>(1);
  const [editingPageInput, setEditingPageInput] = useState<string | null>(null);
  const [visiblePages, setVisiblePages] = useState<ReadonlySet<number>>(() => new Set([1, 2]));

  // Left sidebar: Outline & Thumbnails
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  const [sidebarTab, setSidebarTab] = useState<"outline" | "thumbnails">("outline");
  const [outlineState, setOutlineState] = useState<{
    src: string;
    items: PdfOutlineNode[];
  } | null>(null);
  const [outlineLoading, setOutlineLoading] = useState<boolean>(false);
  const [visibleThumbs, setVisibleThumbs] = useState<ReadonlySet<number>>(
    () => new Set([1, 2, 3, 4, 5]),
  );

  // In-PDF text search
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchFocusSignal, setSearchFocusSignal] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchMatches, setSearchMatches] = useState<PdfSearchMatch[]>([]);
  const [activeMatchIndex, setActiveMatchIndex] = useState<number>(0);
  const [searchingText, setSearchingText] = useState<boolean>(false);

  // Highlight creation & existing highlight popover
  const [areaCropMode, setAreaCropMode] = useState<boolean>(false);
  const [modifierCropHeld, setModifierCropHeld] = useState<boolean>(false);
  const [pendingHighlight, setPendingHighlight] = useState<PendingHighlight | null>(null);
  const [pendingShowNote, setPendingShowNote] = useState<boolean>(false);
  const [selectedColor, setSelectedColor] = useState<NoteHighlightTone>("yellow");
  const [annotationInput, setAnnotationInput] = useState<string>("");
  const [savingHighlight, setSavingHighlight] = useState<boolean>(false);

  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);
  const [editingHighlightNote, setEditingHighlightNote] = useState<boolean>(false);
  const [highlightNoteDraft, setHighlightNoteDraft] = useState<string>("");
  const [mutatingHighlight, setMutatingHighlight] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const isCurrentDocLoaded = loadedPdf !== null && loadedPdf.src === src;
  const pdfDoc = isCurrentDocLoaded ? loadedPdf.doc : null;
  const pdfjs = isCurrentDocLoaded ? loadedPdf.pdfjs : null;
  const numPages = isCurrentDocLoaded ? loadedPdf.numPages : 0;
  const defaultAspectRatio = isCurrentDocLoaded
    ? loadedPdf.defaultAspectRatio
    : DEFAULT_ASPECT_RATIO;
  const docError = docErrorState && docErrorState.src === src ? docErrorState.message : null;
  const loadingDoc = !isCurrentDocLoaded && docError === null;
  const outlineItems = outlineState && outlineState.src === src ? outlineState.items : null;

  const clampedPage = numPages > 0 ? Math.min(Math.max(1, page), numPages) : Math.max(1, page);
  const pageInputValue = editingPageInput ?? String(clampedPage);
  const pageWidth = containerWidth > 0 ? Math.max(200, Math.floor(containerWidth * scaleFactor)) : 0;
  const hasPageWidth = pageWidth > 0;

  // Measure available container width for auto-fit scaling
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateWidth = () => {
      const padding = compact ? 16 : 32;
      setContainerWidth(Math.max(220, el.clientWidth - padding));
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [compact]);

  // Load PDF document dynamically on client only (SSR-safe)
  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<PdfjsModule["getDocument"]> | null = null;
    pageTextCacheRef.current.clear();

    void (async () => {
      try {
        const [{ default: workerUrl }, pdfjsLib] = await Promise.all([
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
          import("pdfjs-dist"),
        ]);
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

        if (cancelled) return;
        const cleanSrc = src.split("#")[0] || src;
        loadingTask = pdfjsLib.getDocument({ url: cleanSrc, withCredentials: true });
        const doc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }

        let firstAspectRatio = DEFAULT_ASPECT_RATIO;
        try {
          const firstPage = await doc.getPage(1);
          if (!cancelled) {
            const vp = firstPage.getViewport({ scale: 1 });
            if (vp.width > 0 && vp.height > 0) {
              firstAspectRatio = vp.height / vp.width;
            }
          }
        } catch {
          // Keep default ratio fallback
        }

        if (cancelled) {
          await loadingTask.destroy();
          return;
        }

        setDocErrorState(null);
        setPageAspectRatios({ 1: firstAspectRatio });
        setPendingHighlight(null);
        setActiveHighlightId(null);
        setSearchMatches([]);
        setOutlineState(null);
        setLoadedPdf({
          src,
          doc,
          pdfjs: pdfjsLib,
          numPages: doc.numPages,
          defaultAspectRatio: firstAspectRatio,
        });
      } catch (err) {
        if (cancelled) return;
        setLoadedPdf(null);
        setDocErrorState({
          src,
          message: err instanceof Error ? err.message : "Failed to load PDF document",
        });
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [src]);

  // Load document outline lazily once sidebar opens or document changes
  useEffect(() => {
    if (!pdfDoc || !sidebarOpen || outlineItems !== null) return;
    let cancelled = false;
    setOutlineLoading(true);

    void (async () => {
      try {
        const rawOutline = await pdfDoc.getOutline();
        if (cancelled) return;
        if (!Array.isArray(rawOutline) || rawOutline.length === 0) {
          setOutlineState({ src, items: [] });
        } else {
          const tree = await buildOutlineTree(
            pdfDoc,
            rawOutline as unknown as readonly RawOutlineEntry[],
            "toc",
          );
          if (!cancelled) setOutlineState({ src, items: tree });
        }
      } catch {
        if (!cancelled) setOutlineState({ src, items: [] });
      } finally {
        if (!cancelled) setOutlineLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, sidebarOpen, outlineItems, src]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (programmaticScrollTimerRef.current !== null) {
        window.clearTimeout(programmaticScrollTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      if (searchMatchScrollRafRef.current !== null) {
        window.cancelAnimationFrame(searchMatchScrollRafRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Track Ctrl/Cmd key held state for instant crosshair affordance on pages
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Control" || event.key === "Meta") {
        setModifierCropHeld(true);
      } else if (event.ctrlKey || event.metaKey) {
        setModifierCropHeld(false);
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Control" || event.key === "Meta" || (!event.ctrlKey && !event.metaKey)) {
        setModifierCropHeld(false);
      }
    };
    const handleBlur = () => setModifierCropHeld(false);

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, []);

  const markProgrammaticScroll = useCallback((durationMs: number) => {
    programmaticScrollRef.current = true;
    if (programmaticScrollTimerRef.current !== null) {
      window.clearTimeout(programmaticScrollTimerRef.current);
    }
    programmaticScrollTimerRef.current = window.setTimeout(() => {
      programmaticScrollRef.current = false;
      programmaticScrollTimerRef.current = null;
    }, durationMs);
  }, []);

  const scrollToPage = useCallback(
    (targetPage: number, behavior: ScrollBehavior = "smooth") => {
      if (numPages <= 0) return;
      const safeTarget = Math.min(Math.max(1, targetPage), numPages);
      markProgrammaticScroll(behavior === "smooth" ? 650 : 120);
      lastReportedPageRef.current = safeTarget;
      if (safeTarget !== page) {
        onPageChange(safeTarget);
      }
      const el = pageElementsRef.current.get(safeTarget);
      if (el) {
        el.scrollIntoView({ behavior, block: "start" });
      }
    },
    [markProgrammaticScroll, numPages, onPageChange, page],
  );

  const docSessionKey = `${sourceNoteId}::${src}`;

  // Restore last read page & zoom from localStorage once per loaded PDF document
  useEffect(() => {
    if (!isCurrentDocLoaded || numPages <= 0) return;
    if (restoredDocKeyRef.current === docSessionKey) return;

    const isSwitchingDoc = restoredDocKeyRef.current !== null;
    restoredDocKeyRef.current = docSessionKey;

    const safePage = Math.min(Math.max(1, page), numPages);
    const shouldRestoreSavedView =
      !hasExplicitInitialPage && !locatedHighlightId && (!locateToken || locateToken === 0);

    if (shouldRestoreSavedView) {
      const saved = readSavedPdfView(sourceNoteId);
      if (saved?.scaleFactor !== undefined) {
        setScaleFactor(saved.scaleFactor);
      } else if (isSwitchingDoc) {
        setScaleFactor(1);
      }
      if (saved?.page !== undefined && saved.page >= 2 && saved.page <= numPages && safePage <= 1) {
        lastReportedPageRef.current = saved.page;
        pendingInitialScrollPageRef.current = saved.page;
        onPageChange(saved.page);
        setHydratedViewKey(docSessionKey);
        return;
      }
    } else if (isSwitchingDoc) {
      setScaleFactor(1);
    }

    lastReportedPageRef.current = safePage;
    pendingInitialScrollPageRef.current = safePage > 1 ? safePage : null;
    setHydratedViewKey(docSessionKey);
  }, [
    docSessionKey,
    hasExplicitInitialPage,
    isCurrentDocLoaded,
    locateToken,
    locatedHighlightId,
    numPages,
    onPageChange,
    page,
    sourceNoteId,
  ]);

  // Jump to initial/restored page once layout is ready, or smooth-scroll when parent externally changes `page`
  useEffect(() => {
    if (!isCurrentDocLoaded || numPages <= 0 || !hasPageWidth || hydratedViewKey !== docSessionKey) {
      return;
    }

    const pendingInitialPage = pendingInitialScrollPageRef.current;
    if (pendingInitialPage !== null) {
      const safeInitial = Math.min(Math.max(1, pendingInitialPage), numPages);
      lastReportedPageRef.current = safeInitial;
      if (safeInitial > 1) {
        markProgrammaticScroll(200);
        const frame = requestAnimationFrame(() => {
          pendingInitialScrollPageRef.current = null;
          pageElementsRef.current.get(safeInitial)?.scrollIntoView({ behavior: "auto", block: "start" });
        });
        return () => cancelAnimationFrame(frame);
      }
      pendingInitialScrollPageRef.current = null;
      return;
    }

    const safePage = Math.min(Math.max(1, page), numPages);
    if (safePage !== lastReportedPageRef.current) {
      lastReportedPageRef.current = safePage;
      markProgrammaticScroll(650);
      pageElementsRef.current.get(safePage)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [docSessionKey, hasPageWidth, hydratedViewKey, isCurrentDocLoaded, markProgrammaticScroll, numPages, page]);

  // Debounce-persist current page & zoom to localStorage after document loads & hydrates
  useEffect(() => {
    if (!isCurrentDocLoaded || numPages <= 0 || hydratedViewKey !== docSessionKey) return;
    if (
      pendingInitialScrollPageRef.current !== null &&
      clampedPage !== pendingInitialScrollPageRef.current
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      writeSavedPdfView(sourceNoteId, { page: clampedPage, scaleFactor });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [clampedPage, docSessionKey, hydratedViewKey, isCurrentDocLoaded, numPages, scaleFactor, sourceNoteId]);

  // Virtualized IntersectionObserver for main PDF pages
  useEffect(() => {
    if (!isCurrentDocLoaded || numPages <= 0 || !hasPageWidth) return;
    const root = scrollContainerRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const rawPage = entry.target.getAttribute("data-pdf-page");
            const pageNum = rawPage ? Number.parseInt(rawPage, 10) : Number.NaN;
            if (!Number.isFinite(pageNum)) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageNum)) {
                next.add(pageNum);
                changed = true;
              }
            } else if (next.has(pageNum)) {
              next.delete(pageNum);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: "700px 0px", threshold: 0 },
    );

    pageObserverRef.current = observer;
    for (const el of pageElementsRef.current.values()) {
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
      if (pageObserverRef.current === observer) {
        pageObserverRef.current = null;
      }
    };
  }, [hasPageWidth, isCurrentDocLoaded, numPages]);

  // Lazy IntersectionObserver for sidebar thumbnails
  useEffect(() => {
    if (!sidebarOpen || sidebarTab !== "thumbnails" || !isCurrentDocLoaded || numPages <= 0) return;
    const root = thumbnailListRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleThumbs((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const rawPage = entry.target.getAttribute("data-pdf-thumb-page");
            const pageNum = rawPage ? Number.parseInt(rawPage, 10) : Number.NaN;
            if (!Number.isFinite(pageNum)) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageNum)) {
                next.add(pageNum);
                changed = true;
              }
            } else if (next.has(pageNum)) {
              next.delete(pageNum);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: "240px 0px", threshold: 0 },
    );

    thumbObserverRef.current = observer;
    for (const el of thumbElementsRef.current.values()) {
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
      if (thumbObserverRef.current === observer) {
        thumbObserverRef.current = null;
      }
    };
  }, [sidebarOpen, sidebarTab, isCurrentDocLoaded, numPages]);

  // Keep active thumbnail visible when active page changes while thumbnails tab is open
  useEffect(() => {
    if (!sidebarOpen || sidebarTab !== "thumbnails") return;
    thumbElementsRef.current.get(clampedPage)?.scrollIntoView({ block: "nearest" });
  }, [clampedPage, sidebarOpen, sidebarTab]);

  // Scroll located highlight overlay into center view (handles locateToken re-triggering)
  const locatedHighlight = useMemo(
    () => (locatedHighlightId ? highlights.find((h) => h.id === locatedHighlightId) ?? null : null),
    [highlights, locatedHighlightId],
  );

  useEffect(() => {
    if (!locatedHighlightId || !isCurrentDocLoaded || numPages <= 0) return;

    markProgrammaticScroll(800);
    if (locatedHighlight && locatedHighlight.page >= 1 && locatedHighlight.page <= numPages) {
      lastReportedPageRef.current = locatedHighlight.page;
      pageElementsRef.current
        .get(locatedHighlight.page)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    let attempts = 0;
    let rafId = 0;
    const scrollOverlayWhenMounted = () => {
      const target = highlightElementsRef.current.get(locatedHighlightId);
      if (target) {
        markProgrammaticScroll(650);
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      attempts += 1;
      if (attempts < 18) {
        rafId = requestAnimationFrame(scrollOverlayWhenMounted);
      }
    };
    rafId = requestAnimationFrame(scrollOverlayWhenMounted);
    return () => cancelAnimationFrame(rafId);
  }, [locatedHighlightId, locateToken, locatedHighlight, isCurrentDocLoaded, numPages, markProgrammaticScroll]);

  // Scroll-sync active page while user scrolls
  const handleStageScroll = useCallback(() => {
    if (programmaticScrollRef.current || numPages <= 0) return;
    if (scrollRafRef.current !== null) return;

    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (programmaticScrollRef.current) return;
      const container = scrollContainerRef.current;
      if (!container) return;

      const containerRect = container.getBoundingClientRect();
      const focalY = containerRect.top + containerRect.height * 0.35;
      let bestPage = lastReportedPageRef.current;
      let bestOverlap = -1;
      let bestDistance = Number.POSITIVE_INFINITY;

      for (const [pageNum, el] of pageElementsRef.current.entries()) {
        const rect = el.getBoundingClientRect();
        const overlap = Math.max(
          0,
          Math.min(rect.bottom, containerRect.bottom) - Math.max(rect.top, containerRect.top),
        );
        const distance = Math.abs((rect.top + rect.bottom) / 2 - focalY);
        if (overlap > bestOverlap + 1 || (Math.abs(overlap - bestOverlap) <= 1 && distance < bestDistance)) {
          bestOverlap = overlap;
          bestDistance = distance;
          bestPage = pageNum;
        }
      }

      if (bestOverlap > 0 && bestPage !== lastReportedPageRef.current) {
        lastReportedPageRef.current = bestPage;
        onPageChange(bestPage);
      }
    });
  }, [numPages, onPageChange]);

  const handleUserScrollIntent = useCallback(() => {
    if (!programmaticScrollRef.current) return;
    programmaticScrollRef.current = false;
    if (programmaticScrollTimerRef.current !== null) {
      window.clearTimeout(programmaticScrollTimerRef.current);
      programmaticScrollTimerRef.current = null;
    }
  }, []);

  // Focus search input when search bar opens or Ctrl+F is pressed again
  useEffect(() => {
    if (!searchOpen) return;
    const frame = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [searchOpen, searchFocusSignal]);

  const scrollToSearchMatch = useCallback(
    (match: PdfSearchMatch | undefined) => {
      if (!match) return;
      if (searchMatchScrollRafRef.current !== null) {
        window.cancelAnimationFrame(searchMatchScrollRafRef.current);
        searchMatchScrollRafRef.current = null;
      }
      scrollToPage(match.page, "smooth");
      let attempts = 0;
      const tryCenterMatch = () => {
        searchMatchScrollRafRef.current = null;
        const el = searchMatchElementsRef.current.get(match.id);
        if (el) {
          markProgrammaticScroll(600);
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
        attempts += 1;
        if (attempts < 15) {
          searchMatchScrollRafRef.current = window.requestAnimationFrame(tryCenterMatch);
        }
      };
      searchMatchScrollRafRef.current = window.requestAnimationFrame(tryCenterMatch);
    },
    [markProgrammaticScroll, scrollToPage],
  );

  // Run full-document text search lazily across all pages
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!searchOpen || !trimmed || !pdfDoc || !pdfjs || numPages <= 0) {
      setSearchMatches([]);
      setActiveMatchIndex(0);
      setSearchingText(false);
      return;
    }

    let cancelled = false;
    setSearchingText(true);

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const allMatches: PdfSearchMatch[] = [];
          for (let p = 1; p <= numPages; p += 1) {
            if (cancelled) return;
            let spans = pageTextCacheRef.current.get(p);
            if (!spans) {
              spans = await extractNormalizedPageTextSpans(pdfDoc, pdfjs, p);
              if (cancelled) return;
              pageTextCacheRef.current.set(p, spans);
            }
            const pageMatches = findTextMatchesInPageSpans(spans, trimmed);
            for (const pm of pageMatches) {
              allMatches.push({
                id: `p${p}-m${pm.matchIndex}`,
                globalIndex: allMatches.length,
                page: p,
                rects: pm.rects,
                matchedText: pm.matchedText,
              });
            }
          }
          if (cancelled) return;

          setSearchMatches(allMatches);
          if (allMatches.length > 0) {
            const firstFromCurrent = allMatches.findIndex(
              (m) => m.page >= lastReportedPageRef.current,
            );
            const targetIdx = firstFromCurrent >= 0 ? firstFromCurrent : 0;
            setActiveMatchIndex(targetIdx);
            scrollToSearchMatch(allMatches[targetIdx]);
          } else {
            setActiveMatchIndex(0);
          }
        } finally {
          if (!cancelled) setSearchingText(false);
        }
      })();
    }, 100);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, pdfDoc, pdfjs, numPages, scrollToSearchMatch]);

  const stepSearchMatch = useCallback(
    (delta: 1 | -1) => {
      if (searchMatches.length === 0) return;
      const nextIndex = (activeMatchIndex + delta + searchMatches.length) % searchMatches.length;
      setActiveMatchIndex(nextIndex);
      scrollToSearchMatch(searchMatches[nextIndex]);
    },
    [activeMatchIndex, scrollToSearchMatch, searchMatches],
  );

  const closeSearchBar = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchMatches([]);
    setActiveMatchIndex(0);
  }, []);

  // Dismiss popovers when clicking outside or pressing Escape
  const dismissPending = useCallback(() => {
    setPendingHighlight(null);
    setPendingShowNote(false);
    setAnnotationInput("");
    if (typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  const dismissActiveHighlight = useCallback(() => {
    setActiveHighlightId(null);
    setEditingHighlightNote(false);
    setHighlightNoteDraft("");
  }, []);

  const clearPopovers = useCallback(() => {
    setPendingHighlight(null);
    setPendingShowNote(false);
    setAnnotationInput("");
    setActiveHighlightId(null);
    setEditingHighlightNote(false);
    setHighlightNoteDraft("");
  }, []);

  useEffect(() => {
    if (!pendingHighlight && !activeHighlightId) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-pdf-popover]") || target?.closest("[data-pdf-highlight-id]")) {
        return;
      }
      clearPopovers();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [activeHighlightId, clearPopovers, pendingHighlight]);

  useEffect(() => {
    if (!pendingHighlight && !activeHighlightId && !areaCropMode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (pendingHighlight) {
        event.preventDefault();
        dismissPending();
      } else if (activeHighlightId) {
        event.preventDefault();
        dismissActiveHighlight();
      } else if (areaCropMode) {
        event.preventDefault();
        setAreaCropMode(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeHighlightId, areaCropMode, dismissActiveHighlight, dismissPending, pendingHighlight]);

  const handleRootKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        setSearchOpen(true);
        setSearchFocusSignal((prev) => prev + 1);
        return;
      }
      if (event.key === "Escape") {
        if (pendingHighlight) {
          event.preventDefault();
          dismissPending();
        } else if (activeHighlightId) {
          event.preventDefault();
          dismissActiveHighlight();
        } else if (areaCropMode) {
          event.preventDefault();
          setAreaCropMode(false);
        } else if (searchOpen) {
          event.preventDefault();
          closeSearchBar();
        }
      }
    },
    [
      activeHighlightId,
      areaCropMode,
      closeSearchBar,
      dismissActiveHighlight,
      dismissPending,
      pendingHighlight,
      searchOpen,
    ],
  );

  // Group highlights & search matches by page
  const highlightsByPage = useMemo(() => {
    const map = new Map<number, NoteHighlight[]>();
    for (const h of highlights) {
      const existing = map.get(h.page);
      if (existing) existing.push(h);
      else map.set(h.page, [h]);
    }
    return map;
  }, [highlights]);

  const searchMatchesByPage = useMemo(() => {
    const map = new Map<number, PdfSearchMatch[]>();
    for (const m of searchMatches) {
      const existing = map.get(m.page);
      if (existing) existing.push(m);
      else map.set(m.page, [m]);
    }
    return map;
  }, [searchMatches]);

  const activeSearchMatch =
    searchMatches.length > 0 && activeMatchIndex < searchMatches.length
      ? searchMatches[activeMatchIndex]
      : null;

  const activeHighlight = useMemo(
    () => (activeHighlightId ? highlights.find((h) => h.id === activeHighlightId) ?? null : null),
    [activeHighlightId, highlights],
  );

  // Stable page callbacks
  const handleMeasureAspectRatio = useCallback((pageNum: number, ratio: number) => {
    setPageAspectRatios((prev) => {
      const current = prev[pageNum];
      if (current !== undefined && Math.abs(current - ratio) < 0.002) {
        return prev;
      }
      return { ...prev, [pageNum]: ratio };
    });
  }, []);

  const handleCachePageTextSpans = useCallback(
    (pageNum: number, spans: PageTextSpanGeometry[]) => {
      pageTextCacheRef.current.set(pageNum, spans);
    },
    [],
  );

  const handleRegisterPageElement = useCallback(
    (pageNum: number, el: HTMLDivElement | null) => {
      const prev = pageElementsRef.current.get(pageNum);
      if (prev && prev !== el) {
        pageObserverRef.current?.unobserve(prev);
      }
      if (el) {
        pageElementsRef.current.set(pageNum, el);
        pageObserverRef.current?.observe(el);
      } else {
        pageElementsRef.current.delete(pageNum);
      }
    },
    [],
  );

  const handleRegisterThumbElement = useCallback(
    (pageNum: number, el: HTMLButtonElement | null) => {
      const prev = thumbElementsRef.current.get(pageNum);
      if (prev && prev !== el) {
        thumbObserverRef.current?.unobserve(prev);
      }
      if (el) {
        thumbElementsRef.current.set(pageNum, el);
        thumbObserverRef.current?.observe(el);
      } else {
        thumbElementsRef.current.delete(pageNum);
      }
    },
    [],
  );

  const handleRegisterHighlightElement = useCallback(
    (highlightId: string, el: HTMLButtonElement | null) => {
      if (el) highlightElementsRef.current.set(highlightId, el);
      else highlightElementsRef.current.delete(highlightId);
    },
    [],
  );

  const handleRegisterSearchMatchElement = useCallback(
    (matchId: string, el: HTMLDivElement | null) => {
      if (el) searchMatchElementsRef.current.set(matchId, el);
      else searchMatchElementsRef.current.delete(matchId);
    },
    [],
  );

  const handleTextSelected = useCallback(
    (input: { page: number; quote: string; rects: NormalizedRect[] }) => {
      setActiveHighlightId(null);
      setEditingHighlightNote(false);
      setPendingShowNote(false);
      setAnnotationInput("");
      setPendingHighlight({
        kind: "text",
        page: input.page,
        quote: input.quote,
        rects: input.rects,
        anchor: input.rects[0],
        bottomAnchor: input.rects[input.rects.length - 1],
      });
    },
    [],
  );

  const handleAreaCropped = useCallback(
    (input: { page: number; rect: NormalizedRect; cropBlob: Blob }) => {
      setActiveHighlightId(null);
      setEditingHighlightNote(false);
      setPendingShowNote(false);
      setAnnotationInput("");
      setPendingHighlight({
        kind: "area",
        page: input.page,
        rect: input.rect,
        cropBlob: input.cropBlob,
        anchor: input.rect,
        bottomAnchor: input.rect,
      });
    },
    [],
  );

  const handleClickHighlight = useCallback(
    (highlight: NoteHighlight) => {
      setPendingHighlight(null);
      setPendingShowNote(false);
      setAnnotationInput("");
      setActiveHighlightId(highlight.id);
      setEditingHighlightNote(false);
      setHighlightNoteDraft(highlight.annotation ?? "");
      onSelectHighlight?.(highlight);
    },
    [onSelectHighlight],
  );

  const copyTextWithFeedback = useCallback((id: string, text: string) => {
    if (!text || typeof navigator === "undefined" || !navigator.clipboard) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedId(null);
        copyTimerRef.current = null;
      }, 1200);
    }).catch(() => {});
  }, []);

  const savePendingHighlight = useCallback(
    async (colorOverride?: NoteHighlightTone, placeOnCanvas?: boolean) => {
      if (!pendingHighlight || savingHighlight) return;
      const tone = colorOverride ?? selectedColor;
      setSelectedColor(tone);
      setSavingHighlight(true);
      const trimmedAnnotation = annotationInput.trim() || undefined;
      try {
        if (pendingHighlight.kind === "text") {
          await onCreateTextHighlight({
            page: pendingHighlight.page,
            quote: pendingHighlight.quote,
            rects: pendingHighlight.rects,
            color: tone,
            annotation: trimmedAnnotation,
            ...(placeOnCanvas ? { placeOnCanvas: true } : {}),
          });
          if (typeof window !== "undefined") {
            window.getSelection()?.removeAllRanges();
          }
        } else {
          await onCreateAreaHighlight({
            page: pendingHighlight.page,
            rect: pendingHighlight.rect,
            cropBlob: pendingHighlight.cropBlob,
            color: tone,
            annotation: trimmedAnnotation,
            ...(placeOnCanvas ? { placeOnCanvas: true } : {}),
          });
          setAreaCropMode(false);
        }
        setPendingHighlight(null);
        setPendingShowNote(false);
        setAnnotationInput("");
      } catch {
        // Caller owns persistence error messaging; keep popover open for retry.
      } finally {
        setSavingHighlight(false);
      }
    },
    [annotationInput, onCreateAreaHighlight, onCreateTextHighlight, pendingHighlight, savingHighlight, selectedColor],
  );

  const handleUpdateColor = useCallback(
    async (highlightId: string, color: NoteHighlightTone) => {
      if (!onUpdateHighlightColor || mutatingHighlight) return;
      setMutatingHighlight(true);
      try {
        await onUpdateHighlightColor(highlightId, color);
      } catch {
        // Caller owns persistence error messaging.
      } finally {
        setMutatingHighlight(false);
      }
    },
    [mutatingHighlight, onUpdateHighlightColor],
  );

  const handleSaveHighlightNote = useCallback(
    async (highlight: NoteHighlight) => {
      if (!onUpdateHighlightNote || mutatingHighlight) return;
      setMutatingHighlight(true);
      try {
        await onUpdateHighlightNote(highlight, highlightNoteDraft.trim());
        setEditingHighlightNote(false);
      } catch {
        // Caller owns persistence error messaging.
      } finally {
        setMutatingHighlight(false);
      }
    },
    [highlightNoteDraft, mutatingHighlight, onUpdateHighlightNote],
  );

  const handleDeleteActiveHighlight = useCallback(
    async (highlightId: string) => {
      if (!onDeleteHighlight || mutatingHighlight) return;
      setMutatingHighlight(true);
      try {
        await onDeleteHighlight(highlightId);
        dismissActiveHighlight();
      } catch {
        // Caller owns persistence error messaging.
      } finally {
        setMutatingHighlight(false);
      }
    },
    [dismissActiveHighlight, mutatingHighlight, onDeleteHighlight],
  );

  const commitPageInput = useCallback(() => {
    const raw = (editingPageInput ?? String(clampedPage)).trim();
    const parsed = Number.parseInt(raw, 10);
    setEditingPageInput(null);
    if (Number.isFinite(parsed) && numPages > 0) {
      const clamped = Math.min(Math.max(1, parsed), numPages);
      scrollToPage(clamped, "smooth");
    }
  }, [clampedPage, editingPageInput, numPages, scrollToPage]);

  const renderPagePopover = (pageNumber: number, pageHeightPx: number): ReactNode => {
    if (pendingHighlight && pendingHighlight.page === pageNumber) {
      const isText = pendingHighlight.kind === "text";
      const popoverWidth = canPlaceOnCanvas
        ? isText
          ? 284
          : 268
        : !isText || pendingShowNote
          ? 268
          : 216;
      const pos = computeAnchoredPopoverStyle(
        pendingHighlight.anchor,
        pendingHighlight.bottomAnchor,
        pageWidth,
        pageHeightPx,
        popoverWidth,
      );

      return (
        <div
          role="dialog"
          data-pdf-popover=""
          aria-label={isText ? "Highlight text selection" : "Save area highlight"}
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute z-[var(--z-popover)] rounded-lg border border-line bg-surface px-2 py-1.5"
          style={{
            left: `${pos.left}px`,
            top: pos.top !== undefined ? `${pos.top}px` : undefined,
            bottom: pos.bottom !== undefined ? `${pos.bottom}px` : undefined,
            width: `${Math.min(popoverWidth, Math.max(200, pageWidth - 16))}px`,
          }}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1" role="group" aria-label="Highlight colors">
              {NOTE_HIGHLIGHT_TONES.map((tone) => {
                const swatch = PDF_HIGHLIGHT_SWATCHES[tone];
                const isSelected = selectedColor === tone && (pendingShowNote || !isText);
                return (
                  <button
                    key={tone}
                    type="button"
                    disabled={savingHighlight}
                    aria-label={
                      isText && !pendingShowNote
                        ? `Highlight ${swatch.label}`
                        : !isText
                          ? `Save ${swatch.label} area highlight`
                          : swatch.label
                    }
                    title={
                      isText && !pendingShowNote
                        ? `Highlight ${swatch.label}`
                        : !isText
                          ? `Save ${swatch.label} area highlight`
                          : swatch.label
                    }
                    onClick={() => {
                      if (isText && pendingShowNote) {
                        setSelectedColor(tone);
                      } else {
                        void savePendingHighlight(tone, false);
                      }
                    }}
                    className={cn(
                      "size-4 rounded-full border transition-transform disabled:opacity-50",
                      isSelected
                        ? "scale-110 ring-2 ring-accent"
                        : "border-line hover:scale-110",
                    )}
                    style={{ backgroundColor: swatch.swatch }}
                  />
                );
              })}
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <div className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
              {isText && (
                <button
                  type="button"
                  aria-label="Add note"
                  aria-pressed={pendingShowNote}
                  title="Add note"
                  onClick={() => {
                    setPendingShowNote((prev) => {
                      const next = !prev;
                      if (next) {
                        requestAnimationFrame(() => pendingNoteInputRef.current?.focus());
                      }
                      return next;
                    });
                  }}
                  className={cn(
                    "flex size-6 items-center justify-center rounded-md transition-colors",
                    pendingShowNote
                      ? "bg-tint text-accent"
                      : "text-muted hover:bg-tint hover:text-ink",
                  )}
                >
                  <MessageSquarePlus size={13} aria-hidden="true" />
                </button>
              )}
              {canPlaceOnCanvas && (
                <button
                  type="button"
                  disabled={savingHighlight}
                  aria-label="Highlight and place on Canvas"
                  title="Highlight & send to Whiteboard"
                  onClick={() => {
                    void savePendingHighlight(selectedColor, true);
                  }}
                  className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md bg-tint px-1.5 text-xs font-medium whitespace-nowrap text-accent transition-colors hover:bg-button hover:text-button-text disabled:opacity-50"
                >
                  <ArrowUpRight size={12} aria-hidden="true" />
                  <span>Canvas</span>
                </button>
              )}
              {isText ? (
                <button
                  type="button"
                  aria-label="Copy quote"
                  title="Copy quote"
                  onClick={() => copyTextWithFeedback("pending-quote", pendingHighlight.quote)}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
                >
                  {copiedId === "pending-quote" ? (
                    <Check size={13} className="text-success" aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="Cancel area highlight"
                  title="Cancel"
                  onClick={dismissPending}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {(pendingShowNote || !isText) && (
            <div className="mt-2 space-y-1.5 border-t border-line pt-2">
              <Input
                ref={pendingNoteInputRef}
                inputSize="sm"
                value={annotationInput}
                onChange={(event) => setAnnotationInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void savePendingHighlight(selectedColor, false);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    dismissPending();
                  }
                }}
                placeholder={isText ? "Add a note…" : "Optional note… (Enter to save)"}
                className="h-7 text-xs"
              />
              <div className="flex items-center justify-end gap-1">
                <Button type="button" variant="ghost" size="xs" onClick={dismissPending}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={savingHighlight}
                  onClick={() => {
                    void savePendingHighlight(selectedColor, false);
                  }}
                >
                  {savingHighlight ? "Saving…" : "Save"}
                </Button>
              </div>
            </div>
          )}
        </div>
      );
    }

    if (activeHighlight && activeHighlight.page === pageNumber) {
      const rects = getHighlightRects(activeHighlight);
      if (rects.length === 0) return null;
      const canQuickPlaceOnCanvas = Boolean(
        canPlaceOnCanvas && onPlaceHighlightOnCanvas && activeHighlight.highlightNoteId,
      );
      const canFallbackDrag = Boolean(
        !canQuickPlaceOnCanvas && onDragHighlightPointerDown && activeHighlight.highlightNoteId,
      );
      const canEditNote = Boolean(onUpdateHighlightNote);
      const canOpenCard = Boolean(
        !canPlaceOnCanvas && onOpenHighlightCard && activeHighlight.highlightNoteId,
      );
      const canDelete = Boolean(onDeleteHighlight);
      const hasActions =
        canQuickPlaceOnCanvas || canFallbackDrag || canEditNote || canOpenCard || canDelete;
      const popoverWidth = editingHighlightNote
        ? 276
        : canQuickPlaceOnCanvas
          ? 272
          : 236;
      const pos = computeAnchoredPopoverStyle(
        rects[0],
        rects[rects.length - 1],
        pageWidth,
        pageHeightPx,
        popoverWidth,
      );
      const dragLabel =
        activeHighlight.quote ||
        activeHighlight.annotation ||
        `Highlight p.${activeHighlight.page}`;

      return (
        <div
          role="dialog"
          data-pdf-popover=""
          aria-label="Highlight actions"
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute z-[var(--z-popover)] rounded-lg border border-line bg-surface px-2 py-1.5"
          style={{
            left: `${pos.left}px`,
            top: pos.top !== undefined ? `${pos.top}px` : undefined,
            bottom: pos.bottom !== undefined ? `${pos.bottom}px` : undefined,
            width: `${Math.min(popoverWidth, Math.max(200, pageWidth - 16))}px`,
          }}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1" role="group" aria-label="Change highlight color">
              {NOTE_HIGHLIGHT_TONES.map((tone) => {
                const swatch = PDF_HIGHLIGHT_SWATCHES[tone];
                const isCurrent = activeHighlight.color === tone;
                return (
                  <button
                    key={tone}
                    type="button"
                    disabled={!onUpdateHighlightColor || mutatingHighlight}
                    aria-label={`Change color to ${swatch.label}`}
                    aria-pressed={isCurrent}
                    title={swatch.label}
                    onClick={() => {
                      if (!isCurrent) {
                        void handleUpdateColor(activeHighlight.id, tone);
                      }
                    }}
                    className={cn(
                      "size-4 rounded-full border transition-transform disabled:cursor-default",
                      isCurrent
                        ? "scale-110 ring-2 ring-accent"
                        : "border-line hover:scale-110 disabled:hover:scale-100",
                    )}
                    style={{ backgroundColor: swatch.swatch }}
                  />
                );
              })}
            </div>

            {hasActions && (
              <div className="flex shrink-0 items-center gap-0.5">
                <div className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
                {canEditNote && (
                  <button
                    type="button"
                    aria-label={activeHighlight.annotation ? "Edit note" : "Add note"}
                    aria-pressed={editingHighlightNote}
                    title={activeHighlight.annotation ? "Edit note" : "Add note"}
                    onClick={() => {
                      setEditingHighlightNote((prev) => {
                        const next = !prev;
                        if (next) {
                          setHighlightNoteDraft(activeHighlight.annotation ?? "");
                          requestAnimationFrame(() => activeNoteInputRef.current?.focus());
                        }
                        return next;
                      });
                    }}
                    className={cn(
                      "flex size-6 items-center justify-center rounded-md transition-colors",
                      editingHighlightNote
                        ? "bg-tint text-accent"
                        : "text-muted hover:bg-tint hover:text-ink",
                    )}
                  >
                    {activeHighlight.annotation ? (
                      <Pencil size={12} aria-hidden="true" />
                    ) : (
                      <MessageSquarePlus size={13} aria-hidden="true" />
                    )}
                  </button>
                )}
                {canQuickPlaceOnCanvas && activeHighlight.highlightNoteId && onPlaceHighlightOnCanvas && (
                  <button
                    type="button"
                    aria-label="Place highlight on Canvas"
                    title={
                      onDragHighlightPointerDown
                        ? "Click or drag to place on Canvas"
                        : "Place on Canvas"
                    }
                    onPointerDown={(event) => {
                      if (!onDragHighlightPointerDown || !activeHighlight.highlightNoteId) return;
                      canvasBtnDraggedRef.current = false;
                      const startX = event.clientX;
                      const startY = event.clientY;
                      const handleMove = (moveEvent: PointerEvent) => {
                        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 6) {
                          canvasBtnDraggedRef.current = true;
                          window.removeEventListener("pointermove", handleMove);
                        }
                      };
                      const handleEnd = () => {
                        window.removeEventListener("pointermove", handleMove);
                        window.removeEventListener("pointerup", handleEnd);
                        window.removeEventListener("pointercancel", handleEnd);
                      };
                      window.addEventListener("pointermove", handleMove);
                      window.addEventListener("pointerup", handleEnd);
                      window.addEventListener("pointercancel", handleEnd);
                      onDragHighlightPointerDown(
                        event,
                        activeHighlight.highlightNoteId,
                        dragLabel,
                      );
                    }}
                    onClick={() => {
                      if (canvasBtnDraggedRef.current) {
                        canvasBtnDraggedRef.current = false;
                        return;
                      }
                      onPlaceHighlightOnCanvas(activeHighlight.highlightNoteId!);
                      dismissActiveHighlight();
                    }}
                    className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md bg-tint px-1.5 text-xs font-medium whitespace-nowrap text-accent transition-colors hover:bg-button hover:text-button-text"
                  >
                    <ArrowUpRight size={12} aria-hidden="true" />
                    <span>Canvas</span>
                  </button>
                )}
                {canFallbackDrag && activeHighlight.highlightNoteId && onDragHighlightPointerDown && (
                  <button
                    type="button"
                    aria-label="Drag highlight onto Canvas"
                    title="Drag onto Canvas"
                    onPointerDown={(event) =>
                      onDragHighlightPointerDown(
                        event,
                        activeHighlight.highlightNoteId!,
                        dragLabel,
                      )
                    }
                    className="flex size-6 cursor-grab items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink active:cursor-grabbing"
                  >
                    <GripVertical size={13} aria-hidden="true" />
                  </button>
                )}
                {canOpenCard && activeHighlight.highlightNoteId && onOpenHighlightCard && (
                  <button
                    type="button"
                    aria-label="Open highlight card"
                    title="Open highlight card"
                    onClick={() => {
                      onOpenHighlightCard(activeHighlight.highlightNoteId!);
                      dismissActiveHighlight();
                    }}
                    className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                  </button>
                )}
                {canDelete && (
                  <button
                    type="button"
                    disabled={mutatingHighlight}
                    aria-label="Delete highlight"
                    title="Delete highlight"
                    onClick={() => {
                      void handleDeleteActiveHighlight(activeHighlight.id);
                    }}
                    className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-danger disabled:opacity-50"
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </div>

          {!editingHighlightNote && activeHighlight.annotation && (
            <p className="mt-1.5 mb-0 line-clamp-2 border-t border-line pt-1.5 text-xs text-muted">
              {activeHighlight.annotation}
            </p>
          )}

          {editingHighlightNote && canEditNote && (
            <div className="mt-2 space-y-1.5 border-t border-line pt-2">
              <Input
                ref={activeNoteInputRef}
                inputSize="sm"
                value={highlightNoteDraft}
                onChange={(event) => setHighlightNoteDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleSaveHighlightNote(activeHighlight);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setEditingHighlightNote(false);
                  }
                }}
                placeholder="Write a note…"
                className="h-7 text-xs"
              />
              <div className="flex items-center justify-end gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setEditingHighlightNote(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="xs"
                  disabled={mutatingHighlight}
                  onClick={() => {
                    void handleSaveHighlightNote(activeHighlight);
                  }}
                >
                  {mutatingHighlight ? "Saving…" : "Save"}
                </Button>
              </div>
            </div>
          )}
        </div>
      );
    }

    return null;
  };

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, idx) => idx + 1),
    [numPages],
  );

  const thumbWidth = compact ? 116 : 132;
  const locatedPage = locatedHighlight?.page ?? null;
  const activeSearchPage = activeSearchMatch?.page ?? null;
  const searchCounterText = searchingText
    ? "…"
    : searchMatches.length > 0
      ? `${activeMatchIndex + 1} / ${searchMatches.length}`
      : "0 / 0";

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={handleRootKeyDown}
      data-source-note-id={sourceNoteId}
      className="flex h-full min-h-0 flex-col bg-canvas outline-none"
    >
      {/* Single Calm Non-Wrapping Top Toolbar */}
      {(() => {
        const isUnifiedBar = Boolean(headerLeftSlot);
        const iconBtnSize = isUnifiedBar ? "icon-sm" : "icon-xs";

        const sidebarToggleButton = (
          <Button
            type="button"
            variant="ghost"
            size={iconBtnSize}
            active={sidebarOpen}
            aria-label="Toggle PDF sidebar"
            aria-pressed={sidebarOpen}
            title="Contents & pages"
            disabled={numPages <= 0}
            onClick={() => setSidebarOpen((prev) => !prev)}
          >
            <PanelLeft size={14} aria-hidden="true" />
          </Button>
        );

        const pageStepper = (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size={iconBtnSize}
              aria-label="Previous page"
              disabled={clampedPage <= 1 || numPages <= 0}
              onClick={() => scrollToPage(Math.max(1, clampedPage - 1), "smooth")}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </Button>
            <div className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-muted">
              <Input
                aria-label="Page number"
                value={pageInputValue}
                onFocus={(event) => {
                  setEditingPageInput(String(clampedPage));
                  event.currentTarget.select();
                }}
                onChange={(event) => setEditingPageInput(event.target.value)}
                onBlur={commitPageInput}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitPageInput();
                    event.currentTarget.blur();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setEditingPageInput(null);
                    event.currentTarget.blur();
                  }
                }}
                className="h-6 !w-9 shrink-0 px-1 text-center text-xs tabular-nums"
              />
              <span className="shrink-0 whitespace-nowrap tabular-nums">/ {numPages || "–"}</span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size={iconBtnSize}
              aria-label="Next page"
              disabled={numPages <= 0 || clampedPage >= numPages}
              onClick={() => scrollToPage(Math.min(numPages, clampedPage + 1), "smooth")}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        );

        const zoomCluster = (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size={iconBtnSize}
              aria-label="Zoom out"
              disabled={scaleFactor <= MIN_SCALE_FACTOR}
              onClick={() =>
                setScaleFactor((prev) =>
                  Math.max(MIN_SCALE_FACTOR, Math.round((prev - SCALE_STEP) * 100) / 100),
                )
              }
            >
              <ZoomOut size={14} aria-hidden="true" />
            </Button>
            <button
              type="button"
              className="shrink-0 whitespace-nowrap rounded px-1 py-0.5 text-xs font-medium tabular-nums text-ink transition-colors hover:bg-tint"
              title="Reset zoom to fit width"
              aria-label="Reset zoom to fit width"
              onClick={() => setScaleFactor(1)}
            >
              {Math.round(scaleFactor * 100)}%
            </button>
            <Button
              type="button"
              variant="ghost"
              size={iconBtnSize}
              aria-label="Zoom in"
              disabled={scaleFactor >= MAX_SCALE_FACTOR}
              onClick={() =>
                setScaleFactor((prev) =>
                  Math.min(MAX_SCALE_FACTOR, Math.round((prev + SCALE_STEP) * 100) / 100),
                )
              }
            >
              <ZoomIn size={14} aria-hidden="true" />
            </Button>
          </div>
        );

        const searchAndCropTools = (
          <>
            <Button
              type="button"
              variant="ghost"
              size={iconBtnSize}
              active={searchOpen}
              aria-label="Search in PDF"
              aria-pressed={searchOpen}
              title="Search (Ctrl+F)"
              disabled={numPages <= 0}
              onClick={() => {
                if (searchOpen) {
                  closeSearchBar();
                } else {
                  setSearchOpen(true);
                  setSearchFocusSignal((prev) => prev + 1);
                }
              }}
            >
              <Search size={14} aria-hidden="true" />
            </Button>

            <Button
              type="button"
              variant="ghost"
              size={iconBtnSize}
              active={areaCropMode}
              aria-label="Area highlight"
              aria-pressed={areaCropMode}
              title="Area highlight (Ctrl/Cmd+Drag)"
              onClick={() => {
                setAreaCropMode((prev) => !prev);
                clearPopovers();
              }}
            >
              <Crop size={14} aria-hidden="true" />
            </Button>

            {!headerRightSlot && !compact && (
              <a
                href={src}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${sourceTitle} in new tab`}
                title={`Open ${sourceTitle} in new tab`}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
              >
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            )}
          </>
        );

        if (isUnifiedBar) {
          return (
            <div className="flex h-10 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-line bg-surface px-2.5">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                {headerLeftSlot}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {sidebarToggleButton}
                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                {pageStepper}
                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                {zoomCluster}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {searchAndCropTools}
                {headerRightSlot && (
                  <>
                    <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                    {headerRightSlot}
                  </>
                )}
              </div>
            </div>
          );
        }

        return (
          <div className="flex h-9 shrink-0 flex-nowrap items-center justify-between gap-1 border-b border-line bg-surface px-2">
            <div className="flex shrink-0 items-center gap-0.5">
              {sidebarToggleButton}
              {pageStepper}
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              {zoomCluster}
              <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
              {searchAndCropTools}
              {headerRightSlot}
            </div>
          </div>
        );
      })()}

      {/* Compact In-PDF Search Bar */}
      {searchOpen && (
        <div
          role="search"
          aria-label="Search in PDF"
          className="flex items-center gap-1.5 border-b border-line bg-surface px-3 py-1.5"
        >
          <Search size={13} className="shrink-0 text-muted" aria-hidden="true" />
          <Input
            ref={searchInputRef}
            inputSize="sm"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSearchBar();
              } else if (event.key === "Enter") {
                event.preventDefault();
                stepSearchMatch(event.shiftKey ? -1 : 1);
              }
            }}
            placeholder="Find in PDF…"
            aria-label="Search PDF text"
            className="h-6 max-w-xs bg-canvas px-2 text-xs"
          />
          <span
            className="shrink-0 whitespace-nowrap px-1 text-xs tabular-nums text-muted"
            aria-live="polite"
          >
            {searchCounterText}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Previous match"
            title="Previous match (Shift+Enter)"
            disabled={searchMatches.length === 0}
            onClick={() => stepSearchMatch(-1)}
          >
            <ChevronUp size={13} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Next match"
            title="Next match (Enter)"
            disabled={searchMatches.length === 0}
            onClick={() => stepSearchMatch(1)}
          >
            <ChevronDown size={13} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Close search"
            title="Close (Escape)"
            onClick={closeSearchBar}
          >
            <X size={13} aria-hidden="true" />
          </Button>
        </div>
      )}

      {/* Main Reader Body: Optional Left Sidebar + Continuous Scrollable Stage */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && pdfDoc && (
          <aside
            aria-label="PDF navigation"
            className={cn(
              "flex shrink-0 flex-col border-r border-line bg-sidebar min-h-0",
              compact ? "w-44" : "w-52",
            )}
          >
            <div
              role="tablist"
              aria-label="PDF sidebar views"
              className="flex items-center gap-1 border-b border-line p-1.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === "outline"}
                onClick={() => setSidebarTab("outline")}
                className={cn(
                  "flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                  sidebarTab === "outline"
                    ? "bg-tint text-accent"
                    : "text-muted hover:bg-tint hover:text-ink",
                )}
              >
                <List size={12} aria-hidden="true" />
                <span>Outline</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === "thumbnails"}
                onClick={() => setSidebarTab("thumbnails")}
                className={cn(
                  "flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                  sidebarTab === "thumbnails"
                    ? "bg-tint text-accent"
                    : "text-muted hover:bg-tint hover:text-ink",
                )}
              >
                <FileText size={12} aria-hidden="true" />
                <span>Pages</span>
              </button>
            </div>

            {sidebarTab === "outline" ? (
              <div className="flex-1 overflow-y-auto p-1.5">
                {outlineLoading ? (
                  <div className="py-6 text-center text-xs text-muted">Loading outline…</div>
                ) : !outlineItems || outlineItems.length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted">No table of contents</div>
                ) : (
                  <PdfOutlineList
                    nodes={outlineItems}
                    activePage={clampedPage}
                    onSelectPage={(targetPage) => scrollToPage(targetPage, "smooth")}
                  />
                )}
              </div>
            ) : (
              <div ref={thumbnailListRef} className="flex-1 space-y-2 overflow-y-auto p-2">
                {pageNumbers.map((pageNum) => (
                  <PdfThumbnailCard
                    key={pageNum}
                    pdfDoc={pdfDoc}
                    pageNumber={pageNum}
                    width={thumbWidth}
                    aspectRatio={pageAspectRatios[pageNum] ?? defaultAspectRatio}
                    isActive={clampedPage === pageNum}
                    isVisible={visibleThumbs.has(pageNum) || Math.abs(pageNum - clampedPage) <= 2}
                    highlightCount={highlightsByPage.get(pageNum)?.length ?? 0}
                    onSelectPage={(targetPage) => scrollToPage(targetPage, "smooth")}
                    onRegisterThumb={handleRegisterThumbElement}
                  />
                ))}
              </div>
            )}
          </aside>
        )}

        {/* Continuous Multi-Page Vertical Scroll Stage */}
        <div
          ref={scrollContainerRef}
          onScroll={handleStageScroll}
          onWheel={handleUserScrollIntent}
          onTouchStart={handleUserScrollIntent}
          onPointerDown={handleUserScrollIntent}
          className={cn("relative flex-1 overflow-auto bg-canvas", compact ? "p-2" : "p-4")}
        >
          {loadingDoc && (
            <div className="flex h-48 items-center justify-center text-xs text-muted">
              Loading PDF…
            </div>
          )}

          {docError && (
            <div className="rounded-lg border border-line bg-surface p-4 text-xs text-danger">
              {docError}
            </div>
          )}

          {!loadingDoc && !docError && pdfDoc && pdfjs && pageWidth > 0 && (
            <div
              className={cn(
                "flex min-w-full flex-col items-center",
                compact ? "gap-3" : "gap-4",
              )}
            >
              {pageNumbers.map((pageNum) => {
                const ratio = pageAspectRatios[pageNum] ?? defaultAspectRatio;
                const heightPx = Math.max(120, Math.round(pageWidth * ratio));
                const shouldRender =
                  visiblePages.has(pageNum) ||
                  Math.abs(pageNum - clampedPage) <= 1 ||
                  locatedPage === pageNum ||
                  activeSearchPage === pageNum ||
                  pendingHighlight?.page === pageNum ||
                  activeHighlight?.page === pageNum;

                const pageHighlights = highlightsByPage.get(pageNum) ?? EMPTY_HIGHLIGHTS;
                const pageMatches = searchMatchesByPage.get(pageNum) ?? EMPTY_SEARCH_MATCHES;
                const pendingAreaRect =
                  pendingHighlight &&
                  pendingHighlight.kind === "area" &&
                  pendingHighlight.page === pageNum
                    ? pendingHighlight.rect
                    : null;

                return (
                  <PdfPageView
                    key={pageNum}
                    pdfDoc={pdfDoc}
                    pdfjs={pdfjs}
                    pageNumber={pageNum}
                    pageWidth={pageWidth}
                    aspectRatio={ratio}
                    shouldRender={shouldRender}
                    highlights={pageHighlights}
                    locatedHighlightId={locatedHighlightId}
                    activeHighlightId={activeHighlightId}
                    searchMatches={pageMatches}
                    activeSearchMatchId={activeSearchMatch?.id ?? null}
                    areaCropMode={areaCropMode}
                    modifierCropHeld={modifierCropHeld}
                    pendingAreaRect={pendingAreaRect}
                    popoverContent={renderPagePopover(pageNum, heightPx)}
                    onMeasureAspectRatio={handleMeasureAspectRatio}
                    onCachePageTextSpans={handleCachePageTextSpans}
                    onRegisterPageElement={handleRegisterPageElement}
                    onRegisterHighlightElement={handleRegisterHighlightElement}
                    onRegisterSearchMatchElement={handleRegisterSearchMatchElement}
                    onTextSelected={handleTextSelected}
                    onAreaCropped={handleAreaCropped}
                    onClickHighlight={handleClickHighlight}
                    onClearPopovers={clearPopovers}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
