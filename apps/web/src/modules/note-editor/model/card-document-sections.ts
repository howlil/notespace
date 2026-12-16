export type CardDocumentSections = {
  headline: string;
  body: string;
  prefix: "# " | "";
  editableHeadline: boolean;
  blockIdSuffix: string;
};

const H1_LINE_RE = /^#[ \t]+(.*)$/;
const NON_TITLE_LINE_RE = /^(?:#{2,6}(?:\s|$)|```|~~~|>|\|(?:\s*:?-{3,}:?\s*\|)?|[-+*]\s|\d{1,9}[.)]\s|\$\$$|(?:[-*_]\s*){3,}$)/;
const TRAILING_BLOCK_ID_RE = /(\s+\^[A-Za-z0-9_-]+)\s*$/;

function stripTrailingBlockId(line: string): { headline: string; blockIdSuffix: string } {
  const match = TRAILING_BLOCK_ID_RE.exec(line);
  if (!match) {
    return { headline: line.trim(), blockIdSuffix: "" };
  }
  return {
    headline: line.slice(0, match.index).trim(),
    blockIdSuffix: match[1],
  };
}

/**
 * Splits a Markdown Note into a leading headline line and body text so full-page
 * Card views can present an editable Heptabase-style title without introducing
 * a separate stored title field.
 */
export function splitCardDocument(rawText: string): CardDocumentSections {
  if (rawText.trim() === "") {
    return { headline: "", body: "", prefix: "# ", editableHeadline: true, blockIdSuffix: "" };
  }

  const normalized = rawText.replace(/\r\n/g, "\n");
  const breakIndex = normalized.indexOf("\n");
  const firstLine = breakIndex === -1 ? normalized : normalized.slice(0, breakIndex);
  const trimmedFirst = firstLine.trim();
  const h1Match = H1_LINE_RE.exec(trimmedFirst);

  if (h1Match) {
    const rest = breakIndex === -1 ? "" : normalized.slice(breakIndex + 1).replace(/^\n/, "");
    const { headline, blockIdSuffix } = stripTrailingBlockId(h1Match[1]);
    return {
      headline,
      body: rest,
      prefix: "# ",
      editableHeadline: true,
      blockIdSuffix,
    };
  }

  if (trimmedFirst !== "" && !NON_TITLE_LINE_RE.test(trimmedFirst)) {
    const rest = breakIndex === -1 ? "" : normalized.slice(breakIndex + 1).replace(/^\n/, "");
    const { headline, blockIdSuffix } = stripTrailingBlockId(trimmedFirst);
    return {
      headline,
      body: rest,
      prefix: "",
      editableHeadline: true,
      blockIdSuffix,
    };
  }

  return {
    headline: "",
    body: normalized,
    prefix: "# ",
    editableHeadline: false,
    blockIdSuffix: "",
  };
}

/**
 * Reconstructs canonical Markdown source from an optional editable headline and
 * body text, avoiding synthetic placeholder headings when the title is cleared.
 */
export function joinCardDocument(
  headline: string,
  body: string,
  prefix: "# " | "",
  blockIdSuffix = "",
): string {
  const cleanHeadline = headline.replace(/\r?\n/g, " ").trim();
  const cleanBody = body.replace(/\r\n/g, "\n");
  if (!cleanHeadline) {
    return cleanBody.trim() === "" ? "" : cleanBody;
  }
  const trimmedBlockId = blockIdSuffix.trim();
  const normalizedSuffix = blockIdSuffix.trimEnd();
  const suffix = trimmedBlockId && !cleanHeadline.endsWith(trimmedBlockId)
    ? (/^\s/.test(normalizedSuffix) ? normalizedSuffix : ` ${trimmedBlockId}`)
    : "";
  const head = `${prefix}${cleanHeadline}${suffix}`;
  if (cleanBody === "") return head;
  return `${head}\n\n${cleanBody.replace(/^\n+/, "")}`;
}
