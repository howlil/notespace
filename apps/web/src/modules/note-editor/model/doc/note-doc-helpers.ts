import {
  emptyNoteDocument,
  ensureUniqueBlockIds,
  generateBlockId,
  isEmptyNoteDocument,
  isNoteAssetSrc,
  isSafeNoteLink,
  isValidNoteBlockId,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteFontFamily,
  normalizeNoteFontSize,
  normalizeNoteHexColor,
  noteFirstLine,
  noteInlineText,
  notePlainText,
  type NoteBlockNode,
  type NoteBlockquoteNode,
  type NoteBulletListNode,
  type NoteCodeBlockNode,
  type NoteDocument,
  type NoteHeadingNode,
  type NoteHighlightValue,
  type NoteImageBlockNode,
  type NoteInlineNode,
  type NoteListItemNode,
  type NoteListStyle,
  type NoteMark,
  type NoteMediaBlockNode,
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
  type NoteToggleNode,
} from "../../../../entities/note.ts";
import { parseInternalNoteHref } from "./note-markdown-codec.ts";
import {
  parseMediaLink,
  parseSourceLocationFromHref,
  parseTimestampSeconds,
  parseYouTubeVideoId,
  type NoteMediaItem,
} from "./note-media.ts";

// ============================================================================
// Outline / Heading Extraction
// ============================================================================

export type DocHeadingItem = {
  blockId: string;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  isToggleHeading: boolean;
  ancestorToggleIds: string[];
};

function collectHeadings(
  blocks: readonly NoteBlockNode[],
  ancestorToggleIds: readonly string[],
  out: DocHeadingItem[],
): void {
  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        const text = noteInlineText(block.content).replace(/\s+/g, " ").trim();
        if (text) {
          out.push({
            blockId: block.attrs.blockId,
            level: block.attrs.level,
            text,
            isToggleHeading: false,
            ancestorToggleIds: [...ancestorToggleIds],
          });
        }
        break;
      }
      case "toggle": {
        const [summary, body] = block.content;
        const level = block.attrs.headingLevel;
        if (level && level >= 1 && level <= 6) {
          const text = noteInlineText(summary?.content).replace(/\s+/g, " ").trim();
          if (text) {
            out.push({
              blockId: block.attrs.blockId,
              level: level as 1 | 2 | 3 | 4 | 5 | 6,
              text,
              isToggleHeading: true,
              ancestorToggleIds: [...ancestorToggleIds],
            });
          }
        }
        if (body?.content.length) {
          collectHeadings(body.content, [...ancestorToggleIds, block.attrs.blockId], out);
        }
        break;
      }
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "listItem":
      case "taskItem":
      case "blockquote":
        collectHeadings(block.content, ancestorToggleIds, out);
        break;
      case "table":
        for (const row of block.content) {
          for (const cell of row.content) {
            collectHeadings(cell.content, ancestorToggleIds, out);
          }
        }
        break;
      default:
        break;
    }
  }
}

/** Extracts H1–H6 headings and toggle headings from a Canonical Doc JSON v2 document. */
export function extractDocHeadings(doc: NoteDocument | null | undefined): DocHeadingItem[] {
  if (!doc || doc.type !== "doc" || doc.version !== 2) return [];
  const out: DocHeadingItem[] = [];
  collectHeadings(doc.content, [], out);
  return out;
}

// ============================================================================
// Block Lookup & Preview
// ============================================================================

export type DocBlockMatch = {
  node: NoteBlockNode;
  path: number[];
  ancestorToggleIds: string[];
};

function findBlockInList(
  blocks: readonly NoteBlockNode[],
  blockId: string,
  path: readonly number[],
  ancestorToggleIds: readonly string[],
): DocBlockMatch | null {
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const nextPath = [...path, i];
    if (block.attrs.blockId === blockId) {
      return { node: block, path: nextPath, ancestorToggleIds: [...ancestorToggleIds] };
    }
    switch (block.type) {
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "listItem":
      case "taskItem":
      case "blockquote": {
        const found = findBlockInList(block.content, blockId, nextPath, ancestorToggleIds);
        if (found) return found;
        break;
      }
      case "toggle": {
        const body = block.content[1];
        if (body?.content.length) {
          const found = findBlockInList(
            body.content,
            blockId,
            [...nextPath, 1],
            [...ancestorToggleIds, block.attrs.blockId],
          );
          if (found) return found;
        }
        break;
      }
      case "table": {
        for (let r = 0; r < block.content.length; r += 1) {
          const row = block.content[r];
          for (let c = 0; c < row.content.length; c += 1) {
            const cell = row.content[c];
            const found = findBlockInList(cell.content, blockId, [...nextPath, r, c], ancestorToggleIds);
            if (found) return found;
          }
        }
        break;
      }
      default:
        break;
    }
  }
  return null;
}

/** Locates any addressable block by `attrs.blockId`, returning its node, index path, and enclosing toggle IDs. */
export function findBlockById(
  doc: NoteDocument | null | undefined,
  blockId: string,
): DocBlockMatch | null {
  if (!doc || !blockId) return null;
  return findBlockInList(doc.content, blockId, [], []);
}

function truncateText(text: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return `${chars.slice(0, maxLength - 1).join("").trimEnd()}…`;
}

/** Returns a single-line readable excerpt for the block matching `blockId`, or `null` when absent/empty. */
export function findBlockPreviewInDoc(
  doc: NoteDocument | null | undefined,
  blockId: string,
  maxLength = 120,
): string | null {
  const match = findBlockById(doc, blockId);
  if (!match) return null;
  const raw = notePlainText({ type: "doc", version: 2, content: [match.node] })
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return null;
  return truncateText(raw, maxLength);
}

/** Plain-text body excerpt skipping the leading title block when it matches `noteFirstLine`. */
export function noteDocBodyExcerpt(doc: NoteDocument | null | undefined, maxLength = 180): string {
  if (!doc || maxLength <= 0) return "";
  const title = noteFirstLine(doc);
  const lines = notePlainText(doc).split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return "";
  const bodyLines = title && lines[0] === title ? lines.slice(1) : lines;
  const joined = bodyLines.join(" ").replace(/\s+/g, " ").trim();
  return joined ? truncateText(joined, maxLength) : "";
}

// ============================================================================
// Immutable Document Mutations
// ============================================================================

function mapBlocksImmutable(
  blocks: readonly NoteBlockNode[],
  visitor: (block: NoteBlockNode) => NoteBlockNode | null,
): { blocks: NoteBlockNode[]; changed: boolean } {
  let changed = false;
  const out: NoteBlockNode[] = [];

  for (const block of blocks) {
    const visited = visitor(block);
    if (visited === null) {
      changed = true;
      continue;
    }
    if (visited !== block) {
      changed = true;
      out.push(visited);
      continue;
    }

    switch (block.type) {
      case "bulletList": {
        const res = mapBlocksImmutable(block.content, visitor);
        if (res.changed) {
          changed = true;
          const items = res.blocks as NoteListItemNode[];
          if (items.length > 0) out.push({ ...block, content: items });
        } else {
          out.push(block);
        }
        break;
      }
      case "orderedList": {
        const res = mapBlocksImmutable(block.content, visitor);
        if (res.changed) {
          changed = true;
          const items = res.blocks as NoteListItemNode[];
          if (items.length > 0) out.push({ ...block, content: items });
        } else {
          out.push(block);
        }
        break;
      }
      case "taskList": {
        const res = mapBlocksImmutable(block.content, visitor);
        if (res.changed) {
          changed = true;
          const items = res.blocks as NoteTaskItemNode[];
          if (items.length > 0) out.push({ ...block, content: items });
        } else {
          out.push(block);
        }
        break;
      }
      case "listItem":
      case "taskItem":
      case "blockquote": {
        const res = mapBlocksImmutable(block.content, visitor);
        if (res.changed) {
          changed = true;
          const nextContent = res.blocks.length > 0
            ? res.blocks
            : [{ type: "paragraph" as const, attrs: { blockId: generateBlockId() } }];
          out.push({ ...block, content: nextContent });
        } else {
          out.push(block);
        }
        break;
      }
      case "toggle": {
        const [summary, body] = block.content;
        const res = mapBlocksImmutable(body.content, visitor);
        if (res.changed) {
          changed = true;
          const nextBody = res.blocks.length > 0
            ? res.blocks
            : [{ type: "paragraph" as const, attrs: { blockId: generateBlockId() } }];
          out.push({
            ...block,
            content: [summary, { type: "toggleContent", content: nextBody }],
          });
        } else {
          out.push(block);
        }
        break;
      }
      case "table": {
        let tableChanged = false;
        const nextRows: NoteTableRowNode[] = block.content.map((row) => {
          let rowChanged = false;
          const nextCells = row.content.map((cell) => {
            const res = mapBlocksImmutable(cell.content, visitor);
            if (!res.changed) return cell;
            rowChanged = true;
            const nextCellContent = res.blocks.length > 0
              ? res.blocks
              : [{ type: "paragraph" as const, attrs: { blockId: generateBlockId() } }];
            return { ...cell, content: nextCellContent };
          });
          if (!rowChanged) return row;
          tableChanged = true;
          return { ...row, content: nextCells };
        });
        if (tableChanged) {
          changed = true;
          out.push({ ...block, content: nextRows });
        } else {
          out.push(block);
        }
        break;
      }
      default:
        out.push(block);
        break;
    }
  }

  return { blocks: changed ? out : (blocks as NoteBlockNode[]), changed };
}

/**
 * Immutably updates (or removes when `updater` returns `null`) the block with `attrs.blockId === blockId`.
 * Returns the original `doc` reference when `blockId` is not found or unchanged.
 */
export function updateDocBlockById(
  doc: NoteDocument,
  blockId: string,
  updater: (node: NoteBlockNode) => NoteBlockNode | null,
): NoteDocument {
  if (!blockId) return doc;
  const res = mapBlocksImmutable(doc.content, (block) => (
    block.attrs.blockId === blockId ? updater(block) : block
  ));
  if (!res.changed) return doc;
  const content = res.blocks.length > 0
    ? res.blocks
    : [{ type: "paragraph" as const, attrs: { blockId: generateBlockId() } }];
  return { type: "doc", version: 2, content };
}

/**
 * Toggles (or explicitly sets) a `taskItem`'s `checked` state by `blockId` or 0-based `taskIndex`.
 */
export function toggleTaskInDoc(
  doc: NoteDocument,
  target: { blockId?: string; taskIndex?: number },
  checked?: boolean,
): NoteDocument {
  if (target.blockId) {
    return updateDocBlockById(doc, target.blockId, (block) => {
      if (block.type !== "taskItem") return block;
      const nextChecked = typeof checked === "boolean" ? checked : !block.attrs.checked;
      if (nextChecked === block.attrs.checked) return block;
      return { ...block, attrs: { ...block.attrs, checked: nextChecked } };
    });
  }
  if (typeof target.taskIndex !== "number" || !Number.isInteger(target.taskIndex) || target.taskIndex < 0) {
    return doc;
  }
  let seen = 0;
  const targetIdx = target.taskIndex;
  const res = mapBlocksImmutable(doc.content, (block) => {
    if (block.type !== "taskItem") return block;
    const current = seen;
    seen += 1;
    if (current !== targetIdx) return block;
    const nextChecked = typeof checked === "boolean" ? checked : !block.attrs.checked;
    if (nextChecked === block.attrs.checked) return block;
    return { ...block, attrs: { ...block.attrs, checked: nextChecked } };
  });
  return res.changed ? { type: "doc", version: 2, content: res.blocks } : doc;
}

/**
 * Toggles (or explicitly sets) a `toggle` block's `open` state by `blockId`.
 */
export function toggleCollapseInDoc(
  doc: NoteDocument,
  blockId: string,
  open?: boolean,
): NoteDocument {
  return updateDocBlockById(doc, blockId, (block) => {
    if (block.type !== "toggle") return block;
    const nextOpen = typeof open === "boolean" ? open : !block.attrs.open;
    if (nextOpen === block.attrs.open) return block;
    return { ...block, attrs: { ...block.attrs, open: nextOpen } };
  });
}

// ============================================================================
// Full-Document Search (including code, math, mermaid & collapsed toggles)
// ============================================================================

export type DocSearchMatchField =
  | "content"
  | "summary"
  | "code"
  | "latex"
  | "mermaid"
  | "caption"
  | "title"
  | "url";

export type DocSearchMatch = {
  blockId: string;
  blockType: NoteBlockNode["type"];
  field: DocSearchMatchField;
  start: number;
  end: number;
  matchText: string;
  excerpt: string;
  ancestorToggleIds: string[];
};

function makeMatchExcerpt(text: string, start: number, end: number, radius = 36): string {
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  const slice = text.slice(from, to).replace(/\s+/g, " ").trim();
  const prefix = from > 0 ? "…" : "";
  const suffix = to < text.length ? "…" : "";
  return `${prefix}${slice}${suffix}`;
}

function collectTextMatches(
  text: string,
  needle: string,
  caseSensitive: boolean,
  meta: {
    blockId: string;
    blockType: NoteBlockNode["type"];
    field: DocSearchMatchField;
    ancestorToggleIds: readonly string[];
  },
  out: DocSearchMatch[],
): void {
  if (!text || !needle) return;
  const haystack = caseSensitive ? text : text.toLowerCase();
  const target = caseSensitive ? needle : needle.toLowerCase();
  let offset = 0;
  while (offset <= haystack.length - target.length) {
    const idx = haystack.indexOf(target, offset);
    if (idx === -1) break;
    const end = idx + target.length;
    out.push({
      blockId: meta.blockId,
      blockType: meta.blockType,
      field: meta.field,
      start: idx,
      end,
      matchText: text.slice(idx, end),
      excerpt: makeMatchExcerpt(text, idx, end),
      ancestorToggleIds: [...meta.ancestorToggleIds],
    });
    offset = end;
  }
}

function searchBlocks(
  blocks: readonly NoteBlockNode[],
  query: string,
  caseSensitive: boolean,
  ancestorToggleIds: readonly string[],
  out: DocSearchMatch[],
): void {
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph":
      case "heading":
        collectTextMatches(
          noteInlineText(block.content),
          query,
          caseSensitive,
          { blockId: block.attrs.blockId, blockType: block.type, field: "content", ancestorToggleIds },
          out,
        );
        break;
      case "codeBlock": {
        const code = (block.content ?? []).map((n) => n.text).join("");
        collectTextMatches(
          code,
          query,
          caseSensitive,
          { blockId: block.attrs.blockId, blockType: block.type, field: "code", ancestorToggleIds },
          out,
        );
        break;
      }
      case "mathBlock":
        collectTextMatches(
          block.attrs.latex,
          query,
          caseSensitive,
          { blockId: block.attrs.blockId, blockType: block.type, field: "latex", ancestorToggleIds },
          out,
        );
        break;
      case "mermaidBlock":
        collectTextMatches(
          block.attrs.source,
          query,
          caseSensitive,
          { blockId: block.attrs.blockId, blockType: block.type, field: "mermaid", ancestorToggleIds },
          out,
        );
        break;
      case "toggle": {
        const [summary, body] = block.content;
        collectTextMatches(
          noteInlineText(summary?.content),
          query,
          caseSensitive,
          { blockId: block.attrs.blockId, blockType: block.type, field: "summary", ancestorToggleIds },
          out,
        );
        if (body?.content.length) {
          searchBlocks(body.content, query, caseSensitive, [...ancestorToggleIds, block.attrs.blockId], out);
        }
        break;
      }
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "listItem":
      case "taskItem":
      case "blockquote":
        searchBlocks(block.content, query, caseSensitive, ancestorToggleIds, out);
        break;
      case "table":
        for (const row of block.content) {
          for (const cell of row.content) {
            searchBlocks(cell.content, query, caseSensitive, ancestorToggleIds, out);
          }
        }
        break;
      case "imageBlock": {
        const caption = [block.attrs.caption, block.attrs.alt].filter(Boolean).join(" ");
        collectTextMatches(
          caption,
          query,
          caseSensitive,
          { blockId: block.attrs.blockId, blockType: block.type, field: "caption", ancestorToggleIds },
          out,
        );
        break;
      }
      case "mediaBlock":
        if (block.attrs.title) {
          collectTextMatches(
            block.attrs.title,
            query,
            caseSensitive,
            { blockId: block.attrs.blockId, blockType: block.type, field: "title", ancestorToggleIds },
            out,
          );
        }
        break;
      case "bookmarkBlock":
        if (block.attrs.title || block.attrs.description) {
          const text = [block.attrs.title, block.attrs.description].filter(Boolean).join(" — ");
          collectTextMatches(
            text,
            query,
            caseSensitive,
            { blockId: block.attrs.blockId, blockType: block.type, field: "title", ancestorToggleIds },
            out,
          );
        }
        collectTextMatches(
          block.attrs.url,
          query,
          caseSensitive,
          { blockId: block.attrs.blockId, blockType: block.type, field: "url", ancestorToggleIds },
          out,
        );
        break;
      case "embedBlock":
        if (block.attrs.label) {
          collectTextMatches(
            block.attrs.label,
            query,
            caseSensitive,
            { blockId: block.attrs.blockId, blockType: block.type, field: "title", ancestorToggleIds },
            out,
          );
        }
        break;
      case "horizontalRule":
        break;
    }
  }
}

/**
 * Searches all blocks in a v2 document — including code blocks, math blocks, mermaid blocks,
 * tables, and collapsed toggles — returning `ancestorToggleIds` for auto-expansion.
 */
export function searchDocMatches(
  doc: NoteDocument | null | undefined,
  query: string,
  options?: { caseSensitive?: boolean },
): DocSearchMatch[] {
  if (!doc || !query) return [];
  const out: DocSearchMatch[] = [];
  searchBlocks(doc.content, query, Boolean(options?.caseSensitive), [], out);
  return out;
}

// ============================================================================
// Card Title / Body Split & Join (v2 equivalent of card-document-sections.ts)
// ============================================================================

export type CardDocSections = {
  title: string;
  titleBlockId: string | null;
  titleKind: "heading" | "paragraph";
  editableTitle: boolean;
  bodyDoc: NoteDocument;
};

/**
 * Splits a v2 NoteDocument into a leading editable title block (H1 or leading single-line paragraph)
 * and remaining body document, preserving the title block's `blockId`.
 */
export function splitCardDocTitleAndBody(doc: NoteDocument): CardDocSections {
  if (isEmptyNoteDocument(doc)) {
    return {
      title: "",
      titleBlockId: doc.content[0]?.attrs.blockId ?? null,
      titleKind: "heading",
      editableTitle: true,
      bodyDoc: emptyNoteDocument(),
    };
  }

  const first = doc.content[0];
  if (first.type === "heading" && first.attrs.level === 1) {
    const title = noteInlineText(first.content).replace(/\r?\n/g, " ").trim();
    const rest = doc.content.slice(1);
    return {
      title,
      titleBlockId: first.attrs.blockId,
      titleKind: "heading",
      editableTitle: true,
      bodyDoc: rest.length > 0 ? { type: "doc", version: 2, content: rest } : emptyNoteDocument(),
    };
  }

  if (first.type === "paragraph") {
    const raw = noteInlineText(first.content);
    const trimmed = raw.trim();
    if (trimmed && !raw.includes("\n")) {
      const rest = doc.content.slice(1);
      return {
        title: trimmed,
        titleBlockId: first.attrs.blockId,
        titleKind: "paragraph",
        editableTitle: true,
        bodyDoc: rest.length > 0 ? { type: "doc", version: 2, content: rest } : emptyNoteDocument(),
      };
    }
  }

  return {
    title: "",
    titleBlockId: null,
    titleKind: "heading",
    editableTitle: false,
    bodyDoc: doc,
  };
}

/**
 * Rejoins an editable title and body document into a Canonical Doc JSON v2 document,
 * preserving the original H1/paragraph `blockId` when provided.
 */
export function joinCardDocTitleAndBody(
  title: string,
  bodyDoc: NoteDocument,
  options?: { titleBlockId?: string | null; titleKind?: "heading" | "paragraph" },
): NoteDocument {
  const cleanTitle = title.replace(/\r?\n/g, " ").trim();
  const bodyBlocks = isEmptyNoteDocument(bodyDoc) ? [] : bodyDoc.content;
  const preferredId = options?.titleBlockId && isValidNoteBlockId(options.titleBlockId)
    ? options.titleBlockId
    : undefined;

  if (!cleanTitle) {
    if (bodyBlocks.length === 0) {
      return emptyNoteDocument(preferredId);
    }
    return ensureUniqueBlockIds({ type: "doc", version: 2, content: bodyBlocks });
  }

  const blockId = preferredId ?? generateBlockId();
  const titleBlock: NoteHeadingNode | NoteParagraphNode = options?.titleKind === "paragraph"
    ? {
        type: "paragraph",
        attrs: { blockId },
        content: [{ type: "text", text: cleanTitle }],
      }
    : {
        type: "heading",
        attrs: { blockId, level: 1 },
        content: [{ type: "text", text: cleanTitle }],
      };

  return ensureUniqueBlockIds({ type: "doc", version: 2, content: [titleBlock, ...bodyBlocks] });
}

// ============================================================================
// Primary Media Extraction / Strip / Restore (for NoteSourcePanel)
// ============================================================================

function extractUrlPage(src: string): number | undefined {
  try {
    const parsed = new URL(src, "http://notespace.local");
    const hashMatch = /(?:^|[&#])page=(\d+)/i.exec(parsed.hash);
    if (hashMatch) {
      const page = Number.parseInt(hashMatch[1], 10);
      if (Number.isFinite(page) && page > 0) return page;
    }
    const queryPage = parsed.searchParams.get("page");
    if (queryPage) {
      const page = Number.parseInt(queryPage, 10);
      if (Number.isFinite(page) && page > 0) return page;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

function extractUrlStartSeconds(src: string): number | undefined {
  try {
    const parsed = new URL(src, "http://notespace.local");
    const hashMatch = /(?:^|[&#])t=([^&]+)/i.exec(parsed.hash);
    if (hashMatch) {
      const secs = parseTimestampSeconds(decodeURIComponent(hashMatch[1]));
      if (secs !== null) return secs;
    }
    const queryT = parsed.searchParams.get("t") ?? parsed.searchParams.get("start");
    if (queryT) {
      const secs = parseTimestampSeconds(queryT);
      if (secs !== null) return secs;
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

function mediaBlockToPrimaryItem(block: NoteMediaBlockNode): NoteMediaItem | null {
  const { mediaType, src, title, width } = block.attrs;
  if (!src?.trim()) return null;

  if (mediaType === "pdf") {
    const page = extractUrlPage(src);
    return {
      mediaType: "pdf",
      label: title?.trim() || "PDF Document",
      src,
      ...(page !== undefined ? { page } : {}),
    };
  }
  if (mediaType === "audio") {
    const startSeconds = extractUrlStartSeconds(src);
    return {
      mediaType: "audio",
      label: title?.trim() || "Audio",
      src,
      ...(startSeconds !== undefined ? { startSeconds } : {}),
    };
  }
  if (mediaType === "video" || mediaType === "embed") {
    const youtubeId = parseYouTubeVideoId(src);
    const startSeconds = extractUrlStartSeconds(src);
    const widthPx = typeof width === "number" && Number.isFinite(width) && width > 0 ? width : undefined;
    if (youtubeId) {
      return {
        mediaType: "youtube",
        label: title?.trim() || "YouTube Video",
        src,
        youtubeId,
        ...(startSeconds !== undefined ? { startSeconds } : {}),
        ...(widthPx !== undefined ? { widthPx } : {}),
      };
    }
    if (mediaType === "video") {
      return {
        mediaType: "video",
        label: title?.trim() || "Video",
        src,
        ...(startSeconds !== undefined ? { startSeconds } : {}),
        ...(widthPx !== undefined ? { widthPx } : {}),
      };
    }
  }
  return null;
}

function findPrimaryMediaInBlocks(blocks: readonly NoteBlockNode[]): NoteMediaItem | null {
  for (const block of blocks) {
    if (block.type === "mediaBlock") {
      const item = mediaBlockToPrimaryItem(block);
      if (item) return item;
    } else if (block.type === "paragraph") {
      for (const inline of block.content ?? []) {
        if (inline.type === "text") {
          const linkMark = inline.marks?.find((m) => m.type === "link");
          if (linkMark && linkMark.type === "link") {
            const item = parseMediaLink(inline.text, linkMark.attrs.href);
            if (item) return item;
          }
          const bareMatches = inline.text.match(/https?:\/\/[^\s<>)]+/g);
          if (bareMatches) {
            for (const url of bareMatches) {
              const item = parseMediaLink(url, url);
              if (item) return item;
            }
          }
        }
      }
    } else if (
      block.type === "bulletList"
      || block.type === "orderedList"
      || block.type === "taskList"
      || block.type === "listItem"
      || block.type === "taskItem"
      || block.type === "blockquote"
    ) {
      const nested = findPrimaryMediaInBlocks(block.content);
      if (nested) return nested;
    } else if (block.type === "toggle") {
      const nested = findPrimaryMediaInBlocks(block.content[1]?.content ?? []);
      if (nested) return nested;
    }
  }
  return null;
}

/** Extracts the first primary source media item (PDF, video, audio, or YouTube) from a v2 document. */
export function extractPrimaryMediaFromDoc(doc: NoteDocument | null | undefined): NoteMediaItem | null {
  if (!doc) return null;
  return findPrimaryMediaInBlocks(doc.content);
}

/** Strips the first top-level primary `mediaBlock` from a v2 document for split Source/Notes editing. */
export function stripPrimaryMediaFromDoc(doc: NoteDocument): {
  primaryMedia: NoteMediaBlockNode | null;
  notesDoc: NoteDocument;
} {
  const index = doc.content.findIndex(
    (block): block is NoteMediaBlockNode => block.type === "mediaBlock" && mediaBlockToPrimaryItem(block) !== null,
  );
  if (index === -1) {
    return { primaryMedia: null, notesDoc: doc };
  }
  const primaryMedia = doc.content[index] as NoteMediaBlockNode;
  const remaining = [...doc.content.slice(0, index), ...doc.content.slice(index + 1)];
  return {
    primaryMedia,
    notesDoc: remaining.length > 0 ? { type: "doc", version: 2, content: remaining } : emptyNoteDocument(),
  };
}

/** Restores a previously stripped primary `mediaBlock` into an edited notes document without duplicating it. */
export function restorePrimaryMediaInDoc(
  notesDoc: NoteDocument,
  media: NoteMediaBlockNode | null,
): NoteDocument {
  if (!media) return notesDoc;
  const alreadyPresent = notesDoc.content.some(
    (block) => block.type === "mediaBlock"
      && (block.attrs.blockId === media.attrs.blockId
        || (block.attrs.mediaType === media.attrs.mediaType && block.attrs.src === media.attrs.src)),
  );
  if (alreadyPresent) return notesDoc;
  const bodyBlocks = isEmptyNoteDocument(notesDoc) ? [] : notesDoc.content;
  return ensureUniqueBlockIds({
    type: "doc",
    version: 2,
    content: [media, ...bodyBlocks],
  });
}

// ============================================================================
// Pure External HTML Clipboard Sanitizer -> NoteDocument v2
// ============================================================================

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (match, dec?: string, hex?: string, named?: string) => {
    try {
      if (dec) return String.fromCodePoint(Number.parseInt(dec, 10));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    } catch {
      return match;
    }
    const lower = named?.toLowerCase();
    return lower && lower in HTML_ENTITIES ? HTML_ENTITIES[lower] : match;
  });
}

const STRIPPED_SUBTREE_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "applet",
  "noscript",
  "template",
  "svg",
  "head",
  "title",
  "form",
  "button",
  "select",
  "textarea",
]);

const VOID_HTML_TAGS = new Set([
  "br",
  "hr",
  "img",
  "input",
  "meta",
  "link",
  "area",
  "base",
  "col",
  "param",
  "source",
  "track",
  "wbr",
]);

type HtmlElementNode = {
  kind: "element";
  tag: string;
  attrs: Record<string, string>;
  children: HtmlAstNode[];
};

type HtmlTextNode = {
  kind: "text";
  text: string;
};

type HtmlAstNode = HtmlElementNode | HtmlTextNode;

function parseHtmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(raw)) !== null) {
    const name = match[1].toLowerCase();
    // Security: strip all event handler attributes and unsafe execution attributes immediately.
    if (/^on[a-z]/.test(name) || name === "srcdoc" || name === "formaction") continue;
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtmlEntities(val);
  }
  return attrs;
}

function parseHtmlToAst(html: string): HtmlAstNode[] {
  const root: HtmlElementNode = { kind: "element", tag: "#root", attrs: {}, children: [] };
  const stack: HtmlElementNode[] = [root];
  const len = html.length;
  let i = 0;

  const current = () => stack[stack.length - 1];

  const closeTagIfOpen = (tag: string) => {
    for (let idx = stack.length - 1; idx > 0; idx -= 1) {
      if (stack[idx].tag === tag) {
        stack.length = idx;
        return;
      }
    }
  };

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      const text = decodeHtmlEntities(html.slice(i));
      if (text) current().children.push({ kind: "text", text });
      break;
    }
    if (lt > i) {
      const text = decodeHtmlEntities(html.slice(i, lt));
      if (text) current().children.push({ kind: "text", text });
      i = lt;
    }

    // HTML comment
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Doctype / declaration / CDATA
    if (html.startsWith("<!", i) || html.startsWith("<?", i)) {
      const end = html.indexOf(">", i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag
    if (html[i + 1] === "/") {
      const end = html.indexOf(">", i + 2);
      if (end === -1) break;
      const closeName = html.slice(i + 2, end).trim().toLowerCase().split(/\s+/)[0] ?? "";
      closeTagIfOpen(closeName);
      i = end + 1;
      continue;
    }

    // Opening tag: scan past quoted attribute values to find matching `>`
    let j = i + 1;
    let quote: string | null = null;
    while (j < len) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j += 1;
    }
    if (j >= len) {
      const text = decodeHtmlEntities(html.slice(i));
      if (text) current().children.push({ kind: "text", text });
      break;
    }

    const inside = html.slice(i + 1, j).trim();
    const selfClosing = inside.endsWith("/");
    const cleanInside = selfClosing ? inside.slice(0, -1).trim() : inside;
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9-]*)(?:\s+([\s\S]*))?$/.exec(cleanInside);
    if (!tagMatch) {
      i = j + 1;
      continue;
    }

    const tag = tagMatch[1].toLowerCase();
    const attrRaw = tagMatch[2] ?? "";
    i = j + 1;

    // Dangerous subtree: discard entire element + content up to matching closing tag.
    if (STRIPPED_SUBTREE_TAGS.has(tag)) {
      if (!selfClosing && !VOID_HTML_TAGS.has(tag)) {
        const closeRe = new RegExp(`</${tag}\\s*>`, "ig");
        closeRe.lastIndex = i;
        const closeMatch = closeRe.exec(html);
        i = closeMatch ? closeMatch.index + closeMatch[0].length : len;
      }
      continue;
    }

    // Implicit auto-closing rules for common unclosed HTML tags
    if (tag === "li" && current().tag === "li") stack.pop();
    if (tag === "p" && current().tag === "p") stack.pop();
    if ((tag === "td" || tag === "th") && (current().tag === "td" || current().tag === "th")) stack.pop();
    if (tag === "tr") {
      if (current().tag === "td" || current().tag === "th") stack.pop();
      if (current().tag === "tr") stack.pop();
    }

    const attrs = parseHtmlAttributes(attrRaw);
    const el: HtmlElementNode = { kind: "element", tag, attrs, children: [] };
    current().children.push(el);
    if (!selfClosing && !VOID_HTML_TAGS.has(tag)) {
      stack.push(el);
    }
  }

  return root.children;
}

const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);

function isSafeExternalImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith("//") || /[\r\n\s]/.test(trimmed)) return false;
  if (isNoteAssetSrc(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return (protocol === "http:" || protocol === "https:") && parsed.host.length > 0;
  } catch {
    return false;
  }
}

function readStyleProperty(style: string | undefined, property: string): string | null {
  if (!style) return null;
  const re = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "i");
  return re.exec(style)?.[1]?.trim() ?? null;
}

function parseHtmlAlign(attrs: Record<string, string>): NoteTextAlign | null {
  const raw = (attrs.align || readStyleProperty(attrs.style, "text-align") || "").toLowerCase();
  if (raw === "left" || raw === "center" || raw === "right") return raw;
  return null;
}

function htmlTextContent(nodes: readonly HtmlAstNode[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.kind === "text") out += node.text;
    else if (node.tag === "br") out += "\n";
    else out += htmlTextContent(node.children);
  }
  return out;
}

function pushSanitizedInline(out: NoteInlineNode[], node: NoteInlineNode): void {
  if (node.type === "text") {
    if (!node.text) return;
    const prev = out.at(-1);
    if (prev && prev.type === "text") {
      const sameMarks = JSON.stringify(prev.marks ?? []) === JSON.stringify(node.marks ?? []);
      if (sameMarks) {
        prev.text += node.text;
        return;
      }
    }
  }
  out.push(node);
}

function addInlineMark(marks: readonly NoteMark[], next: NoteMark): NoteMark[] {
  return [...marks.filter((m) => m.type !== next.type), next];
}

function convertHtmlInlineNodes(
  nodes: readonly HtmlAstNode[],
  marks: readonly NoteMark[],
  out: NoteInlineNode[],
): void {
  for (const node of nodes) {
    if (node.kind === "text") {
      const collapsed = node.text.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ");
      if (!collapsed) continue;
      pushSanitizedInline(out, {
        type: "text",
        text: collapsed,
        ...(marks.length ? { marks: [...marks] } : {}),
      });
      continue;
    }

    switch (node.tag) {
      case "br":
        pushSanitizedInline(out, { type: "hardBreak" });
        break;
      case "strong":
      case "b":
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "bold" }), out);
        break;
      case "em":
      case "i":
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "italic" }), out);
        break;
      case "u":
      case "ins":
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "underline" }), out);
        break;
      case "s":
      case "del":
      case "strike":
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "strike" }), out);
        break;
      case "code":
      case "kbd":
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "code" }), out);
        break;
      case "sup":
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "superscript" }), out);
        break;
      case "sub":
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "subscript" }), out);
        break;
      case "mark": {
        const rawTone = node.attrs["data-tone"]?.trim();
        const tone: NoteHighlightValue = rawTone && HIGHLIGHT_TONE_SET.has(rawTone)
          ? (rawTone as NoteHighlightValue)
          : (normalizeNoteHexColor(rawTone) ?? "yellow");
        convertHtmlInlineNodes(node.children, addInlineMark(marks, { type: "highlight", attrs: { tone } }), out);
        break;
      }
      case "span": {
        const rawColor = node.attrs["data-color"]?.trim() || readStyleProperty(node.attrs.style, "color") || "";
        let nextMarks = marks;
        if (TEXT_COLOR_TONE_SET.has(rawColor)) {
          nextMarks = addInlineMark(nextMarks, { type: "textColor", attrs: { color: rawColor as NoteTextColorValue } });
        } else {
          const hex = normalizeNoteHexColor(rawColor);
          if (hex) {
            nextMarks = addInlineMark(nextMarks, { type: "textColor", attrs: { color: hex } });
          }
        }
        const fontWeight = readStyleProperty(node.attrs.style, "font-weight");
        if (fontWeight && (fontWeight === "bold" || Number.parseInt(fontWeight, 10) >= 600)) {
          nextMarks = addInlineMark(nextMarks, { type: "bold" });
        }
        if (readStyleProperty(node.attrs.style, "font-style") === "italic") {
          nextMarks = addInlineMark(nextMarks, { type: "italic" });
        }
        const decoration = readStyleProperty(node.attrs.style, "text-decoration") ?? "";
        if (decoration.includes("underline")) nextMarks = addInlineMark(nextMarks, { type: "underline" });
        if (decoration.includes("line-through")) nextMarks = addInlineMark(nextMarks, { type: "strike" });
        const rawSize = node.attrs["data-font-size"]?.trim() || readStyleProperty(node.attrs.style, "font-size") || "";
        const normalizedSize = normalizeNoteFontSize(rawSize);
        if (normalizedSize) {
          nextMarks = addInlineMark(nextMarks, { type: "fontSize", attrs: { size: normalizedSize } });
        }
        const rawFamily = node.attrs["data-font-family"]?.trim() || readStyleProperty(node.attrs.style, "font-family") || "";
        const normalizedFamily = normalizeNoteFontFamily(rawFamily)
          ?? (/serif/i.test(rawFamily) && !/sans-serif/i.test(rawFamily)
            ? "serif"
            : /mono|consolas|courier|menlo/i.test(rawFamily)
              ? "mono"
              : null);
        if (normalizedFamily) {
          nextMarks = addInlineMark(nextMarks, { type: "fontFamily", attrs: { family: normalizedFamily } });
        }
        const verticalAlign = readStyleProperty(node.attrs.style, "vertical-align");
        if (verticalAlign === "super") nextMarks = addInlineMark(nextMarks, { type: "superscript" });
        if (verticalAlign === "sub") nextMarks = addInlineMark(nextMarks, { type: "subscript" });
        convertHtmlInlineNodes(node.children, nextMarks, out);
        break;
      }
      case "a": {
        const href = (node.attrs.href ?? "").trim();
        const internal = parseInternalNoteHref(href);
        if (internal) {
          const label = htmlTextContent(node.children).replace(/\s+/g, " ").trim();
          const refNode: NoteReferenceNode = internal.kind === "date"
            ? { type: "noteReference", attrs: { targetType: "date", targetId: internal.targetId, date: internal.date, ...(label ? { label } : {}) } }
            : internal.kind === "block"
              ? { type: "noteReference", attrs: { targetType: "block", targetId: internal.targetId, targetBlockId: internal.targetBlockId, ...(label ? { label } : {}) } }
              : internal.kind === "workspace"
                ? { type: "noteReference", attrs: { targetType: "workspace", targetId: internal.targetId, ...(label ? { label } : {}) } }
                : { type: "noteReference", attrs: { targetType: "note", targetId: internal.targetId, ...(label ? { label } : {}) } };
          pushSanitizedInline(out, refNode);
          break;
        }
        const nextMarks = isSafeNoteLink(href)
          ? addInlineMark(marks, { type: "link", attrs: { href } })
          : marks;
        convertHtmlInlineNodes(node.children, nextMarks, out);
        break;
      }
      case "input":
      case "meta":
      case "link":
        break;
      default:
        convertHtmlInlineNodes(node.children, marks, out);
        break;
    }
  }
}

function trimInlineEdges(nodes: NoteInlineNode[]): NoteInlineNode[] {
  const copy = [...nodes];
  while (copy.length > 0 && copy[0].type === "text") {
    const trimmed = copy[0].text.replace(/^ +/, "");
    if (trimmed) {
      copy[0] = { ...copy[0], text: trimmed };
      break;
    }
    copy.shift();
  }
  while (copy.length > 0 && copy[copy.length - 1].type === "text") {
    const last = copy[copy.length - 1];
    if (last.type !== "text") break;
    const trimmed = last.text.replace(/ +$/, "");
    if (trimmed) {
      copy[copy.length - 1] = { ...last, text: trimmed };
      break;
    }
    copy.pop();
  }
  return copy;
}

const BLOCK_HTML_TAGS = new Set([
  "html", "body",
  "h1", "h2", "h3", "h4", "h5", "h6",
  "p", "div", "section", "article", "main", "header", "footer", "aside", "nav", "figure", "figcaption",
  "ul", "ol", "li", "dl", "dt", "dd", "blockquote", "pre", "hr", "details", "table", "img",
]);

function hasBlockDescendant(node: HtmlAstNode): boolean {
  if (node.kind !== "element") return false;
  if (BLOCK_HTML_TAGS.has(node.tag)) return true;
  return node.children.some(hasBlockDescendant);
}

function extractCheckboxFromLi(el: HtmlElementNode): { isTask: boolean; checked: boolean; rest: HtmlAstNode[] } {
  const rest: HtmlAstNode[] = [];
  let isTask = false;
  let checked = false;
  for (const child of el.children) {
    if (!isTask && child.kind === "element" && child.tag === "input" && child.attrs.type?.toLowerCase() === "checkbox") {
      isTask = true;
      checked = "checked" in child.attrs && child.attrs.checked !== "false";
      continue;
    }
    rest.push(child);
  }
  return { isTask, checked, rest };
}

function convertHtmlTable(el: HtmlElementNode, genId: () => string): NoteTableNode | null {
  const trNodes: HtmlElementNode[] = [];
  const collectRows = (nodes: readonly HtmlAstNode[]) => {
    for (const child of nodes) {
      if (child.kind !== "element") continue;
      if (child.tag === "tr") trNodes.push(child);
      else if (child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot") {
        collectRows(child.children);
      }
    }
  };
  collectRows(el.children);
  if (trNodes.length === 0) return null;

  const rows: NoteTableRowNode[] = [];
  for (const tr of trNodes) {
    const cells: Array<NoteTableHeaderNode | NoteTableCellNode> = [];
    for (const child of tr.children) {
      if (child.kind !== "element" || (child.tag !== "th" && child.tag !== "td")) continue;
      const colspan = Number.parseInt(child.attrs.colspan ?? "", 10);
      const rowspan = Number.parseInt(child.attrs.rowspan ?? "", 10);
      const align = parseHtmlAlign(child.attrs);
      const cellAttrs: NoteTableCellAttrs = {};
      if (Number.isFinite(colspan) && colspan > 1) cellAttrs.colspan = colspan;
      if (Number.isFinite(rowspan) && rowspan > 1) cellAttrs.rowspan = rowspan;
      if (align) cellAttrs.textAlign = align;
      const hasAttrs = Object.keys(cellAttrs).length > 0;

      const cellBlocks = convertHtmlBlockNodes(child.children, genId);
      const content = cellBlocks.length > 0
        ? cellBlocks
        : [{ type: "paragraph" as const, attrs: { blockId: genId() } }];
      if (child.tag === "th") {
        cells.push({ type: "tableHeader", ...(hasAttrs ? { attrs: cellAttrs } : {}), content });
      } else {
        cells.push({ type: "tableCell", ...(hasAttrs ? { attrs: cellAttrs } : {}), content });
      }
    }
    if (cells.length > 0) rows.push({ type: "tableRow", content: cells });
  }

  if (rows.length === 0) return null;
  return { type: "table", attrs: { blockId: genId() }, content: rows };
}

function convertHtmlBlockNodes(nodes: readonly HtmlAstNode[], genId: () => string): NoteBlockNode[] {
  const blocks: NoteBlockNode[] = [];
  let inlineBuffer: HtmlAstNode[] = [];

  const flushInlineBuffer = () => {
    if (inlineBuffer.length === 0) return;
    const inlineOut: NoteInlineNode[] = [];
    convertHtmlInlineNodes(inlineBuffer, [], inlineOut);
    inlineBuffer = [];
    const trimmed = trimInlineEdges(inlineOut);
    if (trimmed.length > 0) {
      blocks.push({ type: "paragraph", attrs: { blockId: genId() }, content: trimmed });
    }
  };

  for (const node of nodes) {
    if (node.kind === "text" || (!BLOCK_HTML_TAGS.has(node.tag) && !hasBlockDescendant(node))) {
      inlineBuffer.push(node);
      continue;
    }

    flushInlineBuffer();

    const tag = node.tag;
    if (/^h[1-6]$/.test(tag)) {
      const level = Number.parseInt(tag[1], 10) as 1 | 2 | 3 | 4 | 5 | 6;
      const align = parseHtmlAlign(node.attrs);
      const inlineOut: NoteInlineNode[] = [];
      convertHtmlInlineNodes(node.children, [], inlineOut);
      const trimmed = trimInlineEdges(inlineOut);
      if (trimmed.length > 0) {
        blocks.push({
          type: "heading",
          attrs: { blockId: genId(), level, ...(align ? { textAlign: align } : {}) },
          content: trimmed,
        });
      }
      continue;
    }

    if (tag === "p") {
      const align = parseHtmlAlign(node.attrs);
      const inlineOut: NoteInlineNode[] = [];
      convertHtmlInlineNodes(node.children, [], inlineOut);
      const trimmed = trimInlineEdges(inlineOut);
      if (trimmed.length > 0) {
        blocks.push({
          type: "paragraph",
          attrs: { blockId: genId(), ...(align ? { textAlign: align } : {}) },
          content: trimmed,
        });
      }
      continue;
    }

    if (tag === "hr") {
      blocks.push({ type: "horizontalRule", attrs: { blockId: genId() } });
      continue;
    }

    if (tag === "pre") {
      const codeEl = node.children.find((c): c is HtmlElementNode => c.kind === "element" && c.tag === "code");
      const classAttr = codeEl?.attrs.class ?? node.attrs.class ?? "";
      const langMatch = /(?:^|\s)language-([a-zA-Z0-9_+-]+)/.exec(classAttr);
      const rawCode = htmlTextContent(codeEl ? codeEl.children : node.children).replace(/^\n/, "").replace(/\n$/, "");
      const codeBlock: NoteCodeBlockNode = {
        type: "codeBlock",
        attrs: { blockId: genId(), ...(langMatch?.[1] ? { language: langMatch[1] } : {}) },
        ...(rawCode ? { content: [{ type: "text", text: rawCode }] } : {}),
      };
      blocks.push(codeBlock);
      continue;
    }

    if (tag === "blockquote") {
      const inner = convertHtmlBlockNodes(node.children, genId);
      const bq: NoteBlockquoteNode = {
        type: "blockquote",
        attrs: { blockId: genId() },
        content: inner.length > 0 ? inner : [{ type: "paragraph", attrs: { blockId: genId() } }],
      };
      blocks.push(bq);
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      const liNodes = node.children.filter((c): c is HtmlElementNode => c.kind === "element" && c.tag === "li");
      if (liNodes.length === 0) continue;

      const parsedItems = liNodes.map((li) => {
        const { isTask, checked, rest } = extractCheckboxFromLi(li);
        const childBlocks = convertHtmlBlockNodes(rest, genId);
        return {
          isTask,
          checked,
          content: childBlocks.length > 0
            ? childBlocks
            : [{ type: "paragraph" as const, attrs: { blockId: genId() } }],
        };
      });

      const allTasks = parsedItems.every((item) => item.isTask);
      if (tag === "ul" && allTasks) {
        const taskList: NoteTaskListNode = {
          type: "taskList",
          attrs: { blockId: genId() },
          content: parsedItems.map((item): NoteTaskItemNode => ({
            type: "taskItem",
            attrs: { blockId: genId(), checked: item.checked },
            content: item.content,
          })),
        };
        blocks.push(taskList);
      } else if (tag === "ol") {
        const startNum = Number.parseInt(node.attrs.start ?? "", 10);
        const styleType = readStyleProperty(node.attrs.style, "list-style-type")?.toLowerCase();
        const typeAttr = node.attrs.type;
        let listStyle: NoteListStyle = "decimal";
        if (typeAttr === "a" || styleType === "lower-alpha" || styleType === "lower-latin") listStyle = "lower-alpha";
        else if (typeAttr === "i" || styleType === "lower-roman") listStyle = "lower-roman";

        const orderedList: NoteOrderedListNode = {
          type: "orderedList",
          attrs: {
            blockId: genId(),
            ...(Number.isFinite(startNum) && startNum !== 1 ? { start: startNum } : {}),
            listStyle,
          },
          content: parsedItems.map((item): NoteListItemNode => ({
            type: "listItem",
            attrs: { blockId: genId() },
            content: item.content,
          })),
        };
        blocks.push(orderedList);
      } else {
        const bulletList: NoteBulletListNode = {
          type: "bulletList",
          attrs: { blockId: genId() },
          content: parsedItems.map((item): NoteListItemNode => ({
            type: "listItem",
            attrs: { blockId: genId() },
            content: item.content,
          })),
        };
        blocks.push(bulletList);
      }
      continue;
    }

    if (tag === "details") {
      const summaryEl = node.children.find((c): c is HtmlElementNode => c.kind === "element" && c.tag === "summary");
      const summaryInline: NoteInlineNode[] = [];
      if (summaryEl) {
        convertHtmlInlineNodes(summaryEl.children, [], summaryInline);
      }
      const bodyNodes = node.children.filter((c) => c !== summaryEl);
      const bodyBlocks = convertHtmlBlockNodes(bodyNodes, genId);
      const toggle: NoteToggleNode = {
        type: "toggle",
        attrs: {
          blockId: genId(),
          open: "open" in node.attrs && node.attrs.open !== "false",
        },
        content: [
          { type: "toggleSummary", ...(summaryInline.length ? { content: trimInlineEdges(summaryInline) } : {}) },
          {
            type: "toggleContent",
            content: bodyBlocks.length > 0 ? bodyBlocks : [{ type: "paragraph", attrs: { blockId: genId() } }],
          },
        ],
      };
      blocks.push(toggle);
      continue;
    }

    if (tag === "table") {
      const table = convertHtmlTable(node, genId);
      if (table) blocks.push(table);
      continue;
    }

    if (tag === "img") {
      const src = (node.attrs.src ?? "").trim();
      if (isSafeExternalImageSrc(src)) {
        const width = Number.parseInt(node.attrs.width ?? "", 10);
        const img: NoteImageBlockNode = {
          type: "imageBlock",
          attrs: {
            blockId: genId(),
            src,
            ...(node.attrs.alt?.trim() ? { alt: node.attrs.alt.trim() } : {}),
            ...(Number.isFinite(width) && width > 0 ? { width } : {}),
          },
        };
        blocks.push(img);
      }
      continue;
    }

    // Generic containers (div, section, article, body, etc.)
    const nested = convertHtmlBlockNodes(node.children, genId);
    blocks.push(...nested);
  }

  flushInlineBuffer();
  return blocks;
}

/**
 * Pure, DOM-free external HTML sanitizer & converter for clipboard paste.
 * Strips `<script>`, `<style>`, `<iframe>`, `on*` event handlers, and unsafe URL schemes
 * (`javascript:`, `vbscript:`, `data:text/html`), while preserving safe rich-text blocks & marks.
 */
export function sanitizeExternalHtmlToDoc(
  html: string,
  options?: { generateId?: () => string },
): NoteDocument {
  const genId = options?.generateId ?? generateBlockId;
  if (!html || !html.trim()) return emptyNoteDocument(genId());
  const ast = parseHtmlToAst(html);
  const blocks = convertHtmlBlockNodes(ast, genId);
  if (blocks.length === 0) return emptyNoteDocument(genId());
  return ensureUniqueBlockIds({ type: "doc", version: 2, content: blocks }, genId);
}

export type HighlightCardView = {
  bodyDocument: NoteDocument;
  sourceBlock: NoteBlockNode | null;
  sourceBlockIndex: number;
  sourceTitle: string | null;
};

/**
 * Splits the trailing `Source: [Doc · p. N](/cards/...)` attribution paragraph out of a
 * highlight card document so readers/cards render clean quote prose without raw link clutter.
 */
export function extractHighlightCardView(doc: NoteDocument): HighlightCardView {
  let sourceBlock: NoteBlockNode | null = null;
  let sourceBlockIndex = -1;
  let sourceTitle: string | null = null;

  for (let i = doc.content.length - 1; i >= 0; i -= 1) {
    const block = doc.content[i];
    if (!block || block.type !== "paragraph") continue;
    const plain = notePlainText({ type: "doc", version: 2, content: [block] }).trim();
    if (!/^source:\s*/i.test(plain)) continue;
    for (const inline of block.content ?? []) {
      if (inline.type === "text") {
        const linkMark = inline.marks?.find((m) => m.type === "link");
        if (linkMark && linkMark.type === "link" && parseSourceLocationFromHref(linkMark.attrs.href)) {
          sourceBlock = block;
          sourceBlockIndex = i;
          const cleaned = inline.text.replace(/\s*·\s*(?:p\.\s*\d+|[\d:]+)\s*$/i, "").trim();
          sourceTitle = cleaned || null;
          break;
        }
      } else if (inline.type === "noteReference" && inline.attrs.targetType === "note" && inline.attrs.targetId) {
        sourceBlock = block;
        sourceBlockIndex = i;
        const cleaned = (inline.attrs.label ?? "").replace(/\s*·\s*(?:p\.\s*\d+|[\d:]+)\s*$/i, "").trim();
        sourceTitle = cleaned || null;
        break;
      }
    }
    if (sourceBlock) break;
  }

  const remainingContent = sourceBlockIndex >= 0
    ? doc.content.filter((_, idx) => idx !== sourceBlockIndex)
    : doc.content;
  const bodyDocument: NoteDocument = remainingContent.length > 0
    ? { type: "doc", version: 2, content: remainingContent }
    : doc;

  return {
    bodyDocument,
    sourceBlock,
    sourceBlockIndex,
    sourceTitle,
  };
}

export function restoreHighlightSourceBlock(
  editedBody: NoteDocument,
  view: HighlightCardView,
): NoteDocument {
  if (!view.sourceBlock || view.sourceBlockIndex < 0) return editedBody;
  const nextContent = [...editedBody.content];
  const insertAt = Math.min(view.sourceBlockIndex, nextContent.length);
  nextContent.splice(insertAt, 0, view.sourceBlock);
  return { ...editedBody, content: nextContent };
}
