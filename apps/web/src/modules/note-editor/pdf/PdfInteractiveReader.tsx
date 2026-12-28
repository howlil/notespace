import {
  ArrowLeftRight,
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
  Highlighter,
  Link2,
  List,
  Maximize2,
  MessageSquarePlus,
  PanelLeft,
  RotateCw,
  Search,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PDFDocumentProxy, RenderTask, TextLayer } from "pdfjs-dist";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { NOTE_HIGHLIGHT_TONES, type NoteHighlightTone } from "../../../entities/note";
import { Button, Input, cn } from "../../../shared/ui";
import {
  hydrateHighlightTones,
  subscribeHighlightSync,
} from "../store/highlight-sync";
import {
  PDF_HIGHLIGHT_SWATCHES,
  clampRect01,
  findTextMatchesInPageSpans,
  getHighlightRects,
  groupHighlightsByPageStable,
  isOptimisticHighlightId,
  normalizeClientRectsToPage,
  normalizeDragBoxToPage,
  normalizeRotation,
  rotateNormalizedRect,
  rotatedAspectRatio,
  unrotateNormalizedRect,
  type NormalizedRect,
  type NoteHighlight,
  type PageTextSpanGeometry,
  type PdfRotation,
  type Point2D,
} from "../model/pdf/pdf-geometry";
import { anchorWarningMessage, assetIdFromSrc, captureQuoteContext, verifyTextAnchor } from "../model/pdf/pdf-anchor";
import { usePdfSourceTextIndex } from "./use-pdf-source-text-index";
import {
  resolveActiveHighlightShortcut,
  resolvePendingHighlightShortcut,
} from "../model/pdf/pdf-highlight-shortcuts";
import {
  PDF_PAPER_TONES,
  PDF_STUDY_COLOR_MEANINGS,
  isPdfPaperTone,
  nextPdfPaperTone,
  popPdfJumpHistory,
  pushPdfJumpHistory,
  type PdfPaperTone,
} from "../model/pdf/pdf-study-presets";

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
    /** Anchor context captured from the page text at creation (never rewritten later). */
    quotePrefix?: string;
    quoteSuffix?: string;
    sourceAssetId?: string;
  }) => Promise<void>;
  onCreateAreaHighlight: (input: {
    page: number;
    rect: NormalizedRect;
    cropBlob: Blob;
    color: NoteHighlightTone;
    annotation?: string;
    placeOnCanvas?: boolean;
    sourceAssetId?: string;
  }) => Promise<void>;
  onSelectHighlight?: (highlight: NoteHighlight) => void;
  onUpdateHighlightColor?: (highlightId: string, color: NoteHighlightTone) => Promise<void>;
  onUpdateHighlightAnnotation?: (highlightId: string, annotation: string) => Promise<void>;
  onDeleteHighlight?: (highlightId: string) => Promise<void>;
  onOpenHighlightCard?: (highlightNoteId: string) => void;
  /** Places an already-created highlight card straight onto the active Whiteboard Canvas. */
  onPlaceHighlightOnCanvas?: (highlightNoteId: string) => void;
  /** Sends a selected PDF passage or highlight quote directly to the embedded PDF AI tab. */
  onAskAIFromSelection?: (quote: string, page: number) => void;
  onDragHighlightPointerDown?: (
    event: ReactPointerEvent<HTMLElement>,
    noteId: string,
    label: string,
  ) => void;
};

type PdfjsModule = typeof import("pdfjs-dist");
type PdfPageRefProxy = Parameters<PDFDocumentProxy["getPageIndex"]>[0];

type PdfFitMode = "width" | "page";

type PdfLinkAction = "NextPage" | "PrevPage" | "FirstPage" | "LastPage";

type PdfLinkAnnotation = {
  id: string;
  rect: NormalizedRect;
  url?: string;
  dest?: string | readonly unknown[];
  action?: PdfLinkAction;
  title: string;
};

type OptimisticHighlightPatch = {
  color?: NoteHighlightTone;
  annotation?: string;
  deleted?: boolean;
};

type PendingZoomAnchor = {
  ratio: number;
  cursorX: number;
  cursorY: number;
  scrollLeft: number;
  scrollTop: number;
  prevScrollWidth: number;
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
const MAX_SCALE_FACTOR = 3.0;
const SCALE_STEP = 0.25;
const DEFAULT_ASPECT_RATIO = 1.294;
const SEARCH_MATCH_FILL = "rgba(250, 204, 21, 0.36)";
const ACTIVE_SEARCH_MATCH_FILL = "rgba(251, 146, 60, 0.52)";
const ACTIVE_SEARCH_MATCH_BORDER = "rgba(234, 88, 12, 0.9)";

const EMPTY_HIGHLIGHTS: readonly NoteHighlight[] = [];
const EMPTY_SEARCH_MATCHES: readonly PdfSearchMatch[] = [];
const EMPTY_JUMP_HISTORY: readonly number[] = [];

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type SavedPdfView = {
  page: number;
  scaleFactor: number;
  fitMode?: PdfFitMode;
  rotation?: PdfRotation;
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
    if (candidate.fitMode === "width" || candidate.fitMode === "page") {
      result.fitMode = candidate.fitMode;
    }
    if (
      candidate.rotation === 0 ||
      candidate.rotation === 90 ||
      candidate.rotation === 180 ||
      candidate.rotation === 270
    ) {
      result.rotation = candidate.rotation;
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
        fitMode: view.fitMode ?? "width",
        rotation: normalizeRotation(view.rotation ?? 0),
      }),
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

const PDF_PAPER_TONE_STORAGE_KEY = "notespace-pdf-paper-tone";

function readSavedPaperTone(): PdfPaperTone {
  if (typeof window === "undefined") return "default";
  try {
    const raw = window.localStorage.getItem(PDF_PAPER_TONE_STORAGE_KEY);
    return isPdfPaperTone(raw) ? raw : "default";
  } catch {
    return "default";
  }
}

function writeSavedPaperTone(tone: PdfPaperTone): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PDF_PAPER_TONE_STORAGE_KEY, tone);
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function parseSafeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function isNamedLinkAction(value: unknown): value is PdfLinkAction {
  return (
    value === "NextPage" ||
    value === "PrevPage" ||
    value === "FirstPage" ||
    value === "LastPage"
  );
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function applyTextLayerScaleVars(el: HTMLElement, scale: number, userUnit: number): void {
  el.style.setProperty("--scale-factor", String(scale));
  el.style.setProperty("--user-unit", String(userUnit));
  el.style.setProperty("--total-scale-factor", "calc(var(--scale-factor) * var(--user-unit))");
  el.style.setProperty("--scale-round-x", "1px");
  el.style.setProperty("--scale-round-y", "1px");
}

function isPdfCancelError(err: unknown, pdfjs: PdfjsModule): boolean {
  if (err instanceof pdfjs.AbortException || err instanceof pdfjs.RenderingCancelledException) {
    return true;
  }
  const name = err instanceof Error ? err.name : "";
  return name === "AbortException" || name === "RenderingCancelledException";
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
  rotation: PdfRotation;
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
  rotation,
  isActive,
  isVisible,
  highlightCount,
  onSelectPage,
  onRegisterThumb,
}: PdfThumbnailCardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const displayRatio = rotatedAspectRatio(aspectRatio, rotation);
  const height = Math.max(40, Math.round(width * displayRatio));

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;

    void (async () => {
      try {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const pageRotation = (pdfPage.rotate + rotation) % 360;
        const baseViewport = pdfPage.getViewport({ scale: 1, rotation: pageRotation });
        const scale = baseViewport.width > 0 ? width / baseViewport.width : 0.2;
        const viewport = pdfPage.getViewport({ scale, rotation: pageRotation });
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
        if (name === "RenderingCancelledException" || name === "AbortException") return;
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, pageNumber, width, rotation, isVisible]);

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
  numPages: number;
  pageWidth: number;
  aspectRatio: number;
  rotation: PdfRotation;
  paperTone: PdfPaperTone;
  shouldRender: boolean;
  highlights: readonly NoteHighlight[];
  locatedHighlightId: string | null;
  activeHighlightId: string | null;
  searchMatches: readonly PdfSearchMatch[];
  activeSearchMatchId: string | null;
  areaCropMode: boolean;
  brushMode: boolean;
  brushSelectionFill?: string;
  modifierCropHeld: boolean;
  pendingAreaRect: NormalizedRect | null;
  onMeasureAspectRatio: (pageNumber: number, ratio: number) => void;
  onCachePageTextSpans: (pageNumber: number, spans: PageTextSpanGeometry[]) => void;
  onRegisterPageElement: (pageNumber: number, el: HTMLDivElement | null) => void;
  onRegisterHighlightElement: (highlightId: string, el: HTMLButtonElement | null) => void;
  onRegisterSearchMatchElement: (matchId: string, el: HTMLDivElement | null) => void;
  onNavigateToPage: (page: number) => void;
  onTextSelected: (input: { page: number; quote: string; rects: NormalizedRect[] }) => void;
  onAreaCropped: (input: { page: number; rect: NormalizedRect; cropBlob: Blob }) => void;
  onClickHighlight: (highlight: NoteHighlight) => void;
  onDragHighlightPointerDown?: (
    event: ReactPointerEvent<HTMLElement>,
    noteId: string,
    label: string,
  ) => void;
  onClearPopovers: () => void;
};

const PdfPageView = memo(function PdfPageView({
  pdfDoc,
  pdfjs,
  pageNumber,
  numPages,
  pageWidth,
  aspectRatio,
  rotation,
  paperTone,
  shouldRender,
  highlights,
  locatedHighlightId,
  activeHighlightId,
  searchMatches,
  activeSearchMatchId,
  areaCropMode,
  brushMode,
  brushSelectionFill,
  modifierCropHeld,
  pendingAreaRect,
  onMeasureAspectRatio,
  onCachePageTextSpans,
  onRegisterPageElement,
  onRegisterHighlightElement,
  onRegisterSearchMatchElement,
  onNavigateToPage,
  onTextSelected,
  onAreaCropped,
  onClickHighlight,
  onDragHighlightPointerDown,
  onClearPopovers,
}: PdfPageViewProps) {
  const pageWrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const selectingCleanupRef = useRef<(() => void) | null>(null);
  const highlightDraggedRef = useRef<boolean>(false);
  const [links, setLinks] = useState<PdfLinkAnnotation[]>([]);
  const [viewportMetrics, setViewportMetrics] = useState<{ scale: number; userUnit: number }>({
    scale: 1,
    userUnit: 1,
  });
  const [dragState, setDragState] = useState<DragCropState | null>(null);

  const measureRef = useRef(onMeasureAspectRatio);
  const cacheTextRef = useRef(onCachePageTextSpans);
  useEffect(() => {
    measureRef.current = onMeasureAspectRatio;
    cacheTextRef.current = onCachePageTextSpans;
  }, [onMeasureAspectRatio, onCachePageTextSpans]);

  useEffect(() => {
    return () => {
      selectingCleanupRef.current?.();
      selectingCleanupRef.current = null;
    };
  }, []);

  const displayAspectRatio = rotatedAspectRatio(aspectRatio, rotation);
  const pageHeight = Math.max(120, Math.round(pageWidth * displayAspectRatio));

  const setWrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      pageWrapperRef.current = el;
      onRegisterPageElement(pageNumber, el);
    },
    [onRegisterPageElement, pageNumber],
  );

  // Render canvas, official PDF.js TextLayer, and clickable Link annotations when page is visible
  useEffect(() => {
    if (!shouldRender || pageWidth <= 0) return;

    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;

    void (async () => {
      try {
        const pdfPage = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const canonicalViewport = pdfPage.getViewport({ scale: 1 });
        if (canonicalViewport.width > 0 && canonicalViewport.height > 0) {
          measureRef.current(pageNumber, canonicalViewport.height / canonicalViewport.width);
        }

        const pageRotation = (pdfPage.rotate + rotation) % 360;
        const rotatedBaseViewport = pdfPage.getViewport({ scale: 1, rotation: pageRotation });
        const effectiveScale =
          rotatedBaseViewport.width > 0 ? pageWidth / rotatedBaseViewport.width : 1;
        const viewport = pdfPage.getViewport({
          scale: Math.max(0.2, effectiveScale),
          rotation: pageRotation,
        });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const rawDpr = typeof window !== "undefined" ? Math.max(2, Math.min(window.devicePixelRatio || 1, 2.5)) : 2;
        const maxSide = Math.max(viewport.width, viewport.height, 1);
        const dpr = Math.min(rawDpr, 2800 / maxSide);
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

        const [textContent, rawAnnotations] = await Promise.all([
          pdfPage.getTextContent(),
          pdfPage.getAnnotations({ intent: "display" }).catch(() => []),
        ]);
        if (cancelled) return;

        // Cache canonical (unrotated) page spans for in-PDF search
        const geometrySpans: PageTextSpanGeometry[] = [];
        if (canonicalViewport.width > 0 && canonicalViewport.height > 0) {
          for (const rawItem of textContent.items) {
            if (!("str" in rawItem) || !rawItem.str) continue;
            const tx = pdfjs.Util.transform(canonicalViewport.transform, rawItem.transform);
            const fontHeight = Math.hypot(tx[2], tx[3]);
            if (fontHeight < 0.5) continue;
            const approxWidth = rawItem.str.length * fontHeight * 0.52;
            const itemWidth = rawItem.width > 0 ? rawItem.width : approxWidth;
            const normRect = clampRect01({
              x: tx[4] / canonicalViewport.width,
              y: (tx[5] - fontHeight) / canonicalViewport.height,
              width: itemWidth / canonicalViewport.width,
              height: fontHeight / canonicalViewport.height,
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

        // Extract clickable PDF link annotations in current displayed viewport space
        const extractedLinks: PdfLinkAnnotation[] = [];
        if (Array.isArray(rawAnnotations) && viewport.width > 0 && viewport.height > 0) {
          for (let i = 0; i < rawAnnotations.length; i += 1) {
            const ann = rawAnnotations[i] as Record<string, unknown> | null | undefined;
            if (!ann || typeof ann !== "object") continue;
            const isLink =
              ann.subtype === "Link" || ann.annotationType === pdfjs.AnnotationType.LINK;
            if (!isLink || !Array.isArray(ann.rect) || ann.rect.length < 4) continue;

            const [rx1, ry1, rx2, ry2] = ann.rect as unknown[];
            if (
              typeof rx1 !== "number" ||
              typeof ry1 !== "number" ||
              typeof rx2 !== "number" ||
              typeof ry2 !== "number" ||
              !Number.isFinite(rx1) ||
              !Number.isFinite(ry1) ||
              !Number.isFinite(rx2) ||
              !Number.isFinite(ry2)
            ) {
              continue;
            }

            const [vx1, vy1] = viewport.convertToViewportPoint(rx1, ry1);
            const [vx2, vy2] = viewport.convertToViewportPoint(rx2, ry2);
            const [nx1, ny1, nx2, ny2] = pdfjs.Util.normalizeRect([vx1, vy1, vx2, vy2]);
            const normRect = clampRect01({
              x: nx1 / viewport.width,
              y: ny1 / viewport.height,
              width: (nx2 - nx1) / viewport.width,
              height: (ny2 - ny1) / viewport.height,
            });
            if (normRect.width <= 0.001 || normRect.height <= 0.001) continue;

            const safeUrl = parseSafeExternalUrl(ann.url);
            const dest =
              typeof ann.dest === "string" || Array.isArray(ann.dest)
                ? (ann.dest as string | readonly unknown[])
                : undefined;
            const action = isNamedLinkAction(ann.action) ? ann.action : undefined;
            if (!safeUrl && !dest && !action) continue;

            const id =
              typeof ann.id === "string" && ann.id ? ann.id : `p${pageNumber}-link-${i}`;
            const title = safeUrl
              ? safeUrl
              : action
                ? action.replace(/([A-Z])/g, " $1").trim()
                : "Jump to linked section";
            extractedLinks.push({
              id,
              rect: normRect,
              url: safeUrl ?? undefined,
              dest,
              action,
              title,
            });
          }
        }
        setLinks(extractedLinks);

        // Render official PDF.js 6.5 TextLayer
        const textLayerEl = textLayerRef.current;
        if (!textLayerEl || cancelled) return;
        const userUnit = viewport.userUnit || 1;
        if (pageWrapperRef.current) {
          applyTextLayerScaleVars(pageWrapperRef.current, viewport.scale, userUnit);
        }
        setViewportMetrics({ scale: viewport.scale, userUnit });
        textLayerEl.replaceChildren();
        textLayer = new pdfjs.TextLayer({
          textContentSource: textContent,
          container: textLayerEl,
          viewport,
        });
        await textLayer.render();
      } catch (err) {
        if (cancelled || isPdfCancelError(err, pdfjs)) return;
      }
    })();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
      if (textLayer) {
        try {
          textLayer.cancel();
        } catch {
          // Ignore cancellation errors during teardown
        }
      }
    };
  }, [pdfDoc, pdfjs, pageNumber, pageWidth, rotation, shouldRender]);

  const cropCursorActive = areaCropMode || modifierCropHeld || dragState !== null;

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
    const rects = normalizeClientRectsToPage(
      Array.from(range.getClientRects()),
      pageBox,
      rotation,
    );
    if (rects.length === 0) return;

    onTextSelected({ page: pageNumber, quote, rects });
  }, [areaCropMode, dragState, onTextSelected, pageNumber, rotation]);

  const handleTextMouseUpRef = useRef(handleTextMouseUp);
  useEffect(() => {
    handleTextMouseUpRef.current = handleTextMouseUp;
  }, [handleTextMouseUp]);

  const handleTextPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (cropCursorActive || event.button !== 0) return;
      const textLayerEl = textLayerRef.current;
      const wrapperEl = pageWrapperRef.current;
      if (!textLayerEl) return;

      selectingCleanupRef.current?.();
      textLayerEl.classList.add("selecting");
      wrapperEl?.classList.add("selecting");

      const cleanup = () => clearSelecting();
      const clearSelecting = (endEvent?: PointerEvent) => {
        textLayerEl.classList.remove("selecting");
        wrapperEl?.classList.remove("selecting");
        window.removeEventListener("pointerup", clearSelecting);
        window.removeEventListener("pointercancel", clearSelecting);
        if (selectingCleanupRef.current === cleanup) {
          selectingCleanupRef.current = null;
        }
        // If the user dragged past the page edge before releasing, commit selection cleanly.
        if (
          endEvent?.type === "pointerup" &&
          endEvent.target instanceof Node &&
          !textLayerEl.contains(endEvent.target)
        ) {
          handleTextMouseUpRef.current();
        }
      };

      selectingCleanupRef.current = cleanup;
      window.addEventListener("pointerup", clearSelecting);
      window.addEventListener("pointercancel", clearSelecting);
    },
    [cropCursorActive],
  );

  const handleInternalLinkClick = useCallback(
    async (link: PdfLinkAnnotation) => {
      if (link.dest !== undefined) {
        const targetPage = await resolveDestinationPage(pdfDoc, link.dest);
        if (targetPage !== null) {
          onNavigateToPage(targetPage);
        }
        return;
      }
      if (link.action === "NextPage") {
        onNavigateToPage(Math.min(numPages, pageNumber + 1));
      } else if (link.action === "PrevPage") {
        onNavigateToPage(Math.max(1, pageNumber - 1));
      } else if (link.action === "FirstPage") {
        onNavigateToPage(1);
      } else if (link.action === "LastPage") {
        onNavigateToPage(numPages);
      }
    },
    [numPages, onNavigateToPage, pageNumber, pdfDoc],
  );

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
      const displayRect = normalizeDragBoxToPage(startPoint, endPoint, pageBox);
      if (!displayRect) return;

      const sx = Math.round(displayRect.x * canvasEl.width);
      const sy = Math.round(displayRect.y * canvasEl.height);
      const sw = Math.max(1, Math.round(displayRect.width * canvasEl.width));
      const sh = Math.max(1, Math.round(displayRect.height * canvasEl.height));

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

      const canonicalRect =
        rotation === 0 ? displayRect : unrotateNormalizedRect(displayRect, rotation);
      onAreaCropped({ page: pageNumber, rect: canonicalRect, cropBlob });
    },
    [dragState, onAreaCropped, pageNumber, rotation],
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

  const displayedPendingAreaRect = pendingAreaRect
    ? rotateNormalizedRect(pendingAreaRect, rotation)
    : null;
  const linksDisabled = cropCursorActive || brushMode;

  const pageStyle = useMemo(
    () =>
      ({
        width: `${pageWidth}px`,
        height: `${pageHeight}px`,
        "--scale-factor": String(viewportMetrics.scale),
        "--user-unit": String(viewportMetrics.userUnit),
        "--total-scale-factor": "calc(var(--scale-factor) * var(--user-unit))",
        "--scale-round-x": "1px",
        "--scale-round-y": "1px",
        ...(brushSelectionFill
          ? { "--pdf-selection-bg": brushSelectionFill }
          : {}),
      }) as CSSProperties,
    [brushSelectionFill, pageHeight, pageWidth, viewportMetrics.scale, viewportMetrics.userUnit],
  );

  return (
    <div
      ref={setWrapperRef}
      data-pdf-page={pageNumber}
      data-pdf-paper-tone={paperTone}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerMove={handlePointerMove}
      onPointerCancel={handlePointerCancel}
      onPointerUp={(event) => {
        void handlePointerUp(event);
      }}
      className={cn(
        "notespace-pdf-page relative shrink-0 select-none border border-line/80 bg-surface",
        cropCursorActive && "cursor-crosshair touch-none",
      )}
      style={pageStyle}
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
            <div className="pointer-events-none absolute inset-0 z-10 mix-blend-multiply">
              {searchMatches.map((match) => {
                const isActiveMatch = activeSearchMatchId === match.id;
                return match.rects.map((rawRect, idx) => {
                  const rect = rotation === 0 ? rawRect : rotateNormalizedRect(rawRect, rotation);
                  return (
                    <div
                      key={`${match.id}-${idx}`}
                      ref={
                        idx === 0
                          ? (el) => onRegisterSearchMatchElement(match.id, el)
                          : undefined
                      }
                      className="absolute rounded-xs"
                      style={{
                        left: `${rect.x * 100}%`,
                        top: `${rect.y * 100}%`,
                        width: `${rect.width * 100}%`,
                        height: `${rect.height * 100}%`,
                        backgroundColor: isActiveMatch
                          ? ACTIVE_SEARCH_MATCH_FILL
                          : SEARCH_MATCH_FILL,
                        boxShadow: isActiveMatch
                          ? `inset 0 -2px 0 0 ${ACTIVE_SEARCH_MATCH_BORDER}`
                          : undefined,
                      }}
                    />
                  );
                });
              })}
            </div>
          )}

          {/* Official PDF.js 6.5 TextLayer (DOM managed directly by pdfjs.TextLayer) */}
          <div
            ref={textLayerRef}
            onPointerDown={handleTextPointerDown}
            onMouseUp={handleTextMouseUp}
            className={cn(
              "notespace-pdf-text-layer textLayer z-20",
              cropCursorActive ? "pointer-events-none" : "pointer-events-auto",
            )}
          />

          {/* Clickable PDF link annotations (disabled during crop/brush/text-drag) */}
          {links.length > 0 && (
            <div className="pointer-events-none absolute inset-0 z-20">
              {links.map((link) => {
                const linkStyle: CSSProperties = {
                  left: `${link.rect.x * 100}%`,
                  top: `${link.rect.y * 100}%`,
                  width: `${link.rect.width * 100}%`,
                  height: `${link.rect.height * 100}%`,
                };
                const linkClass = cn(
                  "notespace-pdf-link",
                  linksDisabled ? "pointer-events-none" : "pointer-events-auto",
                );

                if (link.url) {
                  return (
                    <a
                      key={link.id}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={link.title}
                      aria-label={`Open link: ${link.title}`}
                      tabIndex={linksDisabled ? -1 : 0}
                      onClick={(event) => event.stopPropagation()}
                      className={linkClass}
                      style={linkStyle}
                    />
                  );
                }

                return (
                  <button
                    key={link.id}
                    type="button"
                    title={link.title}
                    aria-label={link.title}
                    tabIndex={linksDisabled ? -1 : 0}
                    onClick={(event) => {
                      event.stopPropagation();
                      void handleInternalLinkClick(link);
                    }}
                    className={linkClass}
                    style={linkStyle}
                  />
                );
              })}
            </div>
          )}

          {/* Permanent highlight overlays */}
          <div className="pointer-events-none absolute inset-0 z-30 mix-blend-multiply">
            {highlights.map((highlight) => {
              const swatch =
                PDF_HIGHLIGHT_SWATCHES[highlight.color] ?? PDF_HIGHLIGHT_SWATCHES.yellow;
              const rects = getHighlightRects(highlight);
              const isArea = highlight.kind === "area";
              const isLocated = locatedHighlightId === highlight.id;
              const isSelected = activeHighlightId === highlight.id;
              const isEmphasized = isLocated || isSelected;
              const canDragHighlight = !cropCursorActive
                && Boolean(highlight.highlightNoteId && onDragHighlightPointerDown);
              const dragLabel = highlight.quote || `Highlight p.${highlight.page}`;
              const hasAnnotation = Boolean(highlight.annotation?.trim());

              return rects.map((rawRect, idx) => {
                const rect = rotation === 0 ? rawRect : rotateNormalizedRect(rawRect, rotation);
                const isLastRect = idx === rects.length - 1;
                return (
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
                    title={
                      canDragHighlight
                        ? "Drag to Whiteboard · Click for options"
                        : (highlight.quote ?? "PDF highlight")
                    }
                    onPointerDown={(event) => {
                      if (!canDragHighlight || event.button !== 0 || event.metaKey || event.ctrlKey) return;
                      const noteId = highlight.highlightNoteId;
                      if (!noteId || !onDragHighlightPointerDown) return;
                      highlightDraggedRef.current = false;
                      const startX = event.clientX;
                      const startY = event.clientY;
                      const onMove = (moveEvent: PointerEvent) => {
                        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= 6) {
                          highlightDraggedRef.current = true;
                          onClearPopovers();
                          window.removeEventListener("pointermove", onMove, true);
                        }
                      };
                      const onEnd = () => {
                        window.removeEventListener("pointermove", onMove, true);
                        window.removeEventListener("pointerup", onEnd, true);
                        window.removeEventListener("pointercancel", onEnd, true);
                      };
                      window.addEventListener("pointermove", onMove, true);
                      window.addEventListener("pointerup", onEnd, true);
                      window.addEventListener("pointercancel", onEnd, true);
                      onDragHighlightPointerDown(event, noteId, dragLabel);
                    }}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (highlightDraggedRef.current) {
                        highlightDraggedRef.current = false;
                        return;
                      }
                      onClickHighlight(highlight);
                    }}
                    className={cn(
                      "absolute rounded-xs border-0 p-0 transition-opacity focus:outline-none focus-visible:outline-none focus-visible:opacity-80",
                      cropCursorActive
                        ? "pointer-events-none"
                        : canDragHighlight
                          ? "pointer-events-auto cursor-grab hover:opacity-85 active:cursor-grabbing"
                          : "pointer-events-auto cursor-pointer hover:opacity-85",
                      isLocated && "animate-pulse",
                    )}
                    style={{
                      left: `${rect.x * 100}%`,
                      top: `${rect.y * 100}%`,
                      width: `${rect.width * 100}%`,
                      height: `${rect.height * 100}%`,
                      backgroundColor: swatch.fill,
                      boxShadow: isArea
                        ? `inset 0 0 0 ${isEmphasized ? "2px" : "1.5px"} ${swatch.border}`
                        : isEmphasized
                          ? `inset 0 -2px 0 0 ${swatch.border}`
                          : undefined,
                    }}
                  >
                    {hasAnnotation && isLastRect && (
                      <span
                        aria-hidden="true"
                        data-pdf-highlight-note-cue=""
                        className="pointer-events-none absolute -top-1 -right-1 size-2 rounded-full border border-surface"
                        style={{ backgroundColor: swatch.border }}
                      />
                    )}
                  </button>
                );
              });
            })}
          </div>

          {/* Live area crop drag marquee or pending area box preview */}
          {(liveDragRect || displayedPendingAreaRect) && (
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
              {!liveDragRect && displayedPendingAreaRect && (
                <div
                  className="absolute rounded-xs border-2 border-dashed border-accent bg-accent/15"
                  style={{
                    left: `${displayedPendingAreaRect.x * 100}%`,
                    top: `${displayedPendingAreaRect.y * 100}%`,
                    width: `${displayedPendingAreaRect.width * 100}%`,
                    height: `${displayedPendingAreaRect.height * 100}%`,
                  }}
                />
              )}
            </div>
          )}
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
  onUpdateHighlightAnnotation,
  onDeleteHighlight,
  onOpenHighlightCard,
  onPlaceHighlightOnCanvas,
  onAskAIFromSelection,
  onDragHighlightPointerDown,
}: PdfInteractiveReaderProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const thumbnailListRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const pendingNoteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const activeNoteInputRef = useRef<HTMLTextAreaElement | null>(null);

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
  const pendingZoomAnchorRef = useRef<PendingZoomAnchor | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const highlightsPropRef = useRef<readonly NoteHighlight[]>(highlights);
  const activeHighlightIdRef = useRef<string | null>(null);

  const [loadedPdf, setLoadedPdf] = useState<LoadedPdfState | null>(null);
  const [docErrorState, setDocErrorState] = useState<{ src: string; message: string } | null>(null);
  const [pageAspectRatios, setPageAspectRatios] = useState<Record<number, number>>({});
  const [hydratedViewKey, setHydratedViewKey] = useState<string | null>(null);

  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [fitMode, setFitMode] = useState<PdfFitMode>("width");
  const [rotation, setRotation] = useState<PdfRotation>(0);
  const [paperTone, setPaperTone] = useState<PdfPaperTone>("default");
  const [scaleFactor, setScaleFactor] = useState<number>(1);
  const [editingPageInput, setEditingPageInput] = useState<string | null>(null);
  const [visiblePages, setVisiblePages] = useState<ReadonlySet<number>>(() => new Set([1, 2]));
  const [jumpHistoryState, setJumpHistoryState] = useState<{ src: string; stack: number[] }>(
    () => ({ src, stack: [] }),
  );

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

  // Highlight creation, brush mode & existing highlight popover
  const [areaCropMode, setAreaCropMode] = useState<boolean>(false);
  const [brushMode, setBrushMode] = useState<boolean>(false);
  const [modifierCropHeld, setModifierCropHeld] = useState<boolean>(false);
  const [pendingHighlight, setPendingHighlight] = useState<PendingHighlight | null>(null);
  const [pendingAnnotation, setPendingAnnotation] = useState<string>("");
  const [pendingNoteOpen, setPendingNoteOpen] = useState<boolean>(false);
  const [selectedColor, setSelectedColor] = useState<NoteHighlightTone>("yellow");
  const [savingHighlight, setSavingHighlight] = useState<boolean>(false);

  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);
  const [editingActiveNoteId, setEditingActiveNoteId] = useState<string | null>(null);
  const [activeNoteDraft, setActiveNoteDraft] = useState<string>("");
  const [mutatingHighlight, setMutatingHighlight] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [syncOverlay, setSyncOverlay] = useState<{
    base: readonly NoteHighlight[];
    patches: Readonly<Record<string, OptimisticHighlightPatch>>;
  }>(() => ({ base: highlights, patches: {} }));
  const prevHighlightsByPageRef = useRef<Map<number, readonly NoteHighlight[]>>(new Map());

  const isCurrentDocLoaded = loadedPdf !== null && loadedPdf.src === src;
  const pdfDoc = isCurrentDocLoaded ? loadedPdf.doc : null;
  const pdfjs = isCurrentDocLoaded ? loadedPdf.pdfjs : null;
  const numPages = isCurrentDocLoaded ? loadedPdf.numPages : 0;
  usePdfSourceTextIndex({
    pdfDoc,
    numPages,
    sourceNoteId,
    assetId: assetIdFromSrc(src),
    activePage: page,
  });
  const defaultAspectRatio = isCurrentDocLoaded
    ? loadedPdf.defaultAspectRatio
    : DEFAULT_ASPECT_RATIO;
  const docError = docErrorState && docErrorState.src === src ? docErrorState.message : null;
  const loadingDoc = !isCurrentDocLoaded && docError === null;
  const outlineItems = outlineState && outlineState.src === src ? outlineState.items : null;

  const clampedPage = numPages > 0 ? Math.min(Math.max(1, page), numPages) : Math.max(1, page);
  const jumpHistory = useMemo(
    () => (jumpHistoryState.src === src ? jumpHistoryState.stack : EMPTY_JUMP_HISTORY),
    [jumpHistoryState, src],
  );
  const pageInputValue = editingPageInput ?? String(clampedPage);
  const activeCanonicalRatio = pageAspectRatios[clampedPage] ?? defaultAspectRatio;
  const activeDisplayRatio = rotatedAspectRatio(activeCanonicalRatio, rotation);
  const basePageWidth = useMemo(() => {
    if (containerSize.width <= 0) return 0;
    if (fitMode === "page" && containerSize.height > 0 && activeDisplayRatio > 0) {
      return Math.max(
        200,
        Math.min(containerSize.width, Math.floor(containerSize.height / activeDisplayRatio)),
      );
    }
    return containerSize.width;
  }, [activeDisplayRatio, containerSize.height, containerSize.width, fitMode]);

  const pageWidth =
    basePageWidth > 0 ? Math.max(200, Math.floor(basePageWidth * scaleFactor)) : 0;
  const hasPageWidth = pageWidth > 0;

  const basePageWidthRef = useRef<number>(basePageWidth);
  const scaleFactorRef = useRef<number>(scaleFactor);
  const clampedPageRef = useRef<number>(clampedPage);
  useEffect(() => {
    basePageWidthRef.current = basePageWidth;
    scaleFactorRef.current = scaleFactor;
    clampedPageRef.current = clampedPage;
  }, [basePageWidth, clampedPage, scaleFactor]);

  // Hydrate persisted paper reading tint on client (SSR-safe)
  useEffect(() => {
    const saved = readSavedPaperTone();
    if (saved !== "default") {
      setPaperTone(saved);
    }
  }, []);

  const handleCyclePaperTone = useCallback(() => {
    setPaperTone((prev) => {
      const next = nextPdfPaperTone(prev);
      writeSavedPaperTone(next);
      return next;
    });
  }, []);

  useEffect(() => {
    highlightsPropRef.current = highlights;
    hydrateHighlightTones(highlights);
  }, [highlights]);

  useEffect(() => {
    activeHighlightIdRef.current = activeHighlightId;
  }, [activeHighlightId]);

  // Listen for live highlight updates emitted by other surfaces for this source
  useEffect(() => {
    if (!sourceNoteId) return;
    return subscribeHighlightSync(
      (event) => {
        if (event.type === "created") return;
        const keys = [event.highlightId, event.highlightNoteId].filter(
          (id): id is string => Boolean(id),
        );
        if (keys.length === 0) return;

        if (event.type === "deleted") {
          const currentActive = activeHighlightIdRef.current;
          if (currentActive) {
            const matched = highlightsPropRef.current.find(
              (h) =>
                h.id === currentActive &&
                (keys.includes(h.id) || (h.highlightNoteId ? keys.includes(h.highlightNoteId) : false)),
            );
            if (matched) {
              setActiveHighlightId(null);
            }
          }
        }

        setSyncOverlay((prev) => {
          const activePatches = prev.base === highlightsPropRef.current ? prev.patches : {};
          const nextPatches: Record<string, OptimisticHighlightPatch> = { ...activePatches };
          for (const key of keys) {
            const existing = nextPatches[key] ?? {};
            if (event.type === "deleted") {
              nextPatches[key] = { ...existing, deleted: true };
            } else if (event.type === "updated" && event.color) {
              nextPatches[key] = { ...existing, color: event.color };
            } else if (event.type === "annotation-updated") {
              nextPatches[key] = { ...existing, annotation: event.annotation };
            }
          }
          return { base: highlightsPropRef.current, patches: nextPatches };
        });
      },
      { sourceNoteId },
    );
  }, [sourceNoteId]);

  const effectiveHighlights = useMemo(() => {
    if (syncOverlay.base !== highlights) return highlights;
    const keys = Object.keys(syncOverlay.patches);
    if (keys.length === 0) return highlights;
    const next: NoteHighlight[] = [];
    for (const h of highlights) {
      const patch =
        syncOverlay.patches[h.id] ??
        (h.highlightNoteId ? syncOverlay.patches[h.highlightNoteId] : undefined);
      if (!patch) {
        next.push(h);
        continue;
      }
      if (patch.deleted) continue;
      next.push({
        ...h,
        color: patch.color ?? h.color,
        annotation: patch.annotation !== undefined ? patch.annotation || undefined : h.annotation,
      });
    }
    return next;
  }, [highlights, syncOverlay]);

  // Measure available container dimensions for fit-width and fit-page scaling
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateSize = () => {
      const padding = compact ? 16 : 32;
      const nextWidth = Math.max(220, el.clientWidth - padding);
      const nextHeight = Math.max(200, el.clientHeight - padding);
      setContainerSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      );
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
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
        const isSameOrigin = (cleanSrc.startsWith("/") && !cleanSrc.startsWith("//"))
          || (typeof window !== "undefined" && (() => {
            try {
              return new URL(cleanSrc, window.location.origin).origin === window.location.origin;
            } catch {
              return false;
            }
          })());
        loadingTask = pdfjsLib.getDocument({ url: cleanSrc, withCredentials: isSameOrigin });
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
        setPendingAnnotation("");
        setPendingNoteOpen(false);
        setActiveHighlightId(null);
        setEditingActiveNoteId(null);
        setActiveNoteDraft("");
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

  const jumpToPage = useCallback(
    (targetPage: number, behavior: ScrollBehavior = "smooth") => {
      if (numPages <= 0) return;
      const safeTarget = Math.min(Math.max(1, targetPage), numPages);
      const fromPage = clampedPageRef.current;
      setJumpHistoryState((prev) => ({
        src,
        stack: pushPdfJumpHistory(prev.src === src ? prev.stack : [], fromPage, safeTarget),
      }));
      scrollToPage(safeTarget, behavior);
    },
    [numPages, scrollToPage, src],
  );

  const handleJumpBack = useCallback(() => {
    const { targetPage, nextStack } = popPdfJumpHistory(jumpHistory);
    if (targetPage === null) return;
    setJumpHistoryState({ src, stack: nextStack });
    scrollToPage(targetPage, "smooth");
  }, [jumpHistory, scrollToPage, src]);

  // Smooth Ctrl/Cmd + Wheel (and trackpad pinch) zooming anchored around the cursor
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const baseWidth = basePageWidthRef.current;
      if (baseWidth <= 0) return;

      event.preventDefault();
      const prevScale = scaleFactorRef.current;
      const modeMultiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1;
      const rawDelta = event.deltaY * modeMultiplier;
      const clampedDelta = Math.max(-120, Math.min(120, rawDelta));
      const factor = Math.exp(-clampedDelta * 0.0025);
      const nextScale = Math.min(
        MAX_SCALE_FACTOR,
        Math.max(MIN_SCALE_FACTOR, Math.round(prevScale * factor * 1000) / 1000),
      );
      if (Math.abs(nextScale - prevScale) < 0.001) return;

      const prevPageWidth = Math.max(200, Math.floor(baseWidth * prevScale));
      const nextPageWidth = Math.max(200, Math.floor(baseWidth * nextScale));
      const rect = container.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;

      if (prevPageWidth > 0 && nextPageWidth !== prevPageWidth) {
        pendingZoomAnchorRef.current = {
          ratio: nextPageWidth / prevPageWidth,
          cursorX,
          cursorY,
          scrollLeft: container.scrollLeft,
          scrollTop: container.scrollTop,
          prevScrollWidth: container.scrollWidth,
        };
      }
      markProgrammaticScroll(180);
      scaleFactorRef.current = nextScale;
      setScaleFactor(nextScale);
    };

    container.addEventListener("wheel", handleWheel, { passive: false });
    return () => container.removeEventListener("wheel", handleWheel);
  }, [markProgrammaticScroll]);

  // Preserve cursor focal point right after wheel-zoom updates page dimensions
  useIsomorphicLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    if (!anchor) return;
    pendingZoomAnchorRef.current = null;
    const container = scrollContainerRef.current;
    if (!container) return;

    const nextScrollTop = Math.max(
      0,
      (anchor.scrollTop + anchor.cursorY) * anchor.ratio - anchor.cursorY,
    );
    const dxFromCenter = anchor.scrollLeft + anchor.cursorX - anchor.prevScrollWidth / 2;
    const nextScrollLeft = Math.max(
      0,
      container.scrollWidth / 2 + dxFromCenter * anchor.ratio - anchor.cursorX,
    );
    container.scrollTo({ left: nextScrollLeft, top: nextScrollTop, behavior: "auto" });
  }, [pageWidth]);

  const docSessionKey = `${sourceNoteId}::${src}`;

  // Restore last read page, zoom, fitMode & rotation from localStorage once per loaded PDF document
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
      if (saved?.fitMode !== undefined) {
        setFitMode(saved.fitMode);
      } else if (isSwitchingDoc) {
        setFitMode("width");
      }
      if (saved?.rotation !== undefined) {
        setRotation(saved.rotation);
      } else if (isSwitchingDoc) {
        setRotation(0);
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
      setFitMode("width");
      setRotation(0);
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

  // Debounce-persist current page, zoom, fitMode & rotation to localStorage after document loads & hydrates
  useEffect(() => {
    if (!isCurrentDocLoaded || numPages <= 0 || hydratedViewKey !== docSessionKey) return;
    if (
      pendingInitialScrollPageRef.current !== null &&
      clampedPage !== pendingInitialScrollPageRef.current
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      writeSavedPdfView(sourceNoteId, { page: clampedPage, scaleFactor, fitMode, rotation });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    clampedPage,
    docSessionKey,
    fitMode,
    hydratedViewKey,
    isCurrentDocLoaded,
    numPages,
    rotation,
    scaleFactor,
    sourceNoteId,
  ]);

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
    () =>
      locatedHighlightId
        ? effectiveHighlights.find((h) => h.id === locatedHighlightId) ?? null
        : null,
    [effectiveHighlights, locatedHighlightId],
  );
  // A deep link / Locate that lands on a highlight made on other bytes must say so (revision only here;
  // text-position drift is verified per page in the highlight popover).
  const locatedAnchorWarning = useMemo(
    () => (locatedHighlight
      ? anchorWarningMessage(verifyTextAnchor({
          quote: "",
          rects: getHighlightRects(locatedHighlight),
          sourceRevision: locatedHighlight.sourceRevision,
        }, []))
      : null),
    [locatedHighlight],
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
      jumpToPage(match.page, "smooth");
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
    [jumpToPage, markProgrammaticScroll],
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
    setPendingAnnotation("");
    setPendingNoteOpen(false);
    if (typeof window !== "undefined") {
      window.getSelection()?.removeAllRanges();
    }
  }, []);

  const dismissActiveHighlight = useCallback(() => {
    setActiveHighlightId(null);
    setEditingActiveNoteId(null);
    setActiveNoteDraft("");
  }, []);

  const clearPopovers = useCallback(() => {
    setPendingHighlight(null);
    setPendingAnnotation("");
    setPendingNoteOpen(false);
    setActiveHighlightId(null);
    setEditingActiveNoteId(null);
    setActiveNoteDraft("");
  }, []);

  // Auto-focus inline study note inputs when opened
  useEffect(() => {
    if (!pendingNoteOpen) return;
    const frame = requestAnimationFrame(() => {
      pendingNoteInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingNoteOpen]);

  useEffect(() => {
    if (!editingActiveNoteId) return;
    const frame = requestAnimationFrame(() => {
      const el = activeNoteInputRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    });
    return () => cancelAnimationFrame(frame);
  }, [editingActiveNoteId]);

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
    if (!pendingHighlight && !activeHighlightId && !areaCropMode && !brushMode) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (pendingHighlight) {
        event.preventDefault();
        event.stopPropagation();
        if (pendingNoteOpen) {
          setPendingNoteOpen(false);
        } else {
          dismissPending();
        }
      } else if (activeHighlightId) {
        event.preventDefault();
        event.stopPropagation();
        if (editingActiveNoteId) {
          setEditingActiveNoteId(null);
          setActiveNoteDraft("");
        } else {
          dismissActiveHighlight();
        }
      } else if (areaCropMode) {
        event.preventDefault();
        event.stopPropagation();
        setAreaCropMode(false);
      } else if (brushMode) {
        event.preventDefault();
        event.stopPropagation();
        setBrushMode(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [
    activeHighlightId,
    areaCropMode,
    brushMode,
    dismissActiveHighlight,
    dismissPending,
    editingActiveNoteId,
    pendingHighlight,
    pendingNoteOpen,
  ]);

  const toggleBrushMode = useCallback(() => {
    setBrushMode((prev) => {
      const next = !prev;
      if (next) {
        setAreaCropMode(false);
        clearPopovers();
      }
      return next;
    });
  }, [clearPopovers]);

  // Global keyboard reading ergonomics + H brush toggle + 1..7 brush color picker
  useEffect(() => {
    if (pendingHighlight) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (isEditableElement(event.target)) return;
      const activeEl = document.activeElement;
      const readerOwnsFocus =
        Boolean(rootRef.current && activeEl && rootRef.current.contains(activeEl)) ||
        (!canPlaceOnCanvas && activeEl === document.body);
      if (!readerOwnsFocus && !brushMode) return;

      const lower = event.key.toLowerCase();
      if (lower === "h") {
        if (!readerOwnsFocus && !brushMode) return;
        event.preventDefault();
        toggleBrushMode();
        return;
      }

      if (brushMode && readerOwnsFocus && event.key >= "1" && event.key <= "7") {
        const tone = NOTE_HIGHLIGHT_TONES[Number(event.key) - 1];
        if (tone) {
          event.preventDefault();
          setSelectedColor(tone);
        }
        return;
      }

      if (!readerOwnsFocus || activeHighlightId || numPages <= 0) return;

      if (lower === "j" || event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        scrollToPage(Math.min(numPages, clampedPage + 1), "smooth");
        return;
      }
      if (lower === "k" || event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        scrollToPage(Math.max(1, clampedPage - 1), "smooth");
        return;
      }
      if (lower === "c") {
        event.preventDefault();
        setAreaCropMode((prev) => {
          const next = !prev;
          if (next) setBrushMode(false);
          return next;
        });
        clearPopovers();
        return;
      }
      if (lower === "f" && !compact) {
        event.preventDefault();
        setFitMode((prev) => (prev === "width" ? "page" : "width"));
        setScaleFactor(1);
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setScaleFactor((prev) =>
          Math.min(MAX_SCALE_FACTOR, Math.round((prev + SCALE_STEP) * 100) / 100),
        );
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        setScaleFactor((prev) =>
          Math.max(MIN_SCALE_FACTOR, Math.round((prev - SCALE_STEP) * 100) / 100),
        );
        return;
      }
      if (event.key === "0") {
        event.preventDefault();
        setScaleFactor(1);
        return;
      }
      if (lower === "b" && jumpHistory.length > 0) {
        event.preventDefault();
        handleJumpBack();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeHighlightId,
    brushMode,
    canPlaceOnCanvas,
    clampedPage,
    clearPopovers,
    compact,
    handleJumpBack,
    jumpHistory.length,
    numPages,
    pendingHighlight,
    scrollToPage,
    toggleBrushMode,
  ]);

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
          if (pendingNoteOpen) {
            setPendingNoteOpen(false);
          } else {
            dismissPending();
          }
        } else if (activeHighlightId) {
          event.preventDefault();
          if (editingActiveNoteId) {
            setEditingActiveNoteId(null);
            setActiveNoteDraft("");
          } else {
            dismissActiveHighlight();
          }
        } else if (areaCropMode) {
          event.preventDefault();
          setAreaCropMode(false);
        } else if (brushMode) {
          event.preventDefault();
          setBrushMode(false);
        } else if (searchOpen) {
          event.preventDefault();
          closeSearchBar();
        }
      }
    },
    [
      activeHighlightId,
      areaCropMode,
      brushMode,
      closeSearchBar,
      dismissActiveHighlight,
      dismissPending,
      editingActiveNoteId,
      pendingHighlight,
      pendingNoteOpen,
      searchOpen,
    ],
  );

  // Group highlights & search matches by page (preserving per-page array identity for React.memo)
  const highlightsByPage = useMemo(() => {
    const next = groupHighlightsByPageStable(effectiveHighlights, prevHighlightsByPageRef.current);
    prevHighlightsByPageRef.current = next;
    return next;
  }, [effectiveHighlights]);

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
    () =>
      activeHighlightId
        ? effectiveHighlights.find((h) => h.id === activeHighlightId) ?? null
        : null,
    [activeHighlightId, effectiveHighlights],
  );

  // Verify active highlight anchor only when the selected highlight changes (not on note keystrokes).
  const activeAnchorWarning = useMemo(() => {
    if (!activeHighlight) return null;
    const rawRects = getHighlightRects(activeHighlight);
    if (rawRects.length === 0) return null;
    const verdict = verifyTextAnchor(
      {
        quote: activeHighlight.kind === "text" ? (activeHighlight.quote ?? "") : "",
        prefix: activeHighlight.quotePrefix,
        suffix: activeHighlight.quoteSuffix,
        rects: rawRects,
        sourceRevision: activeHighlight.sourceRevision,
      },
      pageTextCacheRef.current.get(activeHighlight.page) ?? [],
    );
    return anchorWarningMessage(verdict);
  }, [activeHighlight]);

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

  const sourceAssetId = useMemo(() => assetIdFromSrc(src), [src]);
  const textAnchorExtras = useCallback(
    (page: number, quote: string, rects: readonly NormalizedRect[]) => {
      const context = captureQuoteContext(pageTextCacheRef.current.get(page) ?? [], quote, rects);
      return {
        quotePrefix: context.prefix || undefined,
        quoteSuffix: context.suffix || undefined,
        sourceAssetId: sourceAssetId || undefined,
      };
    },
    [sourceAssetId],
  );

  const brushModeRef = useRef(brushMode);
  const selectedColorRef = useRef(selectedColor);
  const onCreateTextHighlightRef = useRef(onCreateTextHighlight);
  const textAnchorExtrasRef = useRef(textAnchorExtras);
  const onSelectHighlightRef = useRef(onSelectHighlight);
  const onDragHighlightPointerDownRef = useRef(onDragHighlightPointerDown);
  useEffect(() => {
    brushModeRef.current = brushMode;
    selectedColorRef.current = selectedColor;
    onCreateTextHighlightRef.current = onCreateTextHighlight;
    textAnchorExtrasRef.current = textAnchorExtras;
    onSelectHighlightRef.current = onSelectHighlight;
    onDragHighlightPointerDownRef.current = onDragHighlightPointerDown;
  }, [
    brushMode,
    onCreateTextHighlight,
    onDragHighlightPointerDown,
    onSelectHighlight,
    selectedColor,
    textAnchorExtras,
  ]);

  const stableDragHighlightPointerDown = useMemo(() => {
    if (!onDragHighlightPointerDown) return undefined;
    return (event: ReactPointerEvent<HTMLElement>, noteId: string, label: string) => {
      onDragHighlightPointerDownRef.current?.(event, noteId, label);
    };
    // Depend only on presence boolean so inline parent handlers never break PdfPageView memoization.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(onDragHighlightPointerDown)]);

  const handleTextSelected = useCallback(
    (input: { page: number; quote: string; rects: NormalizedRect[] }) => {
      setActiveHighlightId(null);
      setEditingActiveNoteId(null);
      setActiveNoteDraft("");

      if (brushModeRef.current) {
        if (typeof window !== "undefined") {
          window.getSelection()?.removeAllRanges();
        }
        const tone = selectedColorRef.current;
        void onCreateTextHighlightRef.current({
          page: input.page,
          quote: input.quote,
          rects: input.rects,
          color: tone,
          ...textAnchorExtrasRef.current(input.page, input.quote, input.rects),
        }).catch(() => {
          // Caller owns persistence error messaging.
        });
        return;
      }

      setPendingAnnotation("");
      setPendingNoteOpen(false);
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
      setEditingActiveNoteId(null);
      setActiveNoteDraft("");
      setPendingAnnotation("");
      setPendingNoteOpen(false);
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
      setPendingAnnotation("");
      setPendingNoteOpen(false);
      setEditingActiveNoteId(null);
      setActiveNoteDraft("");
      setActiveHighlightId(highlight.id);
      onSelectHighlightRef.current?.(highlight);
    },
    [],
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
      const pending = pendingHighlight;
      const tone = colorOverride ?? selectedColor;
      const trimmedAnnotation = pendingAnnotation.trim() || undefined;
      setSelectedColor(tone);

      // Dismiss popover & selection immediately so optimistic highlights paint on frame 0.
      setPendingHighlight(null);
      setPendingAnnotation("");
      setPendingNoteOpen(false);
      if (pending.kind === "text") {
        if (typeof window !== "undefined") {
          window.getSelection()?.removeAllRanges();
        }
      } else {
        setAreaCropMode(false);
      }

      setSavingHighlight(true);
      try {
        if (pending.kind === "text") {
          await onCreateTextHighlight({
            page: pending.page,
            quote: pending.quote,
            rects: pending.rects,
            color: tone,
            ...(trimmedAnnotation ? { annotation: trimmedAnnotation } : {}),
            ...textAnchorExtras(pending.page, pending.quote, pending.rects),
            ...(placeOnCanvas ? { placeOnCanvas: true } : {}),
          });
        } else {
          await onCreateAreaHighlight({
            page: pending.page,
            rect: pending.rect,
            cropBlob: pending.cropBlob,
            color: tone,
            ...(trimmedAnnotation ? { annotation: trimmedAnnotation } : {}),
            sourceAssetId: sourceAssetId || undefined,
            ...(placeOnCanvas ? { placeOnCanvas: true } : {}),
          });
        }
      } catch {
        // Caller owns persistence error messaging and optimistic rollback.
      } finally {
        setSavingHighlight(false);
      }
    },
    [
      onCreateAreaHighlight,
      onCreateTextHighlight,
      pendingAnnotation,
      pendingHighlight,
      savingHighlight,
      selectedColor,
      sourceAssetId,
      textAnchorExtras,
    ],
  );

  // Selection-toolbar shortcuts (S highlight, N annotate, D place, 1-7 tone, Enter save); map lives in pdf-highlight-shortcuts.ts
  useEffect(() => {
    if (!pendingHighlight || savingHighlight) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(event.target)) return;
      const action = resolvePendingHighlightShortcut(event, { canPlaceOnCanvas });
      if (!action) return;
      event.preventDefault();
      if (action.type === "annotate") {
        setPendingNoteOpen(true);
        requestAnimationFrame(() => {
          pendingNoteInputRef.current?.focus();
        });
        return;
      }
      void savePendingHighlight(action.tone ?? selectedColor, action.placeOnCanvas);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [canPlaceOnCanvas, pendingHighlight, savePendingHighlight, savingHighlight, selectedColor]);

  const handleUpdateColor = useCallback(
    async (highlightId: string, color: NoteHighlightTone) => {
      if (!onUpdateHighlightColor || mutatingHighlight || isOptimisticHighlightId(highlightId)) return;
      setSelectedColor(color);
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

  const handleSaveActiveAnnotation = useCallback(
    async (highlightId: string, rawAnnotation: string) => {
      if (!onUpdateHighlightAnnotation || mutatingHighlight || isOptimisticHighlightId(highlightId)) return;
      const target = effectiveHighlights.find((h) => h.id === highlightId);
      const trimmed = rawAnnotation.trim();
      setMutatingHighlight(true);
      try {
        await onUpdateHighlightAnnotation(highlightId, trimmed);
        const keys = [highlightId, target?.highlightNoteId].filter(
          (id): id is string => Boolean(id),
        );
        setSyncOverlay((prev) => {
          const activePatches = prev.base === highlightsPropRef.current ? prev.patches : {};
          const nextPatches: Record<string, OptimisticHighlightPatch> = { ...activePatches };
          for (const key of keys) {
            nextPatches[key] = { ...(nextPatches[key] ?? {}), annotation: trimmed };
          }
          return { base: highlightsPropRef.current, patches: nextPatches };
        });
        setEditingActiveNoteId(null);
        setActiveNoteDraft("");
      } catch {
        // Caller owns persistence error messaging; keep editor open for retry.
      } finally {
        setMutatingHighlight(false);
      }
    },
    [effectiveHighlights, mutatingHighlight, onUpdateHighlightAnnotation],
  );

  const handleDeleteActiveHighlight = useCallback(
    async (highlightId: string) => {
      if (!onDeleteHighlight || mutatingHighlight || isOptimisticHighlightId(highlightId)) return;
      dismissActiveHighlight();
      setMutatingHighlight(true);
      try {
        await onDeleteHighlight(highlightId);
      } catch {
        // Caller owns persistence error messaging and optimistic rollback.
      } finally {
        setMutatingHighlight(false);
      }
    },
    [dismissActiveHighlight, mutatingHighlight, onDeleteHighlight],
  );

  // Active-highlight popover shortcuts: Delete/Backspace removes immediately, 1-7 recolors
  useEffect(() => {
    if (!activeHighlight || editingActiveNoteId || mutatingHighlight) return;
    if (isOptimisticHighlightId(activeHighlight.id)) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(event.target)) return;
      const action = resolveActiveHighlightShortcut(event, {
        canDelete: Boolean(onDeleteHighlight),
        canChangeColor: Boolean(onUpdateHighlightColor),
      });
      if (!action) return;
      event.preventDefault();
      if (action.type === "delete") {
        void handleDeleteActiveHighlight(activeHighlight.id);
      } else if (action.type === "color" && activeHighlight.color !== action.tone) {
        void handleUpdateColor(activeHighlight.id, action.tone);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeHighlight,
    editingActiveNoteId,
    handleDeleteActiveHighlight,
    handleUpdateColor,
    mutatingHighlight,
    onDeleteHighlight,
    onUpdateHighlightColor,
  ]);

  const commitPageInput = useCallback(() => {
    const raw = (editingPageInput ?? String(clampedPage)).trim();
    const parsed = Number.parseInt(raw, 10);
    setEditingPageInput(null);
    if (Number.isFinite(parsed) && numPages > 0) {
      const clamped = Math.min(Math.max(1, parsed), numPages);
      jumpToPage(clamped, "smooth");
    }
  }, [clampedPage, editingPageInput, jumpToPage, numPages]);

  const renderPagePopover = (pageNumber: number, pageHeightPx: number): ReactNode => {
    if (pendingHighlight && pendingHighlight.page === pageNumber) {
      const isText = pendingHighlight.kind === "text";
      const popoverWidth = pendingNoteOpen ? 280 : canPlaceOnCanvas ? 240 : 216;
      const displayAnchor =
        rotation === 0
          ? pendingHighlight.anchor
          : rotateNormalizedRect(pendingHighlight.anchor, rotation);
      const displayBottomAnchor =
        rotation === 0
          ? pendingHighlight.bottomAnchor
          : rotateNormalizedRect(pendingHighlight.bottomAnchor, rotation);
      const pos = computeAnchoredPopoverStyle(
        displayAnchor,
        displayBottomAnchor,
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
            width: pendingNoteOpen
              ? `${Math.min(popoverWidth, Math.max(200, pageWidth - 16))}px`
              : "max-content",
            maxWidth: `${Math.max(200, pageWidth - 16)}px`,
          }}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1" role="group" aria-label="Highlight colors">
              {NOTE_HIGHLIGHT_TONES.map((tone, toneIdx) => {
                const swatch = PDF_HIGHLIGHT_SWATCHES[tone];
                const shortcutKey = toneIdx + 1;
                const meaning = PDF_STUDY_COLOR_MEANINGS[tone];
                const label = isText
                  ? `Highlight ${swatch.label} (${shortcutKey})`
                  : `Save ${swatch.label} area highlight (${shortcutKey})`;
                const tooltip = `${swatch.label} · ${meaning} (${shortcutKey})`;
                const isSelectedTone = selectedColor === tone;
                return (
                  <button
                    key={tone}
                    type="button"
                    disabled={savingHighlight}
                    aria-label={label}
                    title={tooltip}
                    onClick={() => {
                      void savePendingHighlight(tone, false);
                    }}
                    className={cn(
                      "size-4 rounded-full border transition-transform hover:scale-110 disabled:opacity-50",
                      pendingNoteOpen && isSelectedTone
                        ? "scale-105 border-ink ring-1 ring-accent"
                        : "border-line",
                    )}
                    style={{ backgroundColor: swatch.swatch }}
                  />
                );
              })}
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <div className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
              <button
                type="button"
                disabled={savingHighlight}
                aria-label="Add study note"
                aria-pressed={pendingNoteOpen}
                title="Add study note (N)"
                onClick={() => setPendingNoteOpen((prev) => !prev)}
                className={cn(
                  "flex size-6 items-center justify-center rounded-md transition-colors disabled:opacity-50",
                  pendingNoteOpen
                    ? "bg-tint text-accent"
                    : "text-muted hover:bg-tint hover:text-ink",
                )}
              >
                <MessageSquarePlus size={12} aria-hidden="true" />
              </button>
              {canPlaceOnCanvas && (
                <button
                  type="button"
                  disabled={savingHighlight}
                  aria-label="Highlight and place on Canvas"
                  title="Highlight & place on Canvas (D)"
                  onClick={() => {
                    void savePendingHighlight(selectedColor, true);
                  }}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-accent disabled:opacity-50"
                >
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              )}
              {isText && onAskAIFromSelection && (
                <button
                  type="button"
                  aria-label="Ask AI about selection"
                  title="Ask AI about selection"
                  onClick={() => {
                    onAskAIFromSelection(pendingHighlight.quote, pendingHighlight.page);
                    dismissPending();
                  }}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-accent"
                >
                  <Sparkles size={12} aria-hidden="true" />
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
                  title="Cancel (Esc)"
                  onClick={dismissPending}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {pendingNoteOpen && (
            <div className="mt-1.5 border-t border-line pt-1.5">
              <textarea
                ref={pendingNoteInputRef}
                rows={2}
                value={pendingAnnotation}
                disabled={savingHighlight}
                aria-label="Study note"
                placeholder="Write a study note… (Enter to save, Shift+Enter newline)"
                onChange={(event) => setPendingAnnotation(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                    void savePendingHighlight(selectedColor, false);
                  } else if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                    setPendingNoteOpen(false);
                  }
                }}
                className="w-full resize-none rounded-md border border-line bg-canvas px-2 py-1 text-xs leading-relaxed text-ink placeholder:text-muted focus:border-accent focus:outline-none disabled:opacity-50"
              />
              <div className="mt-1 flex items-center justify-between gap-1.5">
                <span className="text-2xs text-muted">Enter save · Shift+Enter newline</span>
                <div className="flex shrink-0 items-center gap-1">
                  {canPlaceOnCanvas && (
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      disabled={savingHighlight}
                      onClick={() => {
                        void savePendingHighlight(selectedColor, true);
                      }}
                    >
                      Canvas
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    variant="primary"
                    disabled={savingHighlight}
                    onClick={() => {
                      void savePendingHighlight(selectedColor, false);
                    }}
                  >
                    Save
                  </Button>
                </div>
              </div>
            </div>
          )}

          {!pendingNoteOpen && (
            <div className="mt-1 flex items-center justify-between gap-2 text-2xs text-muted">
              <span>1–7 color · N note{canPlaceOnCanvas ? " · D canvas" : ""}</span>
              <span>Enter save</span>
            </div>
          )}
        </div>
      );
    }

    if (activeHighlight && activeHighlight.page === pageNumber) {
      const rawRects = getHighlightRects(activeHighlight);
      if (rawRects.length === 0) return null;
      const rects =
        rotation === 0
          ? rawRects
          : rawRects.map((rect) => rotateNormalizedRect(rect, rotation));
      const canOpenCard = Boolean(
        !canPlaceOnCanvas && onOpenHighlightCard && activeHighlight.highlightNoteId,
      );
      const canPlaceActiveOnCanvas = Boolean(
        canPlaceOnCanvas && onPlaceHighlightOnCanvas && activeHighlight.highlightNoteId,
      );
      const canCopyActiveQuote = Boolean(
        activeHighlight.kind === "text" && activeHighlight.quote,
      );
      const isOptimistic = isOptimisticHighlightId(activeHighlight.id);
      const canDelete = Boolean(onDeleteHighlight && !isOptimistic);
      const existingAnnotation = activeHighlight.annotation?.trim() ?? "";
      const isEditingNote = Boolean(
        onUpdateHighlightAnnotation && !isOptimistic && editingActiveNoteId === activeHighlight.id,
      );
      const hasNoteChanged = activeNoteDraft.trim() !== existingAnnotation;
      const showNoteSection = Boolean(onUpdateHighlightAnnotation || existingAnnotation);
      const anchorWarning = activeAnchorWarning;
      const popoverWidth = showNoteSection || anchorWarning ? 260 : 240;
      const pos = computeAnchoredPopoverStyle(
        rects[0],
        rects[rects.length - 1],
        pageWidth,
        pageHeightPx,
        popoverWidth,
      );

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
            width: showNoteSection || anchorWarning
              ? `${Math.min(popoverWidth, Math.max(200, pageWidth - 16))}px`
              : "max-content",
            maxWidth: `${Math.max(200, pageWidth - 16)}px`,
          }}
        >
          {anchorWarning && (
            <p role="status" data-testid="pdf-anchor-warning" className="mb-1.5 text-xs leading-snug text-warning">
              {anchorWarning}
            </p>
          )}
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1" role="group" aria-label="Change highlight color">
              {NOTE_HIGHLIGHT_TONES.map((tone) => {
                const swatch = PDF_HIGHLIGHT_SWATCHES[tone];
                const isCurrent = activeHighlight.color === tone;
                return (
                  <button
                    key={tone}
                    type="button"
                    disabled={!onUpdateHighlightColor || mutatingHighlight || isOptimistic}
                    aria-label={`Change color to ${swatch.label}`}
                    aria-pressed={isCurrent}
                    title={`${swatch.label} · ${PDF_STUDY_COLOR_MEANINGS[tone]}`}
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

            <div className="flex shrink-0 items-center gap-0.5">
              <div className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
              {canCopyActiveQuote && activeHighlight.quote && onAskAIFromSelection && (
                <button
                  type="button"
                  aria-label="Ask AI about highlight"
                  title="Ask AI about highlight"
                  onClick={() => {
                    onAskAIFromSelection(activeHighlight.quote!, activeHighlight.page);
                    dismissActiveHighlight();
                  }}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-accent"
                >
                  <Sparkles size={12} aria-hidden="true" />
                </button>
              )}
              {canCopyActiveQuote && activeHighlight.quote && (
                <button
                  type="button"
                  aria-label="Copy quote"
                  title="Copy quote"
                  onClick={() =>
                    copyTextWithFeedback(`quote-${activeHighlight.id}`, activeHighlight.quote!)
                  }
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
                >
                  {copiedId === `quote-${activeHighlight.id}` ? (
                    <Check size={12} className="text-success" aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                </button>
              )}
              {canPlaceActiveOnCanvas && activeHighlight.highlightNoteId && onPlaceHighlightOnCanvas && (
                <button
                  type="button"
                  aria-label="Place highlight on Canvas"
                  title="Add to Whiteboard"
                  onClick={() => {
                    onPlaceHighlightOnCanvas(activeHighlight.highlightNoteId!);
                    dismissActiveHighlight();
                  }}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-accent"
                >
                  <ArrowUpRight size={13} aria-hidden="true" />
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
              <button
                type="button"
                aria-label="Copy link to highlight"
                title="Copy link"
                onClick={() => {
                  const href = `/cards/${encodeURIComponent(sourceNoteId)}?page=${activeHighlight.page}&highlightId=${encodeURIComponent(activeHighlight.id)}`;
                  copyTextWithFeedback(`link-${activeHighlight.id}`, href);
                }}
                className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
              >
                {copiedId === `link-${activeHighlight.id}` ? (
                  <Check size={12} className="text-success" aria-hidden="true" />
                ) : (
                  <Link2 size={12} aria-hidden="true" />
                )}
              </button>
              {canDelete && (
                <button
                  type="button"
                  disabled={mutatingHighlight}
                  aria-label="Delete highlight"
                  title="Delete highlight (Del)"
                  onClick={() => {
                    void handleDeleteActiveHighlight(activeHighlight.id);
                  }}
                  className="flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-danger disabled:opacity-50"
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {showNoteSection && (
            <div className="mt-1.5 border-t border-line pt-1.5">
              {isEditingNote ? (
                <div>
                  <textarea
                    ref={activeNoteInputRef}
                    rows={2}
                    value={activeNoteDraft}
                    disabled={mutatingHighlight}
                    aria-label="Study note"
                    placeholder="Write a study note… (Enter to save, Shift+Enter newline)"
                    onChange={(event) => setActiveNoteDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        event.stopPropagation();
                        void handleSaveActiveAnnotation(activeHighlight.id, activeNoteDraft);
                      } else if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        event.stopPropagation();
                        setEditingActiveNoteId(null);
                        setActiveNoteDraft("");
                      }
                    }}
                    className="w-full resize-none rounded-md border border-line bg-canvas px-2 py-1 text-xs leading-relaxed text-ink placeholder:text-muted focus:border-accent focus:outline-none disabled:opacity-50"
                  />
                  <div className="mt-1 flex items-center justify-end gap-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={mutatingHighlight}
                      onClick={() => {
                        setEditingActiveNoteId(null);
                        setActiveNoteDraft("");
                      }}
                    >
                      Cancel
                    </Button>
                    {hasNoteChanged && (
                      <Button
                        type="button"
                        size="xs"
                        variant="primary"
                        disabled={mutatingHighlight}
                        onClick={() => {
                          void handleSaveActiveAnnotation(activeHighlight.id, activeNoteDraft);
                        }}
                      >
                        Save
                      </Button>
                    )}
                  </div>
                </div>
              ) : existingAnnotation ? (
                onUpdateHighlightAnnotation ? (
                  <button
                    type="button"
                    title="Click to edit study note"
                    aria-label="Edit study note"
                    onClick={() => {
                      setEditingActiveNoteId(activeHighlight.id);
                      setActiveNoteDraft(activeHighlight.annotation ?? "");
                    }}
                    className="block w-full rounded-md bg-canvas px-2 py-1 text-left text-xs leading-relaxed whitespace-pre-wrap break-words text-ink transition-colors hover:bg-tint"
                  >
                    {existingAnnotation}
                  </button>
                ) : (
                  <div className="rounded-md bg-canvas px-2 py-1 text-xs leading-relaxed whitespace-pre-wrap break-words text-ink">
                    {existingAnnotation}
                  </div>
                )
              ) : (
                <button
                  type="button"
                  aria-label="Add a study note"
                  onClick={() => {
                    setEditingActiveNoteId(activeHighlight.id);
                    setActiveNoteDraft("");
                  }}
                  className="flex w-full items-center gap-1.5 rounded-md border border-dashed border-line px-2 py-1 text-left text-xs text-muted transition-colors hover:border-accent/50 hover:bg-tint/40 hover:text-ink"
                >
                  <MessageSquarePlus size={11} aria-hidden="true" />
                  <span>Add a study note…</span>
                </button>
              )}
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

        const paperToneMeta =
          PDF_PAPER_TONES.find((t) => t.value === paperTone) ?? PDF_PAPER_TONES[0];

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
              title={fitMode === "page" ? "Reset zoom to fit page" : "Reset zoom to fit width"}
              aria-label={
                fitMode === "page" ? "Reset zoom to fit page" : "Reset zoom to fit width"
              }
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
            {!compact && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size={iconBtnSize}
                  active={fitMode === "page"}
                  aria-label={fitMode === "page" ? "Switch to fit width" : "Switch to fit page"}
                  aria-pressed={fitMode === "page"}
                  title={fitMode === "page" ? "Fit page (click for Fit width)" : "Fit width (click for Fit page)"}
                  disabled={numPages <= 0}
                  onClick={() => {
                    setFitMode((prev) => (prev === "width" ? "page" : "width"));
                    setScaleFactor(1);
                  }}
                >
                  {fitMode === "page" ? (
                    <ArrowLeftRight size={13} aria-hidden="true" />
                  ) : (
                    <Maximize2 size={13} aria-hidden="true" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size={iconBtnSize}
                  active={rotation !== 0}
                  aria-label="Rotate page 90 degrees"
                  title={rotation === 0 ? "Rotate 90°" : `Rotate 90° (${rotation}°)`}
                  disabled={numPages <= 0}
                  onClick={() => setRotation((prev) => normalizeRotation(prev + 90))}
                >
                  <RotateCw size={13} aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size={iconBtnSize}
                  active={paperTone !== "default"}
                  aria-label={`Paper tint: ${paperToneMeta.label}`}
                  aria-pressed={paperTone !== "default"}
                  title={`Paper tint: ${paperToneMeta.label} (click to cycle)`}
                  disabled={numPages <= 0}
                  onClick={handleCyclePaperTone}
                >
                  <Sun size={13} aria-hidden="true" />
                </Button>
              </>
            )}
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
              active={brushMode}
              aria-label="Highlighter mode"
              aria-pressed={brushMode}
              title={`Highlighter mode (H) · ${PDF_HIGHLIGHT_SWATCHES[selectedColor].label}`}
              disabled={numPages <= 0}
              onClick={toggleBrushMode}
              className="relative"
            >
              <Highlighter size={14} aria-hidden="true" />
              <span
                aria-hidden="true"
                className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full border border-surface"
                style={{ backgroundColor: PDF_HIGHLIGHT_SWATCHES[selectedColor].swatch }}
              />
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
                setAreaCropMode((prev) => {
                  const next = !prev;
                  if (next) setBrushMode(false);
                  return next;
                });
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
              <div className="flex min-w-[140px] flex-1 items-center gap-1.5 overflow-hidden">
                {headerLeftSlot}
              </div>

              <div className="flex min-w-0 shrink items-center gap-1 overflow-x-auto no-scrollbar">
                {sidebarToggleButton}
                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                {pageStepper}
                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                {zoomCluster}
                <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                {searchAndCropTools}
              </div>

              {headerRightSlot && (
                <div className="flex shrink-0 items-center gap-1">
                  <div className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
                  {headerRightSlot}
                </div>
              )}
            </div>
          );
        }

        return (
          <div className="flex h-9 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-1 overflow-x-auto border-b border-line bg-surface px-1.5 no-scrollbar">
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

      {/* Reading Progress Hairline */}
      {numPages > 1 && (
        <div
          aria-hidden="true"
          data-pdf-progress-bar=""
          className="h-[2px] w-full shrink-0 bg-line/40"
        >
          <div
            className="h-full bg-accent/65 transition-[width] duration-150"
            style={{
              width: `${numPages > 0 ? Math.min(100, Math.max(0, (clampedPage / numPages) * 100)) : 0}%`,
            }}
          />
        </div>
      )}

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

      {locatedAnchorWarning && (
        <p
          role="status"
          data-testid="pdf-anchor-warning"
          className="m-0 shrink-0 border-b border-line bg-tint px-3 py-1.5 text-xs leading-snug text-warning"
        >
          {locatedAnchorWarning}
        </p>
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
                    onSelectPage={(targetPage) => jumpToPage(targetPage, "smooth")}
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
                    rotation={rotation}
                    isActive={clampedPage === pageNum}
                    isVisible={visibleThumbs.has(pageNum) || Math.abs(pageNum - clampedPage) <= 2}
                    highlightCount={highlightsByPage.get(pageNum)?.length ?? 0}
                    onSelectPage={jumpToPage}
                    onRegisterThumb={handleRegisterThumbElement}
                  />
                ))}
              </div>
            )}
          </aside>
        )}

        {/* Continuous Multi-Page Vertical Scroll Stage */}
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div
            ref={scrollContainerRef}
            onScroll={handleStageScroll}
            onWheel={(event) => {
              if (!event.ctrlKey && !event.metaKey) {
                handleUserScrollIntent();
              }
            }}
            onTouchStart={handleUserScrollIntent}
            onPointerDown={handleUserScrollIntent}
            className="relative flex-1 overflow-auto bg-canvas"
          >
            {loadingDoc && (
              <div className="flex h-48 items-center justify-center text-xs text-muted">
                Loading PDF…
              </div>
            )}

            {docError && (
              <div className="m-3 rounded-lg border border-line bg-surface p-4 text-xs text-danger">
                {docError}
              </div>
            )}

            {!loadingDoc && !docError && pdfDoc && pdfjs && pageWidth > 0 && (
              <div
                className={cn(
                  "flex w-max min-w-full flex-col items-center",
                  compact ? "gap-3 p-2" : "gap-4 p-4",
                )}
              >
                {pageNumbers.map((pageNum) => {
                  const ratio = pageAspectRatios[pageNum] ?? defaultAspectRatio;
                  const displayRatio = rotatedAspectRatio(ratio, rotation);
                  const heightPx = Math.max(120, Math.round(pageWidth * displayRatio));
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
                  const pagePopover = shouldRender ? renderPagePopover(pageNum, heightPx) : null;

                  return (
                    <div key={pageNum} className="relative shrink-0">
                      <PdfPageView
                        pdfDoc={pdfDoc}
                        pdfjs={pdfjs}
                        pageNumber={pageNum}
                        numPages={numPages}
                        pageWidth={pageWidth}
                        aspectRatio={ratio}
                        rotation={rotation}
                        paperTone={paperTone}
                        shouldRender={shouldRender}
                        highlights={pageHighlights}
                        locatedHighlightId={locatedPage === pageNum ? locatedHighlightId : null}
                        activeHighlightId={activeHighlight?.page === pageNum ? activeHighlightId : null}
                        searchMatches={pageMatches}
                        activeSearchMatchId={
                          activeSearchPage === pageNum ? (activeSearchMatch?.id ?? null) : null
                        }
                        areaCropMode={areaCropMode}
                        brushMode={brushMode}
                        brushSelectionFill={
                          brushMode ? PDF_HIGHLIGHT_SWATCHES[selectedColor].fill : undefined
                        }
                        modifierCropHeld={modifierCropHeld}
                        pendingAreaRect={pendingAreaRect}
                        onMeasureAspectRatio={handleMeasureAspectRatio}
                        onCachePageTextSpans={handleCachePageTextSpans}
                        onRegisterPageElement={handleRegisterPageElement}
                        onRegisterHighlightElement={handleRegisterHighlightElement}
                        onRegisterSearchMatchElement={handleRegisterSearchMatchElement}
                        onNavigateToPage={jumpToPage}
                        onTextSelected={handleTextSelected}
                        onAreaCropped={handleAreaCropped}
                        onClickHighlight={handleClickHighlight}
                        onDragHighlightPointerDown={stableDragHighlightPointerDown}
                        onClearPopovers={clearPopovers}
                      />
                      {pagePopover}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Floating Jump-Back History Pill */}
          {jumpHistory.length > 0 && (
            <div
              role="status"
              data-pdf-jump-back=""
              className="absolute bottom-3 left-3 z-[var(--z-sticky)] flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink"
            >
              <button
                type="button"
                onClick={handleJumpBack}
                aria-label={`Back to page ${jumpHistory[jumpHistory.length - 1]}`}
                title={`Back to p. ${jumpHistory[jumpHistory.length - 1]} (B)`}
                className="inline-flex items-center gap-1.5 text-ink transition-colors hover:text-accent"
              >
                <Undo2 size={12} aria-hidden="true" />
                <span className="tabular-nums">Back to p. {jumpHistory[jumpHistory.length - 1]}</span>
              </button>
              <button
                type="button"
                onClick={() => setJumpHistoryState({ src, stack: [] })}
                aria-label="Dismiss jump back"
                title="Dismiss"
                className="ml-0.5 flex size-4 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-ink"
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
