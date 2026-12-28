import "katex/dist/katex.min.css";
import { ChevronRight, ExternalLink, Globe } from "lucide-react";
import {
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  generateBlockId,
  isNoteAssetSrc,
  isSafeNoteLink,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteFontFamily,
  normalizeNoteFontSize,
  normalizeNoteIndent,
  normalizeNoteLineHeight,
  noteFirstLine,
  notePlainText,
  type AnyNoteDocument,
  type NoteBlockNode,
  type NoteDocument,
  type NoteHighlightTone,
  type NoteHighlightValue,
  type NoteInlineNode,
  type NoteLineHeight,
  type NoteListItemNode,
  type NoteMark,
  type NoteMediaBlockNode,
  type NoteTableCellAttrs,
  type NoteTaskItemNode,
  type NoteTextColorTone,
  type NoteTextColorValue,
} from "../../../entities/note";
import { createNote } from "../../../platform/api/note-api";
import { cn, type FloatingAnchorRect } from "../../../shared/ui";
import { CalloutToneIcon } from "../extensions/callout-blockquote-view";
import { HIGHLIGHT_SWATCH_COLORS, InlineMarkPopover } from "../editor/InlineMarkPopover";
import { renderNoteLatex } from "../lib/note-math";
import { findBlockById, toggleCollapseInDoc, toggleTaskInDoc } from "../model/doc/note-doc-helpers";
import { ensureNoteDocument } from "../model/doc/note-markdown-codec";
import { parseTimestampSeconds, parseYouTubeVideoId } from "../model/doc/note-media";
import { NoteCodeBlock } from "../blocks/NoteCodeBlock";
import {
  CompactResourceRow,
  MediaSeekProvider,
  NoteMediaEmbed,
  useMediaSeek,
} from "../blocks/NoteMediaEmbed";
import {
  EmbedCycleContext,
  InternalNoteLink,
  NoteBlockReferenceCard,
  NoteEmbedCard,
  noteRouteHref,
} from "./NoteReferenceCards";
import { getSharedNoteStore } from "../store/use-note-store";

export type NoteReadViewProps = {
  document: AnyNoteDocument;
  noteId?: string;
  /** Compact flush styling when rendered inside a block or note embed card. */
  isBlockEmbed?: boolean;
  className?: string;
  /** Task `index` counts `taskItem` blocks in document order; `blockId` is the stable v2 block ID. */
  onToggleTask?: (index: number, checked: boolean, blockId?: string) => void;
  /** Toggle `index` counts `toggle` blocks in document order; `blockId` is the stable v2 block ID. */
  onToggleDetails?: (index: number, open: boolean, blockId?: string) => void;
  /** Canonical Doc JSON v2 mutation callback. */
  onDocumentChange?: (nextDoc: NoteDocument) => void;
  highlightBlockId?: string | null;
  onCopyBlockLink?: (blockIndex: number, existingBlockId?: string) => void;
};

type RenderCtx = {
  noteId?: string;
  tasks: number;
  toggles: number;
  headings: number;
  marks: number;
  forcedOpenToggleIds: ReadonlySet<string>;
  canToggleTasks: boolean;
  canToggleDetails: boolean;
  onToggleTask?: (index: number, checked: boolean, blockId: string) => void;
  onToggleDetails?: (index: number, open: boolean, blockId: string) => void;
  onClickMark?: (index: number, tone: string, anchorRect: FloatingAnchorRect) => void;
};

const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);

function isPresetHighlightTone(value: string): value is NoteHighlightTone {
  return HIGHLIGHT_TONE_SET.has(value);
}

function isPresetTextColorTone(value: string): value is NoteTextColorTone {
  return TEXT_COLOR_TONE_SET.has(value);
}

function isSafeHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("//") || /[\r\n\s]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    return (protocol === "http:" || protocol === "https:") && parsed.host.length > 0;
  } catch {
    return false;
  }
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

function blockColorStyle(
  bgColor?: NoteHighlightValue | null,
  textColor?: NoteTextColorValue | null,
  textAlign?: "left" | "center" | "right" | "justify",
  lineHeight?: NoteLineHeight | null,
  indent?: number | null,
): { className?: string; style?: CSSProperties; dataIndent?: number } {
  const classes: string[] = [];
  const style: CSSProperties = {};
  if (bgColor) {
    style.borderRadius = "4px";
    style.padding = "0.15em 0.45em";
    if (isPresetHighlightTone(bgColor)) {
      style.backgroundColor = `color-mix(in srgb, ${HIGHLIGHT_SWATCH_COLORS[bgColor]} 72%, transparent)`;
    } else if (bgColor.startsWith("#")) {
      style.backgroundColor = `color-mix(in srgb, ${bgColor} 24%, transparent)`;
    }
  }
  if (textColor) {
    if (isPresetTextColorTone(textColor)) {
      classes.push(`notespace-note-tc notespace-note-tc-${textColor}`);
    } else if (textColor.startsWith("#")) {
      classes.push("notespace-note-tc");
      style.color = textColor;
    }
  }
  if (textAlign) {
    style.textAlign = textAlign;
  }
  const normalizedLh = normalizeNoteLineHeight(lineHeight);
  if (normalizedLh) {
    style.lineHeight = normalizedLh;
  }
  const normalizedIndent = normalizeNoteIndent(indent);
  return {
    className: classes.length > 0 ? classes.join(" ") : undefined,
    style: Object.keys(style).length > 0 ? style : undefined,
    dataIndent: normalizedIndent && normalizedIndent > 0 ? normalizedIndent : undefined,
  };
}

function cellBackgroundStyle(attrs?: NoteTableCellAttrs): CSSProperties | undefined {
  const style: CSSProperties = {};
  if (attrs?.textAlign) {
    style.textAlign = attrs.textAlign;
  }
  const bg = attrs?.backgroundColor?.trim();
  if (bg) {
    if (isPresetHighlightTone(bg)) {
      style.backgroundColor = `color-mix(in srgb, ${HIGHLIGHT_SWATCH_COLORS[bg]} 36%, transparent)`;
    } else if (bg.startsWith("#")) {
      style.backgroundColor = `color-mix(in srgb, ${bg} 24%, transparent)`;
    }
  }
  return Object.keys(style).length > 0 ? style : undefined;
}

// ============================================================================
// Pure v2 Inline Highlight Helpers (Immutable)
// ============================================================================

function countHighlightsInInline(nodes: readonly NoteInlineNode[] | undefined): number {
  let count = 0;
  for (const node of nodes ?? []) {
    if (node.type === "text" && node.marks?.some((m) => m.type === "highlight")) {
      count += 1;
    }
  }
  return count;
}

function countHighlightsInBlocks(blocks: readonly NoteBlockNode[]): number {
  let count = 0;
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph":
      case "heading":
        count += countHighlightsInInline(block.content);
        break;
      case "bulletList":
      case "orderedList":
      case "taskList":
      case "listItem":
      case "taskItem":
      case "blockquote":
        count += countHighlightsInBlocks(block.content);
        break;
      case "toggle":
        count += countHighlightsInInline(block.content[0]?.content);
        count += countHighlightsInBlocks(block.content[1]?.content ?? []);
        break;
      case "table":
        for (const row of block.content) {
          for (const cell of row.content) {
            count += countHighlightsInBlocks(cell.content);
          }
        }
        break;
      default:
        break;
    }
  }
  return count;
}

function transformInlineAtHighlightOccurrence(
  nodes: readonly NoteInlineNode[] | undefined,
  targetIndex: number,
  cursor: { seen: number },
  transform: (node: Extract<NoteInlineNode, { type: "text" }>) => NoteInlineNode,
): { nodes: NoteInlineNode[] | undefined; changed: boolean } {
  if (!nodes) return { nodes, changed: false };
  let changed = false;
  const out: NoteInlineNode[] = nodes.map((node) => {
    if (node.type === "text" && node.marks?.some((m) => m.type === "highlight")) {
      const idx = cursor.seen++;
      if (idx === targetIndex) {
        const next = transform(node);
        if (next !== node) changed = true;
        return next;
      }
    }
    return node;
  });
  return { nodes: changed ? out : (nodes as NoteInlineNode[]), changed };
}

function transformBlocksAtHighlightOccurrence(
  blocks: readonly NoteBlockNode[],
  targetIndex: number,
  cursor: { seen: number },
  transform: (node: Extract<NoteInlineNode, { type: "text" }>) => NoteInlineNode,
): { blocks: NoteBlockNode[]; changed: boolean } {
  let changed = false;
  const out: NoteBlockNode[] = blocks.map((block) => {
    switch (block.type) {
      case "paragraph":
      case "heading": {
        const res = transformInlineAtHighlightOccurrence(block.content, targetIndex, cursor, transform);
        if (!res.changed) return block;
        changed = true;
        return { ...block, content: res.nodes };
      }
      case "bulletList":
      case "orderedList": {
        const res = transformBlocksAtHighlightOccurrence(block.content, targetIndex, cursor, transform);
        if (!res.changed) return block;
        changed = true;
        return { ...block, content: res.blocks as NoteListItemNode[] };
      }
      case "taskList": {
        const res = transformBlocksAtHighlightOccurrence(block.content, targetIndex, cursor, transform);
        if (!res.changed) return block;
        changed = true;
        return { ...block, content: res.blocks as NoteTaskItemNode[] };
      }
      case "listItem":
      case "taskItem":
      case "blockquote": {
        const res = transformBlocksAtHighlightOccurrence(block.content, targetIndex, cursor, transform);
        if (!res.changed) return block;
        changed = true;
        return { ...block, content: res.blocks };
      }
      case "toggle": {
        const [summary, body] = block.content;
        const summaryRes = transformInlineAtHighlightOccurrence(summary.content, targetIndex, cursor, transform);
        const bodyRes = transformBlocksAtHighlightOccurrence(body.content, targetIndex, cursor, transform);
        if (!summaryRes.changed && !bodyRes.changed) return block;
        changed = true;
        return {
          ...block,
          content: [
            summaryRes.changed ? { ...summary, content: summaryRes.nodes } : summary,
            bodyRes.changed ? { ...body, content: bodyRes.blocks } : body,
          ],
        };
      }
      case "table": {
        let tableChanged = false;
        const nextRows = block.content.map((row) => {
          let rowChanged = false;
          const nextCells = row.content.map((cell) => {
            const res = transformBlocksAtHighlightOccurrence(cell.content, targetIndex, cursor, transform);
            if (!res.changed) return cell;
            rowChanged = true;
            return { ...cell, content: res.blocks };
          });
          if (!rowChanged) return row;
          tableChanged = true;
          return { ...row, content: nextCells };
        });
        if (!tableChanged) return block;
        changed = true;
        return { ...block, content: nextRows };
      }
      default:
        return block;
    }
  });
  return { blocks: changed ? out : (blocks as NoteBlockNode[]), changed };
}

function updateHighlightToneInDoc(
  doc: NoteDocument,
  occurrenceIndex: number,
  nextTone: NoteHighlightTone | null,
): NoteDocument {
  const cursor = { seen: 0 };
  const res = transformBlocksAtHighlightOccurrence(doc.content, occurrenceIndex, cursor, (node) => {
    const marks = node.marks ?? [];
    const nextMarks: NoteMark[] = nextTone === null
      ? marks.filter((m) => m.type !== "highlight")
      : marks.map((m) => (m.type === "highlight" ? { type: "highlight", attrs: { tone: nextTone } } : m));
    return nextMarks.length > 0
      ? { type: "text", text: node.text, marks: nextMarks }
      : { type: "text", text: node.text };
  });
  return res.changed ? { type: "doc", version: 2, content: res.blocks } : doc;
}

function findHighlightTextInDoc(doc: NoteDocument, occurrenceIndex: number): string | null {
  let found: string | null = null;
  const cursor = { seen: 0 };
  transformBlocksAtHighlightOccurrence(doc.content, occurrenceIndex, cursor, (node) => {
    found = node.text;
    return node;
  });
  return found;
}

function replaceHighlightWithNoteRefInDoc(
  doc: NoteDocument,
  occurrenceIndex: number,
  targetNoteId: string,
  label: string,
): NoteDocument {
  const cursor = { seen: 0 };
  const res = transformBlocksAtHighlightOccurrence(doc.content, occurrenceIndex, cursor, () => ({
    type: "noteReference",
    attrs: {
      targetType: "note",
      targetId: targetNoteId,
      label,
    },
  }));
  return res.changed ? { type: "doc", version: 2, content: res.blocks } : doc;
}

// ============================================================================
// Sub-components
// ============================================================================

function MathView({ latex, block, blockId }: { latex: string; block: boolean; blockId?: string }) {
  // KaTeX escapes its input and `trust: false` blocks \href/\url-style commands.
  const rendered = useMemo(() => renderNoteLatex(latex, block), [latex, block]);
  const Tag = block ? "div" : "span";
  const blockAttrs = block && blockId ? { "data-block-id": blockId, "data-note-block-id": blockId } : {};
  if (!rendered.ok) {
    return (
      <Tag
        className={cn(
          "notespace-note-math rounded-md border border-danger/40 bg-danger/10 font-mono text-sm text-danger",
          block ? "my-1.5 px-2 py-1" : "px-1",
        )}
        data-latex={latex}
        data-math-error="true"
        title={rendered.error}
        {...blockAttrs}
      >
        {latex || "Invalid formula"}
      </Tag>
    );
  }
  return (
    <Tag
      className="notespace-note-math"
      data-latex={latex}
      {...blockAttrs}
      dangerouslySetInnerHTML={{ __html: rendered.html }}
    />
  );
}

function SafeLink({ href, children }: { href: string; children: ReactNode }) {
  const { seekTo } = useMediaSeek();
  if (href.startsWith("#t=")) {
    const seconds = parseTimestampSeconds(href.slice(3));
    if (seconds !== null) {
      return (
        <button
          type="button"
          className="pointer-events-auto inline-flex items-center rounded bg-tint px-1 font-mono text-[0.9em] text-accent hover:underline"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            seekTo(seconds);
          }}
        >
          {children}
        </button>
      );
    }
  }
  if (!isSafeNoteLink(href)) return <span>{children}</span>;
  return href.startsWith("/") ? (
    <InternalNoteLink href={href}>{children}</InternalNoteLink>
  ) : (
    <a
      className="pointer-events-auto"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </a>
  );
}

function renderMediaBlock(block: NoteMediaBlockNode, ctx: RenderCtx, key: number): ReactNode {
  const id = block.attrs.blockId;
  const { mediaType, src, title, width, noteId: targetNoteId } = block.attrs;
  const trimmedSrc = src.trim();
  const displayTitle = title?.trim()
    || (mediaType === "pdf"
      ? "PDF Document"
      : mediaType === "audio"
        ? "Audio"
        : mediaType === "video"
          ? "Video"
          : mediaType === "embed"
            ? "External Embed"
            : "File Attachment");

  const mimeType = block.attrs.mimeType;

  if (mediaType === "pdf") {
    if (targetNoteId) {
      return (
        <div key={key} data-block-id={id} data-note-block-id={id}>
          <CompactResourceRow
            mediaType="pdf"
            title={displayTitle}
            src={trimmedSrc || `/cards/${encodeURIComponent(targetNoteId)}`}
            mimeType={mimeType || "application/pdf"}
            targetNoteId={targetNoteId}
          />
        </div>
      );
    }
    if (isNoteAssetSrc(trimmedSrc) || isSafeHttpUrl(trimmedSrc)) {
      return (
        <div key={key} data-block-id={id} data-note-block-id={id}>
          <NoteMediaEmbed
            item={{ mediaType: "pdf", label: displayTitle, src: trimmedSrc }}
            noteId={targetNoteId || ctx.noteId}
          />
        </div>
      );
    }
  }

  if (mediaType === "video" || mediaType === "embed") {
    const youtubeId = isSafeHttpUrl(trimmedSrc) ? parseYouTubeVideoId(trimmedSrc) : null;
    if (youtubeId) {
      return (
        <div key={key} data-block-id={id} data-note-block-id={id}>
          <NoteMediaEmbed
            item={{
              mediaType: "youtube",
              label: displayTitle,
              src: trimmedSrc,
              youtubeId,
              ...(typeof width === "number" && width > 0 ? { widthPx: width } : {}),
            }}
            noteId={ctx.noteId}
          />
        </div>
      );
    }
    if (mediaType === "video" && (isNoteAssetSrc(trimmedSrc) || isSafeHttpUrl(trimmedSrc))) {
      return (
        <div key={key} data-block-id={id} data-note-block-id={id}>
          <NoteMediaEmbed
            item={{
              mediaType: "video",
              label: displayTitle,
              src: trimmedSrc,
              ...(typeof width === "number" && width > 0 ? { widthPx: width } : {}),
            }}
            noteId={ctx.noteId}
          />
        </div>
      );
    }
    if (isSafeHttpUrl(trimmedSrc)) {
      return (
        <div key={key} data-block-id={id} data-note-block-id={id}>
          <CompactResourceRow
            mediaType="embed"
            title={displayTitle}
            src={trimmedSrc}
            mimeType={mimeType || "text/uri-list"}
          />
        </div>
      );
    }
    return null;
  }

  if (mediaType === "audio" && (isNoteAssetSrc(trimmedSrc) || isSafeHttpUrl(trimmedSrc))) {
    return (
      <div key={key} data-block-id={id} data-note-block-id={id}>
        <NoteMediaEmbed
          item={{ mediaType: "audio", label: displayTitle, src: trimmedSrc }}
          noteId={ctx.noteId}
        />
      </div>
    );
  }

  if (isNoteAssetSrc(trimmedSrc) || isSafeHttpUrl(trimmedSrc)) {
    return (
      <div key={key} data-block-id={id} data-note-block-id={id}>
        <CompactResourceRow
          mediaType="file"
          title={displayTitle}
          src={trimmedSrc}
          mimeType={mimeType}
          targetNoteId={targetNoteId || undefined}
        />
      </div>
    );
  }

  return null;
}

// ============================================================================
// Inline & Block Rendering
// ============================================================================

function renderInlineNodes(nodes: readonly NoteInlineNode[] | undefined, ctx: RenderCtx): ReactNode[] {
  if (!nodes || nodes.length === 0) return [];
  return nodes.map((node, key) => {
    switch (node.type) {
      case "hardBreak":
        return <br key={key} />;
      case "inlineMath":
        return <MathView key={key} latex={node.attrs.latex} block={false} />;
      case "noteReference": {
        const { targetType, targetId, targetBlockId, date, label } = node.attrs;
        let href = "";
        if (targetType === "workspace") {
          href = `/workspaces/${encodeURIComponent(targetId)}`;
        } else if (targetType === "date") {
          href = targetId
            ? noteRouteHref("", targetId)
            : date
              ? `/journal?date=${encodeURIComponent(date)}`
              : "/journal";
        } else {
          href = noteRouteHref("", targetId, targetBlockId);
        }
        const displayLabel = label?.trim() || date?.trim() || targetBlockId || targetId || "Reference";
        return (
          <InternalNoteLink
            key={key}
            href={href}
            liveTitle={targetType === "note" || targetType === "block"}
            targetType={targetType}
            noteId={targetType !== "workspace" ? targetId : undefined}
            blockId={targetBlockId}
            date={date}
          >
            {displayLabel}
          </InternalNoteLink>
        );
      }
      case "text": {
        let content: ReactNode = node.text;
        const marks = node.marks ?? [];
        for (let mIdx = 0; mIdx < marks.length; mIdx += 1) {
          const mark = marks[mIdx];
          switch (mark.type) {
            case "bold":
              content = <strong key={`b-${mIdx}`}>{content}</strong>;
              break;
            case "italic":
              content = <em key={`i-${mIdx}`}>{content}</em>;
              break;
            case "underline":
              content = <u key={`u-${mIdx}`}>{content}</u>;
              break;
            case "strike":
              content = <s key={`s-${mIdx}`}>{content}</s>;
              break;
            case "code":
              content = <code key={`c-${mIdx}`}>{content}</code>;
              break;
            case "superscript":
              content = <sup key={`sup-${mIdx}`}>{content}</sup>;
              break;
            case "subscript":
              content = <sub key={`sub-${mIdx}`}>{content}</sub>;
              break;
            case "fontSize": {
              const size = normalizeNoteFontSize(mark.attrs.size);
              if (size) {
                content = (
                  <span key={`fs-${mIdx}`} data-font-size={size} style={{ fontSize: size }}>
                    {content}
                  </span>
                );
              }
              break;
            }
            case "fontFamily": {
              const family = normalizeNoteFontFamily(mark.attrs.family);
              if (family) {
                content = (
                  <span key={`ff-${mIdx}`} data-font-family={family} className={`notespace-font-${family}`}>
                    {content}
                  </span>
                );
              }
              break;
            }
            case "textColor": {
              const tone = mark.attrs.color;
              content = isPresetTextColorTone(tone) ? (
                <span
                  key={`tc-${mIdx}`}
                  data-note-text-color={tone}
                  className={`notespace-note-tc notespace-note-tc-${tone}`}
                >
                  {content}
                </span>
              ) : (
                <span
                  key={`tc-${mIdx}`}
                  data-note-text-color={tone}
                  className="notespace-note-tc"
                  style={{ color: tone }}
                >
                  {content}
                </span>
              );
              break;
            }
            case "highlight": {
              const tone = mark.attrs.tone;
              const markIndex = ctx.marks++;
              const onClickMark = ctx.onClickMark;
              const interactive = Boolean(onClickMark);
              const interactiveProps = onClickMark
                ? {
                    "data-note-highlight-index": markIndex,
                    onPointerDown: (event: PointerEvent<HTMLElement>) => event.stopPropagation(),
                    onDoubleClick: (event: MouseEvent<HTMLElement>) => event.stopPropagation(),
                    onClick: (event: MouseEvent<HTMLElement>) => {
                      if ((event.target as Element | null)?.closest("a, button")) return;
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      onClickMark(markIndex, tone, {
                        top: rect.top,
                        left: rect.left,
                        bottom: rect.bottom,
                      });
                    },
                  }
                : {};
              const interactiveClass = interactive ? " pointer-events-auto cursor-pointer" : "";
              content = isPresetHighlightTone(tone) ? (
                <mark
                  key={`hl-${mIdx}`}
                  data-note-highlight={tone}
                  className={`notespace-note-hl notespace-note-hl-${tone}${interactiveClass}`}
                  {...interactiveProps}
                >
                  {content}
                </mark>
              ) : (
                <mark
                  key={`hl-${mIdx}`}
                  data-note-highlight={tone}
                  className={`notespace-note-hl${interactiveClass}`}
                  style={{ backgroundColor: `color-mix(in srgb, ${tone} 34%, transparent)` }}
                  {...interactiveProps}
                >
                  {content}
                </mark>
              );
              break;
            }
            case "link":
              content = (
                <SafeLink key={`lnk-${mIdx}`} href={mark.attrs.href}>
                  {content}
                </SafeLink>
              );
              break;
          }
        }
        return <Fragment key={key}>{content}</Fragment>;
      }
    }
  });
}

function toggleHeadingSummaryClass(level: number | undefined): string {
  switch (level) {
    case 1:
      return "text-lg font-semibold";
    case 2:
      return "text-base font-semibold";
    case 3:
      return "text-sm font-semibold";
    case 4:
      return "text-sm font-medium";
    case 5:
      return "text-xs font-semibold";
    case 6:
      return "text-xs font-semibold uppercase tracking-wide";
    default:
      return "";
  }
}

function renderBlock(block: NoteBlockNode, ctx: RenderCtx, key: number): ReactNode {
  const id = block.attrs.blockId;

  switch (block.type) {
    case "heading": {
      const level = Math.min(6, Math.max(1, block.attrs.level));
      const Tag = `h${level}` as "h1";
      const headingIndex = ctx.headings++;
      const colorProps = blockColorStyle(
        block.attrs.bgColor,
        block.attrs.textColor,
        block.attrs.textAlign,
        block.attrs.lineHeight,
        block.attrs.indent,
      );
      return (
        <Tag
          key={key}
          dir="auto"
          data-block-id={id}
          data-note-block-id={id}
          data-note-heading-index={headingIndex}
          data-indent={colorProps.dataIndent}
          className={colorProps.className}
          style={colorProps.style}
        >
          {renderInlineNodes(block.content, ctx)}
        </Tag>
      );
    }

    case "paragraph": {
      const colorProps = blockColorStyle(
        block.attrs.bgColor,
        block.attrs.textColor,
        block.attrs.textAlign,
        block.attrs.lineHeight,
        block.attrs.indent,
      );
      return (
        <p
          key={key}
          dir="auto"
          data-block-id={id}
          data-note-block-id={id}
          data-indent={colorProps.dataIndent}
          className={colorProps.className}
          style={colorProps.style}
        >
          {block.content && block.content.length > 0 ? renderInlineNodes(block.content, ctx) : "\u00a0"}
        </p>
      );
    }

    case "bulletList":
      return (
        <ul key={key} data-block-id={id} data-note-block-id={id}>
          {block.content.map((item, idx) => renderBlock(item, ctx, idx))}
        </ul>
      );

    case "orderedList": {
      const start = typeof block.attrs.start === "number" && block.attrs.start !== 1
        ? block.attrs.start
        : undefined;
      const listStyle = block.attrs.listStyle ?? "decimal";
      return (
        <ol
          key={key}
          data-block-id={id}
          data-note-block-id={id}
          data-list-style={listStyle}
          start={start}
          style={{ listStyleType: listStyle }}
        >
          {block.content.map((item, idx) => renderBlock(item, ctx, idx))}
        </ol>
      );
    }

    case "listItem":
      return (
        <li key={key} data-block-id={id} data-note-block-id={id}>
          {block.content.map((child, idx) => renderBlock(child, ctx, idx))}
        </li>
      );

    case "taskList":
      return (
        <ul key={key} data-block-id={id} data-note-block-id={id} data-type="taskList">
          {block.content.map((item, idx) => renderBlock(item, ctx, idx))}
        </ul>
      );

    case "taskItem": {
      const index = ctx.tasks++;
      const checked = Boolean(block.attrs.checked);
      return (
        <li
          key={key}
          data-type="taskItem"
          data-checked={checked ? "true" : "false"}
          data-block-id={id}
          data-note-block-id={id}
        >
          {ctx.canToggleTasks ? (
            <label
              className="pointer-events-auto cursor-pointer"
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <input
                type="checkbox"
                className="pointer-events-auto cursor-pointer"
                checked={checked}
                aria-label={checked ? "Mark task incomplete" : "Mark task complete"}
                onChange={(event) => {
                  event.stopPropagation();
                  ctx.onToggleTask?.(index, !checked, id);
                }}
              />
            </label>
          ) : (
            <label>
              <input
                type="checkbox"
                checked={checked}
                readOnly
                disabled
                tabIndex={-1}
                aria-label={checked ? "Done" : "Not done"}
              />
            </label>
          )}
          <div>{block.content.map((child, idx) => renderBlock(child, ctx, idx))}</div>
        </li>
      );
    }

    case "toggle": {
      const [summaryNode, bodyNode] = block.content;
      const toggleIndex = ctx.toggles++;
      const isOpen = Boolean(block.attrs.open) || ctx.forcedOpenToggleIds.has(id);
      const headingLevel = block.attrs.headingLevel ?? 0;
      const headingIndex = headingLevel >= 1 && headingLevel <= 6 ? ctx.headings++ : undefined;
      const colorProps = blockColorStyle(block.attrs.bgColor, block.attrs.textColor);
      const summaryNodes = renderInlineNodes(summaryNode?.content, ctx);

      return (
        <div
          key={key}
          className={cn("notespace-note-toggle", colorProps.className)}
          style={colorProps.style}
          data-note-toggle=""
          data-open={isOpen ? "true" : "false"}
          data-heading-level={headingLevel > 0 ? headingLevel : undefined}
          data-note-heading-index={headingIndex}
          data-block-id={id}
          data-note-block-id={id}
        >
          <button
            type="button"
            className={cn(
              "notespace-note-toggle-trigger",
              ctx.canToggleDetails && "pointer-events-auto cursor-pointer",
            )}
            aria-expanded={isOpen}
            aria-label={isOpen ? "Collapse toggle" : "Expand toggle"}
            disabled={!ctx.canToggleDetails}
            onPointerDown={ctx.canToggleDetails ? (event) => event.stopPropagation() : undefined}
            onDoubleClick={ctx.canToggleDetails ? (event) => event.stopPropagation() : undefined}
            onClick={ctx.canToggleDetails
              ? (event) => {
                  event.stopPropagation();
                  ctx.onToggleDetails?.(toggleIndex, !isOpen, id);
                }
              : undefined}
          >
            <ChevronRight
              className={cn("size-3.5 transition-transform duration-100", isOpen && "rotate-90")}
              aria-hidden="true"
            />
          </button>
          <div className="notespace-note-toggle-content">
            <div
              data-note-toggle-summary=""
              className={cn("notespace-note-toggle-summary", toggleHeadingSummaryClass(headingLevel))}
            >
              {summaryNodes.length > 0 ? summaryNodes : "Toggle"}
            </div>
            {isOpen ? (
              bodyNode?.content.map((child, idx) => renderBlock(child, ctx, idx))
            ) : (() => {
              ctx.marks += countHighlightsInBlocks(bodyNode?.content ?? []);
              return null;
            })()}
          </div>
        </div>
      );
    }

    case "blockquote": {
      if (block.attrs.calloutTone) {
        const tone = block.attrs.calloutTone;
        return (
          <div
            key={key}
            className={`notespace-note-callout notespace-note-callout-${tone} flex items-start gap-2.5`}
            data-note-callout={tone}
            data-callout-tone={tone}
            data-block-id={id}
            data-note-block-id={id}
          >
            <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
              <CalloutToneIcon tone={tone} size={15} />
            </span>
            <div className="min-w-0 flex-1">
              {block.content.map((child, idx) => renderBlock(child, ctx, idx))}
            </div>
          </div>
        );
      }
      const colorProps = blockColorStyle(block.attrs.bgColor);
      return (
        <blockquote
          key={key}
          data-block-id={id}
          data-note-block-id={id}
          className={colorProps.className}
          style={colorProps.style}
        >
          {block.content.map((child, idx) => renderBlock(child, ctx, idx))}
        </blockquote>
      );
    }

    case "horizontalRule":
      return <hr key={key} data-block-id={id} data-note-block-id={id} />;

    case "codeBlock": {
      const code = (block.content ?? []).map((n) => n.text).join("");
      return (
        <NoteCodeBlock
          key={key}
          code={code}
          lang={block.attrs.language ?? ""}
          blockId={id}
        />
      );
    }

    case "mathBlock":
      return <MathView key={key} latex={block.attrs.latex} block blockId={id} />;

    case "mermaidBlock":
      return (
        <NoteCodeBlock
          key={key}
          code={block.attrs.source}
          lang="mermaid"
          blockId={id}
        />
      );

    case "table": {
      const headerColumn = Boolean(block.attrs.headerColumn);
      return (
        <div
          key={key}
          data-note-table-wrapper=""
          data-block-id={id}
          data-note-block-id={id}
          data-header-column={headerColumn ? "true" : undefined}
          className="my-2 overflow-x-auto rounded-lg border border-line bg-surface"
        >
          <table className="m-0 w-full border-collapse text-left text-xs">
            <tbody>
              {block.content.map((row, rowIdx) => (
                <tr key={rowIdx}>
                  {row.content.map((cell, cellIdx) => {
                    const isHeader = cell.type === "tableHeader" || (headerColumn && cellIdx === 0);
                    const CellTag = isHeader ? "th" : "td";
                    const cellStyle = cellBackgroundStyle(cell.attrs);
                    return (
                      <CellTag
                        key={cellIdx}
                        colSpan={cell.attrs?.colspan && cell.attrs.colspan > 1 ? cell.attrs.colspan : undefined}
                        rowSpan={cell.attrs?.rowspan && cell.attrs.rowspan > 1 ? cell.attrs.rowspan : undefined}
                        data-cell-bg={cell.attrs?.backgroundColor ?? undefined}
                        style={cellStyle}
                        className={cn(
                          "border border-line px-2.5 py-1.5 align-top text-ink",
                          isHeader && "bg-canvas font-semibold",
                        )}
                      >
                        {cell.content.map((child, childIdx) => renderBlock(child, ctx, childIdx))}
                      </CellTag>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    case "imageBlock": {
      const src = block.attrs.src.trim();
      const alt = block.attrs.alt ?? "";
      const caption = block.attrs.caption?.trim() ?? "";
      const validSrc = isNoteAssetSrc(src) || isSafeHttpUrl(src);
      if (!validSrc) {
        return alt || caption ? (
          <p key={key} data-block-id={id} data-note-block-id={id} className="text-xs text-muted">
            {alt || caption}
          </p>
        ) : null;
      }
      const width = typeof block.attrs.width === "number" && Number.isFinite(block.attrs.width) && block.attrs.width > 0
        ? block.attrs.width
        : undefined;
      return (
        <figure
          key={key}
          data-type="imageBlock"
          data-block-id={id}
          data-note-block-id={id}
          className="my-2"
        >
          <img
            data-notespace-note-image="true"
            src={src}
            alt={alt}
            loading="lazy"
            referrerPolicy="no-referrer"
            draggable={false}
            style={width ? { width, maxWidth: "100%" } : undefined}
            className="block h-auto max-w-full rounded-lg"
          />
          {caption && (
            <figcaption className="mt-1 text-center text-xs text-muted">{caption}</figcaption>
          )}
        </figure>
      );
    }

    case "mediaBlock":
      return renderMediaBlock(block, ctx, key);

    case "bookmarkBlock": {
      const url = block.attrs.url.trim();
      const validUrl = isSafeHttpUrl(url) && isSafeNoteLink(url);
      const title = block.attrs.title?.trim() || block.attrs.siteName?.trim() || url;
      const description = block.attrs.description?.trim() ?? "";
      const siteName = block.attrs.siteName?.trim() || (validUrl ? extractDomain(url) : "");
      if (!validUrl) {
        return (
          <div
            key={key}
            data-type="bookmarkBlock"
            data-block-id={id}
            data-note-block-id={id}
            className="my-2 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-muted"
          >
            {title || "Invalid bookmark"}
          </div>
        );
      }
      return (
        <a
          key={key}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          data-type="bookmarkBlock"
          data-block-id={id}
          data-note-block-id={id}
          onPointerDown={(event) => event.stopPropagation()}
          className="pointer-events-auto my-2 flex items-start justify-between gap-2 rounded-lg border border-line bg-canvas px-3 py-2 text-left text-ink no-underline transition-colors hover:bg-tint"
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="truncate text-xs font-semibold text-ink">{title}</div>
            {description && (
              <p className="m-0 line-clamp-2 text-2xs leading-snug text-muted">{description}</p>
            )}
            <div className="flex items-center gap-1 pt-0.5 text-2xs text-muted">
              <Globe size={11} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{siteName}</span>
            </div>
          </div>
          <ExternalLink size={12} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
        </a>
      );
    }

    case "embedBlock": {
      if (block.attrs.targetType === "block" && block.attrs.targetBlockId) {
        return (
          <NoteBlockReferenceCard
            key={key}
            noteId={block.attrs.targetNoteId}
            blockId={block.attrs.targetBlockId}
            ownBlockId={id}
          />
        );
      }
      return (
        <NoteEmbedCard
          key={key}
          noteId={block.attrs.targetNoteId}
          label={block.attrs.label}
          blockId={id}
        />
      );
    }
  }
}

/** Read-only semantic rendering of a Canonical Doc JSON v2 Note; never mounts a Tiptap editor. */
const NoteReadViewInner = function NoteReadView({
  document,
  noteId,
  isBlockEmbed = false,
  className,
  onToggleTask,
  onToggleDetails,
  onDocumentChange,
  highlightBlockId,
}: NoteReadViewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const parentEmbedAncestors = useContext(EmbedCycleContext);
  const [activeMark, setActiveMark] = useState<{
    index: number;
    tone: string;
    anchorRect: FloatingAnchorRect;
  } | null>(null);
  const [extractingMark, setExtractingMark] = useState(false);

  const normalizedDoc = useMemo(() => {
    try {
      return ensureNoteDocument(document);
    } catch {
      return null;
    }
  }, [document]);

  const latestDocRef = useRef<NoteDocument | null>(normalizedDoc);
  latestDocRef.current = normalizedDoc;

  const emitDocumentUpdate = useCallback(
    (nextDoc: NoteDocument) => {
      onDocumentChange?.(nextDoc);
    },
    [onDocumentChange],
  );

  const latestEmitRef = useRef(emitDocumentUpdate);
  latestEmitRef.current = emitDocumentUpdate;

  const hasMutationCallback = Boolean(onDocumentChange);

  useEffect(() => {
    if (!hasMutationCallback) {
      setActiveMark(null);
    }
  }, [hasMutationCallback]);

  const handleClickMark = useCallback((index: number, tone: string, anchorRect: FloatingAnchorRect) => {
    setActiveMark({ index, tone, anchorRect });
  }, []);

  const handleMarkSelectTone = useCallback((nextTone: NoteHighlightTone) => {
    const currentDoc = latestDocRef.current;
    if (!activeMark || !currentDoc || !hasMutationCallback) return;
    const nextDoc = updateHighlightToneInDoc(currentDoc, activeMark.index, nextTone);
    if (nextDoc !== currentDoc) {
      latestEmitRef.current(nextDoc);
    }
    setActiveMark((prev) => (prev ? { ...prev, tone: nextTone } : null));
  }, [activeMark, hasMutationCallback]);

  const handleMarkRemove = useCallback(() => {
    const currentDoc = latestDocRef.current;
    if (!activeMark || !currentDoc || !hasMutationCallback) return;
    const nextDoc = updateHighlightToneInDoc(currentDoc, activeMark.index, null);
    setActiveMark(null);
    if (nextDoc !== currentDoc) {
      latestEmitRef.current(nextDoc);
    }
  }, [activeMark, hasMutationCallback]);

  const handleMarkExtract = useCallback(() => {
    const currentDoc = latestDocRef.current;
    if (!activeMark || !currentDoc || !hasMutationCallback || extractingMark) return;
    const innerText = findHighlightTextInDoc(currentDoc, activeMark.index);
    if (!innerText || !innerText.trim()) return;
    const markIndex = activeMark.index;
    setExtractingMark(true);
    setActiveMark(null);
    const extractedDoc: NoteDocument = {
      type: "doc",
      version: 2,
      content: [
        {
          type: "paragraph",
          attrs: { blockId: generateBlockId() },
          content: [{ type: "text", text: innerText }],
        },
      ],
    };
    void createNote(extractedDoc)
      .then((created) => {
        getSharedNoteStore().seed(created);
        const title = noteFirstLine(created.document).trim() || "Untitled card";
        const latestDoc = latestDocRef.current;
        if (!latestDoc) return;
        const nextDoc = replaceHighlightWithNoteRefInDoc(latestDoc, markIndex, created.id, title);
        if (nextDoc !== latestDoc) {
          latestEmitRef.current(nextDoc);
        }
      })
      .catch(() => {
        // Keep read view quiet if card creation fails; no document mutation occurred.
      })
      .finally(() => {
        setExtractingMark(false);
      });
  }, [activeMark, extractingMark, hasMutationCallback]);

  const forcedOpenToggleIds = useMemo<ReadonlySet<string>>(() => {
    if (!normalizedDoc || !highlightBlockId || highlightBlockId.startsWith("heading:")) {
      return new Set();
    }
    const match = findBlockById(normalizedDoc, highlightBlockId);
    return new Set(match?.ancestorToggleIds ?? []);
  }, [highlightBlockId, normalizedDoc]);

  const handleTaskToggle = useCallback(
    (index: number, checked: boolean, blockId: string) => {
      if (onToggleTask) {
        onToggleTask(index, checked, blockId);
        return;
      }
      const currentDoc = latestDocRef.current;
      if (currentDoc && onDocumentChange) {
        const nextDoc = toggleTaskInDoc(currentDoc, { blockId }, checked);
        if (nextDoc !== currentDoc) {
          onDocumentChange(nextDoc);
        }
      }
    },
    [onDocumentChange, onToggleTask],
  );

  const handleDetailsToggle = useCallback(
    (index: number, open: boolean, blockId: string) => {
      if (onToggleDetails) {
        onToggleDetails(index, open, blockId);
        return;
      }
      const currentDoc = latestDocRef.current;
      if (currentDoc && onDocumentChange) {
        const nextDoc = toggleCollapseInDoc(currentDoc, blockId, open);
        if (nextDoc !== currentDoc) {
          onDocumentChange(nextDoc);
        }
      }
    },
    [onDocumentChange, onToggleDetails],
  );

  const rendered = useMemo(() => {
    if (!normalizedDoc) return null;
    try {
      const ctx: RenderCtx = {
        noteId,
        tasks: 0,
        toggles: 0,
        headings: 0,
        marks: 0,
        forcedOpenToggleIds,
        canToggleTasks: Boolean(onToggleTask || onDocumentChange),
        canToggleDetails: Boolean(onToggleDetails || onDocumentChange),
        onToggleTask: handleTaskToggle,
        onToggleDetails: handleDetailsToggle,
        onClickMark: hasMutationCallback ? handleClickMark : undefined,
      };
      return normalizedDoc.content.map((block, key) => renderBlock(block, ctx, key));
    } catch {
      return null;
    }
  }, [
    forcedOpenToggleIds,
    handleClickMark,
    handleDetailsToggle,
    handleTaskToggle,
    hasMutationCallback,
    normalizedDoc,
    noteId,
    onDocumentChange,
    onToggleDetails,
    onToggleTask,
  ]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>("[data-note-block-highlight]").forEach((element) => {
      element.removeAttribute("data-note-block-highlight");
      element.classList.remove("notespace-note-block-highlight");
    });
    if (!highlightBlockId) return;
    let target: HTMLElement | undefined;
    if (highlightBlockId.startsWith("heading:")) {
      const idx = Number.parseInt(highlightBlockId.slice("heading:".length), 10);
      if (!Number.isNaN(idx)) {
        target = root.querySelector<HTMLElement>(`[data-note-heading-index="${idx}"]`) ?? undefined;
      }
    } else {
      target = [...root.querySelectorAll<HTMLElement>("[data-block-id], [data-note-block-id]")].find(
        (element) =>
          element.getAttribute("data-block-id") === highlightBlockId
          || element.getAttribute("data-note-block-id") === highlightBlockId,
      );
    }
    if (!target) return;
    target.setAttribute("data-note-block-highlight", "true");
    target.classList.add("notespace-note-block-highlight");
    const scroller = root.closest<HTMLElement>("[data-note-scroll]");
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      const targetRect = target.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      if (targetRect.top < scrollerRect.top || targetRect.bottom > scrollerRect.bottom) {
        scroller.scrollTop += targetRect.top - scrollerRect.top - 16;
      }
    }
  }, [highlightBlockId, normalizedDoc]);

  const embedAncestors = useMemo(() => {
    if (!noteId || parentEmbedAncestors.has(noteId)) return parentEmbedAncestors;
    const next = new Set(parentEmbedAncestors);
    next.add(noteId);
    return next;
  }, [noteId, parentEmbedAncestors]);

  const fallbackText = useMemo(() => notePlainText(document), [document]);

  const body = rendered === null ? (
    <div
      ref={rootRef}
      className={cn("notespace-note-content", className)}
      data-flush={isBlockEmbed ? "true" : undefined}
      data-note-read-view="fallback"
    >
      <p>{fallbackText}</p>
    </div>
  ) : (
    <>
      <div
        ref={rootRef}
        className={cn("notespace-note-content", className)}
        data-flush={isBlockEmbed ? "true" : undefined}
        data-note-read-view=""
      >
        {rendered}
      </div>
      {hasMutationCallback && (
        <InlineMarkPopover
          open={Boolean(activeMark)}
          anchorRect={activeMark?.anchorRect ?? null}
          activeTone={activeMark?.tone ?? null}
          onSelectTone={handleMarkSelectTone}
          onRemove={handleMarkRemove}
          onExtractToCard={handleMarkExtract}
          extracting={extractingMark}
          onClose={() => setActiveMark(null)}
        />
      )}
    </>
  );

  return (
    <MediaSeekProvider>
      <EmbedCycleContext.Provider value={embedAncestors}>
        {body}
      </EmbedCycleContext.Provider>
    </MediaSeekProvider>
  );
};

export const NoteReadView = memo(NoteReadViewInner);
