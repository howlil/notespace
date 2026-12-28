import { Marked, type Token, type Tokens } from "marked";
import {
  emptyNoteDocument,
  ensureUniqueBlockIds,
  generateBlockId,
  isLegacyMarkdownNoteDocument,
  isNoteDocumentV2,
  isSafeNoteLink,
  isValidNoteBlockId,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  type NoteBlockNode,
  type NoteBlockquoteNode,
  type NoteBookmarkBlockNode,
  type NoteBulletListNode,
  type NoteCalloutTone,
  type NoteCodeBlockNode,
  type NoteDocument,
  type NoteEmbedBlockNode,
  type NoteHeadingNode,
  type NoteHighlightValue,
  type NoteImageBlockNode,
  type NoteInlineNode,
  type NoteListItemNode,
  type NoteListStyle,
  type NoteMark,
  type NoteMathBlockNode,
  type NoteMediaBlockNode,
  type NoteMermaidBlockNode,
  type NoteOrderedListNode,
  type NoteParagraphNode,
  type NoteReferenceNode,
  type NoteTableCellAttrs,
  type NoteTableCellNode,
  type NoteTableHeaderNode,
  type NoteTableNode,
  type NoteTableRowNode,
  type NoteTaskItemNode,
  type NoteTaskListNode,
  type NoteTextAlign,
  type NoteTextColorValue,
  type NoteTextNode,
  type NoteToggleNode,
} from "../../../../entities/note.ts";
import {
  parseFileAttachmentLink,
  parseInlinePdfCardLink,
  parseMediaLink,
  parseYouTubeVideoId,
  withMediaWidth,
} from "./note-media.ts";

/**
 * Documented conversion policy between Canonical Doc JSON v2 and Markdown export/import.
 * Lossy-by-design presentation attributes are recorded explicitly so callers and docs agree.
 */
export const MARKDOWN_EXPORT_POLICY = {
  version: 2,
  losslessBlocks: [
    "paragraph",
    "heading",
    "bulletList",
    "orderedList",
    "taskList",
    "toggle",
    "blockquote",
    "horizontalRule",
    "codeBlock",
    "mathBlock",
    "mermaidBlock",
    "imageBlock",
    "mediaBlock",
    "embedBlock",
  ],
  losslessInline: ["text", "hardBreak", "inlineMath", "noteReference"],
  losslessMarks: ["bold", "italic", "underline", "strike", "code", "textColor", "highlight", "link"],
  htmlEncodedSyntax: {
    underline: "<u>...</u>",
    highlight: '<mark data-tone="...">...</mark>',
    textColor: '<span data-color="...">...</span>',
    toggle: "<details[ open]><summary>[#.. ]...</summary>...</details>",
    tableColspan: "<< sentinel cell",
  },
  lossyByDesign: {
    table: "GFM pipe tables preserve colspan via `<<` sentinel and column textAlign; rowspan is expanded into non-destructive cell slots and cell backgroundColor/colwidth/headerColumn are omitted in plain Markdown.",
    blockStyling: "Block-level bgColor, textColor, and paragraph textAlign are editor presentation attributes omitted in plain Markdown.",
    codeBlockWrap: "Soft-wrap preference (`wrap`) is omitted in fenced Markdown.",
    mermaidViewMode: "Mermaid `viewMode` (`preview`|`split`|`code`) is an editor view preference omitted in ```mermaid fences.",
    bookmarkBlock: "Exported as `[title](url)` with optional description line; siteName metadata is omitted.",
  },
} as const;

export type MarkdownExportOptions = {
  includeBlockIds?: boolean;
  referencedBlockIds?: ReadonlySet<string>;
};

export type MarkdownImportOptions = {
  generateId?: () => string;
};

type GenericToken = Tokens.Generic;

type StyledOrderedListItemToken = {
  tokens: Token[];
};

type StyledOrderedListToken = {
  type: "styledOrderedList";
  raw: string;
  listStyle: "lower-alpha" | "lower-roman";
  start: number;
  items: StyledOrderedListItemToken[];
};

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

function decodeEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (match, dec?: string, hex?: string, named?: string) => {
    try {
      if (dec) return String.fromCodePoint(Number.parseInt(dec, 10));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    } catch {
      return match;
    }
    return named && named in NAMED_ENTITIES ? NAMED_ENTITIES[named] : match;
  });
}

const CALLOUT_TONES: ReadonlySet<string> = new Set(["note", "info", "tip", "warning", "danger"]);
const HIGHLIGHT_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);

function parseHighlightTone(value: string | undefined): NoteHighlightValue {
  if (value && HIGHLIGHT_SET.has(value)) return value as NoteHighlightValue;
  return normalizeNoteHexColor(value) ?? "yellow";
}

function parseTextColorTone(value: string | undefined): NoteTextColorValue | null {
  if (value && TEXT_COLOR_SET.has(value)) return value as NoteTextColorValue;
  return normalizeNoteHexColor(value);
}

const ROMAN_VALUES: Readonly<Record<string, number>> = {
  i: 1,
  v: 5,
  x: 10,
  l: 50,
  c: 100,
  d: 500,
  m: 1000,
};

const ROMAN_PAIRS: ReadonlyArray<[number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function intToLowerRoman(num: number): string {
  const n = Math.max(1, Math.min(3999, Math.floor(num)));
  let remaining = n;
  let out = "";
  for (const [value, symbol] of ROMAN_PAIRS) {
    while (remaining >= value) {
      out += symbol;
      remaining -= value;
    }
  }
  return out;
}

function lowerRomanToInt(raw: string): number | null {
  if (!/^[ivxlcdm]+$/.test(raw)) return null;
  let total = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const curr = ROMAN_VALUES[raw[i]];
    const next = i + 1 < raw.length ? ROMAN_VALUES[raw[i + 1]] : 0;
    if (!curr) return null;
    total += curr < next ? -curr : curr;
  }
  if (total <= 0 || total > 3999) return null;
  return intToLowerRoman(total) === raw ? total : null;
}

function intToLowerAlpha(num: number): string {
  let n = Math.max(1, Math.floor(num));
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

const STYLED_LIST_ITEM_START_RE = /^([a-z]|[ivxlcdm]+)([.)])[ \t]+(.*)$/;

function classifyStyledListMarkers(markers: string[]): { listStyle: "lower-alpha" | "lower-roman"; start: number } | null {
  if (markers.length === 0) return null;
  const first = markers[0];
  const romanNums = markers.map(lowerRomanToInt);
  const allRoman = romanNums.every((n): n is number => n !== null);
  const hasMultiCharRoman = markers.some((m) => m.length > 1);
  if (allRoman && (hasMultiCharRoman || first === "i")) {
    // Verify it isn't actually an alpha sequence like `c.`, `d.` (which aren't sequential roman anyway)
    const sequentialRoman = romanNums.length === 1 || romanNums[1] === romanNums[0] + 1;
    if (sequentialRoman || hasMultiCharRoman) {
      return { listStyle: "lower-roman", start: romanNums[0] };
    }
  }
  if (markers.every((m) => /^[a-z]$/.test(m))) {
    return { listStyle: "lower-alpha", start: first.charCodeAt(0) - 96 };
  }
  return null;
}

const blockMathExtension = {
  name: "blockMath",
  level: "block" as const,
  start(src: string) {
    return src.indexOf("$$");
  },
  tokenizer(src: string) {
    const multi = /^\$\$[ \t]*\n([\s\S]+?)\n[ \t]*\$\$[ \t]*(?:\n|$)/.exec(src);
    if (multi) {
      return { type: "blockMath", raw: multi[0], text: multi[1].trim() };
    }
    const single = /^\$\$[ \t]*([^\n$]+?)[ \t]*\$\$[ \t]*(?:\n|$)/.exec(src);
    if (single) {
      return { type: "blockMath", raw: single[0], text: single[1].trim() };
    }
    return undefined;
  },
};

const inlineMathExtension = {
  name: "inlineMath",
  level: "inline" as const,
  start(src: string) {
    return src.indexOf("$");
  },
  tokenizer(src: string) {
    const match = /^\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/.exec(src);
    return match ? { type: "inlineMath", raw: match[0], text: match[1] } : undefined;
  },
};

const styledOrderedListExtension = {
  name: "styledOrderedList",
  level: "block" as const,
  start(src: string) {
    const match = /(?:^|\n)([a-z]|[ivxlcdm]+)[.)][ \t]+/.exec(src);
    if (!match) return -1;
    return match.index + (match[0].startsWith("\n") ? 1 : 0);
  },
  tokenizer(this: { lexer: { blockTokens: (src: string, tokens?: Token[]) => Token[] } }, src: string) {
    const readLineAt = (pos: number): { text: string; nextPos: number; hasNewline: boolean } => {
      const nl = src.indexOf("\n", pos);
      if (nl === -1) return { text: src.slice(pos), nextPos: src.length, hasNewline: false };
      return { text: src.slice(pos, nl), nextPos: nl + 1, hasNewline: true };
    };

    const firstLineInfo = readLineAt(0);
    const firstMatch = STYLED_LIST_ITEM_START_RE.exec(firstLineInfo.text);
    if (!firstMatch) return undefined;
    const delimiter = firstMatch[2];

    const markers: string[] = [];
    const itemBodies: string[] = [];
    let offset = 0;

    while (offset < src.length) {
      const lineInfo = readLineAt(offset);
      const match = STYLED_LIST_ITEM_START_RE.exec(lineInfo.text);
      if (!match || match[2] !== delimiter) break;

      const marker = match[1];
      const indent = marker.length + 2;
      const bodyLines: string[] = [match[3]];
      offset = lineInfo.nextPos;

      let continueOuter = true;
      while (offset < src.length) {
        const nextInfo = readLineAt(offset);
        const nextLine = nextInfo.text;
        if (nextLine.trim() === "") {
          // Peek ahead to see if an indented continuation or a consecutive loose list item follows
          const peekInfo = nextInfo.nextPos < src.length ? readLineAt(nextInfo.nextPos) : null;
          const peek = peekInfo?.text;
          if (peek !== undefined && /^[ \t]{2,}/.test(peek)) {
            bodyLines.push("");
            offset = nextInfo.nextPos;
            continue;
          }
          const peekItem = peek !== undefined ? STYLED_LIST_ITEM_START_RE.exec(peek) : null;
          if (peekItem && peekItem[2] === delimiter) {
            const nextMarker = peekItem[1];
            const prevMarker = marker;
            const prevRoman = lowerRomanToInt(prevMarker);
            const nextRoman = lowerRomanToInt(nextMarker);
            const consecutiveRoman = prevRoman !== null && nextRoman !== null && nextRoman === prevRoman + 1;
            const consecutiveAlpha = prevMarker.length === 1 && nextMarker.length === 1
              && nextMarker.charCodeAt(0) === prevMarker.charCodeAt(0) + 1;
            if ((consecutiveRoman || consecutiveAlpha) && classifyStyledListMarkers([...markers, nextMarker])) {
              offset = nextInfo.nextPos;
              break;
            }
          }
          continueOuter = false;
          break;
        }
        const nextItem = STYLED_LIST_ITEM_START_RE.exec(nextLine);
        if (nextItem && nextItem[2] === delimiter) break;
        if (/^[ \t]{2,}/.test(nextLine)) {
          bodyLines.push(nextLine.slice(Math.min(indent, nextLine.search(/\S|$/))));
          offset = nextInfo.nextPos;
          continue;
        }
        continueOuter = false;
        break;
      }

      markers.push(marker);
      itemBodies.push(bodyLines.join("\n"));
      if (!continueOuter) break;
    }

    const classified = classifyStyledListMarkers(markers);
    if (!classified) return undefined;

    const raw = src.slice(0, offset);

    const items: StyledOrderedListItemToken[] = itemBodies.map((body) => ({
      tokens: this.lexer.blockTokens(body, []),
    }));

    return {
      type: "styledOrderedList",
      raw,
      listStyle: classified.listStyle,
      start: classified.start,
      items,
    };
  },
};

const codecMarked = new Marked({
  gfm: true,
  extensions: [blockMathExtension, inlineMathExtension, styledOrderedListExtension],
});

type InlineTag = { name: "u" | "mark" | "span" | "br"; closing: boolean; value?: string };

function parseInlineTag(raw: string): InlineTag | null {
  const match = /^<(\/)?(u|mark|span|br)(?:\s+data-(?:tone|color)="([^"<>]{0,32})")?\s*\/?>$/i.exec(raw.trim());
  if (!match) return null;
  const name = match[2].toLowerCase() as InlineTag["name"];
  if (match[3] !== undefined && name !== "mark" && name !== "span") return null;
  return { name, closing: Boolean(match[1]), ...(match[3] !== undefined ? { value: match[3] } : {}) };
}

function marksEqual(a: readonly NoteMark[] | undefined, b: readonly NoteMark[] | undefined): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  if (lenA === 0) return true;
  for (let i = 0; i < lenA; i += 1) {
    const ma = a![i];
    const mb = b![i];
    if (ma.type !== mb.type) return false;
    if ("attrs" in ma && "attrs" in mb) {
      if (JSON.stringify(ma.attrs) !== JSON.stringify(mb.attrs)) return false;
    }
  }
  return true;
}

function appendInlineNode(out: NoteInlineNode[], node: NoteInlineNode): void {
  if (node.type === "text") {
    if (!node.text) return;
    const prev = out.at(-1);
    if (prev && prev.type === "text" && marksEqual(prev.marks, node.marks)) {
      prev.text += node.text;
      return;
    }
  }
  out.push(node);
}

function withMark(marks: readonly NoteMark[], next: NoteMark): NoteMark[] {
  const filtered = marks.filter((m) => m.type !== next.type);
  return [...filtered, next];
}

type ParsedInternalRoute =
  | { kind: "date"; targetId: string; date: string }
  | { kind: "block"; targetId: string; targetBlockId: string; timestamp?: string }
  | { kind: "note"; targetId: string; timestamp?: string }
  | { kind: "workspace"; targetId: string };

export function parseInternalNoteHref(href: string): ParsedInternalRoute | null {
  const trimmed = href.trim();
  if (!trimmed.startsWith("/")) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, "http://notespace.local");
  } catch {
    return null;
  }
  if (parsed.origin !== "http://notespace.local") return null;

  const cardMatch = /^\/cards\/([^/]+)$/i.exec(parsed.pathname);
  if (cardMatch) {
    let targetId: string;
    try {
      targetId = decodeURIComponent(cardMatch[1]).trim();
    } catch {
      return null;
    }
    if (!targetId) return null;
    const journalDate = parsed.searchParams.get("journalDate")?.trim();
    if (journalDate && /^\d{4}-\d{2}-\d{2}$/.test(journalDate)) {
      return { kind: "date", targetId, date: journalDate };
    }
    const blockId = parsed.searchParams.get("blockId")?.trim();
    const timestamp = parsed.searchParams.get("t")?.trim() || undefined;
    if (blockId && isValidNoteBlockId(blockId)) {
      return { kind: "block", targetId, targetBlockId: blockId, ...(timestamp ? { timestamp } : {}) };
    }
    return { kind: "note", targetId, ...(timestamp ? { timestamp } : {}) };
  }

  const wsMatch = /^\/workspaces\/([^/]+)$/i.exec(parsed.pathname);
  if (wsMatch) {
    let wsId: string;
    try {
      wsId = decodeURIComponent(wsMatch[1]).trim();
    } catch {
      return null;
    }
    if (!wsId) return null;
    const noteId = parsed.searchParams.get("noteId")?.trim();
    if (noteId) {
      const journalDate = parsed.searchParams.get("journalDate")?.trim();
      if (journalDate && /^\d{4}-\d{2}-\d{2}$/.test(journalDate)) {
        return { kind: "date", targetId: noteId, date: journalDate };
      }
      const blockId = parsed.searchParams.get("blockId")?.trim();
      const timestamp = parsed.searchParams.get("t")?.trim() || undefined;
      if (blockId && isValidNoteBlockId(blockId)) {
        return { kind: "block", targetId: noteId, targetBlockId: blockId, ...(timestamp ? { timestamp } : {}) };
      }
      return { kind: "note", targetId: noteId, ...(timestamp ? { timestamp } : {}) };
    }
    return { kind: "workspace", targetId: wsId };
  }

  return null;
}

function tokenPlainLabel(tokens: readonly Token[] | undefined, fallback: string): string {
  if (!tokens || tokens.length === 0) return decodeEntities(fallback);
  let out = "";
  for (const token of tokens as GenericToken[]) {
    if (token.type === "text") {
      out += token.tokens?.length ? tokenPlainLabel(token.tokens, "") : decodeEntities(String(token.text ?? ""));
    } else if (token.type === "escape" || token.type === "codespan" || token.type === "inlineMath") {
      out += String(token.text ?? "");
    } else if (token.tokens) {
      out += tokenPlainLabel(token.tokens, "");
    } else if (typeof token.text === "string") {
      out += decodeEntities(token.text);
    }
  }
  return out || decodeEntities(fallback);
}

function parseInlineTokens(tokens: readonly Token[] | undefined, inheritedMarks: readonly NoteMark[] = []): NoteInlineNode[] {
  if (!tokens || tokens.length === 0) return [];
  const out: NoteInlineNode[] = [];
  const htmlMarks: NoteMark[] = [];

  const currentMarks = (): NoteMark[] => {
    const merged: NoteMark[] = [...inheritedMarks];
    for (const mark of htmlMarks) {
      const idx = merged.findIndex((m) => m.type === mark.type);
      if (idx >= 0) merged[idx] = mark;
      else merged.push(mark);
    }
    return merged;
  };

  for (const rawToken of tokens) {
    const token = rawToken as GenericToken;
    switch (token.type) {
      case "text": {
        if (Array.isArray(token.tokens) && token.tokens.length > 0) {
          for (const child of parseInlineTokens(token.tokens, currentMarks())) {
            appendInlineNode(out, child);
          }
        } else {
          const text = decodeEntities(String(token.text ?? ""));
          const marks = currentMarks();
          appendInlineNode(out, { type: "text", text, ...(marks.length ? { marks } : {}) });
        }
        break;
      }
      case "escape": {
        const text = String(token.text ?? "");
        const marks = currentMarks();
        appendInlineNode(out, { type: "text", text, ...(marks.length ? { marks } : {}) });
        break;
      }
      case "codespan": {
        const text = String(token.text ?? "");
        const marks = withMark(currentMarks(), { type: "code" });
        appendInlineNode(out, { type: "text", text, marks });
        break;
      }
      case "strong": {
        const marks = withMark(currentMarks(), { type: "bold" });
        for (const child of parseInlineTokens(token.tokens, marks)) {
          appendInlineNode(out, child);
        }
        break;
      }
      case "em": {
        const marks = withMark(currentMarks(), { type: "italic" });
        for (const child of parseInlineTokens(token.tokens, marks)) {
          appendInlineNode(out, child);
        }
        break;
      }
      case "del": {
        const marks = withMark(currentMarks(), { type: "strike" });
        for (const child of parseInlineTokens(token.tokens, marks)) {
          appendInlineNode(out, child);
        }
        break;
      }
      case "br": {
        appendInlineNode(out, { type: "hardBreak" });
        break;
      }
      case "inlineMath": {
        appendInlineNode(out, { type: "inlineMath", attrs: { latex: String(token.text ?? "") } });
        break;
      }
      case "html": {
        const tag = parseInlineTag(String(token.raw ?? ""));
        if (!tag) {
          const marks = currentMarks();
          appendInlineNode(out, { type: "text", text: String(token.raw ?? ""), ...(marks.length ? { marks } : {}) });
        } else if (tag.name === "br") {
          appendInlineNode(out, { type: "hardBreak" });
        } else if (tag.closing) {
          const targetType = tag.name === "u" ? "underline" : tag.name === "mark" ? "highlight" : "textColor";
          for (let i = htmlMarks.length - 1; i >= 0; i -= 1) {
            if (htmlMarks[i].type === targetType) {
              htmlMarks.splice(i, 1);
              break;
            }
          }
        } else if (tag.name === "u") {
          htmlMarks.push({ type: "underline" });
        } else if (tag.name === "mark") {
          htmlMarks.push({ type: "highlight", attrs: { tone: parseHighlightTone(tag.value) } });
        } else if (tag.name === "span") {
          const color = parseTextColorTone(tag.value);
          if (color) htmlMarks.push({ type: "textColor", attrs: { color } });
        }
        break;
      }
      case "link": {
        const href = String(token.href ?? "").trim();
        const internal = parseInternalNoteHref(href);
        if (internal) {
          const label = tokenPlainLabel(token.tokens, String(token.text ?? ""));
          const refNode: NoteReferenceNode = internal.kind === "date"
            ? {
                type: "noteReference",
                attrs: {
                  targetType: "date",
                  targetId: internal.targetId,
                  date: internal.date,
                  ...(label ? { label } : {}),
                },
              }
            : internal.kind === "block"
              ? {
                  type: "noteReference",
                  attrs: {
                    targetType: "block",
                    targetId: internal.targetId,
                    targetBlockId: internal.targetBlockId,
                    ...(label ? { label } : {}),
                    ...(internal.timestamp ? { timestamp: internal.timestamp } : {}),
                  },
                }
              : internal.kind === "workspace"
                ? {
                    type: "noteReference",
                    attrs: {
                      targetType: "workspace",
                      targetId: internal.targetId,
                      ...(label ? { label } : {}),
                    },
                  }
                : {
                    type: "noteReference",
                    attrs: {
                      targetType: "note",
                      targetId: internal.targetId,
                      ...(label ? { label } : {}),
                      ...(internal.timestamp ? { timestamp: internal.timestamp } : {}),
                    },
                  };
          appendInlineNode(out, refNode);
          break;
        }
        const safe = isSafeNoteLink(href);
        const marks = safe ? withMark(currentMarks(), { type: "link", attrs: { href } }) : currentMarks();
        if (Array.isArray(token.tokens) && token.tokens.length > 0) {
          for (const child of parseInlineTokens(token.tokens, marks)) {
            appendInlineNode(out, child);
          }
        } else {
          const text = decodeEntities(String(token.text ?? href));
          appendInlineNode(out, { type: "text", text, ...(marks.length ? { marks } : {}) });
        }
        break;
      }
      case "image": {
        const text = decodeEntities(String(token.text ?? ""));
        if (text) {
          const marks = currentMarks();
          appendInlineNode(out, { type: "text", text, ...(marks.length ? { marks } : {}) });
        }
        break;
      }
      default: {
        if (Array.isArray(token.tokens) && token.tokens.length > 0) {
          for (const child of parseInlineTokens(token.tokens, currentMarks())) {
            appendInlineNode(out, child);
          }
        } else if (typeof token.text === "string" && token.text.length > 0) {
          const marks = currentMarks();
          appendInlineNode(out, { type: "text", text: decodeEntities(token.text), ...(marks.length ? { marks } : {}) });
        }
        break;
      }
    }
  }

  return out;
}

const BLOCK_ID_MARKER_RE = /(^|\s)\^([A-Za-z0-9_-]{1,128})$/;

function extractTrailingBlockIdFromTokens(tokens: readonly Token[] | undefined): {
  tokens: Token[];
  blockId?: string;
  solo: boolean;
} {
  if (!tokens || tokens.length === 0) return { tokens: [], solo: false };
  const last = tokens[tokens.length - 1] as GenericToken;
  if (last.type !== "text") return { tokens: [...tokens], solo: false };
  const rawText = String(last.text ?? "");
  const match = BLOCK_ID_MARKER_RE.exec(rawText);
  if (!match) return { tokens: [...tokens], solo: false };
  const stripped = rawText.slice(0, match.index);
  const nextTokens = [
    ...tokens.slice(0, -1),
    ...(stripped.trim() || stripped.length > 0 && tokens.length > 1
      ? [{ ...last, text: stripped, raw: stripped, tokens: undefined } as Token]
      : []),
  ];
  const solo = nextTokens.length === 0 || nextTokens.every((t) => (t as GenericToken).type === "text" && String((t as GenericToken).text ?? "").trim() === "");
  return { tokens: solo ? [] : nextTokens, blockId: match[2], solo };
}

function extractAssetIdFromSrc(src: string): string | undefined {
  const match = /^\/api\/workspaces\/[^/?#\s]+\/assets\/([^/?#\s]+)/.exec(src.trim());
  return match?.[1];
}

function extractWidthFromSrc(src: string): number | undefined {
  const hashIdx = src.indexOf("#");
  if (hashIdx === -1) return undefined;
  const match = /(?:^|&)w=(\d+)(?:&|$)/i.exec(src.slice(hashIdx + 1));
  if (!match) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function stripWidthFragment(src: string): string {
  const hashIdx = src.indexOf("#");
  if (hashIdx === -1) return src;
  const base = src.slice(0, hashIdx);
  const parts = src.slice(hashIdx + 1).split("&").filter((p) => p && !/^w=\d+$/i.test(p));
  return parts.length ? `${base}#${parts.join("&")}` : base;
}

function tryPromoteStandaloneParagraph(
  tokens: readonly Token[],
  blockId: string,
): NoteBlockNode | null {
  if (tokens.length !== 1) return null;
  const sole = tokens[0] as GenericToken;

  if (sole.type === "image") {
    const href = String(sole.href ?? "").trim();
    const label = decodeEntities(String(sole.text ?? "")).trim();
    const caption = sole.title ? decodeEntities(String(sole.title)).trim() : undefined;

    const internal = parseInternalNoteHref(href);
    if (internal && (internal.kind === "note" || internal.kind === "block")) {
      const embed: NoteEmbedBlockNode = {
        type: "embedBlock",
        attrs: {
          blockId,
          targetType: internal.kind === "block" ? "block" : "note",
          targetNoteId: internal.targetId,
          ...(internal.kind === "block" ? { targetBlockId: internal.targetBlockId } : {}),
          ...(label ? { label } : {}),
        },
      };
      return embed;
    }

    const width = extractWidthFromSrc(href);
    const cleanSrc = width !== undefined ? stripWidthFragment(href) : href;
    const assetId = extractAssetIdFromSrc(cleanSrc);
    const img: NoteImageBlockNode = {
      type: "imageBlock",
      attrs: {
        blockId,
        src: cleanSrc,
        ...(label ? { alt: label } : {}),
        ...(caption ? { caption } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(assetId ? { assetId } : {}),
      },
    };
    return img;
  }

  if (sole.type === "link") {
    const href = String(sole.href ?? "").trim();
    const label = tokenPlainLabel(sole.tokens, String(sole.text ?? "")).trim();

    const pdfCard = parseInlinePdfCardLink(label, href);
    if (pdfCard) {
      const media: NoteMediaBlockNode = {
        type: "mediaBlock",
        attrs: {
          blockId,
          mediaType: "pdf",
          src: href,
          title: pdfCard.title,
          noteId: pdfCard.noteId,
        },
      };
      return media;
    }

    const fileAttach = parseFileAttachmentLink(label, href);
    if (fileAttach) {
      const assetId = extractAssetIdFromSrc(fileAttach.src);
      const media: NoteMediaBlockNode = {
        type: "mediaBlock",
        attrs: {
          blockId,
          mediaType: "file",
          src: fileAttach.src,
          title: fileAttach.title,
          ...(assetId ? { assetId } : {}),
        },
      };
      return media;
    }

    const bookmarkMatch = /^bookmark:\s*(.*)$/i.exec(label);
    if (bookmarkMatch && isSafeNoteLink(href)) {
      const bookmark: NoteBookmarkBlockNode = {
        type: "bookmarkBlock",
        attrs: {
          blockId,
          url: href,
          ...(bookmarkMatch[1].trim() ? { title: bookmarkMatch[1].trim() } : {}),
        },
      };
      return bookmark;
    }

    const embedMatch = /^embed:\s*(.*)$/i.exec(label);
    if (embedMatch && isSafeNoteLink(href)) {
      const width = extractWidthFromSrc(href);
      const cleanSrc = width !== undefined ? stripWidthFragment(href) : href;
      const media: NoteMediaBlockNode = {
        type: "mediaBlock",
        attrs: {
          blockId,
          mediaType: "embed",
          src: cleanSrc,
          ...(embedMatch[1].trim() ? { title: embedMatch[1].trim() } : {}),
          ...(width !== undefined ? { width } : {}),
        },
      };
      return media;
    }

    const mediaItem = parseMediaLink(label, href);
    if (mediaItem) {
      const width = mediaItem.widthPx ?? extractWidthFromSrc(mediaItem.src);
      const cleanSrc = width !== undefined ? stripWidthFragment(mediaItem.src) : mediaItem.src;
      const assetId = extractAssetIdFromSrc(cleanSrc);
      const mediaType: NoteMediaBlockNode["attrs"]["mediaType"] =
        mediaItem.mediaType === "youtube" ? "embed" : mediaItem.mediaType;
      const media: NoteMediaBlockNode = {
        type: "mediaBlock",
        attrs: {
          blockId,
          mediaType,
          src: cleanSrc,
          ...(mediaItem.label ? { title: mediaItem.label } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(assetId ? { assetId } : {}),
        },
      };
      return media;
    }
  }

  return null;
}

const DETAILS_OPEN_RE = /^<details(\s+open)?>\s*<summary>([\s\S]*?)<\/summary>\s*$/i;
const DETAILS_WHOLE_RE = /^<details(\s+open)?>\s*<summary>([\s\S]*?)<\/summary>\s*([\s\S]*?)\s*<\/details>\s*$/i;
const DETAILS_CLOSE_RE = /^\s*<\/details>\s*$/i;

function parseDetailsSummary(rawSummary: string): {
  summaryInline: NoteInlineNode[];
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
} {
  const trimmed = rawSummary.trim();
  const headingMatch = /^(#{1,6})\s+([\s\S]*)$/.exec(trimmed);
  const headingLevel = headingMatch ? (headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6) : undefined;
  const contentText = headingMatch ? headingMatch[2].trim() : trimmed;
  const inlineTokens = contentText ? codecMarked.Lexer.lexInline(contentText) : [];
  return {
    summaryInline: parseInlineTokens(inlineTokens),
    ...(headingLevel ? { headingLevel } : {}),
  };
}

type DetailsFrame = {
  open: boolean;
  summaryInline: NoteInlineNode[];
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  blocks: NoteBlockNode[];
};

function convertTableToken(token: Tokens.Table, genId: () => string): NoteTableNode {
  const convertRow = (
    cells: Tokens.TableCell[],
    isHeader: boolean,
  ): NoteTableRowNode => {
    const outCells: Array<NoteTableHeaderNode | NoteTableCellNode> = [];
    for (let colIdx = 0; colIdx < cells.length; colIdx += 1) {
      const cell = cells[colIdx];
      const rawText = String(cell.text ?? "").trim();
      if (rawText === "<<" && outCells.length > 0) {
        const prev = outCells[outCells.length - 1];
        const prevSpan = prev.attrs?.colspan ?? 1;
        prev.attrs = { ...(prev.attrs ?? {}), colspan: prevSpan + 1 };
        continue;
      }
      const align = (token.align?.[colIdx] ?? cell.align ?? null) as NoteTextAlign | null;
      const inline = parseInlineTokens(cell.tokens);
      const paragraph: NoteParagraphNode = {
        type: "paragraph",
        attrs: { blockId: genId() },
        ...(inline.length ? { content: inline } : {}),
      };
      const attrs: NoteTableCellAttrs | undefined = align ? { textAlign: align } : undefined;
      if (isHeader) {
        outCells.push({ type: "tableHeader", ...(attrs ? { attrs } : {}), content: [paragraph] });
      } else {
        outCells.push({ type: "tableCell", ...(attrs ? { attrs } : {}), content: [paragraph] });
      }
    }
    return { type: "tableRow", content: outCells };
  };

  const rows: NoteTableRowNode[] = [];
  if (Array.isArray(token.header) && token.header.length > 0) {
    rows.push(convertRow(token.header, true));
  }
  for (const row of token.rows ?? []) {
    rows.push(convertRow(row, false));
  }

  return {
    type: "table",
    attrs: { blockId: genId() },
    content: rows,
  };
}

function convertListItemChildren(
  tokens: readonly Token[],
  genId: () => string,
  explicitSet: WeakSet<NoteBlockNode>,
): NoteBlockNode[] {
  const filtered = tokens.filter((t) => t.type !== "checkbox");
  const blocks = convertBlockTokens(filtered, genId, explicitSet);
  if (blocks.length === 0) {
    return [{ type: "paragraph", attrs: { blockId: genId() } }];
  }
  return blocks;
}

function convertBlockTokens(
  tokens: readonly Token[],
  genId: () => string,
  explicitIds?: WeakSet<NoteBlockNode>,
): NoteBlockNode[] {
  const explicitSet = explicitIds ?? new WeakSet<NoteBlockNode>();
  const out: NoteBlockNode[] = [];
  const stack: DetailsFrame[] = [];
  const sink = (): NoteBlockNode[] => stack.at(-1)?.blocks ?? out;

  const closeDetails = () => {
    const frame = stack.pop();
    if (!frame) return;
    const bodyBlocks = frame.blocks.length > 0
      ? frame.blocks
      : [{ type: "paragraph" as const, attrs: { blockId: genId() } }];
    const toggle: NoteToggleNode = {
      type: "toggle",
      attrs: {
        blockId: genId(),
        open: frame.open,
        ...(frame.headingLevel ? { headingLevel: frame.headingLevel } : {}),
      },
      content: [
        { type: "toggleSummary", ...(frame.summaryInline.length ? { content: frame.summaryInline } : {}) },
        { type: "toggleContent", content: bodyBlocks },
      ],
    };
    sink().push(toggle);
  };

  for (const rawToken of tokens) {
    const token = rawToken as GenericToken;
    if (token.type === "space" || token.type === "def") continue;

    if (token.type === "html") {
      const raw = String(token.raw ?? "").trim();
      const whole = DETAILS_WHOLE_RE.exec(raw);
      const opener = DETAILS_OPEN_RE.exec(raw);
      if (whole) {
        const parsed = parseDetailsSummary(whole[2]);
        const innerTokens = whole[3].trim() ? codecMarked.lexer(whole[3]) : [];
        const innerBlocks = convertBlockTokens(innerTokens, genId, explicitSet);
        const toggle: NoteToggleNode = {
          type: "toggle",
          attrs: {
            blockId: genId(),
            open: Boolean(whole[1]),
            ...(parsed.headingLevel ? { headingLevel: parsed.headingLevel } : {}),
          },
          content: [
            { type: "toggleSummary", ...(parsed.summaryInline.length ? { content: parsed.summaryInline } : {}) },
            {
              type: "toggleContent",
              content: innerBlocks.length > 0 ? innerBlocks : [{ type: "paragraph", attrs: { blockId: genId() } }],
            },
          ],
        };
        sink().push(toggle);
      } else if (opener) {
        const parsed = parseDetailsSummary(opener[2]);
        stack.push({
          open: Boolean(opener[1]),
          summaryInline: parsed.summaryInline,
          ...(parsed.headingLevel ? { headingLevel: parsed.headingLevel } : {}),
          blocks: [],
        });
      } else if (DETAILS_CLOSE_RE.test(raw) && stack.length > 0) {
        closeDetails();
      } else if (raw) {
        sink().push({
          type: "paragraph",
          attrs: { blockId: genId() },
          content: [{ type: "text", text: raw }],
        });
      }
      continue;
    }

    if (token.type === "heading") {
      const level = Math.max(1, Math.min(6, Number(token.depth) || 1)) as 1 | 2 | 3 | 4 | 5 | 6;
      const extracted = extractTrailingBlockIdFromTokens(token.tokens);
      const blockId = extracted.blockId ?? genId();
      const inline = parseInlineTokens(extracted.tokens);
      const heading: NoteHeadingNode = {
        type: "heading",
        attrs: { blockId, level },
        ...(inline.length ? { content: inline } : {}),
      };
      if (extracted.blockId) explicitSet.add(heading);
      sink().push(heading);
      continue;
    }

    if (token.type === "paragraph" || token.type === "text") {
      const inlineSource = Array.isArray(token.tokens) && token.tokens.length > 0
        ? token.tokens
        : [{ type: "text", raw: String(token.text ?? ""), text: String(token.text ?? "") } as Token];
      const extracted = extractTrailingBlockIdFromTokens(inlineSource);
      if (extracted.solo && extracted.blockId && token.type === "paragraph") {
        const prev = sink().at(-1);
        if (prev) {
          prev.attrs = { ...prev.attrs, blockId: extracted.blockId } as typeof prev.attrs;
          explicitSet.add(prev);
        }
        continue;
      }
      const blockId = extracted.blockId ?? genId();
      const promoted = tryPromoteStandaloneParagraph(extracted.tokens, blockId);
      if (promoted) {
        if (extracted.blockId) explicitSet.add(promoted);
        sink().push(promoted);
        continue;
      }
      const inline = parseInlineTokens(extracted.tokens);
      const paragraph: NoteParagraphNode = {
        type: "paragraph",
        attrs: { blockId },
        ...(inline.length ? { content: inline } : {}),
      };
      if (extracted.blockId) explicitSet.add(paragraph);
      sink().push(paragraph);
      continue;
    }

    if (token.type === "blockquote") {
      const rawText = String(token.text ?? "");
      const calloutMatch = /^\[!([A-Za-z0-9_-]+)\][ \t]*(?:\n|$)/.exec(rawText);
      let calloutTone: NoteCalloutTone | undefined;
      let innerBlocks: NoteBlockNode[];
      if (calloutMatch) {
        const candidate = calloutMatch[1].toLowerCase();
        calloutTone = CALLOUT_TONES.has(candidate) ? (candidate as NoteCalloutTone) : "note";
        const bodyText = rawText.slice(calloutMatch[0].length);
        innerBlocks = bodyText.trim() ? convertBlockTokens(codecMarked.lexer(bodyText), genId, explicitSet) : [];
      } else {
        innerBlocks = convertBlockTokens(token.tokens ?? [], genId, explicitSet);
      }
      const bq: NoteBlockquoteNode = {
        type: "blockquote",
        attrs: {
          blockId: genId(),
          ...(calloutTone ? { calloutTone } : {}),
        },
        content: innerBlocks.length > 0 ? innerBlocks : [{ type: "paragraph", attrs: { blockId: genId() } }],
      };
      sink().push(bq);
      continue;
    }

    if (token.type === "hr") {
      sink().push({ type: "horizontalRule", attrs: { blockId: genId() } });
      continue;
    }

    if (token.type === "code") {
      const lang = String(token.lang ?? "").trim();
      const codeText = String(token.text ?? "");
      if (lang.toLowerCase() === "mermaid") {
        const mermaid: NoteMermaidBlockNode = {
          type: "mermaidBlock",
          attrs: {
            blockId: genId(),
            source: codeText,
            viewMode: "preview",
          },
        };
        sink().push(mermaid);
      } else {
        const codeBlock: NoteCodeBlockNode = {
          type: "codeBlock",
          attrs: {
            blockId: genId(),
            ...(lang ? { language: lang } : {}),
          },
          ...(codeText ? { content: [{ type: "text", text: codeText }] } : {}),
        };
        sink().push(codeBlock);
      }
      continue;
    }

    if (token.type === "blockMath") {
      const math: NoteMathBlockNode = {
        type: "mathBlock",
        attrs: {
          blockId: genId(),
          latex: String(token.text ?? ""),
        },
      };
      sink().push(math);
      continue;
    }

    if (token.type === "table") {
      sink().push(convertTableToken(token as Tokens.Table, genId));
      continue;
    }

    if (token.type === "list") {
      const items = (token.items ?? []) as Tokens.ListItem[];
      const ordered = Boolean(token.ordered);
      const startNum = typeof token.start === "number" ? token.start : Number.parseInt(String(token.start ?? ""), 10);

      // Partition into contiguous runs of task vs non-task items so every taskList has only taskItems.
      let idx = 0;
      while (idx < items.length) {
        const isTaskRun = Boolean(items[idx].task);
        const run: Tokens.ListItem[] = [];
        while (idx < items.length && Boolean(items[idx].task) === isTaskRun) {
          run.push(items[idx]);
          idx += 1;
        }
        if (isTaskRun) {
          const taskItems: NoteTaskItemNode[] = run.map((item) => {
            const inner = convertBlockTokens(item.tokens.filter((c) => c.type !== "checkbox"), genId, explicitSet);
            const children = inner.length > 0 ? inner : [{ type: "paragraph" as const, attrs: { blockId: genId() } }];
            let itemId = genId();
            if (children[0]?.type === "paragraph" && explicitSet.has(children[0])) {
              itemId = children[0].attrs.blockId;
              children[0] = { ...children[0], attrs: { ...children[0].attrs, blockId: genId() } };
            }
            return {
              type: "taskItem",
              attrs: { blockId: itemId, checked: Boolean(item.checked) },
              content: children,
            };
          });
          const taskList: NoteTaskListNode = {
            type: "taskList",
            attrs: { blockId: genId() },
            content: taskItems,
          };
          sink().push(taskList);
        } else {
          const listItems: NoteListItemNode[] = run.map((item) => {
            const children = convertListItemChildren(item.tokens, genId, explicitSet);
            const first = children[0];
            let itemId = genId();
            if (first?.type === "paragraph" && explicitSet.has(first)) {
              itemId = first.attrs.blockId;
              children[0] = { ...first, attrs: { ...first.attrs, blockId: genId() } };
            }
            return {
              type: "listItem",
              attrs: { blockId: itemId },
              content: children,
            };
          });
          if (ordered) {
            const orderedList: NoteOrderedListNode = {
              type: "orderedList",
              attrs: {
                blockId: genId(),
                ...(Number.isFinite(startNum) && startNum !== 1 ? { start: startNum } : {}),
                listStyle: "decimal",
              },
              content: listItems,
            };
            sink().push(orderedList);
          } else {
            const bulletList: NoteBulletListNode = {
              type: "bulletList",
              attrs: { blockId: genId() },
              content: listItems,
            };
            sink().push(bulletList);
          }
        }
      }
      continue;
    }

    if (token.type === "styledOrderedList") {
      const styled = token as unknown as StyledOrderedListToken;
      const listItems: NoteListItemNode[] = styled.items.map((item) => {
        const inner = convertBlockTokens(item.tokens, genId, explicitSet);
        const children = inner.length > 0 ? inner : [{ type: "paragraph" as const, attrs: { blockId: genId() } }];
        let itemId = genId();
        if (children[0]?.type === "paragraph" && explicitSet.has(children[0])) {
          itemId = children[0].attrs.blockId;
          children[0] = { ...children[0], attrs: { ...children[0].attrs, blockId: genId() } };
        }
        return {
          type: "listItem",
          attrs: { blockId: itemId },
          content: children,
        };
      });
      const orderedList: NoteOrderedListNode = {
        type: "orderedList",
        attrs: {
          blockId: genId(),
          ...(styled.start !== 1 ? { start: styled.start } : {}),
          listStyle: styled.listStyle,
        },
        content: listItems,
      };
      sink().push(orderedList);
      continue;
    }
  }

  while (stack.length > 0) closeDetails();
  return out;
}

/** Parses Markdown (CommonMark + GFM + Notespace extensions) into a Canonical Doc JSON v2 document via `marked` AST. */
export function markdownToNoteDocument(
  markdown: string,
  options?: MarkdownImportOptions,
): NoteDocument {
  const genId = options?.generateId ?? generateBlockId;
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (normalized.trim() === "") {
    return emptyNoteDocument(genId());
  }
  const tokens = codecMarked.lexer(normalized);
  const blocks = convertBlockTokens(tokens, genId);
  if (blocks.length === 0) {
    return emptyNoteDocument(genId());
  }
  return ensureUniqueBlockIds({ type: "doc", version: 2, content: blocks }, genId);
}

// ============================================================================
// Doc JSON v2 -> Markdown Serializer
// ============================================================================

function shouldEmitBlockId(blockId: string, options?: MarkdownExportOptions): boolean {
  if (!isValidNoteBlockId(blockId)) return false;
  if (options?.includeBlockIds) return true;
  if (options?.referencedBlockIds?.has(blockId)) return true;
  return false;
}

function wrapInlineCode(text: string): string {
  const matches = text.match(/`+/g);
  const maxRun = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  const fence = "`".repeat(maxRun + 1);
  const needsPad = text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0);
  return needsPad ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function serializeNoteReference(node: NoteReferenceNode): string {
  const { targetType, targetId, targetBlockId, date, label, timestamp } = node.attrs;
  const encodedId = encodeURIComponent(targetId);
  if (targetType === "workspace") {
    return `[${label || targetId}](/workspaces/${encodedId})`;
  }
  if (targetType === "date") {
    const query = date ? `?journalDate=${encodeURIComponent(date)}` : "";
    return `[${label || date || targetId}](/cards/${encodedId}${query})`;
  }
  if (targetType === "block") {
    const params = new URLSearchParams();
    if (targetBlockId) params.set("blockId", targetBlockId);
    if (timestamp) params.set("t", timestamp);
    const qs = params.toString();
    return `[${label || targetId}](/cards/${encodedId}${qs ? `?${qs}` : ""})`;
  }
  const qs = timestamp ? `?t=${encodeURIComponent(timestamp)}` : "";
  return `[${label || targetId}](/cards/${encodedId}${qs})`;
}

function serializeTextNode(node: NoteTextNode, inTableCell: boolean): string {
  const marks = node.marks ?? [];
  const hasCode = marks.some((m) => m.type === "code");
  let out = hasCode ? wrapInlineCode(node.text) : node.text;
  if (inTableCell) {
    out = out.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  }

  for (const mark of marks) {
    switch (mark.type) {
      case "code":
        break;
      case "bold":
        out = `**${out}**`;
        break;
      case "italic":
        out = `*${out}*`;
        break;
      case "strike":
        out = `~~${out}~~`;
        break;
      case "underline":
        out = `<u>${out}</u>`;
        break;
      case "highlight":
        out = `<mark data-tone="${mark.attrs.tone}">${out}</mark>`;
        break;
      case "textColor":
        out = `<span data-color="${mark.attrs.color}">${out}</span>`;
        break;
      case "link":
        out = `[${out}](${mark.attrs.href})`;
        break;
    }
  }
  return out;
}

function serializeInlineNodes(nodes: readonly NoteInlineNode[] | undefined, inTableCell = false): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out += serializeTextNode(node, inTableCell);
        break;
      case "hardBreak":
        out += inTableCell ? "<br>" : "  \n";
        break;
      case "inlineMath":
        out += `$${node.attrs.latex}$`;
        break;
      case "noteReference":
        out += serializeNoteReference(node);
        break;
    }
  }
  return out;
}

function formatOrderedMarker(index: number, start: number, style: NoteListStyle | undefined): string {
  const value = start + index;
  if (style === "lower-alpha") return `${intToLowerAlpha(value)}. `;
  if (style === "lower-roman") return `${intToLowerRoman(value)}. `;
  return `${value}. `;
}

function indentLines(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? `${prefix}${line}` : ""))
    .join("\n");
}

function serializeListItem(
  marker: string,
  children: readonly NoteBlockNode[],
  itemBlockId: string,
  options?: MarkdownExportOptions,
): string {
  const continuationIndent = " ".repeat(marker.length);
  const parts: string[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const serialized = serializeBlock(child, options);
    if (i === 0) {
      const idSuffix = shouldEmitBlockId(itemBlockId, options) && !serialized.endsWith(`^${itemBlockId}`)
        ? ` ^${itemBlockId}`
        : "";
      const lines = serialized.split("\n");
      const firstLine = `${marker}${lines[0] ?? ""}${lines.length === 1 ? idSuffix : ""}`;
      const restLines = lines.slice(1).map((line) => (line ? `${continuationIndent}${line}` : ""));
      if (lines.length > 1 && idSuffix) {
        restLines[restLines.length - 1] += idSuffix;
      }
      parts.push([firstLine, ...restLines].join("\n"));
    } else {
      parts.push(indentLines(serialized, continuationIndent));
    }
  }
  return parts.join("\n");
}

function serializeTableCellBlocks(blocks: readonly NoteBlockNode[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === "paragraph" || block.type === "heading") {
      parts.push(serializeInlineNodes(block.content, true));
    } else {
      parts.push(serializeBlock(block).replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>"));
    }
  }
  return parts.join("<br>").trim();
}

function alignmentSeparator(align: NoteTextAlign | null | undefined): string {
  if (align === "center") return ":---:";
  if (align === "right") return "---:";
  if (align === "left") return ":---";
  return "---";
}

function serializeTable(node: NoteTableNode): string {
  if (node.content.length === 0) return "";

  const expandedRows: string[][] = [];
  const alignments: Array<NoteTextAlign | null> = [];
  // Track remaining rowspan counts per column index
  const activeRowspans: number[] = [];

  for (let rowIdx = 0; rowIdx < node.content.length; rowIdx += 1) {
    const row = node.content[rowIdx];
    const outRow: string[] = [];
    let col = 0;

    const advanceRowspans = () => {
      while ((activeRowspans[col] ?? 0) > 0) {
        outRow.push("");
        activeRowspans[col] -= 1;
        col += 1;
      }
    };

    advanceRowspans();
    for (const cell of row.content) {
      advanceRowspans();
      const colspan = Math.max(1, cell.attrs?.colspan ?? 1);
      const rowspan = Math.max(1, cell.attrs?.rowspan ?? 1);
      const text = serializeTableCellBlocks(cell.content);
      outRow.push(text);
      if (rowIdx === 0) {
        alignments[col] = cell.attrs?.textAlign ?? null;
      }
      if (rowspan > 1) {
        activeRowspans[col] = rowspan - 1;
      }
      col += 1;
      for (let span = 1; span < colspan; span += 1) {
        outRow.push("<<");
        if (rowIdx === 0) {
          alignments[col] = null;
        }
        if (rowspan > 1) {
          activeRowspans[col] = rowspan - 1;
        }
        col += 1;
      }
    }
    advanceRowspans();
    expandedRows.push(outRow);
  }

  const colCount = Math.max(1, ...expandedRows.map((r) => r.length));
  const padRow = (row: string[]) => {
    const copy = row.slice(0, colCount);
    while (copy.length < colCount) copy.push("");
    return `| ${copy.join(" | ")} |`;
  };

  const sepCells: string[] = [];
  for (let c = 0; c < colCount; c += 1) {
    sepCells.push(alignmentSeparator(alignments[c]));
  }

  const lines = [
    padRow(expandedRows[0] ?? []),
    `| ${sepCells.join(" | ")} |`,
    ...expandedRows.slice(1).map(padRow),
  ];
  return lines.join("\n");
}

function serializeCodeBlock(node: NoteCodeBlockNode): string {
  const code = (node.content ?? []).map((n) => n.text).join("");
  const backtickRuns = code.match(/`+/g);
  const fenceLen = Math.max(3, backtickRuns ? Math.max(...backtickRuns.map((r) => r.length)) + 1 : 3);
  const fence = "`".repeat(fenceLen);
  const lang = node.attrs.language ?? "";
  return `${fence}${lang}\n${code}\n${fence}`;
}

function serializeMediaBlock(node: NoteMediaBlockNode): string {
  const { mediaType, src, title, width, noteId } = node.attrs;
  const finalSrc = typeof width === "number" && Number.isFinite(width) && width > 0
    ? withMediaWidth(src, width)
    : src;
  if (mediaType === "pdf" && noteId) {
    return `[pdf-card: ${title || "PDF Document"}](/cards/${encodeURIComponent(noteId)})`;
  }
  if (mediaType === "pdf") {
    return `[pdf: ${title || "PDF Document"}](${finalSrc})`;
  }
  if (mediaType === "audio") {
    return `[audio: ${title || "Audio"}](${finalSrc})`;
  }
  if (mediaType === "file") {
    return `[file: ${title || "Attachment"}](${finalSrc})`;
  }
  if (mediaType === "embed") {
    const prefix = parseYouTubeVideoId(src) ? "video" : "embed";
    return `[${prefix}: ${title || (prefix === "video" ? "YouTube Video" : "Embed")}](${finalSrc})`;
  }
  return `[video: ${title || "Video"}](${finalSrc})`;
}

function appendBlockIdIfRequested(
  serialized: string,
  blockId: string,
  inline: boolean,
  options?: MarkdownExportOptions,
): string {
  if (!shouldEmitBlockId(blockId, options)) return serialized;
  if (inline) {
    return serialized ? `${serialized} ^${blockId}` : `^${blockId}`;
  }
  return `${serialized}\n\n^${blockId}`;
}

function serializeBlock(node: NoteBlockNode, options?: MarkdownExportOptions): string {
  switch (node.type) {
    case "paragraph": {
      const text = serializeInlineNodes(node.content);
      return appendBlockIdIfRequested(text, node.attrs.blockId, true, options);
    }
    case "heading": {
      const prefix = "#".repeat(node.attrs.level);
      const text = serializeInlineNodes(node.content);
      return appendBlockIdIfRequested(`${prefix} ${text}`.trimEnd(), node.attrs.blockId, true, options);
    }
    case "bulletList": {
      const text = node.content
        .map((item) => serializeListItem("- ", item.content, item.attrs.blockId, options))
        .join("\n");
      return appendBlockIdIfRequested(text, node.attrs.blockId, false, options);
    }
    case "orderedList": {
      const start = node.attrs.start ?? 1;
      const style = node.attrs.listStyle;
      const text = node.content
        .map((item, idx) => serializeListItem(formatOrderedMarker(idx, start, style), item.content, item.attrs.blockId, options))
        .join("\n");
      return appendBlockIdIfRequested(text, node.attrs.blockId, false, options);
    }
    case "listItem":
      return serializeListItem("- ", node.content, node.attrs.blockId, options);
    case "taskList": {
      const text = node.content
        .map((item) => serializeListItem(item.attrs.checked ? "- [x] " : "- [ ] ", item.content, item.attrs.blockId, options))
        .join("\n");
      return appendBlockIdIfRequested(text, node.attrs.blockId, false, options);
    }
    case "taskItem":
      return serializeListItem(node.attrs.checked ? "- [x] " : "- [ ] ", node.content, node.attrs.blockId, options);
    case "toggle": {
      const [summary, body] = node.content;
      const headingPrefix = node.attrs.headingLevel && node.attrs.headingLevel > 0
        ? `${"#".repeat(node.attrs.headingLevel)} `
        : "";
      const summaryText = `${headingPrefix}${serializeInlineNodes(summary?.content)}`.trimEnd();
      const bodyMd = blocksToMarkdown(body?.content ?? [], options);
      const openAttr = node.attrs.open ? " open" : "";
      const serialized = bodyMd
        ? `<details${openAttr}>\n<summary>${summaryText}</summary>\n\n${bodyMd}\n\n</details>`
        : `<details${openAttr}>\n<summary>${summaryText}</summary>\n</details>`;
      return appendBlockIdIfRequested(serialized, node.attrs.blockId, false, options);
    }
    case "blockquote": {
      const bodyMd = blocksToMarkdown(node.content, options);
      const quotedLines = bodyMd
        .split("\n")
        .map((line) => (line.length > 0 ? `> ${line}` : ">"));
      const lines = node.attrs.calloutTone
        ? [`> [!${node.attrs.calloutTone}]`, ...quotedLines]
        : quotedLines;
      return appendBlockIdIfRequested(lines.join("\n"), node.attrs.blockId, false, options);
    }
    case "horizontalRule":
      return appendBlockIdIfRequested("---", node.attrs.blockId, false, options);
    case "codeBlock":
      return appendBlockIdIfRequested(serializeCodeBlock(node), node.attrs.blockId, false, options);
    case "mathBlock":
      return appendBlockIdIfRequested(`$$\n${node.attrs.latex}\n$$`, node.attrs.blockId, false, options);
    case "mermaidBlock":
      return appendBlockIdIfRequested(`\`\`\`mermaid\n${node.attrs.source}\n\`\`\``, node.attrs.blockId, false, options);
    case "table":
      return appendBlockIdIfRequested(serializeTable(node), node.attrs.blockId, false, options);
    case "imageBlock": {
      const alt = node.attrs.alt ?? "";
      const src = typeof node.attrs.width === "number" && Number.isFinite(node.attrs.width) && node.attrs.width > 0
        ? withMediaWidth(node.attrs.src, node.attrs.width)
        : node.attrs.src;
      const captionPart = node.attrs.caption ? ` "${node.attrs.caption.replace(/"/g, '\\"')}"` : "";
      return appendBlockIdIfRequested(`![${alt}](${src}${captionPart})`, node.attrs.blockId, false, options);
    }
    case "mediaBlock":
      return appendBlockIdIfRequested(serializeMediaBlock(node), node.attrs.blockId, false, options);
    case "bookmarkBlock": {
      const linkLine = `[${node.attrs.title || node.attrs.url}](${node.attrs.url})`;
      const serialized = node.attrs.description?.trim()
        ? `${linkLine}\n${node.attrs.description.trim()}`
        : linkLine;
      return appendBlockIdIfRequested(serialized, node.attrs.blockId, false, options);
    }
    case "embedBlock": {
      const label = node.attrs.label ?? "";
      const encodedId = encodeURIComponent(node.attrs.targetNoteId);
      const query = node.attrs.targetType === "block" && node.attrs.targetBlockId
        ? `?blockId=${encodeURIComponent(node.attrs.targetBlockId)}`
        : "";
      return appendBlockIdIfRequested(`![${label}](/cards/${encodedId}${query})`, node.attrs.blockId, false, options);
    }
  }
}

/** Serializes an array of Canonical Doc JSON v2 blocks into Markdown. */
export function blocksToMarkdown(
  blocks: readonly NoteBlockNode[],
  options?: MarkdownExportOptions,
): string {
  if (blocks.length === 0) return "";
  // Single empty paragraph -> empty string
  if (
    blocks.length === 1
    && blocks[0].type === "paragraph"
    && (!blocks[0].content || blocks[0].content.length === 0)
    && !shouldEmitBlockId(blocks[0].attrs.blockId, options)
  ) {
    return "";
  }
  return blocks.map((block) => serializeBlock(block, options)).join("\n\n");
}

/** Serializes a Canonical Doc JSON v2 document into Markdown according to `MARKDOWN_EXPORT_POLICY`. */
export function noteDocumentToMarkdown(
  document: NoteDocument,
  options?: MarkdownExportOptions,
): string {
  return blocksToMarkdown(document.content, options);
}

/**
 * Normalizes any supported input (Canonical Doc JSON v2, legacy `{type:"markdown", text}`,
 * or plain Markdown string) into a valid Canonical Doc JSON v2 document with unique block IDs.
 */
export function ensureNoteDocument(raw: unknown): NoteDocument {
  if (isNoteDocumentV2(raw)) {
    if (raw.content.length === 0) {
      return emptyNoteDocument();
    }
    return ensureUniqueBlockIds(raw);
  }
  if (isLegacyMarkdownNoteDocument(raw)) {
    return markdownToNoteDocument(raw.text);
  }
  if (typeof raw === "string") {
    return markdownToNoteDocument(raw);
  }
  return emptyNoteDocument();
}
