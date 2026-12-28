import {
  findSubstringRanges,
  indexPageSpans,
  rectsForTextRange,
  type NormalizedRect,
  type PageTextSpanGeometry,
} from "./pdf-geometry.ts";

/**
 * Source-relative text anchor checks. Stored geometry (page-relative normalized
 * rects) is the authority; these helpers only VERIFY it against the current page
 * text and never relocate or rewrite an anchor.
 */

export const QUOTE_CONTEXT_CHARS = 48;

export type QuoteContext = { prefix: string; suffix: string };

export type AnchorVerdict =
  /** Quote (and stored context) found at the stored geometry. */
  | "verified"
  /** No text layer to check against (e.g. scanned page); keep the anchor, say nothing wrong. */
  | "unverified"
  /** Source bytes changed since the highlight was made; geometry may no longer fit. */
  | "revision-changed"
  /** Text layer exists but the quote is not at the stored geometry. */
  | "unresolved";

export type AnchorInput = {
  quote: string;
  prefix?: string;
  suffix?: string;
  rects: readonly NormalizedRect[];
  /** Server-derived: "" (legacy), "current", "changed", "missing". */
  sourceRevision?: string;
};

/** Managed asset id of a `/api/.../assets/{id}` source URL, or "" when src is not a managed asset. */
export function assetIdFromSrc(src: string): string {
  const match = /\/assets\/([^/?#]+)/.exec(src);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return "";
  }
}

/** User-facing warning for a non-verified anchor, or null when nothing needs saying. */
export function anchorWarningMessage(verdict: AnchorVerdict): string | null {
  switch (verdict) {
    case "revision-changed":
      return "The source file changed since this highlight was made. Its position may be off.";
    case "unresolved":
      return "This passage was not found at its saved position.";
    default:
      return null;
  }
}

function normalizeText(value: string): string {
  return value.replace(/\u00ad/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function intersectionArea(a: NormalizedRect, b: NormalizedRect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** True when any stored rect overlaps any candidate rect by at least `ratio` of the smaller area. */
function overlapsGeometry(
  stored: readonly NormalizedRect[],
  candidate: readonly NormalizedRect[],
  ratio = 0.3,
): boolean {
  for (const a of stored) {
    for (const b of candidate) {
      const smaller = Math.min(a.width * a.height, b.width * b.height);
      if (smaller > 0 && intersectionArea(a, b) >= smaller * ratio) return true;
    }
  }
  return false;
}

type QuoteMatch = { start: number; end: number; rects: NormalizedRect[] };

function findQuoteMatches(spans: readonly PageTextSpanGeometry[], quote: string) {
  const { fullText, indexed } = indexPageSpans(spans);
  const query = quote.replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
  const matches: QuoteMatch[] = findSubstringRanges(fullText, query).map((range) => ({
    ...range,
    rects: rectsForTextRange(indexed, range),
  }));
  return { fullText, matches };
}

/**
 * Captures bounded prefix/suffix around the quote occurrence that sits under the
 * selection geometry. Returns empty context when the occurrence cannot be pinned
 * (no text layer, quote not found, or no match under the selection).
 */
export function captureQuoteContext(
  spans: readonly PageTextSpanGeometry[],
  quote: string,
  selectionRects: readonly NormalizedRect[],
  maxChars: number = QUOTE_CONTEXT_CHARS,
): QuoteContext {
  const empty: QuoteContext = { prefix: "", suffix: "" };
  if (!quote.trim() || spans.length === 0) return empty;
  const { fullText, matches } = findQuoteMatches(spans, quote);
  const hit = matches.find((m) => overlapsGeometry(selectionRects, m.rects));
  if (!hit) return empty;
  return {
    prefix: fullText.slice(Math.max(0, hit.start - maxChars), hit.start).replace(/\s+/g, " ").trimStart(),
    suffix: fullText.slice(hit.end, hit.end + maxChars).replace(/\s+/g, " ").trimEnd(),
  };
}

/** Verifies a stored text anchor against the page's current text spans. Never moves the anchor. */
export function verifyTextAnchor(
  anchor: AnchorInput,
  spans: readonly PageTextSpanGeometry[],
): AnchorVerdict {
  if (anchor.sourceRevision === "changed" || anchor.sourceRevision === "missing") return "revision-changed";
  if (!anchor.quote.trim() || spans.length === 0) return "unverified";

  const { fullText, matches } = findQuoteMatches(spans, anchor.quote);
  const prefix = normalizeText(anchor.prefix ?? "");
  const suffix = normalizeText(anchor.suffix ?? "");

  for (const match of matches) {
    if (!overlapsGeometry(anchor.rects, match.rects)) continue;
    if (prefix && !normalizeText(fullText.slice(0, match.start)).endsWith(prefix)) continue;
    if (suffix && !normalizeText(fullText.slice(match.end)).startsWith(suffix)) continue;
    return "verified";
  }
  return "unresolved";
}
