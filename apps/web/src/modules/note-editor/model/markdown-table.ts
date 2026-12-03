import type { Token } from "marked";
import { lexNote } from "./note-markdown.ts";

export type TableAlignment = "left" | "center" | "right" | null;

export type GfmTable = {
  headers: string[];
  alignments: TableAlignment[];
  rows: string[][];
};

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (trimmed[i] === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += trimmed[i];
  }
  cells.push(current.trim());
  return cells;
}

function parseAlignmentCell(cell: string): TableAlignment | undefined {
  const clean = cell.trim();
  if (!/^:?-{3,}:?$/.test(clean)) return undefined;
  const left = clean.startsWith(":");
  const right = clean.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

function serializeCell(value: string): string {
  return value.replace(/\|/g, "\\|").trim();
}

function serializeAlignment(align: TableAlignment): string {
  if (align === "center") return ":---:";
  if (align === "right") return "---:";
  if (align === "left") return ":---";
  return "---";
}

function normalizeRowWidth(cells: readonly string[], width: number): string[] {
  const next = cells.slice(0, width);
  while (next.length < width) next.push("");
  return next;
}

export function parseGfmTable(raw: string): GfmTable | null {
  const lines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  const headers = splitTableRow(lines[0]);
  const sepCells = splitTableRow(lines[1]);
  if (headers.length === 0 || sepCells.length !== headers.length) return null;

  const alignments: TableAlignment[] = [];
  for (const sep of sepCells) {
    const parsed = parseAlignmentCell(sep);
    if (parsed === undefined) return null;
    alignments.push(parsed);
  }

  const colCount = headers.length;
  const rows = lines.slice(2).map((line) => normalizeRowWidth(splitTableRow(line), colCount));
  return { headers, alignments, rows };
}

export function serializeGfmTable(table: GfmTable): string {
  const colCount = Math.max(1, table.headers.length);
  const headers = normalizeRowWidth(table.headers, colCount).map(serializeCell);
  const alignments = table.alignments.slice(0, colCount);
  while (alignments.length < colCount) alignments.push(null);

  const headerLine = `| ${headers.join(" | ")} |`;
  const sepLine = `| ${alignments.map(serializeAlignment).join(" | ")} |`;
  const rowLines = table.rows.map((row) => {
    const normalized = normalizeRowWidth(row, colCount).map(serializeCell);
    return `| ${normalized.join(" | ")} |`;
  });
  return [headerLine, sepLine, ...rowLines].join("\n");
}

export function addTableRow(raw: string, afterRowIndex?: number): string {
  const parsed = parseGfmTable(raw);
  if (!parsed) return raw;
  const emptyRow = Array.from({ length: parsed.headers.length }, () => "");
  const insertAt = afterRowIndex === undefined
    ? parsed.rows.length
    : Math.max(0, Math.min(afterRowIndex + 1, parsed.rows.length));
  const nextRows = [...parsed.rows];
  nextRows.splice(insertAt, 0, emptyRow);
  return serializeGfmTable({ ...parsed, rows: nextRows });
}

export function removeTableRow(raw: string, rowIndex: number): string {
  const parsed = parseGfmTable(raw);
  if (!parsed || parsed.rows.length <= 1) return raw;
  if (rowIndex < 0 || rowIndex >= parsed.rows.length) return raw;
  const nextRows = parsed.rows.filter((_, idx) => idx !== rowIndex);
  return serializeGfmTable({ ...parsed, rows: nextRows });
}

export function addTableColumn(raw: string, afterColIndex?: number): string {
  const parsed = parseGfmTable(raw);
  if (!parsed) return raw;
  const insertAt = afterColIndex === undefined
    ? parsed.headers.length
    : Math.max(0, Math.min(afterColIndex + 1, parsed.headers.length));
  const nextHeaders = [...parsed.headers];
  nextHeaders.splice(insertAt, 0, `Column ${parsed.headers.length + 1}`);
  const nextAlignments = [...parsed.alignments];
  nextAlignments.splice(insertAt, 0, null);
  const nextRows = parsed.rows.map((row) => {
    const copy = [...row];
    copy.splice(insertAt, 0, "");
    return copy;
  });
  return serializeGfmTable({ headers: nextHeaders, alignments: nextAlignments, rows: nextRows });
}

export function removeTableColumn(raw: string, colIndex: number): string {
  const parsed = parseGfmTable(raw);
  if (!parsed || parsed.headers.length <= 1) return raw;
  if (colIndex < 0 || colIndex >= parsed.headers.length) return raw;
  return serializeGfmTable({
    headers: parsed.headers.filter((_, idx) => idx !== colIndex),
    alignments: parsed.alignments.filter((_, idx) => idx !== colIndex),
    rows: parsed.rows.map((row) => row.filter((_, idx) => idx !== colIndex)),
  });
}

export function setTableAlignment(raw: string, colIndex: number, align: TableAlignment): string {
  const parsed = parseGfmTable(raw);
  if (!parsed || colIndex < 0 || colIndex >= parsed.alignments.length) return raw;
  const nextAlignments = [...parsed.alignments];
  nextAlignments[colIndex] = align;
  return serializeGfmTable({ ...parsed, alignments: nextAlignments });
}

/** Marks the next unmerged cell immediately to the right as merged (`<<`) into `(rowIndex, colIndex)`. */
export function mergeTableCellRight(raw: string, rowIndex: number, colIndex: number): string {
  const parsed = parseGfmTable(raw);
  if (!parsed) return raw;
  if (rowIndex < 0 || rowIndex >= parsed.rows.length) return raw;
  if (colIndex < 0 || colIndex >= parsed.headers.length) return raw;
  const row = parsed.rows[rowIndex];
  if (row[colIndex]?.trim() === "<<") return raw;
  let targetCol = colIndex + 1;
  while (targetCol < row.length && row[targetCol].trim() === "<<") {
    targetCol += 1;
  }
  if (targetCol >= parsed.headers.length) return raw;
  const nextRows = parsed.rows.map((r, idx) => {
    if (idx !== rowIndex) return r;
    const copy = [...r];
    copy[targetCol] = "<<";
    return copy;
  });
  return serializeGfmTable({ ...parsed, rows: nextRows });
}

const DETAILS_WHOLE_RE = /^<details(?:\s+open)?>\s*<summary>[\s\S]*?<\/summary>\s*([\s\S]*?)\s*<\/details>\s*$/i;

function countTablesInTokens(tokens: readonly Token[]): number {
  let count = 0;
  for (const token of tokens) {
    if (token.type === "table") {
      count += 1;
    } else if (token.type === "list" && "items" in token && Array.isArray(token.items)) {
      for (const item of token.items as Array<{ tokens?: Token[] }>) {
        if (item.tokens) count += countTablesInTokens(item.tokens);
      }
    } else if ("tokens" in token && Array.isArray(token.tokens)) {
      count += countTablesInTokens(token.tokens as Token[]);
    }
  }
  return count;
}

function mapNormalizedOffset(text: string, normOffset: number): number {
  let normIdx = 0;
  let origIdx = 0;
  while (origIdx < text.length && normIdx < normOffset) {
    if (text[origIdx] === "\r" && text[origIdx + 1] === "\n") {
      origIdx += 2;
    } else {
      origIdx += 1;
    }
    normIdx += 1;
  }
  return origIdx;
}

function findTableSpanInTokens(
  normText: string,
  tokens: readonly Token[],
  rangeStart: number,
  rangeEnd: number,
  targetIndex: number,
  state: { count: number },
): { start: number; end: number } | null {
  let cursor = rangeStart;
  for (const token of tokens) {
    const raw = String(token.raw ?? "");
    if (!raw) continue;
    const matchPos = normText.indexOf(raw, cursor);
    const tokenStart = matchPos !== -1 && matchPos < rangeEnd ? matchPos : cursor;
    const tokenEnd = Math.min(rangeEnd, tokenStart + raw.length);

    if (token.type === "table") {
      const coreRaw = raw.replace(/\n+$/, "");
      if (state.count === targetIndex) {
        return { start: tokenStart, end: tokenStart + coreRaw.length };
      }
      state.count += 1;
      cursor = tokenEnd;
      continue;
    }

    if (token.type === "code") {
      cursor = tokenEnd;
      continue;
    }

    if (token.type === "html") {
      const wholeMatch = DETAILS_WHOLE_RE.exec(raw.trim());
      if (wholeMatch?.[1]) {
        const innerOffset = raw.indexOf(wholeMatch[1]);
        if (innerOffset !== -1) {
          const innerStart = tokenStart + innerOffset;
          const innerEnd = innerStart + wholeMatch[1].length;
          const innerTokens = lexNote({ type: "markdown", text: wholeMatch[1] });
          const found = findTableSpanInTokens(normText, innerTokens, innerStart, innerEnd, targetIndex, state);
          if (found) return found;
        }
      }
      cursor = tokenEnd;
      continue;
    }

    if (token.type === "list" && "items" in token && Array.isArray(token.items)) {
      let itemCursor = tokenStart;
      for (const item of token.items as Array<{ raw?: string; tokens?: Token[] }>) {
        const itemRaw = String(item.raw ?? "");
        const itemPos = itemRaw ? normText.indexOf(itemRaw, itemCursor) : itemCursor;
        const itemStart = itemPos !== -1 && itemPos < tokenEnd ? itemPos : itemCursor;
        const itemEnd = itemRaw ? Math.min(tokenEnd, itemStart + itemRaw.length) : tokenEnd;
        if (item.tokens?.length) {
          const found = findTableSpanInTokens(normText, item.tokens, itemStart, itemEnd, targetIndex, state);
          if (found) return found;
        }
        itemCursor = itemEnd;
      }
      cursor = tokenEnd;
      continue;
    }

    if (token.type === "blockquote" && "tokens" in token && Array.isArray(token.tokens)) {
      const nestedCount = countTablesInTokens(token.tokens as Token[]);
      if (state.count + nestedCount > targetIndex) {
        return null;
      }
      state.count += nestedCount;
      cursor = tokenEnd;
      continue;
    }

    cursor = tokenEnd;
  }
  return null;
}

/**
 * Replaces the `tableIndex`-th GFM table block (in source/render order) in `text`
 * with `nextTableMarkdown`, preserving surrounding content, code fences, trailing blank lines, and line endings.
 */
export function replaceMarkdownTable(
  text: string,
  tableIndex: number,
  nextTableMarkdown: string,
): string {
  if (!Number.isInteger(tableIndex) || tableIndex < 0) return text;
  const usesCrlf = text.includes("\r\n");
  const normText = usesCrlf ? text.replace(/\r\n/g, "\n") : text;
  const tokens = lexNote({ type: "markdown", text: normText });
  const span = findTableSpanInTokens(normText, tokens, 0, normText.length, tableIndex, { count: 0 });
  if (!span) return text;

  const cleanReplacement = nextTableMarkdown.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const origStart = usesCrlf ? mapNormalizedOffset(text, span.start) : span.start;
  const origEnd = usesCrlf ? mapNormalizedOffset(text, span.end) : span.end;
  const finalReplacement = usesCrlf ? cleanReplacement.replace(/\n/g, "\r\n") : cleanReplacement;
  return `${text.slice(0, origStart)}${finalReplacement}${text.slice(origEnd)}`;
}
