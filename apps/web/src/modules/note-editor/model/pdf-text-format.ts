export type PdfTextItemLike = {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL?: boolean;
};

type ReconstructedLine = {
  text: string;
  y: number;
  height: number;
  indentX: number;
};

const BULLET_PREFIX_RE = /^(?:[\u2022\u2023\u25E6\u2043\u2219\u25AA\u25AB\u25CF\u25CB•●○▪▫–—-])\s+/;
const NUMBERED_PREFIX_RE = /^(\d{1,3})[.)]\s+/;

function normalizeLineText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 12;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!;
}

/**
 * Reconstructs ordered text lines from raw PDF.js text items for a single page.
 * Groups items sharing the same baseline (within tolerance), preserves word spacing
 * across horizontal gaps, and returns lines in top-to-bottom reading order.
 */
export function reconstructPdfPageLines(items: readonly PdfTextItemLike[]): ReconstructedLine[] {
  const usable = items
    .filter((item) => item.str.length > 0 && (item.str.trim().length > 0 || item.hasEOL))
    .map((item) => ({
      ...item,
      height: item.height > 0 ? item.height : 12,
    }));

  if (usable.length === 0) return [];

  const bodySize = median(usable.filter((i) => i.str.trim().length > 0).map((i) => i.height));
  const yTolerance = Math.max(2.5, bodySize * 0.42);

  // Group into lines while preserving reading order; PDF y increases upward.
  const rows: Array<{ y: number; height: number; items: PdfTextItemLike[] }> = [];
  for (const item of usable) {
    if (item.str.trim().length === 0) continue;
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - item.y) <= yTolerance) {
      last.items.push(item);
      last.height = Math.max(last.height, item.height);
    } else {
      // Check if an existing recent row matches this baseline (multi-column / out-of-order spans on same line).
      const matchIdx = rows.findIndex(
        (row, idx) => idx >= rows.length - 4 && Math.abs(row.y - item.y) <= yTolerance,
      );
      if (matchIdx >= 0) {
        const target = rows[matchIdx]!;
        target.items.push(item);
        target.height = Math.max(target.height, item.height);
      } else {
        rows.push({ y: item.y, height: item.height, items: [item] });
      }
    }
  }

  const lines: ReconstructedLine[] = [];
  for (const row of rows) {
    const sorted = [...row.items].sort((a, b) => a.x - b.x);
    let text = "";
    let prevEndX: number | null = null;
    for (const item of sorted) {
      const piece = item.str;
      if (prevEndX !== null) {
        const gap = item.x - prevEndX;
        const needsSpace =
          gap > Math.max(1.5, item.height * 0.18) &&
          !text.endsWith(" ") &&
          !piece.startsWith(" ");
        if (needsSpace) {
          text += " ";
        }
      }
      text += piece;
      prevEndX = item.x + Math.max(0, item.width);
    }
    const cleaned = normalizeLineText(text);
    if (!cleaned) continue;
    lines.push({
      text: cleaned,
      y: row.y,
      height: row.height,
      indentX: sorted[0]?.x ?? 0,
    });
  }

  return lines;
}

function isLikelyHeadingLine(
  line: ReconstructedLine,
  bodySize: number,
  isFirstLineOnFirstPage: boolean,
): 2 | 3 | null {
  const t = line.text;
  if (t.length === 0 || t.length > 90) return null;
  if (BULLET_PREFIX_RE.test(t) || NUMBERED_PREFIX_RE.test(t)) return null;
  if (/[.!?;,]$/.test(t)) return null;

  if (line.height >= bodySize * 1.32 && !isFirstLineOnFirstPage) {
    return 2;
  }
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (
    letters.length >= 3 &&
    letters.length <= 45 &&
    letters === letters.toUpperCase() &&
    line.height >= bodySize * 0.95
  ) {
    return 2;
  }
  if (line.height >= bodySize * 1.16 && !isFirstLineOnFirstPage) {
    return 3;
  }
  return null;
}

/**
 * Formats extracted PDF pages into clean Markdown suitable for an editable Note Card.
 */
export function formatPdfPagesToMarkdown(options: {
  title: string;
  pages: readonly (readonly PdfTextItemLike[])[];
  sourceHref?: string;
  sourceFileName?: string;
}): { markdown: string; hasText: boolean } {
  const title = options.title.trim() || "Untitled PDF";
  const pageBlocks: string[] = [];

  const allHeights: number[] = [];
  const reconstructedPages = options.pages.map((pageItems) => {
    const lines = reconstructPdfPageLines(pageItems);
    for (const line of lines) allHeights.push(line.height);
    return lines;
  });

  const bodySize = median(allHeights);
  const nonEmptyPageCount = reconstructedPages.filter((lines) => lines.length > 0).length;

  if (nonEmptyPageCount === 0) {
    return { markdown: "", hasText: false };
  }

  reconstructedPages.forEach((lines, pageIdx) => {
    if (lines.length === 0) return;

    const blocks: string[] = [];
    let currentParagraph: string[] = [];
    let prevLine: ReconstructedLine | null = null;

    const flushParagraph = () => {
      if (currentParagraph.length === 0) return;
      blocks.push(currentParagraph.join(" "));
      currentParagraph = [];
    };

    lines.forEach((line, lineIdx) => {
      const isBullet = BULLET_PREFIX_RE.test(line.text);
      const isNumbered = NUMBERED_PREFIX_RE.test(line.text);
      const headingLevel = isLikelyHeadingLine(line, bodySize, pageIdx === 0 && lineIdx === 0);

      const verticalGap = prevLine ? prevLine.y - line.y : 0;
      const lineStep = Math.max(bodySize, prevLine?.height ?? bodySize);
      const largeGap = prevLine !== null && (verticalGap < 0 || verticalGap > lineStep * 1.55);

      if (headingLevel) {
        flushParagraph();
        blocks.push(`${"#".repeat(headingLevel)} ${line.text}`);
        prevLine = line;
        return;
      }

      if (isBullet) {
        flushParagraph();
        blocks.push(`- ${line.text.replace(BULLET_PREFIX_RE, "")}`);
        prevLine = line;
        return;
      }

      if (isNumbered) {
        flushParagraph();
        blocks.push(line.text.replace(NUMBERED_PREFIX_RE, "$1. "));
        prevLine = line;
        return;
      }

      // If previous block was a bullet/numbered item and this line is a wrapped continuation
      // with a tight vertical gap and indented right of the bullet, append to that list item.
      const prevBlock = blocks[blocks.length - 1];
      if (
        prevLine &&
        prevBlock &&
        (prevBlock.startsWith("- ") || /^\d+\.\s/.test(prevBlock)) &&
        !largeGap &&
        currentParagraph.length === 0 &&
        line.indentX >= prevLine.indentX + 4
      ) {
        blocks[blocks.length - 1] = `${prevBlock} ${line.text}`;
        prevLine = line;
        return;
      }

      if (largeGap) {
        flushParagraph();
      }
      currentParagraph.push(line.text);
      prevLine = line;
    });

    flushParagraph();

    // Join consecutive list items with single newline, separate other blocks with blank lines.
    const pageParts: string[] = [];
    for (let i = 0; i < blocks.length; i += 1) {
      const curr = blocks[i]!;
      const prev = i > 0 ? blocks[i - 1]! : null;
      const currIsList = curr.startsWith("- ") || /^\d+\.\s/.test(curr);
      const prevIsList = prev !== null && (prev.startsWith("- ") || /^\d+\.\s/.test(prev));
      if (prev !== null && currIsList && prevIsList) {
        pageParts[pageParts.length - 1] = `${pageParts[pageParts.length - 1]}\n${curr}`;
      } else {
        pageParts.push(curr);
      }
    }

    const pageMarkdown = pageParts.join("\n\n");
    if (reconstructedPages.length > 1) {
      pageBlocks.push(`### Page ${pageIdx + 1}\n\n${pageMarkdown}`);
    } else {
      pageBlocks.push(pageMarkdown);
    }
  });

  const sections: string[] = [`# ${title}`, ...pageBlocks];
  if (options.sourceHref) {
    const label = options.sourceFileName?.trim() || `${title}.pdf`;
    sections.push(`---\n\n[Open original PDF: ${label}](${options.sourceHref})`);
  }

  return {
    markdown: `${sections.join("\n\n")}\n`,
    hasText: true,
  };
}
