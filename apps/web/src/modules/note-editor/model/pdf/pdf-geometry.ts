import type { NoteHighlightTone } from "../../../../entities/note";

export type NormalizedRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type RectLike = {
  left: number;
  top: number;
  right?: number;
  bottom?: number;
  width: number;
  height: number;
};

export type Point2D = {
  x: number;
  y: number;
};

export type NoteHighlight = {
  id: string;
  sourceNoteId?: string;
  highlightNoteId?: string;
  kind?: "text" | "area" | "timestamp";
  page: number;
  color: NoteHighlightTone;
  quote?: string;
  annotation?: string;
  cropAssetSrc?: string;
  quotePrefix?: string;
  quoteSuffix?: string;
  /** Server-derived: "" legacy, "current", "changed" or "missing" against the pinned source revision. */
  sourceRevision?: string;
  rects?: readonly NormalizedRect[];
  rect?: NormalizedRect;
};

export type SubstringRange = {
  start: number;
  end: number;
};

export type PageTextSpanGeometry = {
  text: string;
  rect: NormalizedRect;
  hasEOL?: boolean;
};

export type PageTextSearchMatch = {
  matchIndex: number;
  matchedText: string;
  rects: NormalizedRect[];
};

export type PdfHighlightSwatch = {
  label: string;
  fill: string;
  border: string;
  swatch: string;
};

export const PDF_HIGHLIGHT_SWATCHES: Readonly<Record<NoteHighlightTone, PdfHighlightSwatch>> = {
  yellow: {
    label: "Yellow",
    fill: "rgba(255, 226, 89, 0.52)",
    border: "rgba(217, 159, 10, 0.85)",
    swatch: "#fde047",
  },
  red: {
    label: "Red",
    fill: "rgba(254, 154, 154, 0.48)",
    border: "rgba(220, 38, 38, 0.8)",
    swatch: "#fca5a5",
  },
  orange: {
    label: "Orange",
    fill: "rgba(253, 186, 116, 0.52)",
    border: "rgba(234, 88, 12, 0.8)",
    swatch: "#fdba74",
  },
  green: {
    label: "Green",
    fill: "rgba(134, 239, 172, 0.48)",
    border: "rgba(22, 163, 74, 0.8)",
    swatch: "#86efac",
  },
  blue: {
    label: "Blue",
    fill: "rgba(147, 197, 253, 0.50)",
    border: "rgba(37, 99, 235, 0.8)",
    swatch: "#93c5fd",
  },
  purple: {
    label: "Purple",
    fill: "rgba(216, 180, 254, 0.52)",
    border: "rgba(147, 51, 234, 0.8)",
    swatch: "#d8b4fe",
  },
  pink: {
    label: "Pink",
    fill: "rgba(249, 168, 212, 0.52)",
    border: "rgba(219, 39, 119, 0.8)",
    swatch: "#f9a8d4",
  },
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** Clamps a normalized rectangle's coordinates and dimensions into [0, 1]. */
export function clampRect01(rect: NormalizedRect): NormalizedRect {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height)
  ) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const x1 = clamp01(rect.x);
  const y1 = clamp01(rect.y);
  const x2 = clamp01(rect.x + Math.max(0, rect.width));
  const y2 = clamp01(rect.y + Math.max(0, rect.height));
  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

const MIN_CLIENT_RECT_PX = 2;
const MIN_DRAG_BOX_PX = 10;

function areOnSameLine(a: NormalizedRect, b: NormalizedRect): boolean {
  const overlapTop = Math.max(a.y, b.y);
  const overlapBottom = Math.min(a.y + a.height, b.y + b.height);
  const overlapHeight = overlapBottom - overlapTop;
  const minHeight = Math.min(a.height, b.height);
  if (minHeight <= 0) return false;
  return overlapHeight >= minHeight * 0.45;
}

/** Merges adjacent or overlapping normalized rects that lie on the same text line. */
export function mergeLineRects(rects: readonly NormalizedRect[]): NormalizedRect[] {
  if (rects.length === 0) return [];
  const sorted = [...rects]
    .map(clampRect01)
    .filter((r) => r.width > 0 && r.height > 0)
    .sort((a, b) => (Math.abs(a.y - b.y) > 0.004 ? a.y - b.y : a.x - b.x));

  const merged: NormalizedRect[] = [];
  for (const current of sorted) {
    let didMerge = false;
    for (let i = merged.length - 1; i >= 0; i -= 1) {
      const prev = merged[i];
      if (!areOnSameLine(prev, current)) continue;
      const horizontalTolerance = Math.max(0.012, Math.min(prev.height, current.height) * 0.6);
      const prevRight = prev.x + prev.width;
      const currentRight = current.x + current.width;
      const horizontallyClose =
        current.x <= prevRight + horizontalTolerance &&
        prev.x <= currentRight + horizontalTolerance;
      if (!horizontallyClose) continue;

      const x = Math.min(prev.x, current.x);
      const y = Math.min(prev.y, current.y);
      const right = Math.max(prevRight, currentRight);
      const bottom = Math.max(prev.y + prev.height, current.y + current.height);
      merged[i] = clampRect01({ x, y, width: right - x, height: bottom - y });
      didMerge = true;
      break;
    }
    if (!didMerge) {
      merged.push(current);
    }
  }
  return merged;
}

export type PdfRotation = 0 | 90 | 180 | 270;

/** Normalizes any degree value into one of the four supported clockwise page rotations. */
export function normalizeRotation(value: number): PdfRotation {
  if (!Number.isFinite(value)) return 0;
  const quarter = Math.round(value / 90);
  const normalized = (((quarter % 4) + 4) % 4) * 90;
  return normalized as PdfRotation;
}

/**
 * Maps a rect from canonical (unrotated) page space into the displayed page
 * space after rotating the page clockwise by `rotation` degrees.
 */
export function rotateNormalizedRect(rect: NormalizedRect, rotation: number): NormalizedRect {
  const r = normalizeRotation(rotation);
  const { x, y, width, height } = rect;
  switch (r) {
    case 90:
      return clampRect01({ x: 1 - (y + height), y: x, width: height, height: width });
    case 180:
      return clampRect01({ x: 1 - (x + width), y: 1 - (y + height), width, height });
    case 270:
      return clampRect01({ x: y, y: 1 - (x + width), width: height, height: width });
    default:
      return clampRect01(rect);
  }
}

/** Inverse of {@link rotateNormalizedRect}: maps a displayed-page rect back to canonical page space. */
export function unrotateNormalizedRect(rect: NormalizedRect, rotation: number): NormalizedRect {
  const r = normalizeRotation(rotation);
  return rotateNormalizedRect(rect, ((360 - r) % 360) as PdfRotation);
}

/** Display (rotated) aspect ratio (height / width) for a canonical page aspect ratio. */
export function rotatedAspectRatio(canonicalRatio: number, rotation: number): number {
  if (!Number.isFinite(canonicalRatio) || canonicalRatio <= 0) return canonicalRatio;
  return normalizeRotation(rotation) % 180 === 0 ? canonicalRatio : 1 / canonicalRatio;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Drops container-box artifacts from a text selection: Range.getClientRects()
 * also returns border boxes of fully-selected block elements (e.g. the PDF.js
 * TextLayer `.endOfContent` box), whose thickness is far larger than a text line.
 */
function dropContainerRects(rects: readonly NormalizedRect[], pageBox: Pick<RectLike, "width" | "height">): NormalizedRect[] {
  if (rects.length < 2) return [...rects];
  const thickness = (rect: NormalizedRect) =>
    Math.min(rect.width * pageBox.width, rect.height * pageBox.height);
  const typical = median(rects.map(thickness));
  if (typical <= 0) return [...rects];
  const filtered = rects.filter((rect) => thickness(rect) <= typical * 3);
  return filtered.length > 0 ? filtered : [...rects];
}

/**
 * Converts DOM client rects relative to a (possibly rotated) page box into merged,
 * canonical (unrotated) [0, 1] normalized rects. Tiny (<2px) and zero-area
 * fragments plus block-container artifacts are discarded before merging.
 */
export function normalizeClientRectsToPage(
  rects: readonly RectLike[],
  pageBox: Pick<RectLike, "left" | "top" | "width" | "height">,
  rotation: number = 0,
): NormalizedRect[] {
  if (pageBox.width <= 0 || pageBox.height <= 0) return [];

  const normalized: NormalizedRect[] = [];
  for (const rect of rects) {
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height)) continue;
    if (rect.width < MIN_CLIENT_RECT_PX || rect.height < MIN_CLIENT_RECT_PX) continue;
    const raw: NormalizedRect = {
      x: (rect.left - pageBox.left) / pageBox.width,
      y: (rect.top - pageBox.top) / pageBox.height,
      width: rect.width / pageBox.width,
      height: rect.height / pageBox.height,
    };
    const clamped = clampRect01(raw);
    if (clamped.width * pageBox.width < MIN_CLIENT_RECT_PX || clamped.height * pageBox.height < MIN_CLIENT_RECT_PX) {
      continue;
    }
    normalized.push(clamped);
  }

  const cleaned = dropContainerRects(normalized, pageBox);
  const r = normalizeRotation(rotation);
  const canonical = r === 0 ? cleaned : cleaned.map((rect) => unrotateNormalizedRect(rect, r));
  return mergeLineRects(canonical);
}

/** Converts a pointer drag box into a [0, 1] normalized rect, or null if smaller than 10x10px. */
export function normalizeDragBoxToPage(
  start: Point2D,
  end: Point2D,
  pageBox: Pick<RectLike, "left" | "top" | "width" | "height">,
): NormalizedRect | null {
  if (pageBox.width <= 0 || pageBox.height <= 0) return null;

  const pageRight = pageBox.left + pageBox.width;
  const pageBottom = pageBox.top + pageBox.height;

  const left = Math.max(pageBox.left, Math.min(start.x, end.x));
  const right = Math.min(pageRight, Math.max(start.x, end.x));
  const top = Math.max(pageBox.top, Math.min(start.y, end.y));
  const bottom = Math.min(pageBottom, Math.max(start.y, end.y));

  if (right - left < MIN_DRAG_BOX_PX || bottom - top < MIN_DRAG_BOX_PX) {
    return null;
  }

  return clampRect01({
    x: (left - pageBox.left) / pageBox.width,
    y: (top - pageBox.top) / pageBox.height,
    width: (right - left) / pageBox.width,
    height: (bottom - top) / pageBox.height,
  });
}

/** Returns all normalized rectangles belonging to a text or area highlight. */
export function getHighlightRects(highlight: Pick<NoteHighlight, "rects" | "rect">): NormalizedRect[] {
  if (highlight.rects && highlight.rects.length > 0) {
    return [...highlight.rects];
  }
  if (highlight.rect) {
    return [highlight.rect];
  }
  return [];
}

const OPTIMISTIC_HIGHLIGHT_ID_PREFIX = "optimistic-hl-";
let optimisticHighlightSeq = 0;

/** Creates a temporary client-only highlight id while a highlight mutation is in flight. */
export function createOptimisticHighlightId(): string {
  optimisticHighlightSeq += 1;
  return `${OPTIMISTIC_HIGHLIGHT_ID_PREFIX}${Date.now()}-${optimisticHighlightSeq}`;
}

/** True when a highlight id belongs to an in-flight optimistic highlight not yet confirmed by the server. */
export function isOptimisticHighlightId(id: string): boolean {
  return id.startsWith(OPTIMISTIC_HIGHLIGHT_ID_PREFIX);
}

/**
 * Groups highlights by page while preserving previous per-page array references whenever a
 * page's highlight list is shallowly identical. This keeps memoized page views from
 * re-rendering when highlights change on another page.
 */
export function groupHighlightsByPageStable(
  highlights: readonly NoteHighlight[],
  prevMap?: ReadonlyMap<number, readonly NoteHighlight[]>,
): Map<number, readonly NoteHighlight[]> {
  const next = new Map<number, NoteHighlight[]>();
  for (const h of highlights) {
    const existing = next.get(h.page);
    if (existing) existing.push(h);
    else next.set(h.page, [h]);
  }
  const stabilized = new Map<number, readonly NoteHighlight[]>();
  for (const [page, list] of next) {
    const prev = prevMap?.get(page);
    if (
      prev &&
      prev.length === list.length &&
      prev.every((item, idx) => item === list[idx])
    ) {
      stabilized.set(page, prev);
    } else {
      stabilized.set(page, list);
    }
  }
  return stabilized;
}

/** Finds all non-overlapping case-insensitive occurrences of `query` inside `text`. */
export function findSubstringRanges(text: string, query: string): SubstringRange[] {
  const trimmed = query.trim();
  if (!trimmed || !text) return [];
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const ranges: SubstringRange[] = [];
  let cursor = 0;

  while (cursor <= lowerText.length - lowerQuery.length) {
    const idx = lowerText.indexOf(lowerQuery, cursor);
    if (idx === -1) break;
    ranges.push({ start: idx, end: idx + lowerQuery.length });
    cursor = idx + lowerQuery.length;
  }

  return ranges;
}

export type IndexedPageSpan = {
  span: PageTextSpanGeometry;
  start: number;
  end: number;
};

export type IndexedPageText = {
  fullText: string;
  indexed: IndexedPageSpan[];
};

function needsInterSpanSpace(prev: PageTextSpanGeometry, next: PageTextSpanGeometry): boolean {
  if (!prev.text || !next.text) return false;
  if (/\s$/.test(prev.text) || /^\s/.test(next.text)) return false;
  if (prev.hasEOL) return true;
  if (!areOnSameLine(prev.rect, next.rect)) return true;
  const horizontalGap = next.rect.x - (prev.rect.x + prev.rect.width);
  const gapThreshold = Math.max(0.002, Math.min(prev.rect.height, next.rect.height) * 0.15);
  return horizontalGap > gapThreshold;
}

/** Joins a page's text spans into one string, remembering each span's character range. */
export function indexPageSpans(spans: readonly PageTextSpanGeometry[]): IndexedPageText {
  const indexed: IndexedPageSpan[] = [];
  let fullText = "";
  let prevSpan: PageTextSpanGeometry | null = null;

  for (const span of spans) {
    if (!span.text) continue;
    if (prevSpan && needsInterSpanSpace(prevSpan, span)) {
      fullText += " ";
    }
    const start = fullText.length;
    fullText += span.text;
    indexed.push({ span, start, end: fullText.length });
    prevSpan = span;
  }

  return { fullText, indexed };
}

/** Normalized line rects covering the [range.start, range.end) characters of an indexed page text. */
export function rectsForTextRange(indexed: readonly IndexedPageSpan[], range: SubstringRange): NormalizedRect[] {
  const subRects: NormalizedRect[] = [];

  for (const entry of indexed) {
    if (entry.end <= range.start) continue;
    if (entry.start >= range.end) break;

    const overlapStart = Math.max(range.start, entry.start) - entry.start;
    const overlapEnd = Math.min(range.end, entry.end) - entry.start;
    const charCount = entry.span.text.length;
    if (charCount <= 0 || overlapEnd <= overlapStart) continue;

    const startFrac = clamp01(overlapStart / charCount);
    const endFrac = clamp01(overlapEnd / charCount);
    if (endFrac <= startFrac) continue;

    const base = clampRect01(entry.span.rect);
    if (base.width <= 0 || base.height <= 0) continue;

    subRects.push(
      clampRect01({
        x: base.x + base.width * startFrac,
        y: base.y,
        width: base.width * (endFrac - startFrac),
        height: base.height,
      }),
    );
  }

  return mergeLineRects(subRects);
}

/**
 * Finds all case-insensitive matches for `query` across a page's normalized text spans,
 * supporting both single-span substring matches and multi-span/wrapped-line matches.
 */
export function findTextMatchesInPageSpans(
  spans: readonly PageTextSpanGeometry[],
  query: string,
): PageTextSearchMatch[] {
  const trimmed = query.trim();
  if (!trimmed || spans.length === 0) return [];

  const { fullText, indexed } = indexPageSpans(spans);
  const ranges = findSubstringRanges(fullText, trimmed);
  const matches: PageTextSearchMatch[] = [];
  for (const range of ranges) {
    const mergedRects = rectsForTextRange(indexed, range);
    if (mergedRects.length > 0) {
      matches.push({
        matchIndex: matches.length,
        matchedText: fullText.slice(range.start, range.end),
        rects: mergedRects,
      });
    }
  }

  return matches;
}
