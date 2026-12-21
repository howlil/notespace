/**
 * Builds the searchable text projection of a PDF from per-page text. Pure so the
 * bounds (bytes, pages) are testable without pdf.js.
 */

export const SOURCE_TEXT_MAX_BYTES = 2 << 20;
export const SOURCE_TEXT_MAX_PAGES = 20000;

export type SourceTextPage = {
  page: number;
  text: string;
};

export type BuiltSourceText = {
  text: string;
  /** Per-page non-empty text preserving exact 1-based page numbers. */
  pages: SourceTextPage[];
  /** Pages whose text made it in (a prefix of the document). */
  pagesIncluded: number;
  truncated: boolean;
};

const encoder = new TextEncoder();

function utf8Length(value: string): number {
  return encoder.encode(value).length;
}

/** Collapses whitespace so extraction layout noise does not bloat the index. */
export function normalizePageText(value: string): string {
  return value.replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Joins page texts (blank-line separated) up to the byte limit while preserving
 * exact 1-based page boundaries for citation-accurate retrieval. Stops at a page
 * boundary: a page that would exceed the limit is dropped whole, never cut mid-word.
 */
export function buildSourceText(
  pageTexts: readonly string[],
  maxBytes: number = SOURCE_TEXT_MAX_BYTES,
): BuiltSourceText {
  const parts: string[] = [];
  const pages: SourceTextPage[] = [];
  let bytes = 0;
  let pagesIncluded = 0;
  for (let i = 0; i < pageTexts.length; i += 1) {
    const page = normalizePageText(pageTexts[i] ?? "");
    const cost = utf8Length(page) + (parts.length > 0 ? 2 : 0);
    if (bytes + cost > maxBytes) {
      return { text: parts.join("\n\n"), pages, pagesIncluded, truncated: true };
    }
    if (page) {
      parts.push(page);
      pages.push({ page: i + 1, text: page });
    }
    bytes += page ? cost : 0;
    pagesIncluded += 1;
  }
  return { text: parts.join("\n\n"), pages, pagesIncluded, truncated: false };
}
