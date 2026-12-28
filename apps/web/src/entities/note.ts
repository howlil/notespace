export const NOTE_KINDS = ["note", "journal", "source", "highlight"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export function normalizeNoteKind(kind: unknown): NoteKind {
  return typeof kind === "string" && (NOTE_KINDS as readonly string[]).includes(kind)
    ? (kind as NoteKind)
    : "note";
}

export const NOTE_CARD_COLORS = ["default", "blue", "teal", "green", "yellow", "orange", "pink", "purple"] as const;
export type NoteCardColor = (typeof NOTE_CARD_COLORS)[number];

export const NOTE_CARD_SHAPES = ["rounded", "square"] as const;
export type NoteCardShape = (typeof NOTE_CARD_SHAPES)[number];

export const NOTE_HIGHLIGHT_TONES = ["yellow", "red", "orange", "green", "blue", "purple", "pink"] as const;
export type NoteHighlightTone = (typeof NOTE_HIGHLIGHT_TONES)[number];
export type NoteHexColor = `#${string}`;
export type NoteHighlightValue = NoteHighlightTone | NoteHexColor;

export const NOTE_TEXT_COLOR_TONES = ["muted", "red", "orange", "yellow", "green", "blue", "purple"] as const;
export type NoteTextColorTone = (typeof NOTE_TEXT_COLOR_TONES)[number];
export type NoteTextColorValue = NoteTextColorTone | NoteHexColor;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export function normalizeNoteHexColor(value: unknown): NoteHexColor | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) ? (trimmed.toLowerCase() as NoteHexColor) : null;
}

export type NoteTextAlign = "left" | "center" | "right" | "justify";
export type NoteListStyle = "decimal" | "lower-alpha" | "lower-roman";
export type NoteCalloutTone = "note" | "info" | "tip" | "warning" | "danger";
export type NoteMermaidViewMode = "preview" | "split" | "code";
export type NoteMediaBlockType = "audio" | "video" | "pdf" | "file" | "embed";

export const NOTE_FONT_FAMILIES = ["sans", "serif", "mono", "display"] as const;
export type NoteFontFamily = (typeof NOTE_FONT_FAMILIES)[number];

export const NOTE_FONT_SIZES = ["12px", "14px", "16px", "18px", "20px", "24px", "28px", "32px"] as const;
export type NoteFontSize = `${number}px`;

export const NOTE_LINE_HEIGHTS = ["1.25", "1.5", "1.75", "2"] as const;
export type NoteLineHeight = (typeof NOTE_LINE_HEIGHTS)[number];

export const NOTE_MAX_INDENT = 6;

const FONT_SIZE_RE = /^(\d{2})px$/;
const FONT_FAMILY_SET: ReadonlySet<string> = new Set(NOTE_FONT_FAMILIES);
const LINE_HEIGHT_SET: ReadonlySet<string> = new Set(NOTE_LINE_HEIGHTS);

export function normalizeNoteFontSize(value: unknown): NoteFontSize | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  const match = FONT_SIZE_RE.exec(trimmed);
  if (!match) return null;
  const px = Number.parseInt(match[1], 10);
  if (!Number.isInteger(px) || px < 10 || px > 72) return null;
  return `${px}px` as NoteFontSize;
}

export function normalizeNoteFontFamily(value: unknown): NoteFontFamily | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return FONT_FAMILY_SET.has(trimmed) ? (trimmed as NoteFontFamily) : null;
}

export function normalizeNoteLineHeight(value: unknown): NoteLineHeight | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return LINE_HEIGHT_SET.has(trimmed) ? (trimmed as NoteLineHeight) : null;
}

export function normalizeNoteIndent(value: unknown): number | null {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  if (!Number.isInteger(num) || num < 0 || num > NOTE_MAX_INDENT) return null;
  return num;
}

// Marks
export type NoteBoldMark = { type: "bold" };
export type NoteItalicMark = { type: "italic" };
export type NoteUnderlineMark = { type: "underline" };
export type NoteStrikeMark = { type: "strike" };
export type NoteCodeMark = { type: "code" };
export type NoteSuperscriptMark = { type: "superscript" };
export type NoteSubscriptMark = { type: "subscript" };
export type NoteFontSizeMark = { type: "fontSize"; attrs: { size: NoteFontSize } };
export type NoteFontFamilyMark = { type: "fontFamily"; attrs: { family: NoteFontFamily } };
export type NoteTextColorMark = { type: "textColor"; attrs: { color: NoteTextColorValue } };
export type NoteHighlightMark = { type: "highlight"; attrs: { tone: NoteHighlightValue } };
export type NoteLinkMark = { type: "link"; attrs: { href: string; target?: string } };

export type NoteMark =
  | NoteBoldMark
  | NoteItalicMark
  | NoteUnderlineMark
  | NoteStrikeMark
  | NoteCodeMark
  | NoteSuperscriptMark
  | NoteSubscriptMark
  | NoteFontSizeMark
  | NoteFontFamilyMark
  | NoteTextColorMark
  | NoteHighlightMark
  | NoteLinkMark;

// Inline nodes
export type NoteTextNode = {
  type: "text";
  text: string;
  marks?: NoteMark[];
};

export type NoteHardBreakNode = {
  type: "hardBreak";
};

export type NoteInlineMathNode = {
  type: "inlineMath";
  attrs: { latex: string };
};

export type NoteReferenceNode = {
  type: "noteReference";
  attrs: {
    targetType: "note" | "block" | "workspace" | "date";
    targetId: string;
    targetBlockId?: string;
    date?: string;
    label?: string;
    timestamp?: string;
  };
};

export type NoteInlineNode =
  | NoteTextNode
  | NoteHardBreakNode
  | NoteInlineMathNode
  | NoteReferenceNode;

// Block nodes (every addressable block carries attrs.blockId matching /^[A-Za-z0-9_-]{1,128}$/)
export type NoteParagraphNode = {
  type: "paragraph";
  attrs: {
    blockId: string;
    bgColor?: NoteHighlightValue | null;
    textColor?: NoteTextColorValue | null;
    textAlign?: NoteTextAlign;
    lineHeight?: NoteLineHeight | null;
    indent?: number | null;
  };
  content?: NoteInlineNode[];
};

export type NoteHeadingNode = {
  type: "heading";
  attrs: {
    blockId: string;
    level: 1 | 2 | 3 | 4 | 5 | 6;
    bgColor?: NoteHighlightValue | null;
    textColor?: NoteTextColorValue | null;
    textAlign?: NoteTextAlign;
    lineHeight?: NoteLineHeight | null;
    indent?: number | null;
  };
  content?: NoteInlineNode[];
};

export type NoteListItemNode = {
  type: "listItem";
  attrs: { blockId: string };
  content: NoteBlockNode[];
};

export type NoteBulletListNode = {
  type: "bulletList";
  attrs: { blockId: string };
  content: NoteListItemNode[];
};

export type NoteOrderedListNode = {
  type: "orderedList";
  attrs: {
    blockId: string;
    start?: number;
    listStyle?: NoteListStyle;
  };
  content: NoteListItemNode[];
};

export type NoteTaskItemNode = {
  type: "taskItem";
  attrs: { blockId: string; checked: boolean };
  content: NoteBlockNode[];
};

export type NoteTaskListNode = {
  type: "taskList";
  attrs: { blockId: string };
  content: NoteTaskItemNode[];
};

export type NoteToggleSummaryNode = {
  type: "toggleSummary";
  content?: NoteInlineNode[];
};

export type NoteToggleContentNode = {
  type: "toggleContent";
  content: NoteBlockNode[];
};

export type NoteToggleNode = {
  type: "toggle";
  attrs: {
    blockId: string;
    open: boolean;
    headingLevel?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
    bgColor?: NoteHighlightValue | null;
    textColor?: NoteTextColorValue | null;
  };
  content: [NoteToggleSummaryNode, NoteToggleContentNode];
};

export type NoteBlockquoteNode = {
  type: "blockquote";
  attrs: {
    blockId: string;
    calloutTone?: NoteCalloutTone | null;
    bgColor?: NoteHighlightValue | null;
  };
  content: NoteBlockNode[];
};

export type NoteHorizontalRuleNode = {
  type: "horizontalRule";
  attrs: { blockId: string };
};

export type NoteCodeBlockNode = {
  type: "codeBlock";
  attrs: {
    blockId: string;
    language?: string;
    wrap?: boolean;
  };
  content?: NoteTextNode[];
};

export type NoteMathBlockNode = {
  type: "mathBlock";
  attrs: { blockId: string; latex: string };
};

export type NoteMermaidBlockNode = {
  type: "mermaidBlock";
  attrs: {
    blockId: string;
    source: string;
    viewMode?: NoteMermaidViewMode;
  };
};

export type NoteTableCellAttrs = {
  colspan?: number;
  rowspan?: number;
  colwidth?: number[] | null;
  backgroundColor?: string | null;
  textAlign?: NoteTextAlign | null;
};

export type NoteTableHeaderNode = {
  type: "tableHeader";
  attrs?: NoteTableCellAttrs;
  content: NoteBlockNode[];
};

export type NoteTableCellNode = {
  type: "tableCell";
  attrs?: NoteTableCellAttrs;
  content: NoteBlockNode[];
};

export type NoteTableRowNode = {
  type: "tableRow";
  content: Array<NoteTableHeaderNode | NoteTableCellNode>;
};

export type NoteTableNode = {
  type: "table";
  attrs: {
    blockId: string;
    headerColumn?: boolean;
  };
  content: NoteTableRowNode[];
};

export type NoteImageBlockNode = {
  type: "imageBlock";
  attrs: {
    blockId: string;
    src: string;
    alt?: string;
    caption?: string;
    width?: number | null;
    assetId?: string;
  };
};

export type NoteMediaBlockNode = {
  type: "mediaBlock";
  attrs: {
    blockId: string;
    mediaType: NoteMediaBlockType;
    src: string;
    title?: string;
    width?: number | null;
    assetId?: string;
    mimeType?: string;
    noteId?: string;
  };
};

export type NoteBookmarkBlockNode = {
  type: "bookmarkBlock";
  attrs: {
    blockId: string;
    url: string;
    title?: string;
    description?: string;
    siteName?: string;
  };
};

export type NoteEmbedBlockNode = {
  type: "embedBlock";
  attrs: {
    blockId: string;
    targetType: "note" | "block";
    targetNoteId: string;
    targetBlockId?: string;
    label?: string;
  };
};

export type NoteBlockNode =
  | NoteParagraphNode
  | NoteHeadingNode
  | NoteBulletListNode
  | NoteOrderedListNode
  | NoteListItemNode
  | NoteTaskListNode
  | NoteTaskItemNode
  | NoteToggleNode
  | NoteBlockquoteNode
  | NoteHorizontalRuleNode
  | NoteCodeBlockNode
  | NoteMathBlockNode
  | NoteMermaidBlockNode
  | NoteTableNode
  | NoteImageBlockNode
  | NoteMediaBlockNode
  | NoteBookmarkBlockNode
  | NoteEmbedBlockNode;

/** Canonical structured Note document format (v2). */
export type NoteDocument = {
  type: "doc";
  version: 2;
  content: NoteBlockNode[];
};

/** Legacy v1 Markdown document envelope retained for historical revisions and migration decoding. */
export type LegacyMarkdownNoteDocument = {
  type: "markdown";
  text: string;
};

export type AnyNoteDocument = NoteDocument | LegacyMarkdownNoteDocument;

const NOTE_CARD_COLOR_SET: ReadonlySet<string> = new Set(NOTE_CARD_COLORS);
const NOTE_CARD_SHAPE_SET: ReadonlySet<string> = new Set(NOTE_CARD_SHAPES);

type CanvasNoteHeightMode = "auto" | "fixed";

export type CanvasNoteReference = {
  noteId: string;
  instanceId: string;
  workspaceId?: string;
  compact?: boolean;
  heightMode?: CanvasNoteHeightMode;
  expandedHeight?: number;
  color?: NoteCardColor;
  /** Corner style of the card; absent means the default rounded card. */
  shape?: NoteCardShape;
};

const CANVAS_NOTE_DATA_KEY = "notespaceNote";
const MIN_EXPANDED_HEIGHT = 48;
const MAX_EXPANDED_HEIGHT = 10000;

const BLOCK_ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BLOCK_ID_RANDOM_LENGTH = 10;

/** Generates a URL-safe block identifier matching `/^[A-Za-z0-9_-]{1,128}$/`. */
export function generateBlockId(): string {
  const bytes = new Uint8Array(BLOCK_ID_RANDOM_LENGTH);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = "";
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += BLOCK_ID_ALPHABET[bytes[i] % BLOCK_ID_ALPHABET.length];
  }
  return `b_${suffix}`;
}

/** Block ids match `/^[A-Za-z0-9_-]{1,128}$/`; the server enforces the same pattern. */
export function isValidNoteBlockId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function emptyNoteDocument(blockId?: string): NoteDocument {
  const resolvedId = isValidNoteBlockId(blockId) ? blockId : generateBlockId();
  return {
    type: "doc",
    version: 2,
    content: [{ type: "paragraph", attrs: { blockId: resolvedId } }],
  };
}

export function isNoteDocumentV2(value: unknown): value is NoteDocument {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return candidate.type === "doc" && candidate.version === 2 && Array.isArray(candidate.content);
}

export function isLegacyMarkdownNoteDocument(value: unknown): value is LegacyMarkdownNoteDocument {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return candidate.type === "markdown" && typeof candidate.text === "string";
}

export function readCanvasNoteReference(element: { customData?: unknown; isDeleted?: boolean } | null | undefined): CanvasNoteReference | null {
  if (!element || element.isDeleted) return null;
  const customData = element.customData;
  if (!customData || typeof customData !== "object") return null;
  const reference = (customData as Record<string, unknown>)[CANVAS_NOTE_DATA_KEY];
  if (!reference || typeof reference !== "object") return null;
  const { noteId, instanceId, workspaceId, compact, heightMode, expandedHeight, color, shape } = reference as Record<string, unknown>;
  if (typeof noteId !== "string" || noteId.length === 0 || typeof instanceId !== "string" || instanceId.length === 0) {
    return null;
  }
  const validWorkspaceId = typeof workspaceId === "string" && workspaceId.length > 0 ? workspaceId : undefined;
  const validExpandedHeight = typeof expandedHeight === "number"
    && Number.isFinite(expandedHeight)
    && expandedHeight >= MIN_EXPANDED_HEIGHT
    && expandedHeight <= MAX_EXPANDED_HEIGHT;
  const validColor = typeof color === "string" && NOTE_CARD_COLOR_SET.has(color);
  const validShape = typeof shape === "string" && NOTE_CARD_SHAPE_SET.has(shape);
  return {
    noteId,
    instanceId,
    ...(validWorkspaceId ? { workspaceId: validWorkspaceId } : {}),
    ...(typeof compact === "boolean" ? { compact } : {}),
    ...(heightMode === "auto" || heightMode === "fixed" ? { heightMode } : {}),
    ...(validExpandedHeight ? { expandedHeight } : {}),
    ...(validColor ? { color: color as NoteCardColor } : {}),
    ...(validShape ? { shape: shape as NoteCardShape } : {}),
  };
}

export function withCanvasNoteReference(customData: unknown, reference: CanvasNoteReference): Record<string, unknown> {
  return {
    ...(customData && typeof customData === "object" ? customData as Record<string, unknown> : {}),
    [CANVAS_NOTE_DATA_KEY]: reference,
  };
}

/** Returns `customData` without the Note reference, or undefined when nothing else remains to keep. */
export function withoutCanvasNoteReference(customData: unknown): Record<string, unknown> | undefined {
  if (!customData || typeof customData !== "object") return undefined;
  const rest = { ...(customData as Record<string, unknown>) };
  delete rest[CANVAS_NOTE_DATA_KEY];
  return Object.keys(rest).length ? rest : undefined;
}

export function notePlacement({
  viewportWidth,
  viewportHeight,
  zoom,
  scrollX,
  scrollY,
  width = 320,
  height = 180,
  occupied,
}: {
  viewportWidth: number;
  viewportHeight: number;
  zoom: number;
  scrollX: number;
  scrollY: number;
  width?: number;
  height?: number;
  occupied: ReadonlyArray<{ x: number; y: number; width: number; height: number; isDeleted?: boolean }>;
}) {
  const centerX = viewportWidth / (2 * zoom) - scrollX - width / 2;
  const centerY = viewportHeight / (2 * zoom) - scrollY - height / 2;
  const overlaps = (candidate: { x: number; y: number }) => occupied.some((item) => {
    if (item.isDeleted) return false;
    return candidate.x < item.x + item.width && candidate.x + width > item.x && candidate.y < item.y + item.height && candidate.y + height > item.y;
  });
  // Spiral outward from the viewport center; each ring is wider so dense clusters are escaped.
  const maxRings = 12;
  for (let ring = 0; ring <= maxRings; ring += 1) {
    const count = ring === 0 ? 1 : 8 * ring;
    const radius = ring * 72;
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * Math.PI * 2;
      const candidate = ring === 0
        ? { x: centerX, y: centerY }
        : { x: centerX + Math.cos(angle) * radius, y: centerY + Math.sin(angle) * radius };
      if (!overlaps(candidate)) return candidate;
    }
  }
  // Last resort: beside everything that exists, so a new Note is never hidden under another card.
  const rightEdge = occupied.reduce((edge, item) => (item.isDeleted ? edge : Math.max(edge, item.x + item.width)), centerX);
  return { x: rightEdge + 24, y: centerY };
}

const NOTE_LABEL_MAX_LENGTH = 120;
const MARKDOWN_PUNCTUATION_ESCAPE = /\\([!-/:-@[-`{-~])/g;

function legacyMarkdownReadableLines(text: string): string[] {
  let fence = "";
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    const opener = /^(`{3,}|~{3,})/.exec(trimmed)?.[1] ?? "";
    if (opener) {
      if (!fence) fence = opener;
      else if (opener[0] === fence[0] && opener.length >= fence.length) fence = "";
      continue;
    }
    const readable = (fence
      ? trimmed
      : /^\$\$$/.test(trimmed) || /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(trimmed)
        ? ""
        : trimmed
          .replace(/(^|\s)\^[A-Za-z0-9_-]+\s*$/, "")
          .replace(/^(?:>\s*)+/, "")
          .replace(/^\[![A-Za-z0-9_-]+\]\s*/, "")
          .replace(/^#+/, "")
          .trim()
          .replace(/^(?:[-+*]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, "")
          .replace(/!?\[((?:\\.|[^\]\\\n])*)\]\(\s*<?[^)\s>]*>?(?:\s+"[^"]*")?\s*\)/g, "$1")
          .replace(/<\/?[A-Za-z][^>\n]*>/g, "")
          .replace(/\*\*|~~|`/g, "")
          .replace(/\|/g, " ")
          .replace(MARKDOWN_PUNCTUATION_ESCAPE, "$1")).replace(/\s+/g, " ").trim();
    if (readable) {
      lines.push(readable);
    }
  }
  return lines;
}

/** Extracts plain text from an array of inline nodes. */
export function noteInlineText(nodes: readonly NoteInlineNode[] | undefined): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
        out += node.text;
        break;
      case "hardBreak":
        out += "\n";
        break;
      case "inlineMath":
        out += node.attrs.latex;
        break;
      case "noteReference":
        out += node.attrs.label || node.attrs.date || node.attrs.targetId;
        break;
    }
  }
  return out;
}

function pushNonEmptyLines(target: string[], raw: string): void {
  for (const part of raw.split(/\r?\n/)) {
    const normalized = part.replace(/\s+/g, " ").trim();
    if (normalized) target.push(normalized);
  }
}

function collectBlockPlainLines(blocks: readonly NoteBlockNode[], lines: string[]): void {
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph":
      case "heading":
        pushNonEmptyLines(lines, noteInlineText(block.content));
        break;
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "listItem":
      case "taskItem":
      case "blockquote":
        collectBlockPlainLines(block.content, lines);
        break;
      case "toggle": {
        const [summary, body] = block.content;
        if (summary) pushNonEmptyLines(lines, noteInlineText(summary.content));
        if (body) collectBlockPlainLines(body.content, lines);
        break;
      }
      case "codeBlock": {
        const code = (block.content ?? []).map((n) => n.text).join("");
        pushNonEmptyLines(lines, code);
        break;
      }
      case "mathBlock":
        pushNonEmptyLines(lines, block.attrs.latex);
        break;
      case "mermaidBlock":
        pushNonEmptyLines(lines, block.attrs.source);
        break;
      case "table": {
        for (const row of block.content) {
          const cellTexts: string[] = [];
          for (const cell of row.content) {
            const cellLines: string[] = [];
            collectBlockPlainLines(cell.content, cellLines);
            const joined = cellLines.join(" ").trim();
            if (joined) cellTexts.push(joined);
          }
          const rowLine = cellTexts.join(" ").replace(/\s+/g, " ").trim();
          if (rowLine) lines.push(rowLine);
        }
        break;
      }
      case "imageBlock": {
        const text = block.attrs.caption?.trim() || block.attrs.alt?.trim() || "";
        if (text) pushNonEmptyLines(lines, text);
        break;
      }
      case "mediaBlock": {
        const text = block.attrs.title?.trim() || "";
        if (text) pushNonEmptyLines(lines, text);
        break;
      }
      case "bookmarkBlock": {
        const text = block.attrs.title?.trim() || block.attrs.url?.trim() || "";
        if (text) pushNonEmptyLines(lines, text);
        if (block.attrs.description?.trim()) pushNonEmptyLines(lines, block.attrs.description);
        break;
      }
      case "embedBlock": {
        const text = block.attrs.label?.trim() || "";
        if (text) pushNonEmptyLines(lines, text);
        break;
      }
      case "horizontalRule":
        break;
    }
  }
}

/** Extracts flattened plain text lines from either a Canonical Doc JSON v2 or legacy Markdown document. */
export function notePlainText(document: AnyNoteDocument | null | undefined): string {
  if (!document) return "";
  if (isLegacyMarkdownNoteDocument(document)) {
    return legacyMarkdownReadableLines(document.text).join("\n");
  }
  if (!isNoteDocumentV2(document)) return "";
  const lines: string[] = [];
  collectBlockPlainLines(document.content, lines);
  return lines.join("\n");
}

/**
 * Derived label: the first readable line of text, never a stored title field.
 * Works on Canonical Doc JSON v2 and gracefully handles legacy Markdown documents.
 */
export function noteFirstLine(document: AnyNoteDocument | null | undefined): string {
  if (!document) return "";
  let line = "";
  if (isLegacyMarkdownNoteDocument(document)) {
    line = legacyMarkdownReadableLines(document.text)[0] ?? "";
  } else if (isNoteDocumentV2(document)) {
    const lines: string[] = [];
    collectBlockPlainLines(document.content, lines);
    line = lines[0] ?? "";
  }
  const characters = Array.from(line);
  return characters.length > NOTE_LABEL_MAX_LENGTH
    ? `${characters.slice(0, NOTE_LABEL_MAX_LENGTH - 1).join("").trimEnd()}…`
    : line;
}

function inlineHasContent(nodes: readonly NoteInlineNode[] | undefined): boolean {
  if (!nodes || nodes.length === 0) return false;
  for (const node of nodes) {
    if (node.type === "text") {
      if (node.text.trim().length > 0) return true;
    } else if (node.type === "inlineMath") {
      if (node.attrs.latex.trim().length > 0) return true;
    } else if (node.type === "noteReference") {
      return true;
    }
  }
  return false;
}

function blockHasContent(block: NoteBlockNode): boolean {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlineHasContent(block.content);
    case "bulletList":
    case "orderedList":
    case "taskList":
    case "listItem":
    case "taskItem":
    case "blockquote":
      return block.content.some(blockHasContent);
    case "toggle": {
      const [summary, body] = block.content;
      return Boolean(summary && inlineHasContent(summary.content))
        || Boolean(body && body.content.some(blockHasContent));
    }
    case "codeBlock":
      return Boolean(block.content?.some((n) => n.text.trim().length > 0));
    case "mathBlock":
      return block.attrs.latex.trim().length > 0;
    case "mermaidBlock":
      return block.attrs.source.trim().length > 0;
    case "table":
      return block.content.some((row) => row.content.some((cell) => cell.content.some(blockHasContent)));
    case "horizontalRule":
    case "imageBlock":
    case "mediaBlock":
    case "bookmarkBlock":
    case "embedBlock":
      return true;
  }
}

/** Reports whether a Note document contains no authored text or structural content blocks. */
export function isEmptyNoteDocument(document: AnyNoteDocument | null | undefined): boolean {
  if (!document) return true;
  if (isLegacyMarkdownNoteDocument(document)) {
    return document.text.trim() === "";
  }
  if (!isNoteDocumentV2(document)) return true;
  return !document.content.some(blockHasContent);
}

function nextUniqueBlockId(seen: Set<string>, generateId: () => string): string {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const candidate = generateId();
    if (isValidNoteBlockId(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      return candidate;
    }
  }
  let suffix = 1;
  while (seen.has(`b_${suffix}`)) suffix += 1;
  const fallback = `b_${suffix}`;
  seen.add(fallback);
  return fallback;
}

function cloneInlineNodes(nodes: readonly NoteInlineNode[] | undefined): NoteInlineNode[] | undefined {
  if (!nodes) return undefined;
  return nodes.map((node) => {
    if (node.type === "text") {
      return {
        type: "text",
        text: node.text,
        ...(node.marks ? { marks: node.marks.map((mark) => ("attrs" in mark ? { ...mark, attrs: { ...mark.attrs } } : { ...mark }) as NoteMark) } : {}),
      };
    }
    if (node.type === "hardBreak") return { type: "hardBreak" };
    if (node.type === "inlineMath") return { type: "inlineMath", attrs: { ...node.attrs } };
    return { type: "noteReference", attrs: { ...node.attrs } };
  });
}

function walkBlockIds(
  block: NoteBlockNode,
  seen: Set<string>,
  forceFresh: boolean,
  generateId: () => string,
): NoteBlockNode {
  const existingId = block.attrs?.blockId;
  let blockId: string;
  if (!forceFresh && isValidNoteBlockId(existingId) && !seen.has(existingId)) {
    seen.add(existingId);
    blockId = existingId;
  } else {
    blockId = nextUniqueBlockId(seen, generateId);
  }

  switch (block.type) {
    case "paragraph":
      return {
        type: "paragraph",
        attrs: { ...block.attrs, blockId },
        ...(block.content ? { content: cloneInlineNodes(block.content) } : {}),
      };
    case "heading":
      return {
        type: "heading",
        attrs: { ...block.attrs, blockId },
        ...(block.content ? { content: cloneInlineNodes(block.content) } : {}),
      };
    case "bulletList":
      return {
        type: "bulletList",
        attrs: { ...block.attrs, blockId },
        content: block.content.map((item) => walkBlockIds(item, seen, forceFresh, generateId) as NoteListItemNode),
      };
    case "orderedList":
      return {
        type: "orderedList",
        attrs: { ...block.attrs, blockId },
        content: block.content.map((item) => walkBlockIds(item, seen, forceFresh, generateId) as NoteListItemNode),
      };
    case "listItem":
      return {
        type: "listItem",
        attrs: { ...block.attrs, blockId },
        content: block.content.map((child) => walkBlockIds(child, seen, forceFresh, generateId)),
      };
    case "taskList":
      return {
        type: "taskList",
        attrs: { ...block.attrs, blockId },
        content: block.content.map((item) => walkBlockIds(item, seen, forceFresh, generateId) as NoteTaskItemNode),
      };
    case "taskItem":
      return {
        type: "taskItem",
        attrs: { ...block.attrs, blockId },
        content: block.content.map((child) => walkBlockIds(child, seen, forceFresh, generateId)),
      };
    case "toggle": {
      const [summary, body] = block.content;
      const nextSummary: NoteToggleSummaryNode = {
        type: "toggleSummary",
        ...(summary?.content ? { content: cloneInlineNodes(summary.content) } : {}),
      };
      const nextBody: NoteToggleContentNode = {
        type: "toggleContent",
        content: (body?.content ?? []).map((child) => walkBlockIds(child, seen, forceFresh, generateId)),
      };
      return {
        type: "toggle",
        attrs: { ...block.attrs, blockId },
        content: [nextSummary, nextBody],
      };
    }
    case "blockquote":
      return {
        type: "blockquote",
        attrs: { ...block.attrs, blockId },
        content: block.content.map((child) => walkBlockIds(child, seen, forceFresh, generateId)),
      };
    case "horizontalRule":
      return {
        type: "horizontalRule",
        attrs: { ...block.attrs, blockId },
      };
    case "codeBlock":
      return {
        type: "codeBlock",
        attrs: { ...block.attrs, blockId },
        ...(block.content ? { content: block.content.map((n) => ({ type: "text" as const, text: n.text })) } : {}),
      };
    case "mathBlock":
      return {
        type: "mathBlock",
        attrs: { ...block.attrs, blockId },
      };
    case "mermaidBlock":
      return {
        type: "mermaidBlock",
        attrs: { ...block.attrs, blockId },
      };
    case "table":
      return {
        type: "table",
        attrs: { ...block.attrs, blockId },
        content: block.content.map((row) => ({
          type: "tableRow" as const,
          content: row.content.map((cell) => ({
            type: cell.type,
            ...(cell.attrs ? { attrs: { ...cell.attrs, ...(Array.isArray(cell.attrs.colwidth) ? { colwidth: [...cell.attrs.colwidth] } : {}) } } : {}),
            content: cell.content.map((child) => walkBlockIds(child, seen, forceFresh, generateId)),
          })),
        })),
      };
    case "imageBlock":
      return { type: "imageBlock", attrs: { ...block.attrs, blockId } };
    case "mediaBlock":
      return { type: "mediaBlock", attrs: { ...block.attrs, blockId } };
    case "bookmarkBlock":
      return { type: "bookmarkBlock", attrs: { ...block.attrs, blockId } };
    case "embedBlock":
      return { type: "embedBlock", attrs: { ...block.attrs, blockId } };
  }
}

/**
 * Returns a document where every addressable block has a valid, unique `attrs.blockId`.
 * Preserves existing valid unique IDs and never mutates the input document.
 */
export function ensureUniqueBlockIds(
  document: NoteDocument,
  generateId: () => string = generateBlockId,
): NoteDocument {
  const seen = new Set<string>();
  return {
    type: "doc",
    version: 2,
    content: document.content.map((block) => walkBlockIds(block, seen, false, generateId)),
  };
}

/**
 * Deep-clones an array of blocks, assigning fresh unique `attrs.blockId` values to every block
 * and nested descendant (used for paste/duplicate operations). Never mutates the input.
 */
export function cloneBlocksWithFreshIds(
  blocks: readonly NoteBlockNode[],
  generateId: () => string = generateBlockId,
): NoteBlockNode[] {
  const seen = new Set<string>();
  return blocks.map((block) => walkBlockIds(block, seen, true, generateId));
}

function deepStructEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepStructEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === "object") {
    const objA = a as Record<string, unknown>;
    const objB = b as Record<string, unknown>;
    const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
    const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(objB, key) || objB[key] === undefined) return false;
      if (!deepStructEqual(objA[key], objB[key])) return false;
    }
    return true;
  }
  return false;
}

/** Structural equality check for Canonical Doc JSON v2 documents (ignores explicit `undefined` optional fields). */
export function areNoteDocumentsEqual(
  a: NoteDocument | null | undefined,
  b: NoteDocument | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return deepStructEqual(a, b);
}

/** Asset destinations a Note may render: only the library's own asset route (with optional fragment). */
export function isNoteAssetSrc(src: string): boolean {
  return /^\/api\/workspaces\/[^/?#\s]+\/assets\/[^/?#\s]+(?:#[^\s)]*)?$/.test(src.trim());
}

export function isSafeNoteLink(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("//") || /[\r\n\s]/.test(trimmed)) return false;
  if (trimmed.startsWith("/")) {
    try {
      const parsed = new URL(trimmed, "http://notespace.local");
      return parsed.origin === "http://notespace.local"
        && (/^\/workspaces\/[^/]+$/i.test(parsed.pathname) || /^\/cards\/[^/]+$/i.test(parsed.pathname));
    } catch {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === "http:" || protocol === "https:") {
      return parsed.host.length > 0;
    }
    if (protocol === "mailto:") {
      return /^mailto:[^\s/]+$/i.test(trimmed);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Native duplication (Ctrl+D, Alt+drag, paste) copies `customData`, so a copy shares its
 * original's `instanceId`. The first live occurrence in scene order keeps the identity; every
 * later live element with the same instance is a copy that needs its own Note.
 */
export function duplicatedNoteInstanceIds(elements: ReadonlyArray<{ id: string; isDeleted?: boolean; customData?: unknown }>): string[] {
  const seen = new Set<string>();
  const copies: string[] = [];
  for (const element of elements) {
    const reference = readCanvasNoteReference(element);
    if (!reference) continue;
    if (seen.has(reference.instanceId)) copies.push(element.id);
    else seen.add(reference.instanceId);
  }
  return copies;
}

export type PendingNoteCopy = {
  elementId: string;
  mode: "duplicate" | "link";
};

/** Collects all live Note `instanceId`s currently placed on a board. */
export function collectKnownNoteInstanceIds(
  elements: ReadonlyArray<{ isDeleted?: boolean; customData?: unknown }>,
): Set<string> {
  const ids = new Set<string>();
  for (const element of elements) {
    const reference = readCanvasNoteReference(element);
    if (reference) ids.add(reference.instanceId);
  }
  return ids;
}

/**
 * Detects Note elements introduced by copy/paste or duplication that do not yet have a unique
 * server-registered placement on `currentWorkspaceId`:
 * - Foreign `instanceId` (not in `knownInstanceIds` OR tagged with a different `workspaceId`):
 *   cross-whiteboard paste -> `"link"` (fresh `instanceId` pointing to the same `noteId`).
 * - Second live occurrence of an already-seen local `instanceId`:
 *   same-board duplicate -> `"duplicate"` (fresh `noteId` + `instanceId` deep clone).
 */
export function detectUnregisteredNoteCopies(
  elements: ReadonlyArray<{ id: string; isDeleted?: boolean; customData?: unknown }>,
  options: {
    currentWorkspaceId: string;
    knownInstanceIds: ReadonlySet<string>;
  },
): PendingNoteCopy[] {
  const seen = new Set<string>();
  const pending: PendingNoteCopy[] = [];
  for (const element of elements) {
    const reference = readCanvasNoteReference(element);
    if (!reference) continue;
    const isForeignWorkspace = Boolean(
      reference.workspaceId && reference.workspaceId !== options.currentWorkspaceId,
    );
    const isUnknownInstance = !options.knownInstanceIds.has(reference.instanceId);
    if (isForeignWorkspace || isUnknownInstance) {
      pending.push({ elementId: element.id, mode: "link" });
      continue;
    }
    if (seen.has(reference.instanceId)) {
      pending.push({ elementId: element.id, mode: "duplicate" });
    } else {
      seen.add(reference.instanceId);
    }
  }
  return pending;
}
