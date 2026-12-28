import type { NoteHighlightTone } from "../../../../entities/note";
import { PDF_STUDY_COLOR_MEANINGS } from "./pdf-study-presets.ts";

/**
 * Pure, browser-free helpers for reading and rewriting the user annotation
 * paragraph inside highlight-card Markdown, plus a Markdown summary formatter
 * used by "Insert highlights into Notes".
 *
 * Highlight card Markdown shape (see `formatHighlightCardMarkdown`):
 *
 * ```md
 * > quoted line 1
 * > quoted line 2            ← or `![Area highlight](/api/.../assets/a1)`
 *
 * Optional multiline annotation
 *
 * Source: [Paper · p. 4](/cards/src-1?page=4&highlightId=hl-1)
 * ```
 */

const STANDALONE_IMAGE_LINE_RE = /^!\[.*\]\([^)\s]+\)\s*$/;
const SOURCE_LINK_LINE_RE = /^Source:\s*\[.+\]\([^)\s]+\)\s*$/i;
const SOURCE_PREFIX_RE = /^Source:\s*/i;
const AREA_LABEL_RE = /^Area highlight$/i;

export type HighlightSummaryLike = {
  kind?: string;
  quote?: string;
  excerpt?: string;
};

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function trimBlankEdges(lines: string[]): void {
  while (lines.length > 0 && lines[0].trim() === "") {
    lines.shift();
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
}

/** Normalizes a (possibly multiline) annotation: CRLF -> LF, strips trailing spaces per line, collapses 3+ blank lines. */
function normalizeAnnotationBody(annotation: string): string {
  return annotation
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts only the user's annotation from a structured highlight summary's
 * plain-text excerpt by stripping the leading quote / "Area highlight" label
 * and the trailing "Source: ..." line. Preserves multiline paragraph breaks
 * inside the annotation and returns `undefined` when empty.
 */
export function extractAnnotationFromHighlightSummary(
  item: HighlightSummaryLike,
): string | undefined {
  const rawExcerpt = item.excerpt?.trim();
  if (!rawExcerpt) return undefined;

  const lines = rawExcerpt
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim());

  trimBlankEdges(lines);

  while (lines.length > 0 && SOURCE_PREFIX_RE.test(lines[lines.length - 1])) {
    lines.pop();
    trimBlankEdges(lines);
  }

  const quote = item.quote?.trim() ?? "";
  if (item.kind === "area") {
    if (lines.length > 0 && (AREA_LABEL_RE.test(lines[0]) || STANDALONE_IMAGE_LINE_RE.test(lines[0]))) {
      lines.shift();
      trimBlankEdges(lines);
    }
  } else if (quote) {
    const quoteLines = quote
      .split(/\r?\n/)
      .map((line) => normalizeWhitespace(line.replace(/^>\s*/, "")))
      .filter(Boolean);
    const joinedQuote = quoteLines.join(" ");

    // Handle excerpts where a multiline quote was flattened onto one leading line.
    if (lines.length > 0 && quoteLines.length > 1) {
      const firstNormalized = normalizeWhitespace(lines[0].replace(/^>\s*/, ""));
      const firstWithoutEllipsis = firstNormalized.replace(/…$/, "").trim();
      if (
        firstNormalized === joinedQuote
        || (firstWithoutEllipsis.length > quoteLines[0].length && joinedQuote.startsWith(firstWithoutEllipsis))
      ) {
        lines.shift();
        trimBlankEdges(lines);
        const remaining = normalizeAnnotationBody(lines.join("\n"));
        return remaining || undefined;
      }
    }

    let qi = 0;
    while (lines.length > 0 && qi < quoteLines.length) {
      if (lines[0] === "") {
        lines.shift();
        continue;
      }
      const normalizedLine = normalizeWhitespace(lines[0].replace(/^>\s*/, ""));
      const withoutEllipsis = normalizedLine.replace(/…$/, "").trim();
      if (
        normalizedLine === quoteLines[qi]
        || (withoutEllipsis.length > 0 && quoteLines[qi].startsWith(withoutEllipsis))
      ) {
        lines.shift();
        qi += 1;
      } else {
        break;
      }
    }
    trimBlankEdges(lines);
  }

  const joined = normalizeAnnotationBody(lines.join("\n"));
  return joined || undefined;
}

/**
 * Replaces or inserts the middle annotation paragraph(s) of a highlight card's
 * Markdown while preserving the leading quote (`> ...`) or area image
 * (`![Area highlight](...)`) block and the trailing `Source: [...]` line.
 * Multiline annotations are kept cleanly; an empty annotation removes the
 * middle block entirely.
 */
export function updateHighlightNoteAnnotation(markdown: string, nextAnnotation: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");

  let startIdx = 0;
  while (startIdx < lines.length && lines[startIdx].trim() === "") {
    startIdx += 1;
  }

  let endIdx = lines.length - 1;
  while (endIdx >= startIdx && lines[endIdx].trim() === "") {
    endIdx -= 1;
  }

  const trailingLines: string[] = [];
  if (endIdx >= startIdx && SOURCE_LINK_LINE_RE.test(lines[endIdx].trim())) {
    trailingLines.push(lines[endIdx].trim());
    endIdx -= 1;
    while (endIdx >= startIdx && lines[endIdx].trim() === "") {
      endIdx -= 1;
    }
  }

  const leadingLines: string[] = [];
  let bodyStartIdx = startIdx;
  if (startIdx <= endIdx) {
    const firstTrimmed = lines[startIdx].trim();
    if (firstTrimmed.startsWith(">")) {
      while (bodyStartIdx <= endIdx && lines[bodyStartIdx].trim().startsWith(">")) {
        leadingLines.push(lines[bodyStartIdx]);
        bodyStartIdx += 1;
      }
    } else if (STANDALONE_IMAGE_LINE_RE.test(firstTrimmed)) {
      leadingLines.push(lines[startIdx]);
      bodyStartIdx = startIdx + 1;
    } else if (trailingLines.length > 0) {
      while (bodyStartIdx <= endIdx && lines[bodyStartIdx].trim() !== "") {
        leadingLines.push(lines[bodyStartIdx]);
        bodyStartIdx += 1;
      }
    }
  }

  const parts: string[] = [];
  if (leadingLines.length > 0) {
    parts.push(leadingLines.join("\n"));
  }
  const body = normalizeAnnotationBody(nextAnnotation);
  if (body) {
    parts.push(body);
  }
  if (trailingLines.length > 0) {
    parts.push(trailingLines.join("\n"));
  }

  return parts.join("\n\n");
}

export type HighlightForNotes = {
  id?: string;
  kind?: string;
  quote?: string;
  annotation?: string;
  page?: number;
  cropAssetSrc?: string;
  highlightNoteId?: string;
  sourceNoteId?: string;
  color?: NoteHighlightTone;
};

function buildSourceHref(sourceNoteId: string, page: number | undefined, highlightId?: string): string {
  const params: string[] = [];
  if (typeof page === "number" && Number.isFinite(page) && page > 0) {
    params.push(`page=${Math.floor(page)}`);
  }
  const trimmedId = highlightId?.trim();
  if (trimmedId) {
    params.push(`highlightId=${encodeURIComponent(trimmedId)}`);
  }
  const query = params.length > 0 ? `?${params.join("&")}` : "";
  return `/cards/${encodeURIComponent(sourceNoteId)}${query}`;
}

function escapeLinkLabel(value: string): string {
  return value.replace(/[[\]]/g, (match) => `\\${match}`);
}

function blockquote(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      return trimmed ? `> ${trimmed}` : ">";
    })
    .join("\n");
}

function extractPositivePage(page: number | undefined): number | undefined {
  return typeof page === "number" && Number.isFinite(page) && page > 0
    ? Math.floor(page)
    : undefined;
}

function orderHighlightsForNotes(
  highlights: readonly HighlightForNotes[],
): HighlightForNotes[] {
  return highlights
    .map((highlight, index) => ({ highlight, index }))
    .filter(({ highlight }) => {
      const hasQuote = Boolean(highlight.quote?.trim());
      const hasImage = highlight.kind === "area" && Boolean(highlight.cropAssetSrc?.trim());
      const hasAnnotation = Boolean(highlight.annotation?.trim());
      return hasQuote || hasImage || hasAnnotation;
    })
    .sort((a, b) => {
      const pageA =
        typeof a.highlight.page === "number" && Number.isFinite(a.highlight.page)
          ? a.highlight.page
          : Number.POSITIVE_INFINITY;
      const pageB =
        typeof b.highlight.page === "number" && Number.isFinite(b.highlight.page)
          ? b.highlight.page
          : Number.POSITIVE_INFINITY;
      if (pageA !== pageB) return pageA - pageB;
      return a.index - b.index;
    })
    .map(({ highlight }) => highlight);
}

function formatHighlightSourceLine(
  highlight: HighlightForNotes,
  title: string,
  page: number | undefined,
): string | null {
  const label = page !== undefined ? `${escapeLinkLabel(title)} · p. ${page}` : escapeLinkLabel(title);
  const sourceNoteId = highlight.sourceNoteId?.trim();
  const highlightNoteId = highlight.highlightNoteId?.trim();

  if (sourceNoteId) {
    const sourceLink = `Source: [${label}](${buildSourceHref(sourceNoteId, page, highlight.id)})`;
    return highlightNoteId
      ? `${sourceLink} · [Card](/cards/${encodeURIComponent(highlightNoteId)})`
      : sourceLink;
  }
  if (highlightNoteId) {
    return `Source: [${label}](/cards/${encodeURIComponent(highlightNoteId)})`;
  }
  if (page !== undefined) {
    return `— p. ${page}`;
  }
  return null;
}

/**
 * Formats a list of highlights into a clean Markdown summary (one block per
 * highlight, ordered by page then input order) suitable for 1-click
 * "Insert highlights into Notes".
 */
export function formatHighlightsForNotes(
  highlights: readonly HighlightForNotes[],
  sourceTitle: string,
): string {
  const title = sourceTitle.trim() || "Source";
  const ordered = orderHighlightsForNotes(highlights);
  if (ordered.length === 0) return "";

  const blocks: string[] = [`## Highlights from ${title}`];
  for (const highlight of ordered) {
    const parts: string[] = [];
    const quote = highlight.quote?.trim();
    const cropSrc = highlight.cropAssetSrc?.trim();
    if (highlight.kind === "area" && cropSrc) {
      parts.push(`![Area highlight](${cropSrc})`);
    } else if (quote) {
      parts.push(blockquote(quote));
    }

    const annotation = highlight.annotation ? normalizeAnnotationBody(highlight.annotation) : "";
    if (annotation) {
      parts.push(annotation);
    }

    const page = extractPositivePage(highlight.page);
    const sourceLine = formatHighlightSourceLine(highlight, title, page);
    if (sourceLine) {
      parts.push(sourceLine);
    }

    blocks.push(parts.join("\n\n"));
  }

  return `${blocks.join("\n\n")}\n`;
}

const MAX_RECALL_ANNOTATION_SUMMARY_LEN = 100;
const MAX_RECALL_QUOTE_CUE_LEN = 80;
const RECALL_QUOTE_CUE_WORDS = 6;

function sanitizeSummaryText(value: string): string {
  return normalizeWhitespace(value).replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildShortQuoteCue(quote: string): string {
  const normalized = normalizeWhitespace(quote);
  if (!normalized) return "Highlight";
  const words = normalized.split(" ");
  const cue = words.length > RECALL_QUOTE_CUE_WORDS
    ? `${words.slice(0, RECALL_QUOTE_CUE_WORDS).join(" ")}…`
    : normalized;
  if (cue.length <= MAX_RECALL_QUOTE_CUE_LEN) return cue;
  return `${cue.slice(0, MAX_RECALL_QUOTE_CUE_LEN - 1).trimEnd()}…`;
}

function buildRecallSummary(
  highlight: HighlightForNotes,
  annotation: string,
  page: number | undefined,
): { summary: string; truncatedFromAnnotation: boolean } {
  if (annotation) {
    const firstNonEmptyLine = annotation
      .split("\n")
      .find((line) => line.trim().length > 0)
      ?.trim() ?? "";
    const normalizedCue = normalizeWhitespace(firstNonEmptyLine);
    const truncatedFromAnnotation = normalizedCue.length > MAX_RECALL_ANNOTATION_SUMMARY_LEN;
    const cueText = truncatedFromAnnotation
      ? `${normalizedCue.slice(0, MAX_RECALL_ANNOTATION_SUMMARY_LEN - 1).trimEnd()}…`
      : normalizedCue;
    const safeCue = sanitizeSummaryText(cueText);
    return {
      summary: page !== undefined ? `${safeCue} (p. ${page})` : safeCue,
      truncatedFromAnnotation,
    };
  }

  const meaning = (highlight.color ? PDF_STUDY_COLOR_MEANINGS[highlight.color] : undefined)
    ?? PDF_STUDY_COLOR_MEANINGS.yellow;
  const pageSuffix = page !== undefined ? ` · p. ${page}` : "";
  const shortPrompt = highlight.kind === "area"
    ? "Area diagram"
    : buildShortQuoteCue(highlight.quote ?? "");
  return {
    summary: `${meaning}${pageSuffix}: ${sanitizeSummaryText(shortPrompt)}`,
    truncatedFromAnnotation: false,
  };
}

/**
 * Formats a list of highlights as Notespace `<details>` active-recall toggles
 * (ordered by page then input order) so students can test themselves using
 * their annotation cue or a short study-color hint before revealing the full
 * passage and deep-link back to the PDF.
 */
export function formatHighlightsAsRecallToggles(
  highlights: readonly HighlightForNotes[],
  sourceTitle: string,
): string {
  const title = sourceTitle.trim() || "Source";
  const ordered = orderHighlightsForNotes(highlights);
  if (ordered.length === 0) return "";

  const blocks: string[] = [`## Study Q&A — ${title}`];
  for (const highlight of ordered) {
    const quote = highlight.quote?.trim();
    const cropSrc = highlight.cropAssetSrc?.trim();
    const annotation = highlight.annotation ? normalizeAnnotationBody(highlight.annotation) : "";
    const page = extractPositivePage(highlight.page);
    const { summary, truncatedFromAnnotation } = buildRecallSummary(highlight, annotation, page);

    const bodyParts: string[] = [];
    const hasAreaImage = highlight.kind === "area" && Boolean(cropSrc);
    if (hasAreaImage && cropSrc) {
      bodyParts.push(`![Area highlight](${cropSrc})`);
    } else if (quote) {
      bodyParts.push(blockquote(quote));
    }

    const hasLeadMedia = hasAreaImage || Boolean(quote);
    if (annotation && (annotation.includes("\n") || truncatedFromAnnotation || !hasLeadMedia)) {
      bodyParts.push(annotation);
    }

    const sourceLine = formatHighlightSourceLine(highlight, title, page);
    if (sourceLine) {
      bodyParts.push(sourceLine);
    }

    const bodyMd = bodyParts.join("\n\n");
    const toggleBlock = bodyMd
      ? `<details>\n<summary>${summary}</summary>\n\n${bodyMd}\n\n</details>`
      : `<details>\n<summary>${summary}</summary>\n</details>`;
    blocks.push(toggleBlock);
  }

  return `${blocks.join("\n\n")}\n`;
}
