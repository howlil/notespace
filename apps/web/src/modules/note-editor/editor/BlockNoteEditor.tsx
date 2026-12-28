import type { Editor } from "@tiptap/core";
import { DOMSerializer, Fragment, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { findTable, isInTable } from "@tiptap/pm/tables";
import { EditorContent, useEditor } from "@tiptap/react";
import { GripVertical, Plus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  areNoteDocumentsEqual,
  cloneBlocksWithFreshIds,
  emptyNoteDocument,
  generateBlockId,
  isValidNoteBlockId,
  normalizeNoteHexColor,
  noteFirstLine,
  notePlainText,
  type AnyNoteDocument,
  type NoteBlockNode,
  type NoteCalloutTone,
  type NoteDocument,
  type NoteHighlightTone,
  type NoteHighlightValue,
  type NoteTextColorTone,
  type NoteTextColorValue,
} from "../../../entities/note";
import type { WorkspaceSummary } from "../../../entities/workspace";
import { ensureJournalNote } from "../../../platform/api/journal-api";
import { uploadNoteMediaAsset } from "../../../platform/api/media-asset-api";
import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  updateNote,
  type NoteSummary,
} from "../../../platform/api/note-api";
import type { NoteHighlight } from "../../../platform/api/note-highlight-api";
import { listHighlightsOverview } from "../../../platform/api/note-transcript-api";
import { assignNoteTag, createTag, listTags } from "../../../platform/api/tag-api";
import { fetchAllWorkspaces } from "../../../platform/api/workspace-api";
import { uploadNoteImageAsset } from "../../../platform/assets/image-api";
import { storeImageAsset } from "../../../platform/assets/image-store";
import { cn, type FloatingAnchorRect } from "../../../shared/ui";
import { enqueuePdfBackgroundIndex } from "../pdf/pdf-background-indexer";
import {
  copyBlocksAsMarkdown,
  deleteBlocks,
  duplicateBlocks,
  extractBlocksToNewNoteDoc,
  findTopLevelBlockAtPos,
  indentBlocks,
  moveBlocksByDelta,
  outdentBlocks,
  reorderBlocksByDrop,
  resolveBlockNodeById,
  setBlocksColor,
  turnBlocksInto,
  type BlockTransformTarget,
} from "../extensions/block-commands";
import {
  getBlockSelectionState,
  getFindReplaceState,
  type BlockSelectionState,
} from "../extensions/block-interactions";
import {
  createBlockEditorCallbacks,
  createBlockEditorExtensions,
  type BlockEditorCallbacks,
} from "../extensions/create-block-extensions";
import {
  EmbedCycleProvider,
  type NoteReferenceTarget,
} from "../extensions/knowledge-nodes";
import {
  copyTableSelectionAsTsv,
  duplicateTableColumn,
  duplicateTableRow,
  insertTableWithSize,
  moveTableColumn,
  moveTableRow,
  setCellBackground,
  toggleTableHeaderColumn,
} from "../extensions/table-extensions";
import { hasPotentialExternalResourceDrop } from "../model/doc/external-image-drop";
import { detectMentionTrigger, type MentionTriggerKind } from "../model/doc/mention-trigger";
import {
  extractDocHeadings,
  findBlockById,
  findBlockPreviewInDoc,
  joinCardDocTitleAndBody,
} from "../model/doc/note-doc-helpers";
import {
  ensureNoteDocument,
  markdownToNoteDocument,
  noteDocumentToMarkdown,
} from "../model/doc/note-markdown-codec";
import { formatSourceMediaMarkdown } from "../model/doc/note-media";
import {
  NoteBlockGutterMenu,
  type BlockGutterTurnIntoKind,
} from "./NoteBlockGutterMenu";
import { NoteFindBar } from "./NoteFindBar";
import { NoteLinkPopover } from "./NoteLinkPopover";
import {
  NoteMentionPopover,
  type NoteBlockCandidate,
  type NoteMentionAnchorRect,
  type NoteMentionMode,
} from "./NoteMentionPopover";
import { NoteRichTextToolbar } from "./NoteRichTextToolbar";
import {
  NoteSelectionToolbar,
  type SelectionBlockType,
  type SelectionFormatAction,
  type SelectionFormatState,
  type SelectionMarkState,
} from "./NoteSelectionToolbar";
import {
  BUILTIN_CARD_TEMPLATES,
  NoteSlashPopover,
  filterSlashBlockCommands,
  getSlashDatePresets,
  type NoteSlashPopoverMode,
  type NoteTemplateItem,
  type SlashBlockCommand,
  type SlashCommand,
} from "./NoteSlashPopover";
import { NoteTableToolbar } from "./NoteTableToolbar";
import { useNoteSurfaceActions } from "../surfaces/note-surface-actions";
import { getSharedNoteStore, useSharedNoteStore } from "../store/use-note-store";

let nextBlockEditorInstanceSeq = 0;

export type NoteActivationPoint = { clientX: number; clientY: number };

export type BlockNoteEditorProps = {
  noteId: string;
  workspaceId: string;
  document: AnyNoteDocument;
  minHeight?: number;
  fillContainer?: boolean;
  fullWidth?: boolean;
  autoFocus?: boolean;
  readOnly?: boolean;
  /** Narrow surfaces (Side Cards): only the drag grip, hugging the left edge instead of the full "+ grip" gutter. */
  compactGutter?: boolean;
  /** Show the persistent rich-text formatting toolbar (defaults to false; formatting uses floating selection toolbar & slash menu). */
  showToolbar?: boolean;
  /** Card editors: the first top-level paragraph is styled as the card title automatically. */
  firstLineTitle?: boolean;
  placeholder?: string;
  activationPoint?: NoteActivationPoint | null;
  bodyMaxHeight?: number;
  highlightBlockId?: string | null;
  /** Optional explicit surface source identifier for loop-free store.onExternalUpdate filtering. */
  sourceId?: string;
  /** Optional projection applied to store.onExternalUpdate documents (e.g. body-only or PDF notes slice). */
  transformExternalDocument?: (document: NoteDocument) => NoteDocument;
  onDocumentChange: (document: NoteDocument, meta?: { sourceId?: string }) => void;
  readDocument: (noteId: string) => NoteDocument | undefined;
  onResize: (height: number) => void;
  onError: (message: string) => void;
  onEscape: () => void;
  onNavigateNote?: (
    noteId: string,
    options?: { blockId?: string; openInSidePanel?: boolean; workspaceId?: string },
  ) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
  onActiveHeadingChange?: (blockId: string | null) => void;
};

type ActiveSlashState = {
  from: number;
  to: number;
  query: string;
  anchorRect: NoteMentionAnchorRect;
  mode: NoteSlashPopoverMode;
  searchable: boolean;
};

type ActiveMentionState = {
  from: number;
  to: number;
  query: string;
  triggerKind: MentionTriggerKind;
  anchorRect: NoteMentionAnchorRect;
  mode: NoteMentionMode;
};

type ActiveLinkState = {
  kind: "link" | "embed";
  anchorRect: FloatingAnchorRect;
  initialHref: string;
  initialText: string;
  showTextInput: boolean;
  range: { from: number; to: number } | null;
};

type HoveredBlockState = {
  blockId: string;
  top: number;
};

type DropIndicatorState = {
  targetBlockId: string;
  position: "before" | "after" | "inside";
  top: number;
  left: number;
  width: number;
};

type CanvasDragGhostState = {
  label: string;
  x: number;
  y: number;
  duplicate: boolean;
};

type GutterMenuState = {
  blockIds: string[];
  primaryBlockId: string;
  anchorRect: NoteMentionAnchorRect;
};

type TableToolbarState = {
  anchor: FloatingAnchorRect;
  canMerge: boolean;
  canSplit: boolean;
  hasHeaderRow: boolean;
  hasHeaderCol: boolean;
  activeCellBg: string | null;
};

const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);
/** Matches `.notespace-block-gutter button` size in workspace-authoring.css. */
const GUTTER_BUTTON_SIZE = 20;

function isPresetHighlightTone(value: unknown): value is NoteHighlightTone {
  return typeof value === "string" && HIGHLIGHT_TONE_SET.has(value);
}

function isPresetTextColorTone(value: unknown): value is NoteTextColorTone {
  return typeof value === "string" && TEXT_COLOR_TONE_SET.has(value);
}

function convertLegacyMermaidBlocks(blocks: readonly NoteBlockNode[]): NoteBlockNode[] {
  let changed = false;
  const next = blocks.map((block): NoteBlockNode => {
    if (block.type === "mermaidBlock") {
      changed = true;
      return {
        type: "codeBlock",
        attrs: {
          blockId: block.attrs.blockId,
          language: "",
          wrap: false,
        },
        content: block.attrs.source ? [{ type: "text", text: block.attrs.source }] : [],
      };
    }
    if (block.type === "blockquote") {
      const inner = convertLegacyMermaidBlocks(block.content);
      if (inner !== block.content) {
        changed = true;
        return { ...block, content: inner };
      }
    } else if (block.type === "toggle") {
      const [summary, toggleContent] = block.content;
      const inner = convertLegacyMermaidBlocks(toggleContent.content);
      if (inner !== toggleContent.content) {
        changed = true;
        return { ...block, content: [summary, { ...toggleContent, content: inner }] };
      }
    } else if (block.type === "bulletList" || block.type === "orderedList") {
      let listChanged = false;
      const items = block.content.map((item) => {
        const inner = convertLegacyMermaidBlocks(item.content);
        if (inner !== item.content) {
          listChanged = true;
          return { ...item, content: inner };
        }
        return item;
      });
      if (listChanged) {
        changed = true;
        return { ...block, content: items };
      }
    } else if (block.type === "taskList") {
      let listChanged = false;
      const items = block.content.map((item) => {
        const inner = convertLegacyMermaidBlocks(item.content);
        if (inner !== item.content) {
          listChanged = true;
          return { ...item, content: inner };
        }
        return item;
      });
      if (listChanged) {
        changed = true;
        return { ...block, content: items };
      }
    }
    return block;
  });
  return changed ? next : (blocks as NoteBlockNode[]);
}

function prepareEditorDocument(input: AnyNoteDocument): NoteDocument {
  const doc = ensureNoteDocument(input);
  const content = convertLegacyMermaidBlocks(doc.content);
  return content === doc.content ? doc : { ...doc, content };
}

function serializeEditorDocument(editor: Editor): NoteDocument {
  const raw = editor.getJSON() as { content?: NoteBlockNode[] };
  if (Array.isArray(raw.content) && raw.content.length > 0) {
    return {
      type: "doc",
      version: 2,
      content: raw.content,
    };
  }
  return emptyNoteDocument();
}

function coordsToAnchorRect(editor: Editor, from: number, to = from): FloatingAnchorRect | null {
  try {
    const start = editor.view.coordsAtPos(Math.max(0, Math.min(from, editor.state.doc.content.size)));
    const end = to !== from
      ? editor.view.coordsAtPos(Math.max(0, Math.min(to, editor.state.doc.content.size)))
      : start;
    return {
      top: Math.min(start.top, end.top),
      bottom: Math.max(start.bottom, end.bottom),
      left: Math.min(start.left, end.left),
    };
  } catch {
    return null;
  }
}

function detectProseMirrorSlashTrigger(
  state: EditorState,
): { from: number; to: number; query: string } | null {
  const { selection } = state;
  if (!selection.empty || !(selection instanceof TextSelection)) return null;
  const $from = selection.$from;
  if ($from.parent.type.spec.code || !$from.parent.isTextblock) return null;
  if ($from.marks().some((mark) => mark.type.name === "code")) return null;

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\ufffc", "\ufffc");
  if (!textBefore) return null;

  const slashIdx = textBefore.lastIndexOf("/");
  if (slashIdx < 0) return null;

  // Must start at beginning of block or follow whitespace
  if (slashIdx > 0 && !/\s/.test(textBefore[slashIdx - 1])) {
    return null;
  }

  // Guard against URLs and internal paths
  const prefix = textBefore.slice(0, slashIdx + 1);
  if (/(?:https?:\/\/|mailto:)\S*$/i.test(prefix)) return null;

  const query = textBefore.slice(slashIdx + 1);
  if (query.length > 32 || /\n|\ufffc/.test(query) || query.startsWith(" ")) {
    return null;
  }
  // Ignore paths like /cards/foo
  if (query.includes("/")) return null;

  const blockContentStart = $from.start();
  return {
    from: blockContentStart + slashIdx,
    to: $from.pos,
    query,
  };
}

function detectProseMirrorMentionTrigger(
  state: EditorState,
): { from: number; to: number; query: string; kind: MentionTriggerKind } | null {
  const { selection } = state;
  if (!selection.empty || !(selection instanceof TextSelection)) return null;
  const $from = selection.$from;
  if ($from.parent.type.spec.code || !$from.parent.isTextblock) return null;
  if ($from.marks().some((mark) => mark.type.name === "code")) return null;

  const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\ufffc", "\ufffc");
  if (!textBefore) return null;

  const trigger = detectMentionTrigger(textBefore, textBefore.length);
  if (!trigger) return null;
  if (trigger.query.includes("\ufffc")) return null;

  const blockContentStart = $from.start();
  return {
    from: blockContentStart + trigger.from,
    to: blockContentStart + trigger.to,
    query: trigger.query,
    kind: trigger.kind,
  };
}

function computeRangeMarkState(state: EditorState, markName: string): SelectionMarkState {
  const { from, to } = state.selection;
  if (from >= to) return false;
  let hasMarked = false;
  let hasUnmarked = false;

  state.doc.nodesBetween(from, to, (node) => {
    if (!node.isText || !node.text || node.text.length === 0) return true;
    const marked = node.marks.some((mark) => mark.type.name === markName);
    if (marked) hasMarked = true;
    else hasUnmarked = true;
    return !(hasMarked && hasUnmarked);
  });

  if (hasMarked && hasUnmarked) return "mixed";
  return hasMarked;
}

function computeRangeHighlightState(state: EditorState): NoteHighlightValue | "mixed" | null {
  const { from, to } = state.selection;
  if (from >= to) return null;
  const tones = new Set<string>();
  let hasUnmarked = false;

  state.doc.nodesBetween(from, to, (node) => {
    if (!node.isText || !node.text) return true;
    const mark = node.marks.find((m) => m.type.name === "highlight");
    const rawTone = mark?.attrs?.tone;
    if (isPresetHighlightTone(rawTone)) {
      tones.add(rawTone);
    } else if (typeof rawTone === "string" && normalizeNoteHexColor(rawTone)) {
      tones.add(normalizeNoteHexColor(rawTone)!);
    } else {
      hasUnmarked = true;
    }
    return true;
  });

  if (tones.size === 0) return null;
  if (tones.size > 1 || hasUnmarked) return "mixed";
  return [...tones][0] as NoteHighlightValue;
}

function computeRangeTextColorState(state: EditorState): NoteTextColorValue | "mixed" | null {
  const { from, to } = state.selection;
  if (from >= to) return null;
  const colors = new Set<string>();
  let hasUnmarked = false;

  state.doc.nodesBetween(from, to, (node) => {
    if (!node.isText || !node.text) return true;
    const mark = node.marks.find((m) => m.type.name === "textColor");
    const rawColor = mark?.attrs?.color;
    if (isPresetTextColorTone(rawColor)) {
      colors.add(rawColor);
    } else if (typeof rawColor === "string" && normalizeNoteHexColor(rawColor)) {
      colors.add(normalizeNoteHexColor(rawColor)!);
    } else {
      hasUnmarked = true;
    }
    return true;
  });

  if (colors.size === 0) return null;
  if (colors.size > 1 || hasUnmarked) return "mixed";
  return [...colors][0] as NoteTextColorValue;
}

function nodeToSelectionBlockType(node: ProseMirrorNode): SelectionBlockType {
  switch (node.type.name) {
    case "heading": {
      const level = node.attrs?.level;
      if (level >= 1 && level <= 6) return `h${level}` as SelectionBlockType;
      return "h1";
    }
    case "bulletList":
      return "bullet";
    case "orderedList": {
      const style = node.attrs?.listStyle;
      if (style === "lower-alpha") return "letter";
      if (style === "lower-roman") return "roman";
      return "numbered";
    }
    case "taskList":
    case "taskItem":
      return "task";
    case "toggle": {
      const hl = node.attrs?.headingLevel;
      if (hl === 1) return "toggle_h1";
      if (hl === 2) return "toggle_h2";
      if (hl === 3) return "toggle_h3";
      return "toggle";
    }
    case "blockquote":
      return node.attrs?.calloutTone ? "callout" : "quote";
    case "codeBlock":
      return "code";
    default:
      return "paragraph";
  }
}

function computeRangeBlockType(state: EditorState): SelectionBlockType | "mixed" | null {
  const { doc, selection } = state;
  const fromTop = findTopLevelBlockAtPos(doc, selection.from);
  const toPos = selection.to > selection.from ? selection.to - 1 : selection.to;
  const toTop = findTopLevelBlockAtPos(doc, toPos);
  if (!fromTop) return null;
  if (!toTop || fromTop.pos === toTop.pos) {
    return nodeToSelectionBlockType(fromTop.node);
  }
  const types = new Set<SelectionBlockType>();
  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    const end = offset + child.nodeSize;
    if (end > fromTop.pos && offset < toTop.end) {
      types.add(nodeToSelectionBlockType(child));
    }
    offset = end;
  }
  if (types.size === 0) return null;
  if (types.size > 1) return "mixed";
  return [...types][0];
}

function mapSelectionKindToTransformTarget(
  kind: SelectionBlockType | BlockGutterTurnIntoKind,
): BlockTransformTarget | null {
  switch (kind) {
    case "text":
    case "paragraph":
      return "paragraph";
    case "h1":
      return "heading1";
    case "h2":
      return "heading2";
    case "h3":
      return "heading3";
    case "h4":
      return "heading4";
    case "h5":
      return "heading5";
    case "h6":
      return "heading6";
    case "bullet":
      return "bulletList";
    case "numbered":
      return "orderedList";
    case "letter":
      return "letterList";
    case "roman":
      return "romanList";
    case "task":
      return "taskList";
    case "toggle":
      return "toggle";
    case "toggle_h1":
      return "toggleHeading1";
    case "toggle_h2":
      return "toggleHeading2";
    case "toggle_h3":
      return "toggleHeading3";
    case "quote":
      return "blockquote";
    case "callout":
      return "callout";
    case "code":
      return "codeBlock";
    default:
      return null;
  }
}

function collectBlockCandidatesFromDoc(doc: NoteDocument): NoteBlockCandidate[] {
  const out: NoteBlockCandidate[] = [];
  const visit = (blocks: readonly NoteBlockNode[]) => {
    for (const block of blocks) {
      const id = block.attrs?.blockId;
      if (isValidNoteBlockId(id)) {
        const excerpt = notePlainText({ type: "doc", version: 2, content: [block] })
          .replace(/\s+/g, " ")
          .trim();
        const blockType = block.type === "heading"
          ? `h${block.attrs.level}`
          : block.type === "blockquote" && block.attrs.calloutTone
            ? "callout"
            : block.type;
        if (excerpt || block.type === "imageBlock" || block.type === "mediaBlock" || block.type === "table") {
          out.push({
            blockId: id,
            blockType,
            excerpt: excerpt.slice(0, 120) || blockType,
          });
        }
      }
      if (block.type === "toggle") {
        visit(block.content[1]?.content ?? []);
      } else if (
        block.type === "bulletList"
        || block.type === "orderedList"
        || block.type === "taskList"
        || block.type === "listItem"
        || block.type === "taskItem"
        || block.type === "blockquote"
      ) {
        visit(block.content);
      }
    }
  };
  visit(doc.content);
  return out;
}

function findScrollableAncestor(element: HTMLElement | null): HTMLElement | null {
  let curr = element?.parentElement ?? null;
  while (curr) {
    const style = window.getComputedStyle(curr);
    const overflowY = style.overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && curr.scrollHeight > curr.clientHeight + 4) {
      return curr;
    }
    curr = curr.parentElement;
  }
  return null;
}

function readBlockIdFromDomChild(child: Element): string | null {
  const direct = child.getAttribute("data-block-id");
  if (direct && isValidNoteBlockId(direct)) return direct;
  const nested = child.querySelector("[data-block-id]");
  const nestedId = nested?.getAttribute("data-block-id");
  return nestedId && isValidNoteBlockId(nestedId) ? nestedId : null;
}

function findTopLevelDomBlockAtY(
  proseMirrorDom: HTMLElement,
  clientY: number,
): { element: HTMLElement; blockId: string; rect: DOMRect } | null {
  const children = Array.from(proseMirrorDom.children);
  let best: { element: HTMLElement; blockId: string; rect: DOMRect; dist: number } | null = null;

  for (const child of children) {
    if (!(child instanceof HTMLElement)) continue;
    const blockId = readBlockIdFromDomChild(child);
    if (!blockId) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;

    if (clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
      return { element: child, blockId, rect };
    }
    const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
    if (!best || dist < best.dist) {
      best = { element: child, blockId, rect, dist };
    }
  }

  if (best && best.dist <= 36) {
    return { element: best.element, blockId: best.blockId, rect: best.rect };
  }
  return null;
}

function formatJournalDateLabel(dateStr: string): string {
  const parts = dateStr.split("-").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
  const [year, month, day] = parts;
  return new Date(year, month - 1, day).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function parseTableToolbarState(editor: Editor): TableToolbarState | null {
  const { state, view } = editor;
  if (!isInTable(state)) return null;
  const table = findTable(state.selection.$from);
  if (!table) return null;

  const domNode = view.nodeDOM(table.pos);
  const tableEl = domNode instanceof HTMLElement
    ? domNode
    : view.domAtPos(table.pos + 1).node instanceof HTMLElement
      ? (view.domAtPos(table.pos + 1).node as HTMLElement).closest("table")
      : null;
  if (!tableEl) return null;

  const rect = tableEl.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;

  const firstRow = table.node.firstChild;
  let hasHeaderRow = false;
  if (firstRow && firstRow.childCount > 0) {
    hasHeaderRow = true;
    firstRow.forEach((cell) => {
      if (cell.type.name !== "tableHeader") hasHeaderRow = false;
    });
  }

  const hasHeaderCol = Boolean(table.node.attrs?.headerColumn);

  let activeCellBg: string | null = null;
  const $from = state.selection.$from;
  for (let d = $from.depth; d > 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === "tableCell" || name === "tableHeader") {
      const rawBg = $from.node(d).attrs?.backgroundColor;
      activeCellBg = typeof rawBg === "string" ? rawBg : null;
      break;
    }
  }

  return {
    anchor: {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left + Math.min(rect.width / 2, 180),
    },
    canMerge: editor.can().mergeCells(),
    canSplit: editor.can().splitCell(),
    hasHeaderRow,
    hasHeaderCol,
    activeCellBg,
  };
}

export function BlockNoteEditor({
  noteId,
  workspaceId,
  document: inputDocument,
  minHeight,
  fillContainer = false,
  fullWidth = false,
  autoFocus = true,
  readOnly = false,
  compactGutter = false,
  showToolbar = false,
  firstLineTitle = false,
  placeholder,
  activationPoint = null,
  bodyMaxHeight,
  highlightBlockId = null,
  sourceId: explicitSourceId,
  transformExternalDocument,
  onDocumentChange,
  readDocument,
  onResize,
  onError,
  onEscape,
  onNavigateNote,
  onOpenWorkspace,
  onActiveHeadingChange,
}: BlockNoteEditorProps) {
  const surfaceActions = useNoteSurfaceActions();
  const noteStore = useSharedNoteStore();
  const initialDoc = useMemo(() => prepareEditorDocument(inputDocument), []); // eslint-disable-line react-hooks/exhaustive-deps
  const fallbackSourceIdRef = useRef<string | null>(null);
  if (!fallbackSourceIdRef.current) {
    nextBlockEditorInstanceSeq += 1;
    fallbackSourceIdRef.current = `block-editor-${nextBlockEditorInstanceSeq}`;
  }
  const editorSourceId = explicitSourceId ?? fallbackSourceIdRef.current;

  const containerRef = useRef<HTMLDivElement>(null);
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  // Enter inside an open slash/mention popup must run before ProseMirror's keymap splits the block.
  const popupEnterHandlerRef = useRef<((event: KeyboardEvent) => boolean) | null>(null);
  const pmPopupHandledEventRef = useRef<Event | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const lastEmittedDocRef = useRef<NoteDocument>(initialDoc);
  const pendingExternalDocRef = useRef<NoteDocument | null>(null);
  const isApplyingExternalRef = useRef(false);
  const isDraggingRef = useRef(false);
  const lastActiveHeadingRef = useRef<string | null>(null);
  const jumpHighlightTimerRef = useRef<number | null>(null);
  const didInitialFocusRef = useRef(false);

  const latestPropsRef = useRef({
    noteId,
    workspaceId,
    readOnly,
    editorSourceId,
    transformExternalDocument,
    onDocumentChange,
    readDocument,
    onResize,
    onError,
    onEscape,
    onNavigateNote,
    onOpenWorkspace,
    onActiveHeadingChange,
    surfaceActions,
  });
  latestPropsRef.current = {
    noteId,
    workspaceId,
    readOnly,
    editorSourceId,
    transformExternalDocument,
    onDocumentChange,
    readDocument,
    onResize,
    onError,
    onEscape,
    onNavigateNote,
    onOpenWorkspace,
    onActiveHeadingChange,
    surfaceActions,
  };

  // Contextual UI state
  const [blockSelection, setBlockSelection] = useState<BlockSelectionState>({
    selectedBlockIds: [],
    anchorBlockId: null,
  });
  const [hoveredBlock, setHoveredBlock] = useState<HoveredBlockState | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicatorState | null>(null);
  const [canvasDragGhost, setCanvasDragGhost] = useState<CanvasDragGhostState | null>(null);
  const [gutterMenu, setGutterMenu] = useState<GutterMenuState | null>(null);
  const [slashState, setSlashState] = useState<ActiveSlashState | null>(null);
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [templates, setTemplates] = useState<readonly NoteTemplateItem[]>(BUILTIN_CARD_TEMPLATES);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [highlights, setHighlights] = useState<readonly NoteHighlight[]>([]);
  const [highlightsLoading, setHighlightsLoading] = useState(false);

  const [mentionState, setMentionState] = useState<ActiveMentionState | null>(null);
  const [mentionNotes, setMentionNotes] = useState<NoteSummary[]>([]);
  const [mentionWorkspaces, setMentionWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionSelectedIndex, setMentionSelectedIndex] = useState(0);
  const [mentionCreating, setMentionCreating] = useState(false);
  const [mentionDrilledNote, setMentionDrilledNote] = useState<NoteSummary | null>(null);

  const [linkPopover, setLinkPopover] = useState<ActiveLinkState | null>(null);
  const [selectionToolbarRect, setSelectionToolbarRect] = useState<NoteMentionAnchorRect | null>(null);
  const [selectionFormatState, setSelectionFormatState] = useState<SelectionFormatState>({});
  const [selectionBlockType, setSelectionBlockType] = useState<SelectionBlockType | "mixed" | null>(null);
  const [selectionHighlight, setSelectionHighlight] = useState<NoteHighlightValue | "mixed" | null>(null);
  const [selectionTextColor, setSelectionTextColor] = useState<NoteTextColorValue | "mixed" | null>(null);
  const [lastHighlightTone, setLastHighlightTone] = useState<NoteHighlightValue>("yellow");
  const [extractingSelection, setExtractingSelection] = useState(false);

  const [tableToolbar, setTableToolbar] = useState<TableToolbarState | null>(null);

  const [findOpen, setFindOpen] = useState(false);
  const [findShowReplace, setFindShowReplace] = useState(false);
  const [findFocusSignal, setFindFocusSignal] = useState(0);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findMatchCount, setFindMatchCount] = useState(0);
  const [findActiveIndex, setFindActiveIndex] = useState(-1);

  const editorRef = useRef<Editor | null>(null);
  const workspacesCacheRef = useRef<WorkspaceSummary[] | null>(null);

  const handleUploadFiles = useCallback(async (files: File[], options?: { compact?: boolean; insertPos?: number }) => {
    const ed = editorRef.current;
    if (!ed || latestPropsRef.current.readOnly || files.length === 0) return;

    const compact = options?.compact === true;
    let cursorInsertPos = typeof options?.insertPos === "number" ? options.insertPos : null;
    const currentNoteId = latestPropsRef.current.noteId;
    const currentWorkspaceId = latestPropsRef.current.workspaceId;

    const insertUploadedBlock = (nodeSpec: Record<string, unknown>) => {
      if (cursorInsertPos !== null) {
        const pmNode = ed.schema.nodeFromJSON(nodeSpec);
        const { doc } = ed.state;
        const isOnlyEmptyParagraph =
          doc.childCount === 1
          && doc.firstChild?.type.name === "paragraph"
          && doc.firstChild.content.size === 0;
        const tr = ed.state.tr;
        if (isOnlyEmptyParagraph) {
          tr.replaceWith(0, doc.content.size, pmNode);
          cursorInsertPos = pmNode.nodeSize;
        } else {
          const safePos = Math.max(0, Math.min(cursorInsertPos, doc.content.size));
          tr.insert(safePos, pmNode);
          cursorInsertPos = safePos + pmNode.nodeSize;
        }
        const selectionPos = Math.min(cursorInsertPos, tr.doc.content.size);
        tr.setSelection(TextSelection.near(tr.doc.resolve(selectionPos)));
        ed.view.dispatch(tr.scrollIntoView());
        return;
      }
      ed.chain().focus().insertContent(nodeSpec).run();
    };

    for (const file of files) {
      try {
        if (file.type.startsWith("image/")) {
          const assetId = crypto.randomUUID();
          const alt = file.name.replace(/\.[^.]+$/, "").trim() || "Image";
          if (compact) {
            let src: string;
            if (currentWorkspaceId.trim() !== "") {
              await storeImageAsset(currentWorkspaceId, assetId, file);
              src = `/api/workspaces/${encodeURIComponent(currentWorkspaceId)}/assets/${encodeURIComponent(assetId)}`;
            } else {
              const uploaded = await uploadNoteImageAsset(currentNoteId, assetId, file);
              src = uploaded.src;
            }
            insertUploadedBlock({
              type: "mediaBlock",
              attrs: {
                blockId: generateBlockId(),
                mediaType: "file",
                src,
                title: file.name || alt,
                assetId,
                mimeType: file.type || "image/png",
              },
            });
            continue;
          }

          const blockId = generateBlockId();
          insertUploadedBlock({
            type: "imageBlock",
            attrs: { blockId, src: "", alt, assetId: "uploading" },
          });

          try {
            let src: string;
            if (currentWorkspaceId.trim() !== "") {
              await storeImageAsset(currentWorkspaceId, assetId, file);
              src = `/api/workspaces/${encodeURIComponent(currentWorkspaceId)}/assets/${encodeURIComponent(assetId)}`;
            } else {
              const uploaded = await uploadNoteImageAsset(currentNoteId, assetId, file);
              src = uploaded.src;
            }
            const resolved = resolveBlockNodeById(ed.state.doc, blockId);
            if (resolved) {
              const tr = ed.state.tr.setNodeMarkup(resolved.pos, undefined, {
                ...resolved.node.attrs,
                src,
                assetId,
              });
              ed.view.dispatch(tr);
            }
          } catch (imgErr) {
            const resolved = resolveBlockNodeById(ed.state.doc, blockId);
            if (resolved) {
              ed.view.dispatch(ed.state.tr.delete(resolved.pos, resolved.end));
            }
            throw imgErr;
          }
          continue;
        }

        const title = file.name.replace(/\.[^.]+$/, "").trim() || file.name || "Attachment";

        if (file.type === "application/pdf") {
          const created = await createNote(emptyNoteDocument(), { kind: "source" });
          let updated;
          let uploadedAsset: { assetId: string; src: string };
          try {
            const uploaded = await uploadNoteMediaAsset(created.id, file);
            uploadedAsset = uploaded;
            updated = await updateNote(
              created.id,
              markdownToNoteDocument(formatSourceMediaMarkdown({ title, mediaType: "pdf", src: uploaded.src })),
              created.revision,
            );
          } catch (uploadError) {
            await deleteNote(created.id).catch(() => undefined);
            throw uploadError;
          }
          getSharedNoteStore().seed(updated);
          enqueuePdfBackgroundIndex({
            sourceNoteId: updated.id,
            assetId: uploadedAsset.assetId,
            assetUrl: uploadedAsset.src,
          });
          insertUploadedBlock({
            type: "mediaBlock",
            attrs: {
              blockId: generateBlockId(),
              mediaType: "pdf",
              src: `/cards/${encodeURIComponent(updated.id)}`,
              title,
              noteId: updated.id,
              mimeType: file.type,
            },
          });
          continue;
        }

        const uploaded = await uploadNoteMediaAsset(currentNoteId, file);
        const mediaType = !compact && file.type.startsWith("video/") ? "video" : "file";
        insertUploadedBlock({
          type: "mediaBlock",
          attrs: {
            blockId: generateBlockId(),
            mediaType,
            src: uploaded.src,
            title: compact ? (file.name || title) : title,
            assetId: uploaded.assetId,
            mimeType: uploaded.mimeType || file.type,
          },
        });
      } catch (err) {
        latestPropsRef.current.onError(
          err instanceof Error ? err.message : "Could not upload file.",
        );
      }
    }
  }, []);

  const handleNavigateReference = useCallback(
    (
      target: NoteReferenceTarget,
      modifiers: { altKey: boolean; metaKey: boolean; ctrlKey: boolean },
    ) => {
      const {
        onNavigateNote: navNote,
        onOpenWorkspace: navWs,
        surfaceActions: actions,
      } = latestPropsRef.current;

      if (target.targetType === "workspace") {
        if (target.targetId && navWs) {
          navWs(target.targetId);
        }
        return;
      }

      if (!target.targetId) return;
      if ((modifiers.metaKey || modifiers.ctrlKey) && !modifiers.altKey && actions.onOpenNoteInBackgroundTab) {
        actions.onOpenNoteInBackgroundTab(target.targetId);
        return;
      }
      const openInSidePanel = Boolean(modifiers.altKey);

      if (openInSidePanel && actions.openInSideCards) {
        actions.openInSideCards(target.targetId, {
          ...(target.targetBlockId ? { blockId: target.targetBlockId } : {}),
        });
        return;
      }

      if (navNote) {
        navNote(target.targetId, {
          ...(target.targetBlockId ? { blockId: target.targetBlockId } : {}),
          openInSidePanel,
        });
        return;
      }

      if (actions.openInSideCards) {
        actions.openInSideCards(target.targetId, {
          ...(target.targetBlockId ? { blockId: target.targetBlockId } : {}),
        });
      }
    },
    [],
  );

  const callbacksRef = useRef<BlockEditorCallbacks>({
    onNavigateReference: handleNavigateReference,
    onUploadFiles: handleUploadFiles,
    onCopyMarkdown: () => undefined,
    onSelectionChange: (sel) => setBlockSelection(sel),
  });
  callbacksRef.current = {
    onNavigateReference: handleNavigateReference,
    onUploadFiles: handleUploadFiles,
    onCopyMarkdown: () => undefined,
    onSelectionChange: (sel) => setBlockSelection(sel),
  };

  const stableCallbacks = useMemo(
    () => createBlockEditorCallbacks(() => callbacksRef.current),
    [],
  );

  const extensions = useMemo(
    () => createBlockEditorExtensions({ placeholder, ...stableCallbacks }),
    [placeholder, stableCallbacks],
  );

  const emitActiveHeading = useCallback((ed: Editor) => {
    const doc = serializeEditorDocument(ed);
    const headings = extractDocHeadings(doc);
    if (headings.length === 0) {
      if (lastActiveHeadingRef.current !== null) {
        lastActiveHeadingRef.current = null;
        latestPropsRef.current.onActiveHeadingChange?.(null);
        window.dispatchEvent(
          new CustomEvent("notespace:active-heading", {
            detail: { noteId: latestPropsRef.current.noteId, blockId: null },
          }),
        );
      }
      return;
    }

    const selectionPos = ed.state.selection.from;
    let activeId: string | null = null;
    for (const h of headings) {
      const resolved = resolveBlockNodeById(ed.state.doc, h.blockId);
      if (resolved && resolved.pos <= selectionPos) {
        activeId = h.blockId;
      }
    }
    if (!activeId) activeId = headings[0]?.blockId ?? null;

    if (activeId !== lastActiveHeadingRef.current) {
      lastActiveHeadingRef.current = activeId;
      latestPropsRef.current.onActiveHeadingChange?.(activeId);
      window.dispatchEvent(
        new CustomEvent("notespace:active-heading", {
          detail: { noteId: latestPropsRef.current.noteId, blockId: activeId },
        }),
      );
    }
  }, []);

  const syncUiFromEditor = useCallback((ed: Editor) => {
    // IME composition safety (AC23): never trigger popovers or mutate state while composing
    if (ed.view.composing) return;

    const findState = getFindReplaceState(ed.state);
    setFindMatchCount(findState.matches.length);
    setFindActiveIndex(findState.activeIndex);

    if (latestPropsRef.current.readOnly) {
      setSlashState(null);
      setMentionState(null);
      setSelectionToolbarRect(null);
      setTableToolbar(null);
      return;
    }

    // Detect table toolbar
    if (!isDraggingRef.current && isInTable(ed.state)) {
      setTableToolbar(parseTableToolbarState(ed));
    } else {
      setTableToolbar(null);
    }

    // Detect slash / mention triggers
    const slashTrigger = detectProseMirrorSlashTrigger(ed.state);
    if (slashTrigger) {
      const rect = coordsToAnchorRect(ed, slashTrigger.from, slashTrigger.to);
      if (rect) {
        setSlashState((prev) => ({
          from: slashTrigger.from,
          to: slashTrigger.to,
          query: slashTrigger.query,
          anchorRect: rect,
          mode: prev && prev.from === slashTrigger.from ? prev.mode : "commands",
          searchable: false,
        }));
        setSlashSelectedIndex(0);
        setMentionState(null);
        setSelectionToolbarRect(null);
        return;
      }
    } else {
      setSlashState((prev) => (prev?.searchable ? prev : null));
    }

    const mentionTrigger = detectProseMirrorMentionTrigger(ed.state);
    if (mentionTrigger) {
      const rect = coordsToAnchorRect(ed, mentionTrigger.from, mentionTrigger.to);
      if (rect) {
        setMentionState((prev) => ({
          from: mentionTrigger.from,
          to: mentionTrigger.to,
          query: mentionTrigger.query,
          triggerKind: mentionTrigger.kind,
          anchorRect: rect,
          mode: prev && prev.from === mentionTrigger.from ? prev.mode : "link",
        }));
        setMentionSelectedIndex(0);
        setSelectionToolbarRect(null);
        return;
      }
    } else {
      setMentionState(null);
    }

    // Detect floating selection toolbar
    const { selection } = ed.state;
    const isRangeTextSelection = !selection.empty
      && selection instanceof TextSelection
      && !selection.$from.parent.type.spec.code
      && !isDraggingRef.current;

    if (isRangeTextSelection) {
      const rect = coordsToAnchorRect(ed, selection.from, selection.to);
      if (rect) {
        setSelectionToolbarRect(rect);
        setSelectionFormatState({
          bold: computeRangeMarkState(ed.state, "bold"),
          italic: computeRangeMarkState(ed.state, "italic"),
          underline: computeRangeMarkState(ed.state, "underline"),
          strike: computeRangeMarkState(ed.state, "strike"),
          code: computeRangeMarkState(ed.state, "code"),
          superscript: computeRangeMarkState(ed.state, "superscript"),
          subscript: computeRangeMarkState(ed.state, "subscript"),
          link: computeRangeMarkState(ed.state, "link"),
          inlineMath: false,
        });
        setSelectionBlockType(computeRangeBlockType(ed.state));
        setSelectionHighlight(computeRangeHighlightState(ed.state));
        setSelectionTextColor(computeRangeTextColorState(ed.state));
        return;
      }
    }
    setSelectionToolbarRect(null);
  }, []);

  const editor = useEditor({
    extensions,
    content: initialDoc,
    editable: !readOnly,
    immediatelyRender: true,
    editorProps: {
      attributes: {
        class: "notespace-prose-editor outline-none",
      },
      handleKeyDown: (view, event) => {
        if (event.key !== "Enter" || view.composing || event.isComposing) return false;
        return popupEnterHandlerRef.current?.(event) ?? false;
      },
      handleClick: (view, _pos, event) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest("a.notespace-note-link") as HTMLAnchorElement | null;
        if (!anchor) return false;
        const href = anchor.getAttribute("href") ?? "";
        if (!href) return false;

        if (href.startsWith("/cards/")) {
          event.preventDefault();
          try {
            const parsed = new URL(href, "http://notespace.local");
            const idPart = decodeURIComponent(parsed.pathname.replace(/^\/cards\//, ""));
            const targetBlockId = parsed.searchParams.get("blockId") || undefined;
            if (idPart) {
              handleNavigateReference(
                { targetType: targetBlockId ? "block" : "note", targetId: idPart, targetBlockId },
                { altKey: event.altKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey },
              );
              return true;
            }
          } catch {
            // fall through
          }
        } else if (href.startsWith("/workspaces/")) {
          event.preventDefault();
          try {
            const parsed = new URL(href, "http://notespace.local");
            const wsId = decodeURIComponent(parsed.pathname.replace(/^\/workspaces\//, ""));
            const targetNoteId = parsed.searchParams.get("noteId");
            const targetBlockId = parsed.searchParams.get("blockId") || undefined;
            if (targetNoteId) {
              handleNavigateReference(
                { targetType: targetBlockId ? "block" : "note", targetId: targetNoteId, targetBlockId },
                { altKey: event.altKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey },
              );
              return true;
            }
            if (wsId) {
              latestPropsRef.current.onOpenWorkspace?.(wsId);
              return true;
            }
          } catch {
            // fall through
          }
        } else if (event.metaKey || event.ctrlKey || !view.editable) {
          window.open(href, "_blank", "noopener,noreferrer");
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (isApplyingExternalRef.current) return;
      const nextDoc = serializeEditorDocument(ed);
      if (!areNoteDocumentsEqual(nextDoc, lastEmittedDocRef.current)) {
        lastEmittedDocRef.current = nextDoc;
        latestPropsRef.current.onDocumentChange(nextDoc, {
          sourceId: latestPropsRef.current.editorSourceId,
        });
      }
      syncUiFromEditor(ed);
      emitActiveHeading(ed);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      syncUiFromEditor(ed);
      emitActiveHeading(ed);
    },
    onTransaction: ({ editor: ed }) => {
      if (ed.view.composing) return;
      const findState = getFindReplaceState(ed.state);
      setFindMatchCount(findState.matches.length);
      setFindActiveIndex(findState.activeIndex);
    },
  });

  editorRef.current = editor;

  // Apply external document updates cleanly without remounting or feedback loops (Domain I3)
  const applyExternalDocument = useCallback((ed: Editor, nextDoc: NoteDocument) => {
    isApplyingExternalRef.current = true;
    try {
      const { from, to } = ed.state.selection;
      const pmDoc = ed.schema.nodeFromJSON(nextDoc);
      const tr = ed.state.tr
        .replaceWith(0, ed.state.doc.content.size, pmDoc.content)
        .setMeta("addToHistory", false);
      const maxPos = tr.doc.content.size;
      const clampedFrom = Math.max(0, Math.min(from, maxPos));
      const clampedTo = Math.max(clampedFrom, Math.min(to, maxPos));
      if (clampedTo > clampedFrom) {
        try {
          tr.setSelection(TextSelection.create(tr.doc, clampedFrom, clampedTo));
        } catch {
          tr.setSelection(TextSelection.near(tr.doc.resolve(clampedFrom)));
        }
      } else {
        tr.setSelection(TextSelection.near(tr.doc.resolve(clampedFrom)));
      }
      ed.view.dispatch(tr);
      lastEmittedDocRef.current = nextDoc;
    } catch {
      ed.commands.setContent(nextDoc, false);
      lastEmittedDocRef.current = nextDoc;
    } finally {
      isApplyingExternalRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!editor) return;
    const normalized = prepareEditorDocument(inputDocument);
    if (areNoteDocumentsEqual(normalized, lastEmittedDocRef.current)) return;

    if (editor.view.composing) {
      pendingExternalDocRef.current = normalized;
      return;
    }
    applyExternalDocument(editor, normalized);
  }, [applyExternalDocument, editor, inputDocument, noteId]);

  // Subscribe cleanly to NoteStore external updates (cross-surface & cross-tab BroadcastChannel sync)
  useEffect(() => {
    if (!editor) return undefined;
    return noteStore.onExternalUpdate((event) => {
      if (editor.isDestroyed) return;
      if (event.noteId !== latestPropsRef.current.noteId) return;
      if (event.sourceId && event.sourceId === latestPropsRef.current.editorSourceId) return;
      const project = latestPropsRef.current.transformExternalDocument;
      const projected = project ? project(event.document) : event.document;
      const normalized = ensureNoteDocument(projected);
      if (areNoteDocumentsEqual(normalized, lastEmittedDocRef.current)) return;
      const liveEditorDoc = serializeEditorDocument(editor);
      if (areNoteDocumentsEqual(normalized, liveEditorDoc)) {
        lastEmittedDocRef.current = normalized;
        return;
      }
      if (editor.view.composing) {
        pendingExternalDocRef.current = normalized;
        return;
      }
      applyExternalDocument(editor, normalized);
    });
  }, [applyExternalDocument, editor, noteStore]);

  // Flush any deferred external sync or trigger detection once IME composition finishes (AC23)
  useEffect(() => {
    if (!editor) return undefined;
    const dom = editor.view.dom;
    const handleCompositionEnd = () => {
      const pending = pendingExternalDocRef.current;
      if (pending) {
        pendingExternalDocRef.current = null;
        if (!areNoteDocumentsEqual(pending, lastEmittedDocRef.current)) {
          applyExternalDocument(editor, pending);
        }
      }
      syncUiFromEditor(editor);
    };
    dom.addEventListener("compositionend", handleCompositionEnd);
    return () => dom.removeEventListener("compositionend", handleCompositionEnd);
  }, [applyExternalDocument, editor, syncUiFromEditor]);

  // Keep editable synced with readOnly prop
  useEffect(() => {
    if (!editor) return;
    if (editor.isEditable !== !readOnly) {
      editor.setEditable(!readOnly, false);
    }
  }, [editor, readOnly]);

  // Auto-focus / activationPoint placement on mount
  useEffect(() => {
    if (!editor || readOnly || didInitialFocusRef.current) return;
    if (!autoFocus && !activationPoint) return;
    const frame = requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      // Mark done only when focus actually runs: a dependency change within the
      // mount frame cancels this frame, and the re-run must schedule it again.
      didInitialFocusRef.current = true;
      if (activationPoint) {
        const hit = editor.view.posAtCoords({
          left: activationPoint.clientX,
          top: activationPoint.clientY,
        });
        if (hit && typeof hit.pos === "number") {
          const clamped = Math.max(0, Math.min(hit.pos, editor.state.doc.content.size));
          const tr = editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(clamped)));
          editor.view.dispatch(tr);
          editor.commands.focus();
          return;
        }
      }
      if (autoFocus) {
        editor.commands.focus("end");
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [activationPoint, autoFocus, editor, readOnly]);

  // ResizeObserver for auto-height CanvasNoteCard integration
  useEffect(() => {
    const el = contentWrapperRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    let lastHeight = 0;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextHeight = Math.ceil(entry.contentRect.height);
      if (nextHeight > 0 && nextHeight !== lastHeight) {
        lastHeight = nextHeight;
        latestPropsRef.current.onResize(nextHeight);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Jump to block & pulse highlight (expanding collapsed ancestor toggles)
  const jumpToBlock = useCallback((targetBlockId: string) => {
    const ed = editorRef.current;
    if (!ed || !targetBlockId) return;

    const currentDoc = serializeEditorDocument(ed);
    const match = findBlockById(currentDoc, targetBlockId);
    if (match?.ancestorToggleIds.length) {
      ed.commands.expandTogglesByIds(match.ancestorToggleIds);
    }

    requestAnimationFrame(() => {
      if (ed.isDestroyed) return;
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(targetBlockId)
        : targetBlockId.replace(/["\\]/g, "\\$&");
      const targetEl = ed.view.dom.querySelector<HTMLElement>(`[data-block-id="${escaped}"]`);
      if (!targetEl) return;

      targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      targetEl.classList.remove("notespace-block-jump-highlight");
      // Trigger reflow so animation restarts cleanly if jumping to same block twice
      void targetEl.offsetWidth;
      targetEl.classList.add("notespace-block-jump-highlight");

      if (jumpHighlightTimerRef.current !== null) {
        window.clearTimeout(jumpHighlightTimerRef.current);
      }
      jumpHighlightTimerRef.current = window.setTimeout(() => {
        targetEl.classList.remove("notespace-block-jump-highlight");
        jumpHighlightTimerRef.current = null;
      }, 2000);
    });
  }, []);

  useEffect(() => () => {
    if (jumpHighlightTimerRef.current !== null) {
      window.clearTimeout(jumpHighlightTimerRef.current);
    }
  }, []);

  useEffect(() => {
    if (!editor || !highlightBlockId) return;
    jumpToBlock(highlightBlockId);
  }, [editor, highlightBlockId, jumpToBlock]);

  // Listen for Outline heading scroll events
  useEffect(() => {
    const handleScrollHeading = (event: Event) => {
      const detail = (
        event as CustomEvent<{ noteId?: string; blockId?: string; headingIndex?: number; index?: number }>
      ).detail;
      if (!detail || detail.noteId !== latestPropsRef.current.noteId) return;
      if (detail.blockId) {
        jumpToBlock(detail.blockId);
        return;
      }
      const idx = typeof detail.headingIndex === "number" ? detail.headingIndex : detail.index;
      if (typeof idx === "number" && editorRef.current) {
        const headings = extractDocHeadings(serializeEditorDocument(editorRef.current));
        const match = headings[idx];
        if (match) {
          jumpToBlock(match.blockId);
        }
      }
    };
    window.addEventListener("notespace:scroll-heading", handleScrollHeading);
    return () => window.removeEventListener("notespace:scroll-heading", handleScrollHeading);
  }, [jumpToBlock]);

  // Track visible heading on scroll for Outline panel
  useEffect(() => {
    if (!editor) return undefined;
    const scroller = findScrollableAncestor(containerRef.current);
    const scrollTarget: HTMLElement | Window = scroller ?? window;
    let rafId: number | null = null;

    const updateVisibleHeading = () => {
      rafId = null;
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) return;
      const headings = extractDocHeadings(serializeEditorDocument(ed));
      if (headings.length === 0) return;

      const viewportTop = scroller ? scroller.getBoundingClientRect().top + 48 : 88;
      let activeId: string | null = headings[0]?.blockId ?? null;
      for (const h of headings) {
        const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(h.blockId)
          : h.blockId;
        const el = ed.view.dom.querySelector<HTMLElement>(`[data-block-id="${escaped}"]`);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= viewportTop) {
          activeId = h.blockId;
        } else {
          break;
        }
      }
      if (activeId !== lastActiveHeadingRef.current) {
        lastActiveHeadingRef.current = activeId;
        latestPropsRef.current.onActiveHeadingChange?.(activeId);
        window.dispatchEvent(
          new CustomEvent("notespace:active-heading", {
            detail: { noteId: latestPropsRef.current.noteId, blockId: activeId },
          }),
        );
      }
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(updateVisibleHeading);
    };

    scrollTarget.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollTarget.removeEventListener("scroll", onScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [editor]);

  // Fetch notes & workspaces when Mention Popover is open
  useEffect(() => {
    if (!mentionState) return undefined;
    let cancelled = false;
    const query = mentionState.query.trim();
    setMentionLoading(true);

    const timer = window.setTimeout(() => {
      void Promise.all([
        listNotes({ q: query || undefined, limit: 12 }).catch(() => [] as NoteSummary[]),
        workspacesCacheRef.current
          ? Promise.resolve(workspacesCacheRef.current)
          : fetchAllWorkspaces()
              .then((ws) => {
                workspacesCacheRef.current = ws;
                return ws;
              })
              .catch(() => [] as WorkspaceSummary[]),
      ]).then(([notes, workspaces]) => {
        if (cancelled) return;
        const filteredWs = query
          ? workspaces.filter((ws) => ws.title.toLowerCase().includes(query.toLowerCase()))
          : workspaces.slice(0, 5);
        setMentionNotes(notes);
        setMentionWorkspaces(filteredWs);
        setMentionLoading(false);
      });
    }, 100);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mentionState?.query, Boolean(mentionState)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load templates when Slash popover enters templates mode
  const loadTemplates = useCallback(() => {
    setTemplatesLoading(true);
    void listTags()
      .then((allTags) => {
        const tplTag = allTags.find((t) => t.name.trim().toLowerCase() === "template");
        if (!tplTag) return [] as NoteSummary[];
        return listNotes({ tagIds: [tplTag.id], limit: 20 });
      })
      .then(async (summaries) => {
        const customItems: NoteTemplateItem[] = await Promise.all(
          summaries.map(async (summary) => {
            try {
              const cached = latestPropsRef.current.readDocument(summary.id);
              const doc = cached ?? (await getNote(summary.id)).document;
              const normalizedDoc = ensureNoteDocument(doc);
              return {
                id: summary.id,
                label: summary.label.trim() || "Untitled template",
                description: summary.excerpt || undefined,
                source: "card" as const,
                content: noteDocumentToMarkdown(normalizedDoc),
                document: normalizedDoc,
              };
            } catch {
              return {
                id: summary.id,
                label: summary.label.trim() || "Untitled template",
                source: "card" as const,
                content: "",
              };
            }
          }),
        );
        setTemplates([...customItems.filter((item) => Boolean(item.content?.trim())), ...BUILTIN_CARD_TEMPLATES]);
      })
      .catch(() => {
        setTemplates(BUILTIN_CARD_TEMPLATES);
      })
      .finally(() => {
        setTemplatesLoading(false);
      });
  }, []);

  // Load highlights when Slash popover enters highlights mode
  const loadHighlights = useCallback(() => {
    setHighlightsLoading(true);
    void listHighlightsOverview()
      .then((overview) => {
        setHighlights((overview.highlights ?? []).slice(0, 30));
      })
      .catch(() => {
        setHighlights([]);
      })
      .finally(() => {
        setHighlightsLoading(false);
      });
  }, []);

  // Open Link Popover at current selection
  const openLinkPopoverForSelection = useCallback((kind: "link" | "embed" = "link") => {
    const ed = editorRef.current;
    if (!ed || latestPropsRef.current.readOnly) return;
    const { selection } = ed.state;
    const rect = coordsToAnchorRect(ed, selection.from, selection.to);
    if (!rect) return;
    const existingHref = kind === "link" && ed.isActive("link")
      ? String(ed.getAttributes("link").href ?? "")
      : "";
    const selectedText = !selection.empty
      ? ed.state.doc.textBetween(selection.from, selection.to, " ")
      : "";
    setSlashState(null);
    setMentionState(null);
    setGutterMenu(null);
    setLinkPopover({
      kind,
      anchorRect: rect,
      initialHref: existingHref,
      initialText: selectedText,
      showTextInput: kind === "link" && selection.empty && !existingHref,
      range: { from: selection.from, to: selection.to },
    });
  }, []);

  // Delete active slash trigger text cleanly
  const clearSlashRange = useCallback((ed: Editor, slash: ActiveSlashState | null) => {
    if (!slash) return;
    const maxPos = ed.state.doc.content.size;
    const from = Math.max(0, Math.min(slash.from, maxPos));
    const to = Math.max(from, Math.min(slash.to, maxPos));
    if (to > from) {
      ed.view.dispatch(ed.state.tr.delete(from, to));
    }
  }, []);

  // Execute a selected slash command
  const executeSlashCommand = useCallback(
    (command: SlashCommand | SlashBlockCommand) => {
      const ed = editorRef.current;
      if (!ed) return;
      const activeSlash = slashState;

      // Sub-modes that stay inside the slash popover
      if (command.id === "template") {
        setSlashState((prev) => (prev ? { ...prev, mode: "templates" } : prev));
        setSlashSelectedIndex(0);
        loadTemplates();
        return;
      }
      if (command.id === "date") {
        setSlashState((prev) => (prev ? { ...prev, mode: "dates" } : prev));
        setSlashSelectedIndex(0);
        return;
      }
      if (command.id === "highlight") {
        setSlashState((prev) => (prev ? { ...prev, mode: "highlights" } : prev));
        setSlashSelectedIndex(0);
        loadHighlights();
        return;
      }

      clearSlashRange(ed, activeSlash);
      setSlashState(null);
      ed.commands.focus();

      switch (command.id) {
        case "text":
        case "paragraph":
          turnBlocksInto(ed, "paragraph");
          return;
        case "h1":
          turnBlocksInto(ed, "heading1");
          return;
        case "h2":
          turnBlocksInto(ed, "heading2");
          return;
        case "h3":
          turnBlocksInto(ed, "heading3");
          return;
        case "h4":
          turnBlocksInto(ed, "heading4");
          return;
        case "h5":
          turnBlocksInto(ed, "heading5");
          return;
        case "h6":
          turnBlocksInto(ed, "heading6");
          return;
        case "bullet":
          turnBlocksInto(ed, "bulletList");
          return;
        case "numbered":
          turnBlocksInto(ed, "orderedList");
          return;
        case "letter":
          turnBlocksInto(ed, "letterList");
          return;
        case "roman":
          turnBlocksInto(ed, "romanList");
          return;
        case "task":
          turnBlocksInto(ed, "taskList");
          return;
        case "toggle":
          turnBlocksInto(ed, "toggle");
          return;
        case "toggle_h1":
          turnBlocksInto(ed, "toggleHeading1");
          return;
        case "toggle_h2":
          turnBlocksInto(ed, "toggleHeading2");
          return;
        case "toggle_h3":
          turnBlocksInto(ed, "toggleHeading3");
          return;
        case "quote":
          turnBlocksInto(ed, "blockquote");
          return;
        case "callout":
        case "callout_note":
        case "callout_info":
        case "callout_tip":
        case "callout_warning":
        case "callout_danger": {
          const tone: NoteCalloutTone = ("calloutTone" in command && command.calloutTone)
            ? command.calloutTone
            : "note";
          turnBlocksInto(ed, "callout");
          ed.commands.setCalloutTone(tone);
          return;
        }
        case "divider":
          ed.chain().focus().setHorizontalRule().run();
          return;
        case "code":
          turnBlocksInto(ed, "codeBlock");
          return;
        case "math":
          ed.chain().focus().insertMathBlock("").run();
          return;
        case "inline_math":
          ed.chain().focus().insertInlineMath("").run();
          return;
        case "table":
          insertTableWithSize(ed, 3, 3, true);
          return;
        case "image":
          imageInputRef.current?.click();
          return;
        case "video":
          videoInputRef.current?.click();
          return;
        case "pdf":
          pdfInputRef.current?.click();
          return;
        case "embed":
          openLinkPopoverForSelection("embed");
          return;
        case "card":
        case "mention":
        case "block_embed":
        case "whiteboard": {
          const pos = ed.state.selection.from;
          const rect = coordsToAnchorRect(ed, pos);
          if (rect) {
            setMentionState({
              from: pos,
              to: pos,
              query: "",
              triggerKind: "at",
              anchorRect: rect,
              mode: command.id === "block_embed" ? "embed" : "link",
            });
            setMentionSelectedIndex(0);
          }
          return;
        }
        default:
          return;
      }
    },
    [clearSlashRange, loadHighlights, loadTemplates, openLinkPopoverForSelection, slashState],
  );

  const handleSelectTableSizeFromSlash = useCallback(
    (rows: number, cols: number) => {
      const ed = editorRef.current;
      if (!ed) return;
      clearSlashRange(ed, slashState);
      setSlashState(null);
      insertTableWithSize(ed, rows, cols, true);
    },
    [clearSlashRange, slashState],
  );

  const handleSelectTemplateFromSlash = useCallback(
    (template: NoteTemplateItem) => {
      const ed = editorRef.current;
      if (!ed) return;
      clearSlashRange(ed, slashState);
      setSlashState(null);
      if (template.document && template.document.content.length > 0) {
        const freshBlocks = cloneBlocksWithFreshIds(template.document.content);
        ed.chain().focus().insertContent(freshBlocks).run();
        return;
      }
      if (!template.content?.trim()) return;
      const doc = markdownToNoteDocument(template.content);
      ed.chain().focus().insertContent(doc.content).run();
    },
    [clearSlashRange, slashState],
  );

  const handleSelectDate = useCallback(
    (dateStr: string, source: "slash" | "mention") => {
      const ed = editorRef.current;
      if (!ed) return;
      const activeRange = source === "slash" ? slashState : mentionState;
      const from = activeRange ? activeRange.from : ed.state.selection.from;
      const to = activeRange ? activeRange.to : ed.state.selection.to;
      setSlashState(null);
      setMentionState(null);

      void ensureJournalNote(dateStr)
        .then((journalNote) => {
          getSharedNoteStore().seed(journalNote);
          const maxPos = ed.state.doc.content.size;
          const safeFrom = Math.max(0, Math.min(from, maxPos));
          const safeTo = Math.max(safeFrom, Math.min(to, maxPos));
          ed.chain()
            .focus()
            .deleteRange({ from: safeFrom, to: safeTo })
            .insertNoteReference({
              targetType: "date",
              targetId: journalNote.id,
              date: dateStr,
              label: formatJournalDateLabel(dateStr),
            })
            .insertContent(" ")
            .run();
        })
        .catch(() => {
          const maxPos = ed.state.doc.content.size;
          const safeFrom = Math.max(0, Math.min(from, maxPos));
          const safeTo = Math.max(safeFrom, Math.min(to, maxPos));
          ed.chain()
            .focus()
            .deleteRange({ from: safeFrom, to: safeTo })
            .insertNoteReference({
              targetType: "date",
              targetId: "",
              date: dateStr,
              label: formatJournalDateLabel(dateStr),
            })
            .insertContent(" ")
            .run();
        });
    },
    [mentionState, slashState],
  );

  const handleSelectHighlightFromSlash = useCallback(
    (highlight: NoteHighlight, embed = false) => {
      const ed = editorRef.current;
      if (!ed) return;
      clearSlashRange(ed, slashState);
      setSlashState(null);
      const targetNoteId = highlight.highlightNoteId || highlight.sourceNoteId;
      const label = highlight.quote?.trim().slice(0, 80) || "Highlight";
      if (embed && targetNoteId) {
        ed.chain().focus().insertEmbedBlock({
          targetType: "note",
          targetNoteId,
          label,
        }).run();
      } else if (targetNoteId) {
        ed.chain().focus().insertNoteReference({
          targetType: "note",
          targetId: targetNoteId,
          label,
        }).insertContent(" ").run();
      }
    },
    [clearSlashRange, slashState],
  );

  // Mention insertion helpers
  const clearMentionRange = useCallback((ed: Editor, mention: ActiveMentionState | null) => {
    if (!mention) return;
    const maxPos = ed.state.doc.content.size;
    const from = Math.max(0, Math.min(mention.from, maxPos));
    const to = Math.max(from, Math.min(mention.to, maxPos));
    if (to > from) {
      ed.view.dispatch(ed.state.tr.delete(from, to));
    }
  }, []);

  const handleSelectMentionNote = useCallback(
    (note: NoteSummary, mode?: NoteMentionMode) => {
      const ed = editorRef.current;
      if (!ed) return;
      const chosenMode = mode ?? mentionState?.mode ?? "link";
      clearMentionRange(ed, mentionState);
      setMentionState(null);
      setMentionDrilledNote(null);
      const label = note.label.trim() || "Untitled";
      if (chosenMode === "embed") {
        ed.chain().focus().insertEmbedBlock({
          targetType: "note",
          targetNoteId: note.id,
          label,
        }).run();
      } else {
        ed.chain().focus().insertNoteReference({
          targetType: "note",
          targetId: note.id,
          label,
        }).insertContent(" ").run();
      }
    },
    [clearMentionRange, mentionState],
  );

  const handleSelectMentionBlock = useCallback(
    (note: NoteSummary, block: NoteBlockCandidate, mode: NoteMentionMode) => {
      const ed = editorRef.current;
      if (!ed) return;
      clearMentionRange(ed, mentionState);
      setMentionState(null);
      setMentionDrilledNote(null);
      const label = block.excerpt.trim() || note.label.trim() || "Block";
      if (mode === "embed") {
        ed.chain().focus().insertEmbedBlock({
          targetType: "block",
          targetNoteId: note.id,
          targetBlockId: block.blockId,
          label,
        }).run();
      } else {
        ed.chain().focus().insertNoteReference({
          targetType: "block",
          targetId: note.id,
          targetBlockId: block.blockId,
          label,
        }).insertContent(" ").run();
      }
    },
    [clearMentionRange, mentionState],
  );

  const handleSelectMentionWorkspace = useCallback(
    (workspace: WorkspaceSummary) => {
      const ed = editorRef.current;
      if (!ed) return;
      clearMentionRange(ed, mentionState);
      setMentionState(null);
      setMentionDrilledNote(null);
      ed.chain().focus().insertNoteReference({
        targetType: "workspace",
        targetId: workspace.id,
        label: workspace.title.trim() || "Untitled workspace",
      }).insertContent(" ").run();
    },
    [clearMentionRange, mentionState],
  );

  const handleCreateNoteFromMention = useCallback(
    (title: string) => {
      const ed = editorRef.current;
      if (!ed || mentionCreating) return;
      const activeMention = mentionState;
      setMentionCreating(true);
      const doc = joinCardDocTitleAndBody(title, emptyNoteDocument());
      void createNote(doc)
        .then((created) => {
          getSharedNoteStore().seed(created);
          clearMentionRange(ed, activeMention);
          setMentionState(null);
          setMentionDrilledNote(null);
          const chosenMode = activeMention?.mode ?? "link";
          if (chosenMode === "embed") {
            ed.chain().focus().insertEmbedBlock({
              targetType: "note",
              targetNoteId: created.id,
              label: title,
            }).run();
          } else {
            ed.chain().focus().insertNoteReference({
              targetType: "note",
              targetId: created.id,
              label: title,
            }).insertContent(" ").run();
          }
        })
        .catch((err) => {
          latestPropsRef.current.onError(
            err instanceof Error ? err.message : "Could not create note.",
          );
        })
        .finally(() => {
          setMentionCreating(false);
        });
    },
    [clearMentionRange, mentionCreating, mentionState],
  );

  const handleLoadNoteBlocks = useCallback(async (note: NoteSummary): Promise<readonly NoteBlockCandidate[]> => {
    // Several surfaces' readDocument ignore the id and return their own card, so only trust it for this editor's note.
    const own = note.id === latestPropsRef.current.noteId ? latestPropsRef.current.readDocument(note.id) : undefined;
    const cached = own ?? getSharedNoteStore().readDocument(note.id);
    if (cached) {
      return collectBlockCandidatesFromDoc(ensureNoteDocument(cached));
    }
    const loaded = await getNote(note.id);
    getSharedNoteStore().seed(loaded);
    return collectBlockCandidatesFromDoc(ensureNoteDocument(loaded.document));
  }, []);

  const handleLoadNotePreview = useCallback(async (note: NoteSummary): Promise<AnyNoteDocument | null> => {
    // Not props.readDocument: surfaces like CardDetailView return their own card whatever id is asked.
    const cached = getSharedNoteStore().readDocument(note.id);
    if (cached) return cached;
    const loaded = await getNote(note.id);
    getSharedNoteStore().seed(loaded);
    return loaded.document;
  }, []);

  // Create Note from Selection (Domain G5 — atomic with rollback on failure)
  const handleCreateNoteFromSelection = useCallback(() => {
    const ed = editorRef.current;
    if (!ed || extractingSelection || latestPropsRef.current.readOnly) return;
    const { selection } = ed.state;
    if (selection.empty) return;

    const selFrom = selection.from;
    const selTo = selection.to;
    const selectedText = ed.state.doc.textBetween(selFrom, selTo, "\n").trim();
    if (!selectedText) return;

    const fromTop = findTopLevelBlockAtPos(ed.state.doc, selFrom);
    const toTop = findTopLevelBlockAtPos(ed.state.doc, Math.max(selFrom, selTo - 1));
    const spansMultipleBlocks = Boolean(fromTop && toTop && fromTop.pos !== toTop.pos);

    const extracted = spansMultipleBlocks ? extractBlocksToNewNoteDoc(ed) : null;
    const newDoc = extracted ? extracted.doc : markdownToNoteDocument(selectedText);
    const title = extracted ? extracted.title : (noteFirstLine(newDoc) || "Untitled");

    setExtractingSelection(true);
    void createNote(newDoc)
      .then((created) => {
        getSharedNoteStore().seed(created);
        if (ed.isDestroyed) return;
        const refNode = ed.schema.nodes.noteReference?.create({
          targetType: "note",
          targetId: created.id,
          label: title,
        });
        if (!refNode) return;

        if (extracted) {
          const paraNode = ed.schema.nodes.paragraph?.create(
            { blockId: generateBlockId() },
            [refNode],
          );
          if (!paraNode) return;
          const maxPos = ed.state.doc.content.size;
          const safeFrom = Math.max(0, Math.min(extracted.range.from, maxPos));
          const safeTo = Math.max(safeFrom, Math.min(extracted.range.to, maxPos));
          const tr = ed.state.tr.replaceWith(safeFrom, safeTo, paraNode);
          tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(safeFrom + 2, tr.doc.content.size))));
          ed.view.dispatch(tr.scrollIntoView());
        } else {
          const maxPos = ed.state.doc.content.size;
          const safeFrom = Math.max(0, Math.min(selFrom, maxPos));
          const safeTo = Math.max(safeFrom, Math.min(selTo, maxPos));
          const tr = ed.state.tr.replaceWith(safeFrom, safeTo, refNode);
          tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(safeFrom + refNode.nodeSize, tr.doc.content.size))));
          ed.view.dispatch(tr.scrollIntoView());
        }
        ed.commands.focus();
      })
      .catch((err) => {
        latestPropsRef.current.onError(
          err instanceof Error ? err.message : "Could not create note from selection.",
        );
      })
      .finally(() => {
        setExtractingSelection(false);
      });
  }, [extractingSelection]);

  // Selection toolbar formatting handlers
  const handleSelectionFormat = useCallback((action: SelectionFormatAction) => {
    const ed = editorRef.current;
    if (!ed) return;
    switch (action) {
      case "bold":
        ed.chain().focus().toggleBold().run();
        break;
      case "italic":
        ed.chain().focus().toggleItalic().run();
        break;
      case "underline":
        ed.chain().focus().toggleUnderline().run();
        break;
      case "strike":
        ed.chain().focus().toggleStrike().run();
        break;
      case "code":
        ed.chain().focus().toggleCode().run();
        break;
      case "superscript":
        ed.chain().focus().toggleSuperscript().run();
        break;
      case "subscript":
        ed.chain().focus().toggleSubscript().run();
        break;
      case "clear":
        ed.chain().focus().unsetAllMarks().unsetTextAlign().setLineHeight(null).run();
        break;
      case "link":
        openLinkPopoverForSelection("link");
        break;
    }
  }, [openLinkPopoverForSelection]);

  const handleSelectionHighlight = useCallback((tone: NoteHighlightValue | null) => {
    const ed = editorRef.current;
    if (!ed) return;
    if (tone) {
      setLastHighlightTone(tone);
      ed.chain().focus().setHighlight(tone).run();
    } else {
      ed.chain().focus().unsetHighlight().run();
    }
  }, []);

  const handleSelectionTextColor = useCallback((tone: NoteTextColorValue | null) => {
    const ed = editorRef.current;
    if (!ed) return;
    if (tone) {
      ed.chain().focus().setTextColor(tone).run();
    } else {
      ed.chain().focus().unsetTextColor().run();
    }
  }, []);

  const handleSelectionInlineMath = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const { from, to } = ed.state.selection;
    const latex = ed.state.doc.textBetween(from, to, " ").trim();
    ed.chain().focus().deleteRange({ from, to }).insertInlineMath(latex).run();
  }, []);

  const handleSelectionTurnInto = useCallback((kind: SelectionBlockType) => {
    const ed = editorRef.current;
    if (!ed) return;
    const target = mapSelectionKindToTransformTarget(kind);
    if (target) {
      turnBlocksInto(ed, target);
    }
  }, []);

  // Open Block Action Menu (from handle click or Ctrl/Cmd+/)
  const openGutterMenuForBlock = useCallback((primaryBlockId: string, anchorRect: NoteMentionAnchorRect) => {
    const ed = editorRef.current;
    if (!ed) return;
    const currentSel = getBlockSelectionState(ed.state);
    const blockIds = currentSel.selectedBlockIds.includes(primaryBlockId)
      ? currentSel.selectedBlockIds
      : [primaryBlockId];
    setSlashState(null);
    setMentionState(null);
    setLinkPopover(null);
    setGutterMenu({ blockIds, primaryBlockId, anchorRect });
  }, []);

  // "+" button: insert empty paragraph right after hovered block and open Slash Menu
  const handleAddBlockAfter = useCallback((blockId: string) => {
    const ed = editorRef.current;
    if (!ed || latestPropsRef.current.readOnly) return;
    const resolved = resolveBlockNodeById(ed.state.doc, blockId);
    if (!resolved) return;
    const paraType = ed.state.schema.nodes.paragraph;
    if (!paraType) return;

    const newPara = paraType.create({ blockId: generateBlockId() });
    const insertPos = resolved.end;
    const tr = ed.state.tr.insert(insertPos, newPara);
    const caretPos = Math.min(insertPos + 1, tr.doc.content.size);
    tr.setSelection(TextSelection.create(tr.doc, caretPos));
    ed.view.dispatch(tr.scrollIntoView());
    ed.commands.focus();

    requestAnimationFrame(() => {
      if (ed.isDestroyed) return;
      const rect = coordsToAnchorRect(ed, caretPos);
      if (rect) {
        setSlashState({
          from: caretPos,
          to: caretPos,
          query: "",
          anchorRect: rect,
          mode: "commands",
          searchable: true,
        });
        setSlashSelectedIndex(0);
      }
    });
  }, []);

  // Hover tracking on top-level blocks without layout shift or gutter flicker
  const handleContainerPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const ed = editorRef.current;
    const container = containerRef.current;
    if (!ed || !container || latestPropsRef.current.readOnly || isDraggingRef.current) return;

    // Keep current hovered block stable when pointer is over the gutter controls
    if (gutterRef.current?.contains(event.target as Node | null)) {
      return;
    }

    const hit = findTopLevelDomBlockAtY(ed.view.dom, event.clientY);
    if (!hit) return;

    const containerRect = container.getBoundingClientRect();
    const scale = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1;
    // Center the 20px gutter buttons on the first line box, not the block's top edge
    const blockStyle = window.getComputedStyle(hit.element);
    const lineHeight = Number.parseFloat(blockStyle.lineHeight) || Number.parseFloat(blockStyle.fontSize) * 1.5 || 24;
    const top = Math.max(0, Math.round((hit.rect.top - containerRect.top) / scale + (lineHeight - GUTTER_BUTTON_SIZE) / 2));
    setHoveredBlock((prev) =>
      prev && prev.blockId === hit.blockId && Math.abs(prev.top - top) <= 1
        ? prev
        : { blockId: hit.blockId, top },
    );
  }, []);

  const handleContainerPointerLeave = useCallback(() => {
    if (isDraggingRef.current || gutterMenu) return;
    setHoveredBlock(null);
  }, [gutterMenu]);

  // Drag handle: click selects + opens menu; pointer drag (6px threshold) reorders or extracts to Canvas
  const handleDragHandlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, blockId: string) => {
      const ed = editorRef.current;
      if (!ed || event.button !== 0 || latestPropsRef.current.readOnly) return;
      event.preventDefault();
      event.stopPropagation();

      const handleEl = event.currentTarget;
      const startX = event.clientX;
      const startY = event.clientY;
      const shiftOnDown = event.shiftKey;

      let dragging = false;
      let cancelled = false;
      let sourceBlockIds: string[] = [blockId];
      let latestDrop: DropIndicatorState | null = null;
      let overCanvas = false;
      let dragLabel = "Block";

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === "Escape" && dragging) {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          cancelled = true;
          cleanup();
        }
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        if (cancelled) return;
        const dist = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
        if (!dragging && dist < 6) return;

        if (!dragging) {
          dragging = true;
          isDraggingRef.current = true;
          const currentSel = getBlockSelectionState(ed.state);
          if (currentSel.selectedBlockIds.includes(blockId)) {
            sourceBlockIds = [...currentSel.selectedBlockIds];
          } else {
            sourceBlockIds = [blockId];
            ed.commands.selectBlock(blockId);
          }
          const preview = findBlockPreviewInDoc(serializeEditorDocument(ed), sourceBlockIds[0], 48);
          dragLabel = sourceBlockIds.length > 1
            ? `${sourceBlockIds.length} blocks`
            : (preview || "Block");
          setGutterMenu(null);
          setSlashState(null);
          setMentionState(null);
          setLinkPopover(null);
          setSelectionToolbarRect(null);
        }

        // Check if pointer is over canvas surface outside this editor
        const targetUnderPointer = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
        const insideEditor = Boolean(
          targetUnderPointer && containerRef.current?.contains(targetUnderPointer),
        );
        const canvasSurface = !insideEditor && targetUnderPointer instanceof Element
          ? targetUnderPointer.closest("[data-notespace-canvas-surface]")
          : null;

        if (canvasSurface && latestPropsRef.current.surfaceActions.placeNoteOnCanvas) {
          overCanvas = true;
          latestDrop = null;
          setDropIndicator(null);
          setCanvasDragGhost({
            label: dragLabel,
            x: moveEvent.clientX,
            y: moveEvent.clientY,
            duplicate: moveEvent.altKey,
          });
          return;
        }

        overCanvas = false;
        setCanvasDragGhost(null);

        // Auto-scroll nearest scroll container near top/bottom edges
        const scroller = findScrollableAncestor(containerRef.current);
        if (scroller) {
          const sRect = scroller.getBoundingClientRect();
          if (moveEvent.clientY < sRect.top + 48) {
            scroller.scrollTop -= 14;
          } else if (moveEvent.clientY > sRect.bottom - 48) {
            scroller.scrollTop += 14;
          }
        }

        // Compute intra-editor drop target + flat drop indicator
        const container = containerRef.current;
        if (!container) return;
        const hit = findTopLevelDomBlockAtY(ed.view.dom, moveEvent.clientY);
        if (!hit) {
          latestDrop = null;
          setDropIndicator(null);
          return;
        }

        const resolvedTarget = resolveBlockNodeById(ed.state.doc, hit.blockId);
        const isContainerTarget = resolvedTarget?.node.type.name === "toggle"
          || resolvedTarget?.node.type.name === "blockquote";
        const relY = hit.rect.height > 0
          ? (moveEvent.clientY - hit.rect.top) / hit.rect.height
          : 0.5;

        let position: "before" | "after" | "inside";
        if (isContainerTarget && relY > 0.3 && relY < 0.7) {
          position = "inside";
        } else if (relY < 0.5) {
          position = "before";
        } else {
          position = "after";
        }

        const containerRect = container.getBoundingClientRect();
        const scale = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1;
        const indicatorTop = position === "before"
          ? (hit.rect.top - containerRect.top) / scale
          : position === "after"
            ? (hit.rect.bottom - containerRect.top) / scale
            : (hit.rect.top - containerRect.top + hit.rect.height * 0.5) / scale;
        const indicatorLeft = position === "inside" ? 20 : 0;
        const indicatorWidth = Math.max(40, containerRect.width / scale - indicatorLeft);

        latestDrop = {
          targetBlockId: hit.blockId,
          position,
          top: Math.round(indicatorTop),
          left: indicatorLeft,
          width: indicatorWidth,
        };
        setDropIndicator(latestDrop);
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onPointerMove, true);
        window.removeEventListener("pointerup", onPointerUp, true);
        window.removeEventListener("pointercancel", onPointerCancel, true);
        window.removeEventListener("keydown", onKeyDown, true);
        isDraggingRef.current = false;
        setDropIndicator(null);
        setCanvasDragGhost(null);
      };

      const onPointerCancel = () => {
        cancelled = true;
        cleanup();
      };

      const onPointerUp = (upEvent: PointerEvent) => {
        cleanup();
        if (cancelled) return;

        if (!dragging) {
          // Click on drag handle: select block (or extend with Shift) + open Block Action Menu
          if (shiftOnDown) {
            ed.commands.extendBlockSelection(blockId);
          } else {
            ed.commands.selectBlock(blockId);
          }
          const rect = handleEl.getBoundingClientRect();
          openGutterMenuForBlock(blockId, {
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
          });
          return;
        }

        if (overCanvas && latestPropsRef.current.surfaceActions.placeNoteOnCanvas) {
          const extracted = extractBlocksToNewNoteDoc(ed, sourceBlockIds);
          if (!extracted) return;
          const duplicateOnExtract = upEvent.altKey;
          const dropPoint = { x: upEvent.clientX, y: upEvent.clientY };

          void createNote(extracted.doc)
            .then((created) => {
              getSharedNoteStore().seed(created);
              latestPropsRef.current.surfaceActions.placeNoteOnCanvas?.(created.id, {
                clientPoint: dropPoint,
              });
              if (!duplicateOnExtract && !ed.isDestroyed) {
                const refNode = ed.schema.nodes.noteReference?.create({
                  targetType: "note",
                  targetId: created.id,
                  label: extracted.title,
                });
                const paraNode = refNode
                  ? ed.schema.nodes.paragraph?.create({ blockId: generateBlockId() }, [refNode])
                  : null;
                if (paraNode) {
                  const maxPos = ed.state.doc.content.size;
                  const safeFrom = Math.max(0, Math.min(extracted.range.from, maxPos));
                  const safeTo = Math.max(safeFrom, Math.min(extracted.range.to, maxPos));
                  ed.view.dispatch(ed.state.tr.replaceWith(safeFrom, safeTo, paraNode));
                }
              }
              ed.commands.clearBlockSelection();
            })
            .catch((err) => {
              latestPropsRef.current.onError(
                err instanceof Error ? err.message : "Could not extract block to canvas.",
              );
            });
          return;
        }

        if (latestDrop) {
          reorderBlocksByDrop(
            ed,
            sourceBlockIds,
            latestDrop.targetBlockId,
            latestDrop.position,
            upEvent.altKey,
          );
          ed.commands.clearBlockSelection();
        }
      };

      window.addEventListener("pointermove", onPointerMove, true);
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("pointercancel", onPointerCancel, true);
      window.addEventListener("keydown", onKeyDown, true);
    },
    [openGutterMenuForBlock],
  );

  // Filtered slash commands for keyboard handling
  const slashCommands = useMemo(
    () => (slashState ? filterSlashBlockCommands(slashState.query) : []),
    [slashState],
  );

  // Ordered mention results for keyboard handling
  const mentionFlatItems = useMemo(() => {
    if (!mentionState) return [] as Array<
      | { kind: "note"; note: NoteSummary }
      | { kind: "workspace"; workspace: WorkspaceSummary }
      | { kind: "create"; title: string }
      | { kind: "date"; date: string }
    >;
    const cardNotes = mentionNotes.filter((n) => n.kind !== "highlight");
    const highlightNotes = mentionNotes.filter((n) => n.kind === "highlight");
    const orderedNotes = [...cardNotes, ...highlightNotes];
    const items: Array<
      | { kind: "note"; note: NoteSummary }
      | { kind: "workspace"; workspace: WorkspaceSummary }
      | { kind: "create"; title: string }
      | { kind: "date"; date: string }
    > = [];
    for (const note of orderedNotes) items.push({ kind: "note", note });
    for (const workspace of mentionWorkspaces) items.push({ kind: "workspace", workspace });
    const trimmed = mentionState.query.trim();
    const hasExact = trimmed.length > 0
      && orderedNotes.some((n) => n.label.trim().toLowerCase() === trimmed.toLowerCase());
    if (trimmed.length > 0 && !hasExact) {
      items.push({ kind: "create", title: trimmed });
    }
    const datePresets = getSlashDatePresets().filter((d) =>
      !trimmed || d.label.toLowerCase().includes(trimmed.toLowerCase()) || d.date.includes(trimmed),
    );
    for (const d of datePresets) items.push({ kind: "date", date: d.date });
    return items;
  }, [mentionNotes, mentionState, mentionWorkspaces]);

  // Editor container keyboard shortcuts & Escape priority chain
  const handleContainerKeyDown = useCallback(
    (event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "preventDefault" | "stopPropagation">) => {
      const ed = editorRef.current;
      if (!ed) return;
      if (ed.view.composing) return;

      const mod = event.metaKey || event.ctrlKey;

      // Ctrl/Cmd+F and Ctrl/Cmd+Alt+F (Find & Replace)
      if (mod && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        const showReplace = event.altKey;
        const { from, to } = ed.state.selection;
        const selected = !ed.state.selection.empty
          ? ed.state.doc.textBetween(from, to, " ")
          : "";
        if (selected && !selected.includes("\n") && selected.length <= 64) {
          setFindQuery(selected);
          ed.commands.setSearchQuery(selected, findCaseSensitive);
        }
        setFindOpen(true);
        setFindShowReplace(showReplace);
        setFindFocusSignal((n) => n + 1);
        return;
      }

      // Ctrl/Cmd+K (Link Popover)
      if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k" && !readOnly) {
        event.preventDefault();
        event.stopPropagation();
        openLinkPopoverForSelection("link");
        return;
      }

      // Ctrl/Cmd+/ (Block Action Menu)
      if (mod && !event.shiftKey && !event.altKey && event.key === "/" && !readOnly) {
        event.preventDefault();
        event.stopPropagation();
        const topBlock = findTopLevelBlockAtPos(ed.state.doc, ed.state.selection.from);
        const rect = coordsToAnchorRect(ed, ed.state.selection.from);
        if (topBlock?.blockId && rect) {
          openGutterMenuForBlock(topBlock.blockId, rect);
        }
        return;
      }

      // Slash popover keyboard navigation (when inline typing in editor)
      if (slashState && !slashState.searchable) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (slashState.mode !== "commands") {
            setSlashState((prev) => (prev ? { ...prev, mode: "commands" } : null));
            setSlashSelectedIndex(0);
          } else {
            setSlashState(null);
          }
          return;
        }
        if (slashState.mode === "commands" && slashCommands.length > 0) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev + 1) % slashCommands.length);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev - 1 + slashCommands.length) % slashCommands.length);
            return;
          }
          if (event.key === "Enter") {
            const chosen = slashCommands[Math.min(slashSelectedIndex, slashCommands.length - 1)];
            if (chosen) {
              event.preventDefault();
              event.stopPropagation();
              executeSlashCommand(chosen);
              return;
            }
          }
        } else if (slashState.mode === "dates") {
          const presets = getSlashDatePresets();
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev + 1) % presets.length);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev - 1 + presets.length) % presets.length);
            return;
          }
          if (event.key === "Enter") {
            const preset = presets[Math.min(slashSelectedIndex, presets.length - 1)];
            if (preset) {
              event.preventDefault();
              event.stopPropagation();
              handleSelectDate(preset.date, "slash");
              return;
            }
          }
        } else if (slashState.mode === "templates" && templates.length > 0) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev + 1) % templates.length);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev - 1 + templates.length) % templates.length);
            return;
          }
          if (event.key === "Enter") {
            const tpl = templates[Math.min(slashSelectedIndex, templates.length - 1)];
            if (tpl) {
              event.preventDefault();
              event.stopPropagation();
              handleSelectTemplateFromSlash(tpl);
              return;
            }
          }
        } else if (slashState.mode === "highlights" && highlights.length > 0) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev + 1) % highlights.length);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            setSlashSelectedIndex((prev) => (prev - 1 + highlights.length) % highlights.length);
            return;
          }
          if (event.key === "Enter") {
            const hl = highlights[Math.min(slashSelectedIndex, highlights.length - 1)];
            if (hl) {
              event.preventDefault();
              event.stopPropagation();
              handleSelectHighlightFromSlash(hl, event.shiftKey);
              return;
            }
          }
        }
      }

      // Mention popover keyboard navigation (when not drilled into blocks)
      if (mentionState && !mentionDrilledNote) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setMentionState(null);
          return;
        }
        if (mentionFlatItems.length > 0) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.stopPropagation();
            setMentionSelectedIndex((prev) => (prev + 1) % mentionFlatItems.length);
            return;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            setMentionSelectedIndex((prev) => (prev - 1 + mentionFlatItems.length) % mentionFlatItems.length);
            return;
          }
          if (event.key === "Enter") {
            const chosen = mentionFlatItems[Math.min(mentionSelectedIndex, mentionFlatItems.length - 1)];
            if (chosen) {
              event.preventDefault();
              event.stopPropagation();
              if (chosen.kind === "note") {
                handleSelectMentionNote(chosen.note, event.shiftKey ? "embed" : mentionState.mode);
              } else if (chosen.kind === "workspace") {
                handleSelectMentionWorkspace(chosen.workspace);
              } else if (chosen.kind === "create") {
                handleCreateNoteFromMention(chosen.title);
              } else if (chosen.kind === "date") {
                handleSelectDate(chosen.date, "mention");
              }
              return;
            }
          }
        }
      }

      // Escape priority chain
      if (event.key === "Escape") {
        if (linkPopover) {
          event.preventDefault();
          event.stopPropagation();
          setLinkPopover(null);
          ed.commands.focus();
          return;
        }
        if (slashState) {
          event.preventDefault();
          event.stopPropagation();
          setSlashState(null);
          ed.commands.focus();
          return;
        }
        if (mentionState) {
          event.preventDefault();
          event.stopPropagation();
          setMentionState(null);
          setMentionDrilledNote(null);
          ed.commands.focus();
          return;
        }
        if (gutterMenu) {
          event.preventDefault();
          event.stopPropagation();
          setGutterMenu(null);
          ed.commands.focus();
          return;
        }
        if (findOpen) {
          event.preventDefault();
          event.stopPropagation();
          setFindOpen(false);
          ed.commands.clearSearch();
          ed.commands.focus();
          return;
        }
        if (getBlockSelectionState(ed.state).selectedBlockIds.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          ed.commands.clearBlockSelection();
          return;
        }
        // Let NotespaceTable Escape shortcut step out of cell editing first
        if (isInTable(ed.state) && !(ed.state.selection instanceof NodeSelection)) {
          return;
        }
        event.preventDefault();
        latestPropsRef.current.onEscape();
      }
    },
    [
      executeSlashCommand,
      findCaseSensitive,
      findOpen,
      gutterMenu,
      handleCreateNoteFromMention,
      handleSelectDate,
      handleSelectHighlightFromSlash,
      handleSelectMentionNote,
      handleSelectMentionWorkspace,
      handleSelectTemplateFromSlash,
      highlights,
      linkPopover,
      mentionDrilledNote,
      mentionFlatItems,
      mentionSelectedIndex,
      mentionState,
      openGutterMenuForBlock,
      openLinkPopoverForSelection,
      readOnly,
      slashCommands,
      slashSelectedIndex,
      slashState,
      templates,
    ],
  );

  useEffect(() => {
    popupEnterHandlerRef.current = (event) => {
      if (!slashState && !mentionState) return false;
      handleContainerKeyDown(event);
      if (!event.defaultPrevented) return false;
      pmPopupHandledEventRef.current = event;
      return true;
    };
  });

  // Gutter menu derived state
  const gutterMenuMeta = useMemo(() => {
    if (!gutterMenu || !editor) {
      return {
        activeBlockType: null as BlockGutterTurnIntoKind | null,
        activeBgColor: null as NoteHighlightTone | null,
        activeTextColor: null as NoteTextColorTone | null,
        canIndent: false,
      };
    }
    const primary = resolveBlockNodeById(editor.state.doc, gutterMenu.primaryBlockId);
    const activeBlockType = primary ? (nodeToSelectionBlockType(primary.node) as BlockGutterTurnIntoKind) : null;
    const rawBg = primary?.node.attrs?.bgColor;
    const rawText = primary?.node.attrs?.textColor;
    const canIndent =
      editor.isActive("listItem")
      || editor.isActive("taskItem")
      || editor.isActive("paragraph")
      || editor.isActive("heading");
    return {
      activeBlockType,
      activeBgColor: isPresetHighlightTone(rawBg) ? rawBg : null,
      activeTextColor: isPresetTextColorTone(rawText) ? rawText : null,
      canIndent,
    };
  }, [editor, gutterMenu]);

  const showSelectionToolbar = Boolean(
    selectionToolbarRect
    && !readOnly
    && !slashState
    && !mentionState
    && !linkPopover
    && !gutterMenu,
  );

  const showTableToolbar = Boolean(
    tableToolbar
    && !readOnly
    && !slashState
    && !mentionState
    && !linkPopover
    && !gutterMenu
    && !showSelectionToolbar,
  );

  return (
    <div
      ref={containerRef}
      data-notespace-block-editor="true"
      data-note-id={noteId}
      onPointerMove={handleContainerPointerMove}
      onPointerLeave={handleContainerPointerLeave}
      onDragOver={(event) => {
        if (readOnly || !editor || !hasPotentialExternalResourceDrop(event.dataTransfer)) return;
        event.preventDefault();
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = "copy";
        }
        const container = containerRef.current;
        if (!container) return;
        const containerRect = container.getBoundingClientRect();
        const children = Array.from(editor.view.dom.children).filter(
          (child): child is HTMLElement => child instanceof HTMLElement,
        );
        let best: { blockId: string; rect: DOMRect; dist: number } | null = null;
        for (const child of children) {
          const rect = child.getBoundingClientRect();
          if (rect.height === 0 && rect.width === 0) continue;
          const blockId = readBlockIdFromDomChild(child) ?? "block";
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
            best = { blockId, rect, dist: 0 };
            break;
          }
          const dist = event.clientY < rect.top ? rect.top - event.clientY : event.clientY - rect.bottom;
          if (!best || dist < best.dist) {
            best = { blockId, rect, dist };
          }
        }
        if (!best) return;
        const midY = (best.rect.top + best.rect.bottom) / 2;
        const position: "before" | "after" = event.clientY < midY ? "before" : "after";
        const edgeY = position === "before" ? best.rect.top : best.rect.bottom;
        const scaleY = container.offsetHeight > 0 && containerRect.height > 0
          ? containerRect.height / container.offsetHeight
          : 1;
        const scaleX = container.offsetWidth > 0 && containerRect.width > 0
          ? containerRect.width / container.offsetWidth
          : 1;
        const nextTop = Math.round((edgeY - containerRect.top) / (scaleY || 1));
        const nextLeft = Math.round((best.rect.left - containerRect.left) / (scaleX || 1));
        const nextWidth = Math.round(best.rect.width / (scaleX || 1));
        setDropIndicator((prev) => (
          prev
          && prev.targetBlockId === best.blockId
          && prev.position === position
          && prev.top === nextTop
          && prev.left === nextLeft
          && prev.width === nextWidth
            ? prev
            : {
                targetBlockId: best.blockId,
                position,
                top: nextTop,
                left: nextLeft,
                width: nextWidth,
              }
        ));
      }}
      onDragLeave={(event) => {
        if (isDraggingRef.current) return;
        const nextTarget = event.relatedTarget as Node | null;
        if (!nextTarget || !containerRef.current?.contains(nextTarget)) {
          setDropIndicator(null);
        }
      }}
      onDropCapture={() => {
        if (!isDraggingRef.current) {
          setDropIndicator(null);
        }
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent === pmPopupHandledEventRef.current) return;
        handleContainerKeyDown(event);
      }}
      className={cn(
        "notespace-block-editor relative w-full",
        firstLineTitle && "notespace-first-line-title",
        fullWidth && "max-w-none",
        fillContainer && "flex flex-1 flex-col",
      )}
      style={{
        ...(minHeight ? { minHeight } : {}),
        ...(bodyMaxHeight ? { maxHeight: bodyMaxHeight, overflowY: "auto" } : {}),
      }}
    >
      {/* Hidden file inputs for slash media commands */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) void handleUploadFiles(files);
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept="video/mp4,video/webm,video/ogg,video/quicktime"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) void handleUploadFiles(files);
        }}
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) void handleUploadFiles(files);
        }}
      />

      {/* Block gutter handles (+ add block & drag handle) — glides smoothly without layout shift */}
      {!readOnly && hoveredBlock && (
        <div
          ref={gutterRef}
          data-notespace-block-gutter="true"
          data-compact-gutter={compactGutter ? "true" : undefined}
          data-active="true"
          data-visible="true"
          className="notespace-block-gutter -left-10"
          style={
            compactGutter
              ? { top: 0, left: "-0.875rem", transform: `translate3d(0, ${hoveredBlock.top}px, 0)` }
              : { top: 0, transform: `translate3d(0, ${hoveredBlock.top}px, 0)` }
          }
        >
          {!compactGutter && (
          <button
            type="button"
            aria-label="Add block below"
            title="Add block below"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              handleAddBlockAfter(hoveredBlock.blockId);
            }}
          >
            <Plus size={12} aria-hidden="true" />
          </button>
          )}
          <button
            type="button"
            aria-label="Drag to move or click for block menu"
            title="Drag to move · Click for options · Shift+Click to multi-select"
            className="cursor-grab active:cursor-grabbing"
            onPointerDown={(event) => handleDragHandlePointerDown(event, hoveredBlock.blockId)}
          >
            <GripVertical size={12} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Flat intra-editor drag-and-drop indicator line */}
      {dropIndicator && (
        <div
          aria-hidden="true"
          data-drop-position={dropIndicator.position}
          className="notespace-drop-indicator"
          style={{
            top: dropIndicator.top,
            left: dropIndicator.left,
            width: dropIndicator.width,
          }}
        />
      )}

      {/* Canvas extraction drag ghost */}
      {canvasDragGhost && (
        <div
          className="pointer-events-none fixed w-52 rounded-lg border border-accent bg-surface p-2.5"
          style={{
            left: canvasDragGhost.x + 12,
            top: canvasDragGhost.y + 12,
            zIndex: "var(--z-popover)",
          }}
        >
          <div className="truncate text-xs font-semibold text-ink">{canvasDragGhost.label}</div>
          <div className="text-2xs text-muted">
            {canvasDragGhost.duplicate ? "Drop on Canvas to copy as card" : "Drop on Canvas to extract as card"}
          </div>
        </div>
      )}

      {/* Find & Replace Bar */}
      <NoteFindBar
        open={findOpen}
        showReplace={findShowReplace}
        focusSignal={findFocusSignal}
        query={findQuery}
        replaceQuery={replaceQuery}
        caseSensitive={findCaseSensitive}
        matchCount={findMatchCount}
        activeIndex={findActiveIndex}
        onQueryChange={(next) => {
          setFindQuery(next);
          editor?.commands.setSearchQuery(next, findCaseSensitive);
        }}
        onReplaceQueryChange={setReplaceQuery}
        onToggleCaseSensitive={() => {
          const next = !findCaseSensitive;
          setFindCaseSensitive(next);
          editor?.commands.setSearchQuery(findQuery, next);
        }}
        onToggleReplace={() => setFindShowReplace((prev) => !prev)}
        onNext={() => editor?.commands.nextMatch()}
        onPrev={() => editor?.commands.prevMatch()}
        onReplace={() => editor?.commands.replaceCurrent(replaceQuery)}
        onReplaceAll={() => editor?.commands.replaceAll(replaceQuery)}
        onClose={() => {
          setFindOpen(false);
          editor?.commands.clearSearch();
          editor?.commands.focus();
        }}
      />

      {/* Core Tiptap EditorContent wrapped with EmbedCycleProvider */}
      <div
        ref={contentWrapperRef}
        className={cn("w-full", fillContainer && "flex flex-1 flex-col")}
      >
        {!readOnly && showToolbar && (
          <NoteRichTextToolbar
            editor={editor}
            compact={compactGutter}
            onOpenLink={() => openLinkPopoverForSelection("link")}
            onInsertImage={() => imageInputRef.current?.click()}
          />
        )}
        <EmbedCycleProvider noteId={noteId}>
          <EditorContent
            editor={editor}
            className={cn(
              "w-full",
              fillContainer && "flex flex-1 flex-col [&>.ProseMirror]:flex-1",
            )}
          />
        </EmbedCycleProvider>
      </div>

      {/* Slash Command Popover */}
      <NoteSlashPopover
        open={Boolean(slashState)}
        anchorRect={slashState?.anchorRect ?? null}
        query={slashState?.query ?? ""}
        commands={slashCommands}
        selectedIndex={slashSelectedIndex}
        onSelectedIndexChange={setSlashSelectedIndex}
        onSelectCommand={executeSlashCommand}
        onSelectTableSize={handleSelectTableSizeFromSlash}
        searchable={Boolean(slashState?.searchable)}
        onQueryChange={(nextQuery) => {
          setSlashState((prev) => (prev ? { ...prev, query: nextQuery } : null));
          setSlashSelectedIndex(0);
        }}
        mode={slashState?.mode ?? "commands"}
        templates={templates}
        templatesLoading={templatesLoading}
        onSelectTemplate={handleSelectTemplateFromSlash}
        highlights={highlights}
        highlightsLoading={highlightsLoading}
        onSelectHighlight={handleSelectHighlightFromSlash}
        onSelectDate={(dateStr) => handleSelectDate(dateStr, "slash")}
        onBackFromTemplates={() => {
          setSlashState((prev) => (prev ? { ...prev, mode: "commands" } : null));
          setSlashSelectedIndex(0);
        }}
        onClose={() => {
          setSlashState(null);
          editor?.commands.focus();
        }}
      />

      {/* Mention & Block Reference Popover */}
      <NoteMentionPopover
        open={Boolean(mentionState)}
        anchorRect={mentionState?.anchorRect ?? null}
        query={mentionState?.query ?? ""}
        triggerKind={mentionState?.triggerKind ?? "at"}
        notes={mentionNotes}
        workspaces={mentionWorkspaces}
        loading={mentionLoading}
        selectedIndex={mentionSelectedIndex}
        onSelectedIndexChange={setMentionSelectedIndex}
        onSelectNote={handleSelectMentionNote}
        onSelectWorkspace={handleSelectMentionWorkspace}
        onSelectDate={(dateStr) => handleSelectDate(dateStr, "mention")}
        onLoadNoteBlocks={handleLoadNoteBlocks}
        onLoadNotePreview={handleLoadNotePreview}
        onDrillIntoNote={(note) => setMentionDrilledNote(note)}
        onExitBlockDrill={() => setMentionDrilledNote(null)}
        onSelectBlock={handleSelectMentionBlock}
        mode={mentionState?.mode ?? "link"}
        onModeChange={(nextMode) =>
          setMentionState((prev) => (prev ? { ...prev, mode: nextMode } : null))
        }
        onCreateNote={handleCreateNoteFromMention}
        creating={mentionCreating}
        onClose={() => {
          setMentionState(null);
          setMentionDrilledNote(null);
          editor?.commands.focus();
        }}
      />

      {/* Floating Selection Formatting Toolbar */}
      <NoteSelectionToolbar
        open={showSelectionToolbar}
        anchorRect={selectionToolbarRect}
        formatState={selectionFormatState}
        activeBlockType={selectionBlockType}
        lastHighlightTone={lastHighlightTone}
        activeHighlight={selectionHighlight}
        activeTextColor={selectionTextColor}
        onFormat={handleSelectionFormat}
        onOpenLink={() => openLinkPopoverForSelection("link")}
        onHighlightTone={handleSelectionHighlight}
        onTextColorTone={handleSelectionTextColor}
        onInlineMath={handleSelectionInlineMath}
        onTurnInto={handleSelectionTurnInto}
        onCreateNoteFromSelection={handleCreateNoteFromSelection}
        extracting={extractingSelection}
      />

      {/* Link & External Media Embed Popover */}
      <NoteLinkPopover
        anchor={linkPopover?.anchorRect ?? null}
        initialHref={linkPopover?.initialHref ?? ""}
        initialText={linkPopover?.initialText ?? ""}
        showTextInput={Boolean(linkPopover?.showTextInput)}
        onApply={(href, text) => {
          const ed = editorRef.current;
          const active = linkPopover;
          setLinkPopover(null);
          if (!ed || !active) return;

          if (active.kind === "embed") {
            ed.chain().focus().insertContent({
              type: "mediaBlock",
              attrs: {
                blockId: generateBlockId(),
                mediaType: "embed",
                src: href,
                title: text?.trim() || "External Embed",
              },
            }).run();
            return;
          }

          if (active.range) {
            const maxPos = ed.state.doc.content.size;
            const from = Math.max(0, Math.min(active.range.from, maxPos));
            const to = Math.max(from, Math.min(active.range.to, maxPos));
            if (from === to && !ed.isActive("link")) {
              const label = text?.trim() || href;
              ed.chain()
                .focus()
                .insertContentAt(from, {
                  type: "text",
                  text: label,
                  marks: [{ type: "link", attrs: { href } }],
                })
                .run();
              return;
            }
            ed.chain()
              .focus()
              .setTextSelection({ from, to })
              .extendMarkRange("link")
              .setLink({ href })
              .run();
          } else {
            ed.chain().focus().extendMarkRange("link").setLink({ href }).run();
          }
        }}
        onRemove={
          linkPopover?.kind === "link" && linkPopover.initialHref
            ? () => {
                setLinkPopover(null);
                editor?.chain().focus().extendMarkRange("link").unsetLink().run();
              }
            : undefined
        }
        onClose={() => {
          setLinkPopover(null);
          editor?.commands.focus();
        }}
      />

      {/* Floating Table Toolbar */}
      <NoteTableToolbar
        open={showTableToolbar}
        anchor={tableToolbar?.anchor ?? null}
        canMerge={Boolean(tableToolbar?.canMerge)}
        canSplit={Boolean(tableToolbar?.canSplit)}
        hasHeaderRow={Boolean(tableToolbar?.hasHeaderRow)}
        hasHeaderCol={Boolean(tableToolbar?.hasHeaderCol)}
        activeCellBg={tableToolbar?.activeCellBg ?? null}
        onAddRowBefore={() => editor?.chain().focus().addRowBefore().run()}
        onAddRowAfter={() => editor?.chain().focus().addRowAfter().run()}
        onDuplicateRow={() => {
          if (editor) duplicateTableRow(editor);
        }}
        onMoveRowUp={() => {
          if (editor) moveTableRow(editor, "up");
        }}
        onMoveRowDown={() => {
          if (editor) moveTableRow(editor, "down");
        }}
        onDeleteRow={() => editor?.chain().focus().deleteRow().run()}
        onAddColBefore={() => editor?.chain().focus().addColumnBefore().run()}
        onAddColAfter={() => editor?.chain().focus().addColumnAfter().run()}
        onDuplicateCol={() => {
          if (editor) duplicateTableColumn(editor);
        }}
        onMoveColLeft={() => {
          if (editor) moveTableColumn(editor, "left");
        }}
        onMoveColRight={() => {
          if (editor) moveTableColumn(editor, "right");
        }}
        onDeleteCol={() => editor?.chain().focus().deleteColumn().run()}
        onToggleHeaderRow={() => editor?.chain().focus().toggleHeaderRow().run()}
        onToggleHeaderCol={() => {
          if (editor) toggleTableHeaderColumn(editor);
        }}
        onMergeCells={() => editor?.chain().focus().mergeCells().run()}
        onSplitCell={() => editor?.chain().focus().splitCell().run()}
        onSetCellBackground={(color) => {
          if (editor) setCellBackground(editor, color);
        }}
        onCopyTsv={() => {
          if (!editor) return;
          const tsv = copyTableSelectionAsTsv(editor);
          if (tsv && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(tsv).catch(() => undefined);
          }
        }}
        onDeleteTable={() => editor?.chain().focus().deleteTable().run()}
      />

      {/* Block Gutter Action Menu */}
      <NoteBlockGutterMenu
        open={Boolean(gutterMenu)}
        anchorRect={gutterMenu?.anchorRect ?? null}
        selectedCount={Math.max(1, gutterMenu?.blockIds.length ?? blockSelection.selectedBlockIds.length)}
        applicableActions={{
          indent: gutterMenuMeta.canIndent,
          outdent: gutterMenuMeta.canIndent,
        }}
        activeBlockType={gutterMenuMeta.activeBlockType}
        activeBgColor={gutterMenuMeta.activeBgColor}
        activeTextColor={gutterMenuMeta.activeTextColor}
        onClose={() => {
          setGutterMenu(null);
          editor?.commands.focus();
        }}
        onTurnIntoBlock={(kind) => {
          if (!editor || !gutterMenu) return;
          if (kind === "math") {
            const primary = resolveBlockNodeById(editor.state.doc, gutterMenu.primaryBlockId);
            const latex = primary?.node.textContent ?? "";
            if (primary) {
              const mathNode = editor.schema.nodes.mathBlock?.create({
                blockId: primary.blockId || generateBlockId(),
                latex,
              });
              if (mathNode) {
                editor.view.dispatch(editor.state.tr.replaceWith(primary.pos, primary.end, mathNode));
              }
            }
            return;
          }
          const target = mapSelectionKindToTransformTarget(kind);
          if (target) {
            turnBlocksInto(editor, target, gutterMenu.blockIds);
          }
        }}
        onDuplicate={() => {
          if (!editor || !gutterMenu) return;
          duplicateBlocks(editor, gutterMenu.blockIds);
        }}
        onDelete={() => {
          if (!editor || !gutterMenu) return;
          deleteBlocks(editor, gutterMenu.blockIds);
          editor.commands.clearBlockSelection();
        }}
        onMoveUp={() => {
          if (!editor || !gutterMenu) return;
          moveBlocksByDelta(editor, -1, gutterMenu.blockIds);
        }}
        onMoveDown={() => {
          if (!editor || !gutterMenu) return;
          moveBlocksByDelta(editor, 1, gutterMenu.blockIds);
        }}
        onIndent={() => {
          if (editor) indentBlocks(editor);
        }}
        onOutdent={() => {
          if (editor) outdentBlocks(editor);
        }}
        onBgColorChange={(tone) => {
          if (!editor || !gutterMenu) return;
          setBlocksColor(editor, { bgColor: tone }, gutterMenu.blockIds);
        }}
        onTextColorChange={(tone) => {
          if (!editor || !gutterMenu) return;
          setBlocksColor(editor, { textColor: tone }, gutterMenu.blockIds);
        }}
        onCopy={() => {
          if (!editor || !gutterMenu) return;
          const nodes = gutterMenu.blockIds
            .map((id) => resolveBlockNodeById(editor.state.doc, id)?.node)
            .filter((n): n is ProseMirrorNode => Boolean(n));
          if (nodes.length === 0) return;
          const plain = nodes.map((n) => n.textContent).join("\n");
          let html = "";
          if (typeof document !== "undefined") {
            try {
              const serializer = DOMSerializer.fromSchema(editor.state.schema);
              const container = document.createElement("div");
              container.appendChild(serializer.serializeFragment(Fragment.fromArray(nodes)));
              html = container.innerHTML;
            } catch {
              html = "";
            }
          }
          if (html && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
            const item = new ClipboardItem({
              "text/html": new Blob([html], { type: "text/html" }),
              "text/plain": new Blob([plain], { type: "text/plain" }),
            });
            void navigator.clipboard.write([item]).catch(() => {
              void navigator.clipboard?.writeText(plain).catch(() => undefined);
            });
          } else if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(plain).catch(() => undefined);
          }
        }}
        onCopyMarkdown={() => {
          if (!editor || !gutterMenu) return;
          const md = copyBlocksAsMarkdown(editor, gutterMenu.blockIds);
          if (md && navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(md).catch(() => undefined);
          }
        }}
        onCopyLink={() => {
          if (!editor || !gutterMenu) return;
          const targetId = gutterMenu.primaryBlockId;
          const excerpt = findBlockPreviewInDoc(serializeEditorDocument(editor), targetId, 60) || "Block";
          const safeLabel = excerpt.replace(/[[\]\r\n]+/g, " ").trim() || "Block";
          const link = `[${safeLabel}](/cards/${encodeURIComponent(noteId)}?blockId=${encodeURIComponent(targetId)})`;
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(link).catch(() => undefined);
          }
        }}
        onTurnIntoNewCard={(mode) => {
          if (!editor || !gutterMenu) return;
          const extracted = extractBlocksToNewNoteDoc(editor, gutterMenu.blockIds);
          if (!extracted) return;

          void createNote(extracted.doc)
            .then((created) => {
              getSharedNoteStore().seed(created);
              if (editor.isDestroyed) return;
              const maxPos = editor.state.doc.content.size;
              const safeFrom = Math.max(0, Math.min(extracted.range.from, maxPos));
              const safeTo = Math.max(safeFrom, Math.min(extracted.range.to, maxPos));

              if (mode === "embed") {
                const embedNode = editor.schema.nodes.embedBlock?.create({
                  blockId: generateBlockId(),
                  targetType: "note",
                  targetNoteId: created.id,
                  label: extracted.title,
                });
                if (embedNode) {
                  editor.view.dispatch(editor.state.tr.replaceWith(safeFrom, safeTo, embedNode));
                }
              } else {
                const refNode = editor.schema.nodes.noteReference?.create({
                  targetType: "note",
                  targetId: created.id,
                  label: extracted.title,
                });
                const paraNode = refNode
                  ? editor.schema.nodes.paragraph?.create({ blockId: generateBlockId() }, [refNode])
                  : null;
                if (paraNode) {
                  editor.view.dispatch(editor.state.tr.replaceWith(safeFrom, safeTo, paraNode));
                }
              }
              editor.commands.clearBlockSelection();
            })
            .catch((err) => {
              latestPropsRef.current.onError(
                err instanceof Error ? err.message : "Could not turn block into new card.",
              );
            });
        }}
        onCreateTemplate={() => {
          if (!editor || !gutterMenu) return;
          const extracted = extractBlocksToNewNoteDoc(editor, gutterMenu.blockIds);
          if (!extracted) return;

          void (async () => {
            const created = await createNote(extracted.doc);
            getSharedNoteStore().seed(created);
            const allTags = await listTags();
            let tplTag = allTags.find((t) => t.name.trim().toLowerCase() === "template");
            if (!tplTag) {
              tplTag = await createTag("template");
            }
            await assignNoteTag(created.id, tplTag.id);
          })().catch((err) => {
            latestPropsRef.current.onError(
              err instanceof Error ? err.message : "Could not create template.",
            );
          });
        }}
      />
    </div>
  );
}
