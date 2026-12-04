import { Marked, type Tokens } from "marked";

type Token = Tokens.Generic;
import {
  isLegacyMarkdownNoteDocument,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  noteFirstLine,
  type AnyNoteDocument,
  type NoteHighlightValue,
  type NoteTextColorValue,
} from "../../../entities/note.ts";
import { noteDocumentToMarkdown } from "./note-markdown-codec.ts";

/**
 * Notes are Markdown and nothing else. Rendering and export lex the text with marked and read
 * the resulting tokens directly; nothing here is persisted or becomes a second source of truth.
 *
 * Beyond CommonMark/GFM the Note contract adds, each as plain Markdown text:
 *   `$x$` / `$$ … $$`        math (KaTeX)
 *   `> [!tone]`              callout (note, info, tip, warning, danger)
 *   `<details open>` blocks  toggles, `<summary>` is the title
 *   `<u>`, `<mark data-tone>`, `<span data-color>`  underline, highlight, text colour
 *   `… ^id`                  block identity, the target of block references
 *   `![t](/workspaces/<w>?noteId=<id>)`            embed of another Note
 *   `[t](/workspaces/<w>?noteId=<id>&blockId=<b>)` reference to a block of another Note
 */
export type NoteToken = Tokens.Generic & { blockId?: string };

const blockMath = {
  name: "blockMath",
  level: "block" as const,
  start: (src: string) => src.indexOf("$$"),
  tokenizer(src: string) {
    const match = /^\$\$[ \t]*\n([\s\S]+?)\n[ \t]*\$\$[ \t]*(?:\n|$)/.exec(src);
    return match ? { type: "blockMath", raw: match[0], text: match[1].trim() } : undefined;
  },
};

const inlineMath = {
  name: "inlineMath",
  level: "inline" as const,
  start: (src: string) => src.indexOf("$"),
  tokenizer(src: string) {
    const match = /^\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/.exec(src);
    return match ? { type: "inlineMath", raw: match[0], text: match[1] } : undefined;
  },
};

const notes = new Marked({ gfm: true, extensions: [blockMath, inlineMath] });

function documentMarkdownText(document: AnyNoteDocument): string {
  return isLegacyMarkdownNoteDocument(document) ? document.text : noteDocumentToMarkdown(document);
}

export function lexNote(document: AnyNoteDocument): Token[] {
  const text = documentMarkdownText(document);
  try {
    return notes.lexer(text) as Token[];
  } catch {
    return [{ type: "paragraph", raw: text, text, tokens: [{ type: "text", raw: text, text }] }];
  }
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(value: string): string {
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
const HIGHLIGHTS: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLORS: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);

export function highlightTone(value: string | undefined): NoteHighlightValue {
  if (value && HIGHLIGHTS.has(value)) return value as NoteHighlightValue;
  return normalizeNoteHexColor(value) ?? "yellow";
}

export function textColorTone(value: string | undefined): NoteTextColorValue | null {
  if (value && TEXT_COLORS.has(value)) return value as NoteTextColorValue;
  return normalizeNoteHexColor(value);
}

export function isPresetTone(value: string): boolean {
  return HIGHLIGHTS.has(value) || TEXT_COLORS.has(value);
}

export type InlineTag = { name: "u" | "mark" | "span" | "br"; closing: boolean; value?: string };

/** The only inline HTML a Note honours. Anything else is shown as literal text. */
export function parseInlineTag(raw: string): InlineTag | null {
  const match = /^<(\/)?(u|mark|span|br)(?:\s+data-(?:tone|color)="([^"<>]{0,32})")?\s*\/?>$/i.exec(raw.trim());
  if (!match) return null;
  const name = match[2].toLowerCase() as InlineTag["name"];
  if (match[3] !== undefined && name !== "mark" && name !== "span") return null;
  return { name, closing: Boolean(match[1]), ...(match[3] !== undefined ? { value: match[3] } : {}) };
}

/** Plain text of inline tokens, for labels, previews and SVG export. */
export function inlineText(tokens: readonly Token[] | undefined): string {
  let out = "";
  for (const token of tokens ?? []) {
    switch (token.type) {
      case "text":
        out += token.tokens?.length ? inlineText(token.tokens) : decodeEntities(String(token.text ?? ""));
        break;
      case "escape":
      case "inlineMath":
      case "codespan":
        out += String(token.text ?? "");
        break;
      case "br":
        out += "\n";
        break;
      case "html": {
        const tag = parseInlineTag(token.raw);
        if (tag?.name === "br") out += "\n";
        break;
      }
      default:
        out += token.tokens ? inlineText(token.tokens) : decodeEntities(String(token.text ?? ""));
    }
  }
  return out;
}

const BLOCK_ID_MARKER = /(^|\s)\^([A-Za-z0-9_-]+)$/;

/** Splits a trailing ` ^id` marker off a text block. `solo` means the block held only the marker. */
function takeBlockId(token: Token): { token: Token; id: string; solo: boolean } | null {
  const inline = token.tokens;
  const last = inline?.at(-1);
  if (!inline || !last || last.type !== "text") return null;
  const match = BLOCK_ID_MARKER.exec(String(last.text));
  if (!match) return null;
  const text = String(last.text).slice(0, match.index);
  const rest = [...inline.slice(0, -1), ...(text.trim() ? [{ ...last, text, raw: text }] : [])];
  return { token: { ...token, tokens: rest }, id: match[2], solo: rest.length === 0 };
}

type Frame = { summary: string; headingDepth?: 1 | 2 | 3; open: boolean; index: number; raw: string; tokens: NoteToken[] };

const DETAILS_OPEN = /^<details(\s+open)?>\s*<summary>([\s\S]*?)<\/summary>\s*$/i;
const DETAILS_WHOLE = /^<details(\s+open)?>\s*<summary>([\s\S]*?)<\/summary>\s*([\s\S]*?)\s*<\/details>\s*$/i;
const DETAILS_CLOSE = /^\s*<\/details>\s*$/i;

function parseDetailsSummary(rawSummary: string): { summary: string; headingDepth?: 1 | 2 | 3 } {
  const decoded = decodeEntities(rawSummary.trim());
  const headingMatch = /^(#{1,3})\s+(.*)$/.exec(decoded);
  if (!headingMatch) return { summary: decoded };
  return {
    summary: headingMatch[2].trim(),
    headingDepth: headingMatch[1].length as 1 | 2 | 3,
  };
}

/**
 * Turns lexer output into the blocks a renderer draws: callouts and toggles are assembled,
 * block identities are attached, and structural noise is dropped. `ctx.details` numbers the
 * toggles in source order so a click can be written back to the text.
 */
export function noteBlocks(tokens: readonly Token[], ctx: { details: number } = { details: 0 }): NoteToken[] {
  const out: NoteToken[] = [];
  const stack: Frame[] = [];
  const sink = () => stack.at(-1)?.tokens ?? out;
  const close = () => {
    const frame = stack.pop();
    if (frame) {
      sink().push({
        type: "details",
        raw: frame.raw,
        summary: frame.summary,
        ...(frame.headingDepth ? { headingDepth: frame.headingDepth } : {}),
        open: frame.open,
        index: frame.index,
        tokens: frame.tokens,
      });
    }
  };

  for (const token of tokens) {
    if (token.type === "space" || token.type === "def") continue;

    if (token.type === "html") {
      const raw = token.raw.trim();
      const whole = DETAILS_WHOLE.exec(raw);
      const opener = DETAILS_OPEN.exec(raw);
      if (whole) {
        const index = ctx.details++;
        const parsedSummary = parseDetailsSummary(whole[2]);
        sink().push({
          type: "details",
          raw: token.raw,
          summary: parsedSummary.summary,
          ...(parsedSummary.headingDepth ? { headingDepth: parsedSummary.headingDepth } : {}),
          open: Boolean(whole[1]),
          index,
          tokens: noteBlocks(notes.lexer(whole[3]), ctx),
        });
      } else if (opener) {
        const parsedSummary = parseDetailsSummary(opener[2]);
        stack.push({
          summary: parsedSummary.summary,
          ...(parsedSummary.headingDepth ? { headingDepth: parsedSummary.headingDepth } : {}),
          open: Boolean(opener[1]),
          index: ctx.details++,
          raw: token.raw,
          tokens: [],
        });
      } else if (DETAILS_CLOSE.test(raw) && stack.length) {
        close();
      } else {
        sink().push({ type: "paragraph", raw: token.raw, text: raw, tokens: [{ type: "text", raw: token.raw, text: raw }] });
      }
      continue;
    }

    if (token.type === "paragraph" || token.type === "heading" || token.type === "text") {
      const marked = takeBlockId(token);
      if (marked?.solo && token.type === "paragraph") {
        const previous = sink().at(-1);
        if (previous) previous.blockId = marked.id;
        continue;
      }
      sink().push({ ...(marked?.token ?? token), ...(marked ? { blockId: marked.id } : {}) } as NoteToken);
      continue;
    }

    if (token.type === "blockquote") {
      const callout = /^\[!([A-Za-z0-9_-]+)\][ \t]*(?:\n|$)/.exec(String(token.text));
      if (callout) {
        const tone = CALLOUT_TONES.has(callout[1].toLowerCase()) ? callout[1].toLowerCase() : "note";
        sink().push({ type: "callout", raw: token.raw, tone, tokens: noteBlocks(notes.lexer(String(token.text).slice(callout[0].length)), ctx) });
      } else {
        sink().push({ ...token, tokens: noteBlocks(token.tokens ?? [], ctx) } as NoteToken);
      }
      continue;
    }

    if (token.type === "list") {
      const items = (token.items as Tokens.ListItem[]).map((item) => ({
        ...item,
        tokens: noteBlocks(item.tokens.filter((child) => child.type !== "checkbox"), ctx),
      }));
      sink().push({ ...token, items } as NoteToken);
      continue;
    }

    sink().push(token as NoteToken);
  }
  while (stack.length) close();
  return out;
}

/** Text of a block, flattened, for previews of referenced blocks. */
export function blockText(token: Token): string {
  if (token.tokens && token.type !== "details" && token.type !== "callout" && token.type !== "blockquote") return inlineText(token.tokens);
  const children: Token[] = token.type === "list" ? (token.items as Tokens.ListItem[]).flatMap((item) => item.tokens) : token.tokens ?? [];
  if (token.type === "blockMath" || token.type === "code") return String(token.text ?? "");
  return children.map(blockText).filter(Boolean).join(" ");
}

function findBlock(tokens: readonly Token[], blockId: string): NoteToken | null {
  for (const token of tokens as NoteToken[]) {
    if (token.blockId === blockId) return token;
    const children: Token[] = token.type === "list" ? (token.items as Tokens.ListItem[]).flatMap((item) => item.tokens) : token.tokens ?? [];
    const found = findBlock(children, blockId);
    if (found) return found;
  }
  return null;
}

const BLOCK_PREVIEW_MAX = 120;

/** Preview of the block carrying `^blockId` in another Note, or null when it no longer exists. */
export function findBlockPreview(document: AnyNoteDocument | null | undefined, blockId: string): string | null {
  if (!document || !blockId) return null;
  const block = findBlock(noteBlocks(lexNote(document)), blockId);
  const text = block ? blockText(block).replace(/\s+/g, " ").trim() : "";
  if (!text) return null;
  return text.length > BLOCK_PREVIEW_MAX ? `${text.slice(0, BLOCK_PREVIEW_MAX - 1).trimEnd()}…` : text;
}

export type NoteRoute = { workspaceId: string; noteId: string; blockId: string };

/**
 * Reads `/cards/<id>[?blockId=<id>]` or `/workspaces/<id>?noteId=<id>[&blockId=<id>]`;
 * `_` as the workspace means none was chosen.
 */
export function parseNoteRoute(href: string): NoteRoute | null {
  const trimmed = href.trim();
  const cardMatch = /^\/cards\/([^/?#]+)(?:\?(.*))?$/.exec(trimmed);
  if (cardMatch) {
    let noteId = cardMatch[1];
    try {
      noteId = decodeURIComponent(noteId);
    } catch {
      return null;
    }
    if (!noteId || noteId.includes("/")) return null;
    const query = new URLSearchParams(cardMatch[2] ?? "");
    return { workspaceId: "", noteId, blockId: query.get("blockId") ?? "" };
  }
  const match = /^\/workspaces\/([^/?#]+)\?(.+)$/.exec(trimmed);
  if (!match) return null;
  const query = new URLSearchParams(match[2]);
  const noteId = query.get("noteId");
  if (!noteId) return null;
  let workspaceId = match[1];
  try {
    workspaceId = decodeURIComponent(workspaceId);
  } catch {
    return null;
  }
  return { workspaceId: workspaceId === "_" ? "" : workspaceId, noteId, blockId: query.get("blockId") ?? "" };
}

/** Plain-text excerpt of a Note's body, skipping the leading title block when it matches `noteFirstLine`. */
export function noteBodyExcerpt(document: AnyNoteDocument | null | undefined, maxLength = 180): string {
  if (!document || maxLength <= 0) return "";
  const text = documentMarkdownText(document);
  if (!text.trim()) return "";
  const blocks = noteBlocks(lexNote(document));
  if (blocks.length === 0) return "";
  const title = noteFirstLine(document);
  const texts = blocks.map((block) => blockText(block).replace(/\s+/g, " ").trim()).filter(Boolean);
  if (texts.length === 0) return "";
  const bodyBlocks = title && texts[0] === title ? texts.slice(1) : texts;
  const joined = bodyBlocks.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  const chars = Array.from(joined);
  if (chars.length <= maxLength) return joined;
  return `${chars.slice(0, maxLength - 1).join("").trimEnd()}…`;
}

const TASK_LINE = /^((?:[ \t]*>)*[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+\[)([ xX])(\][ \t])/;
const DETAILS_LINE = /^((?:[ \t]*>)*[ \t]{0,3}<details)((?:[ \t]+open)?)(>)/i;

/** Rewrites the nth line (outside code fences) that matches `pattern`; returns the text unchanged otherwise. */
function rewriteNth(text: string, pattern: RegExp, index: number, replacement: (match: RegExpExecArray) => string): string {
  const lines = text.split("\n");
  let fence = "";
  let seen = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const opener = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(lines[i])?.[1] ?? "";
    if (opener) {
      if (!fence) fence = opener;
      else if (opener[0] === fence[0] && opener.length >= fence.length) fence = "";
      continue;
    }
    if (fence) continue;
    const match = pattern.exec(lines[i]);
    if (!match) continue;
    if (seen === index) {
      lines[i] = replacement(match) + lines[i].slice(match[0].length);
      return lines.join("\n");
    }
    seen += 1;
  }
  return text;
}

/** Checks or unchecks the nth task item (source order) of a Note's Markdown. */
export function toggleNoteTask(text: string, index: number, checked: boolean): string {
  return rewriteNth(text, TASK_LINE, index, (match) => `${match[1]}${checked ? "x" : " "}${match[3]}`);
}

/** Opens or closes the nth `<details>` toggle (source order) of a Note's Markdown. */
export function toggleNoteDetails(text: string, index: number, open: boolean): string {
  return rewriteNth(text, DETAILS_LINE, index, (match) => `${match[1]}${open ? " open" : ""}${match[3]}`);
}

const EXISTING_BLOCK_ID_RE = /(?:^|\s)\^([A-Za-z0-9_-]+)/gm;

function collectExistingBlockIds(text: string): Set<string> {
  const ids = new Set<string>();
  for (const match of text.matchAll(EXISTING_BLOCK_ID_RE)) {
    if (match[1]) ids.add(match[1]);
  }
  return ids;
}

function defaultBlockId(): string {
  return `b${Math.random().toString(36).slice(2, 7)}`;
}

function generateUniqueBlockId(existing: Set<string>, generateId: () => string): string {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const candidate = generateId().replace(/[^A-Za-z0-9_-]/g, "");
    if (candidate && !existing.has(candidate)) return candidate;
  }
  const base = generateId().replace(/[^A-Za-z0-9_-]/g, "") || "b";
  let suffix = 1;
  while (existing.has(`${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}

type BlockSpan = { start: number; end: number };

function topLevelBlockSpans(text: string, tokens: readonly Token[]): BlockSpan[] {
  const spans: BlockSpan[] = [];
  let pos = 0;
  let detailsDepth = 0;
  let detailsStart = 0;

  for (const token of tokens) {
    const raw = String(token.raw ?? "");
    const start = text.startsWith(raw, pos) ? pos : text.indexOf(raw, pos);
    if (start === -1) continue;
    const end = start + raw.length;
    pos = end;

    if (detailsDepth > 0) {
      if (token.type === "html") {
        const trimmed = raw.trim();
        if (DETAILS_OPEN.test(trimmed)) detailsDepth += 1;
        else if (DETAILS_CLOSE.test(trimmed)) {
          detailsDepth -= 1;
          if (detailsDepth === 0) spans.push({ start: detailsStart, end });
        }
      }
      continue;
    }

    if (token.type === "space" || token.type === "def") continue;

    if (token.type === "html") {
      const trimmed = raw.trim();
      if (DETAILS_WHOLE.test(trimmed)) {
        spans.push({ start, end });
      } else if (DETAILS_OPEN.test(trimmed)) {
        detailsStart = start;
        detailsDepth = 1;
      } else if (!DETAILS_CLOSE.test(trimmed)) {
        spans.push({ start, end });
      }
      continue;
    }

    if (token.type === "paragraph" || token.type === "heading" || token.type === "text") {
      const marked = takeBlockId(token);
      if (marked?.solo && token.type === "paragraph" && spans.length > 0) {
        continue;
      }
      spans.push({ start, end });
      continue;
    }

    spans.push({ start, end });
  }

  if (detailsDepth > 0) {
    spans.push({ start: detailsStart, end: pos });
  }
  return spans;
}

function compactBlockExcerpt(block: NoteToken): string {
  const raw = blockText(block).replace(/\s+/g, " ").trim();
  if (!raw) return "";
  return raw.length > BLOCK_PREVIEW_MAX ? `${raw.slice(0, BLOCK_PREVIEW_MAX - 1).trimEnd()}…` : raw;
}

/**
 * Ensures top-level block `blockIndex` has a `^blockId` marker in `text`.
 * Returns the (possibly updated) Markdown text, resolved `blockId`, and single-line `excerpt`,
 * or `null` when `blockIndex` is out of range.
 */
export function ensureBlockIdInMarkdown(
  text: string,
  blockIndex: number,
  generateId: () => string = defaultBlockId,
): { text: string; blockId: string; excerpt: string } | null {
  if (!Number.isInteger(blockIndex) || blockIndex < 0) return null;
  const tokens = lexNote({ type: "markdown", text });
  const blocks = noteBlocks(tokens);
  const target = blocks[blockIndex];
  if (!target) return null;

  const excerpt = compactBlockExcerpt(target);
  if (target.blockId) {
    return { text, blockId: target.blockId, excerpt };
  }

  const spans = topLevelBlockSpans(text, tokens);
  const span = spans[blockIndex];
  if (!span) return null;

  const id = generateUniqueBlockId(collectExistingBlockIds(text), generateId);
  const slice = text.slice(span.start, span.end);
  const trailingMatch = /\n+$/.exec(slice);
  const trailing = trailingMatch ? trailingMatch[0] : "";
  const body = trailing ? slice.slice(0, -trailing.length) : slice;

  const inlineTarget = target.type === "paragraph" || target.type === "heading";
  const replacement = inlineTarget
    ? `${body} ^${id}${trailing}`
    : `${body}\n\n^${id}${trailing || "\n"}`;

  const nextText = text.slice(0, span.start) + replacement + text.slice(span.end);
  return { text: nextText, blockId: id, excerpt };
}
