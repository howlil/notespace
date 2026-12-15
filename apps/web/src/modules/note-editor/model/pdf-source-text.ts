/**
 * Builds the searchable text projection of a PDF from per-page text. Pure so the
 * bounds (bytes, pages) are testable without pdf.js.
 */

export const SOURCE_TEXT_MAX_BYTES = 2 << 20;
export const SOURCE_TEXT_MAX_PAGES = 20000;

export type BuiltSourceText = {
  text: string;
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
 * Joins page texts (blank-line separated) up to the byte limit. Stops at a page
 * boundary: a page that would exceed the limit is dropped whole, never cut mid-word.
 */
export function buildSourceText(
  pageTexts: readonly string[],
  maxBytes: number = SOURCE_TEXT_MAX_BYTES,
): BuiltSourceText {
  const parts: string[] = [];
  let bytes = 0;
  let pagesIncluded = 0;
  for (const raw of pageTexts) {
    const page = normalizePageText(raw);
    const cost = utf8Length(page) + (parts.length > 0 ? 2 : 0);
    if (bytes + cost > maxBytes) {
      return { text: parts.join("\n\n"), pagesIncluded, truncated: true };
    }
    if (page) parts.push(page);
    bytes += page ? cost : 0;
    pagesIncluded += 1;
  }
  return { text: parts.join("\n\n"), pagesIncluded, truncated: false };
}
