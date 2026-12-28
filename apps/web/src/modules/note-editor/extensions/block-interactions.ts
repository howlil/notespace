import { Extension } from "@tiptap/core";
import { DOMSerializer, Fragment, type Node as ProseMirrorNode, type Schema, Slice } from "@tiptap/pm/model";
import { type EditorState, NodeSelection, Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { isInTable } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

// Align DecorationSource return type with @tiptap/pm/state's Plugin props even when nested prosemirror-view versions differ.
type PluginDecorationsResult = ReturnType<
  NonNullable<NonNullable<ConstructorParameters<typeof Plugin>[0]["props"]>["decorations"]>
>;

interface MinimalEditorView {
  state: EditorState;
  dispatch: (tr: Transaction) => void;
}
import {
  cloneBlocksWithFreshIds,
  isEmptyNoteDocument,
  isValidNoteBlockId,
  type NoteBlockNode,
} from "../../../entities/note";
import { sanitizeExternalHtmlToDoc } from "../model/doc/note-doc-helpers";
import {
  createCompactResourceBlock,
  createExternalImageBlock,
  extractExternalImagesFromDataTransfer,
  extractExternalResourcesFromDataTransfer,
  hasPotentialExternalResourceDrop,
} from "../model/doc/external-image-drop";
import { blocksToMarkdown, markdownToNoteDocument } from "../model/doc/note-markdown-codec";
import {
  copyBlocksAsMarkdown,
  deleteBlocks,
  duplicateBlocks,
  findTopLevelBlockAtPos,
  moveBlocksByDelta,
  resolveBlockNodeById,
  turnBlocksInto,
  type BlockTransformTarget,
} from "./block-commands";
import { pasteTsvIntoTable } from "./table-extensions";

// Index = the digit pressed: 0 text, 1–3 headings, 4 to-do, 5 bullet, 6 numbered, 7 toggle, 8 code, 9 math.
const BLOCK_CONVERT_SHORTCUTS: readonly (BlockTransformTarget | "mathBlock")[] = [
  "paragraph", "heading1", "heading2", "heading3", "taskList", "bulletList", "orderedList", "toggle", "codeBlock", "mathBlock",
];

// ============================================================================
// BlockSelectionExtension
// ============================================================================

export interface BlockSelectionState {
  selectedBlockIds: string[];
  anchorBlockId: string | null;
}

interface BlockSelectionPluginInternalState extends BlockSelectionState {
  decorations: DecorationSet;
}

type BlockSelectionMeta =
  | { type: "set"; selectedBlockIds: string[]; anchorBlockId: string | null }
  | { type: "clear" };

export const BLOCK_SELECTION_PLUGIN_KEY = new PluginKey<BlockSelectionPluginInternalState>(
  "notespaceBlockSelection",
);

export interface BlockSelectionExtensionOptions {
  onCopyMarkdown?: (markdown: string, blockIds: string[]) => void;
  onSelectionChange?: (selection: BlockSelectionState) => void;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    blockSelection: {
      selectBlock: (blockId: string) => ReturnType;
      extendBlockSelection: (blockId: string) => ReturnType;
      selectAllBlocks: () => ReturnType;
      clearBlockSelection: () => ReturnType;
    };
    findReplace: {
      setSearchQuery: (query: string, caseSensitive?: boolean) => ReturnType;
      nextMatch: () => ReturnType;
      prevMatch: () => ReturnType;
      replaceCurrent: (replacement: string) => ReturnType;
      replaceAll: (replacement: string) => ReturnType;
      clearSearch: () => ReturnType;
    };
  }
}

function getTopLevelBlockIds(doc: ProseMirrorNode): string[] {
  const ids: string[] = [];
  for (let i = 0; i < doc.childCount; i += 1) {
    const id = doc.child(i).attrs?.blockId;
    if (typeof id === "string" && isValidNoteBlockId(id)) {
      ids.push(id);
    }
  }
  return ids;
}

function getSiblingBlockIds(doc: ProseMirrorNode, blockId: string): string[] {
  const resolved = resolveBlockNodeById(doc, blockId);
  if (!resolved) return getTopLevelBlockIds(doc);
  const ids: string[] = [];
  resolved.parent.forEach((child) => {
    const id = child.attrs?.blockId;
    if (typeof id === "string" && isValidNoteBlockId(id)) {
      ids.push(id);
    }
  });
  return ids;
}

function buildBlockSelectionDecorations(
  doc: ProseMirrorNode,
  selectedBlockIds: readonly string[],
): DecorationSet {
  if (selectedBlockIds.length === 0) return DecorationSet.empty;
  const idSet = new Set(selectedBlockIds);
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    const id = node.attrs?.blockId;
    if (typeof id === "string" && idSet.has(id)) {
      decorations.push(
        Decoration.node(pos, pos + node.nodeSize, {
          class: "notespace-block-selected",
          "data-block-selected": "true",
        }),
      );
      return false;
    }
    return true;
  });

  return DecorationSet.create(doc, decorations);
}

function pruneMissingBlockIds(doc: ProseMirrorNode, ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const present = new Set<string>();
  doc.descendants((node) => {
    const id = node.attrs?.blockId;
    if (typeof id === "string" && id) {
      present.add(id);
    }
    return true;
  });
  return ids.filter((id) => present.has(id));
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Reads the current discrete multi-block selection state from an `EditorState`.
 */
export function getBlockSelectionState(state: EditorState): BlockSelectionState {
  const pluginState = BLOCK_SELECTION_PLUGIN_KEY.getState(state);
  if (!pluginState) {
    return { selectedBlockIds: [], anchorBlockId: null };
  }
  return {
    selectedBlockIds: pluginState.selectedBlockIds,
    anchorBlockId: pluginState.anchorBlockId,
  };
}

function computeExtendedRange(
  doc: ProseMirrorNode,
  anchorBlockId: string | null,
  targetBlockId: string,
): { selectedBlockIds: string[]; anchorBlockId: string } {
  if (!anchorBlockId || anchorBlockId === targetBlockId) {
    return { selectedBlockIds: [targetBlockId], anchorBlockId: targetBlockId };
  }

  const anchorResolved = resolveBlockNodeById(doc, anchorBlockId);
  const targetResolved = resolveBlockNodeById(doc, targetBlockId);
  if (!anchorResolved || !targetResolved) {
    return { selectedBlockIds: [targetBlockId], anchorBlockId: targetBlockId };
  }

  // If both share the same parent, select contiguous sibling range
  if (anchorResolved.parentPos === targetResolved.parentPos) {
    const siblings = getSiblingBlockIds(doc, anchorBlockId);
    const startIdx = siblings.indexOf(anchorBlockId);
    const endIdx = siblings.indexOf(targetBlockId);
    if (startIdx >= 0 && endIdx >= 0) {
      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      return {
        selectedBlockIds: siblings.slice(lo, hi + 1),
        anchorBlockId,
      };
    }
  }

  // Otherwise fall back to enclosing top-level block range
  const topAnchor = findTopLevelBlockAtPos(doc, anchorResolved.pos);
  const topTarget = findTopLevelBlockAtPos(doc, targetResolved.pos);
  const topIds = getTopLevelBlockIds(doc);
  const startIdx = topAnchor ? topIds.indexOf(topAnchor.blockId) : -1;
  const endIdx = topTarget ? topIds.indexOf(topTarget.blockId) : -1;
  if (startIdx >= 0 && endIdx >= 0) {
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);
    return {
      selectedBlockIds: topIds.slice(lo, hi + 1),
      anchorBlockId: topAnchor!.blockId,
    };
  }

  return { selectedBlockIds: [targetBlockId], anchorBlockId: targetBlockId };
}

function navigateBlockSelection(
  state: EditorState,
  direction: -1 | 1,
  extend: boolean,
): { selectedBlockIds: string[]; anchorBlockId: string } | null {
  const current = getBlockSelectionState(state);
  if (current.selectedBlockIds.length === 0) return null;

  const anchorId = current.anchorBlockId ?? current.selectedBlockIds[0];
  const siblings = getSiblingBlockIds(state.doc, anchorId);
  if (siblings.length === 0) return null;

  const focusId = current.selectedBlockIds[0] === anchorId
    ? current.selectedBlockIds[current.selectedBlockIds.length - 1]
    : current.selectedBlockIds[0];

  const focusIdx = siblings.indexOf(focusId);
  if (focusIdx < 0) return null;

  const nextIdx = Math.max(0, Math.min(siblings.length - 1, focusIdx + direction));
  const nextId = siblings[nextIdx];
  if (!nextId) return null;

  if (extend) {
    return computeExtendedRange(state.doc, anchorId, nextId);
  }
  return { selectedBlockIds: [nextId], anchorBlockId: nextId };
}

export const BlockSelectionExtension = Extension.create<BlockSelectionExtensionOptions>({
  name: "blockSelection",

  priority: 200,

  addOptions() {
    return {
      onCopyMarkdown: undefined,
      onSelectionChange: undefined,
    };
  },

  addCommands() {
    return {
      selectBlock:
        (blockId) =>
        ({ state, dispatch }) => {
          if (!blockId || !resolveBlockNodeById(state.doc, blockId)) return false;
          if (!dispatch) return true;
          const tr = state.tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, {
            type: "set",
            selectedBlockIds: [blockId],
            anchorBlockId: blockId,
          } satisfies BlockSelectionMeta);
          dispatch(tr);
          return true;
        },

      extendBlockSelection:
        (blockId) =>
        ({ state, dispatch }) => {
          if (!blockId || !resolveBlockNodeById(state.doc, blockId)) return false;
          const current = getBlockSelectionState(state);
          const fallbackAnchor = current.anchorBlockId
            ?? findTopLevelBlockAtPos(state.doc, state.selection.from)?.blockId
            ?? blockId;
          const next = computeExtendedRange(state.doc, fallbackAnchor, blockId);
          if (!dispatch) return true;
          const tr = state.tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, {
            type: "set",
            selectedBlockIds: next.selectedBlockIds,
            anchorBlockId: next.anchorBlockId,
          } satisfies BlockSelectionMeta);
          dispatch(tr);
          return true;
        },

      selectAllBlocks:
        () =>
        ({ state, dispatch }) => {
          const allIds = getTopLevelBlockIds(state.doc);
          if (allIds.length === 0) return false;
          if (!dispatch) return true;
          const tr = state.tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, {
            type: "set",
            selectedBlockIds: allIds,
            anchorBlockId: allIds[0],
          } satisfies BlockSelectionMeta);
          dispatch(tr);
          return true;
        },

      clearBlockSelection:
        () =>
        ({ state, dispatch }) => {
          const current = getBlockSelectionState(state);
          if (current.selectedBlockIds.length === 0 && current.anchorBlockId === null) {
            return false;
          }
          if (!dispatch) return true;
          const tr = state.tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, {
            type: "clear",
          } satisfies BlockSelectionMeta);
          dispatch(tr);
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    const getSelectedOrUndefined = () => {
      const { selectedBlockIds } = getBlockSelectionState(this.editor.state);
      return selectedBlockIds.length > 0 ? selectedBlockIds : undefined;
    };

    const handleArrowNav = (direction: -1 | 1, extend: boolean) => {
      const { state, view } = this.editor;
      const next = navigateBlockSelection(state, direction, extend);
      if (!next) return false;
      const tr = state.tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, {
        type: "set",
        selectedBlockIds: next.selectedBlockIds,
        anchorBlockId: next.anchorBlockId,
      } satisfies BlockSelectionMeta);
      const focusTarget = resolveBlockNodeById(state.doc, next.selectedBlockIds[next.selectedBlockIds.length - 1]);
      if (focusTarget) {
        tr.setSelection(TextSelection.near(state.doc.resolve(Math.min(focusTarget.pos + 1, state.doc.content.size))));
      }
      view.dispatch(tr.scrollIntoView());
      return true;
    };

    const handleDeleteSelected = () => {
      const { selectedBlockIds } = getBlockSelectionState(this.editor.state);
      if (selectedBlockIds.length === 0) return false;
      const deleted = deleteBlocks(this.editor, selectedBlockIds);
      if (deleted) {
        this.editor.commands.clearBlockSelection();
      }
      return deleted;
    };

    // Heptabase converts the current block(s) with Cmd+Option+0–9 (Mac) / Ctrl+Shift+0–9 (Windows, Linux).
    const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform);
    const convertShortcuts: Record<string, () => boolean> = {};
    BLOCK_CONVERT_SHORTCUTS.forEach((target, digit) => {
      const key = isMac ? `Mod-Alt-${digit}` : `Ctrl-Shift-${digit}`;
      convertShortcuts[key] = () => {
        if (target === "mathBlock") return this.editor.chain().focus().insertMathBlock("").run();
        return turnBlocksInto(this.editor, target, getSelectedOrUndefined());
      };
    });

    return {
      ...convertShortcuts,

      "Mod-Shift-a": () => this.editor.commands.selectAllBlocks(),

      "Mod-d": () => duplicateBlocks(this.editor, getSelectedOrUndefined()),

      "Mod-Shift-ArrowUp": () => moveBlocksByDelta(this.editor, -1, getSelectedOrUndefined()),

      "Mod-Shift-ArrowDown": () => moveBlocksByDelta(this.editor, 1, getSelectedOrUndefined()),

      "Mod-Shift-c": () => {
        const selectedIds = getSelectedOrUndefined();
        const markdown = copyBlocksAsMarkdown(this.editor, selectedIds);
        if (!markdown) return false;
        const resolvedIds = selectedIds ?? [];
        this.options.onCopyMarkdown?.(markdown, resolvedIds);
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(markdown).catch(() => undefined);
        }
        return true;
      },

      ArrowUp: () => handleArrowNav(-1, false),
      ArrowDown: () => handleArrowNav(1, false),
      "Shift-ArrowUp": () => handleArrowNav(-1, true),
      "Shift-ArrowDown": () => handleArrowNav(1, true),

      Delete: () => handleDeleteSelected(),
      Backspace: () => handleDeleteSelected(),

      Escape: () => {
        const { selectedBlockIds } = getBlockSelectionState(this.editor.state);
        if (selectedBlockIds.length === 0) return false;
        return this.editor.commands.clearBlockSelection();
      },
    };
  },

  addProseMirrorPlugins() {
    const onSelectionChange = this.options.onSelectionChange;

    return [
      new Plugin<BlockSelectionPluginInternalState>({
        key: BLOCK_SELECTION_PLUGIN_KEY,

        state: {
          init: () => ({
            selectedBlockIds: [],
            anchorBlockId: null,
            decorations: DecorationSet.empty,
          }),

          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(BLOCK_SELECTION_PLUGIN_KEY) as BlockSelectionMeta | undefined;

            if (meta?.type === "clear") {
              if (prev.selectedBlockIds.length === 0 && prev.anchorBlockId === null) {
                return prev;
              }
              const next: BlockSelectionPluginInternalState = {
                selectedBlockIds: [],
                anchorBlockId: null,
                decorations: DecorationSet.empty,
              };
              onSelectionChange?.({ selectedBlockIds: [], anchorBlockId: null });
              return next;
            }

            if (meta?.type === "set") {
              const validIds = pruneMissingBlockIds(newState.doc, meta.selectedBlockIds);
              const anchor = meta.anchorBlockId && validIds.includes(meta.anchorBlockId)
                ? meta.anchorBlockId
                : (validIds[0] ?? null);
              const next: BlockSelectionPluginInternalState = {
                selectedBlockIds: validIds,
                anchorBlockId: anchor,
                decorations: buildBlockSelectionDecorations(newState.doc, validIds),
              };
              if (!sameStringArray(prev.selectedBlockIds, validIds) || prev.anchorBlockId !== anchor) {
                onSelectionChange?.({ selectedBlockIds: validIds, anchorBlockId: anchor });
              }
              return next;
            }

            if (prev.selectedBlockIds.length === 0) {
              return prev;
            }

            if (tr.docChanged) {
              const remaining = pruneMissingBlockIds(newState.doc, prev.selectedBlockIds);
              const anchor = prev.anchorBlockId && remaining.includes(prev.anchorBlockId)
                ? prev.anchorBlockId
                : (remaining[0] ?? null);
              const next: BlockSelectionPluginInternalState = {
                selectedBlockIds: remaining,
                anchorBlockId: anchor,
                decorations: buildBlockSelectionDecorations(newState.doc, remaining),
              };
              if (!sameStringArray(prev.selectedBlockIds, remaining) || prev.anchorBlockId !== anchor) {
                onSelectionChange?.({ selectedBlockIds: remaining, anchorBlockId: anchor });
              }
              return next;
            }

            return prev;
          },
        },

        props: {
          decorations(state): PluginDecorationsResult {
            return (
              BLOCK_SELECTION_PLUGIN_KEY.getState(state)?.decorations ?? DecorationSet.empty
            ) as unknown as PluginDecorationsResult;
          },

          handleClick(view) {
            const current = getBlockSelectionState(view.state);
            if (current.selectedBlockIds.length > 0) {
              const tr = view.state.tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, {
                type: "clear",
              } satisfies BlockSelectionMeta);
              view.dispatch(tr);
            }
            return false;
          },

          handleTextInput(view) {
            const current = getBlockSelectionState(view.state);
            if (current.selectedBlockIds.length > 0) {
              const tr = view.state.tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, {
                type: "clear",
              } satisfies BlockSelectionMeta);
              view.dispatch(tr);
            }
            return false;
          },
        },
      }),
    ];
  },
});

// ============================================================================
// FindReplaceExtension (Domain H2 — searches collapsed toggles & auto-expands)
// ============================================================================

export interface FindReplaceMatch {
  from: number;
  to: number;
  blockId: string;
  ancestorToggleIds: string[];
  text: string;
}

export interface FindReplaceState {
  query: string;
  caseSensitive: boolean;
  matches: FindReplaceMatch[];
  activeIndex: number;
}

interface FindReplacePluginInternalState extends FindReplaceState {
  decorations: DecorationSet;
}

type FindReplaceMeta =
  | { type: "setQuery"; query: string; caseSensitive: boolean; activeIndex?: number }
  | { type: "setActiveIndex"; activeIndex: number }
  | { type: "clear" };

export const FIND_REPLACE_PLUGIN_KEY = new PluginKey<FindReplacePluginInternalState>(
  "notespaceFindReplace",
);

function collectFindMatchesInNode(
  node: ProseMirrorNode,
  nodePos: number,
  currentBlockId: string,
  ancestorToggleIds: readonly string[],
  query: string,
  caseSensitive: boolean,
  out: FindReplaceMatch[],
): void {
  const ownBlockId = typeof node.attrs?.blockId === "string" && node.attrs.blockId
    ? node.attrs.blockId
    : currentBlockId;

  if (node.isTextblock) {
    // Flatten inline text with exact ProseMirror character offsets so matches span marks cleanly
    const chars: string[] = [];
    const positions: number[] = [];
    const contentStart = nodePos + 1;

    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        const text = child.text;
        for (let i = 0; i < text.length; i += 1) {
          chars.push(text[i]);
          positions.push(contentStart + offset + i);
        }
      } else {
        // Non-text inline atom (inlineMath, noteReference, hardBreak): act as a match barrier
        chars.push("\uFFFC");
        positions.push(contentStart + offset);
      }
    });

    if (chars.length === 0) return;

    const fullText = chars.join("");
    const haystack = caseSensitive ? fullText : fullText.toLowerCase();
    const needle = caseSensitive ? query : query.toLowerCase();
    if (!needle) return;

    let searchFrom = 0;
    while (searchFrom <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, searchFrom);
      if (idx === -1) break;
      const endIdx = idx + needle.length;
      const from = positions[idx];
      const to = positions[endIdx - 1] + 1;
      out.push({
        from,
        to,
        blockId: ownBlockId,
        ancestorToggleIds: [...ancestorToggleIds],
        text: fullText.slice(idx, endIdx),
      });
      searchFrom = endIdx;
    }
    return;
  }

  if (node.type.name === "toggle") {
    const toggleId = ownBlockId;
    const childBase = nodePos + 1;
    let offset = 0;
    for (let i = 0; i < node.childCount; i += 1) {
      const child = node.child(i);
      const childPos = childBase + offset;
      // toggleSummary is visible even when collapsed; toggleContent is nested inside toggleId
      const nextAncestors = child.type.name === "toggleContent" && toggleId
        ? [...ancestorToggleIds, toggleId]
        : ancestorToggleIds;
      collectFindMatchesInNode(child, childPos, ownBlockId, nextAncestors, query, caseSensitive, out);
      offset += child.nodeSize;
    }
    return;
  }

  const base = nodePos < 0 ? 0 : nodePos + 1;
  let offset = 0;
  for (let i = 0; i < node.childCount; i += 1) {
    const child = node.child(i);
    collectFindMatchesInNode(child, base + offset, ownBlockId, ancestorToggleIds, query, caseSensitive, out);
    offset += child.nodeSize;
  }
}

function findAllMatchesInDoc(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
): FindReplaceMatch[] {
  if (!query) return [];
  const matches: FindReplaceMatch[] = [];
  collectFindMatchesInNode(doc, -1, "", [], query, caseSensitive, matches);
  return matches;
}

function buildFindDecorations(
  doc: ProseMirrorNode,
  matches: readonly FindReplaceMatch[],
  activeIndex: number,
): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const decorations = matches.map((match, idx) =>
    Decoration.inline(match.from, match.to, {
      class: idx === activeIndex
        ? "notespace-find-match notespace-find-active"
        : "notespace-find-match",
    }),
  );
  return DecorationSet.create(doc, decorations);
}

function expandAncestorTogglesInTransaction(
  tr: Transaction,
  ancestorToggleIds: readonly string[],
): void {
  if (ancestorToggleIds.length === 0) return;
  const idSet = new Set(ancestorToggleIds);
  tr.doc.descendants((node, pos) => {
    if (
      node.type.name === "toggle"
      && typeof node.attrs.blockId === "string"
      && idSet.has(node.attrs.blockId)
      && node.attrs.open === false
    ) {
      tr.setNodeAttribute(pos, "open", true);
    }
    return true;
  });
}

function focusMatchInTransaction(tr: Transaction, match: FindReplaceMatch): void {
  expandAncestorTogglesInTransaction(tr, match.ancestorToggleIds);
  const clampedFrom = Math.max(0, Math.min(match.from, tr.doc.content.size));
  const clampedTo = Math.max(clampedFrom, Math.min(match.to, tr.doc.content.size));
  tr.setSelection(TextSelection.create(tr.doc, clampedFrom, clampedTo));
  tr.scrollIntoView();
}

/**
 * Reads the current Find & Replace state from an `EditorState`.
 */
export function getFindReplaceState(state: EditorState): FindReplaceState {
  const pluginState = FIND_REPLACE_PLUGIN_KEY.getState(state);
  if (!pluginState) {
    return { query: "", caseSensitive: false, matches: [], activeIndex: -1 };
  }
  return {
    query: pluginState.query,
    caseSensitive: pluginState.caseSensitive,
    matches: pluginState.matches,
    activeIndex: pluginState.activeIndex,
  };
}

export const FindReplaceExtension = Extension.create({
  name: "findReplace",

  addCommands() {
    return {
      setSearchQuery:
        (query, caseSensitive = false) =>
        ({ state, dispatch }) => {
          const matches = findAllMatchesInDoc(state.doc, query, caseSensitive);
          const activeIndex = matches.length > 0 ? 0 : -1;
          if (!dispatch) return true;

          const tr = state.tr.setMeta(FIND_REPLACE_PLUGIN_KEY, {
            type: "setQuery",
            query,
            caseSensitive,
            activeIndex,
          } satisfies FindReplaceMeta);

          if (activeIndex >= 0 && matches[activeIndex]) {
            focusMatchInTransaction(tr, matches[activeIndex]);
          }
          dispatch(tr);
          return true;
        },

      nextMatch:
        () =>
        ({ state, dispatch }) => {
          const current = getFindReplaceState(state);
          if (current.matches.length === 0) return false;
          const nextIndex = (current.activeIndex + 1) % current.matches.length;
          if (!dispatch) return true;

          const tr = state.tr.setMeta(FIND_REPLACE_PLUGIN_KEY, {
            type: "setActiveIndex",
            activeIndex: nextIndex,
          } satisfies FindReplaceMeta);
          focusMatchInTransaction(tr, current.matches[nextIndex]);
          dispatch(tr);
          return true;
        },

      prevMatch:
        () =>
        ({ state, dispatch }) => {
          const current = getFindReplaceState(state);
          if (current.matches.length === 0) return false;
          const prevIndex = (current.activeIndex - 1 + current.matches.length) % current.matches.length;
          if (!dispatch) return true;

          const tr = state.tr.setMeta(FIND_REPLACE_PLUGIN_KEY, {
            type: "setActiveIndex",
            activeIndex: prevIndex,
          } satisfies FindReplaceMeta);
          focusMatchInTransaction(tr, current.matches[prevIndex]);
          dispatch(tr);
          return true;
        },

      replaceCurrent:
        (replacement) =>
        ({ state, dispatch }) => {
          const current = getFindReplaceState(state);
          if (current.matches.length === 0 || current.activeIndex < 0) return false;
          const match = current.matches[current.activeIndex];
          if (!match) return false;
          if (!dispatch) return true;

          const tr = state.tr;
          expandAncestorTogglesInTransaction(tr, match.ancestorToggleIds);
          tr.insertText(replacement, match.from, match.to);

          // Advance activeIndex cleanly into the recomputed matches
          const nextMatches = findAllMatchesInDoc(tr.doc, current.query, current.caseSensitive);
          const nextActiveIndex = nextMatches.length > 0
            ? Math.min(current.activeIndex, nextMatches.length - 1)
            : -1;
          tr.setMeta(FIND_REPLACE_PLUGIN_KEY, {
            type: "setQuery",
            query: current.query,
            caseSensitive: current.caseSensitive,
            activeIndex: nextActiveIndex,
          } satisfies FindReplaceMeta);

          if (nextActiveIndex >= 0 && nextMatches[nextActiveIndex]) {
            focusMatchInTransaction(tr, nextMatches[nextActiveIndex]);
          }
          dispatch(tr);
          return true;
        },

      replaceAll:
        (replacement) =>
        ({ state, dispatch }) => {
          const current = getFindReplaceState(state);
          if (current.matches.length === 0) return false;
          if (!dispatch) return true;

          // Single undoable transaction applying replacements in reverse document order
          const tr = state.tr;
          const togglesToExpand = new Set<string>();
          for (const match of current.matches) {
            for (const toggleId of match.ancestorToggleIds) {
              togglesToExpand.add(toggleId);
            }
          }
          if (togglesToExpand.size > 0) {
            expandAncestorTogglesInTransaction(tr, [...togglesToExpand]);
          }

          for (let i = current.matches.length - 1; i >= 0; i -= 1) {
            const match = current.matches[i];
            tr.insertText(replacement, match.from, match.to);
          }

          const nextMatches = findAllMatchesInDoc(tr.doc, current.query, current.caseSensitive);
          tr.setMeta(FIND_REPLACE_PLUGIN_KEY, {
            type: "setQuery",
            query: current.query,
            caseSensitive: current.caseSensitive,
            activeIndex: nextMatches.length > 0 ? 0 : -1,
          } satisfies FindReplaceMeta);

          dispatch(tr.scrollIntoView());
          return true;
        },

      clearSearch:
        () =>
        ({ state, dispatch }) => {
          const current = getFindReplaceState(state);
          if (!current.query && current.matches.length === 0) return false;
          if (!dispatch) return true;
          const tr = state.tr.setMeta(FIND_REPLACE_PLUGIN_KEY, {
            type: "clear",
          } satisfies FindReplaceMeta);
          dispatch(tr);
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<FindReplacePluginInternalState>({
        key: FIND_REPLACE_PLUGIN_KEY,

        state: {
          init: () => ({
            query: "",
            caseSensitive: false,
            matches: [],
            activeIndex: -1,
            decorations: DecorationSet.empty,
          }),

          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(FIND_REPLACE_PLUGIN_KEY) as FindReplaceMeta | undefined;

            if (meta?.type === "clear") {
              return {
                query: "",
                caseSensitive: false,
                matches: [],
                activeIndex: -1,
                decorations: DecorationSet.empty,
              };
            }

            if (meta?.type === "setQuery") {
              const matches = findAllMatchesInDoc(newState.doc, meta.query, meta.caseSensitive);
              const activeIndex = matches.length === 0
                ? -1
                : typeof meta.activeIndex === "number" && meta.activeIndex >= 0 && meta.activeIndex < matches.length
                  ? meta.activeIndex
                  : 0;
              return {
                query: meta.query,
                caseSensitive: meta.caseSensitive,
                matches,
                activeIndex,
                decorations: buildFindDecorations(newState.doc, matches, activeIndex),
              };
            }

            if (meta?.type === "setActiveIndex") {
              const activeIndex = prev.matches.length === 0
                ? -1
                : Math.max(0, Math.min(meta.activeIndex, prev.matches.length - 1));
              return {
                ...prev,
                activeIndex,
                decorations: buildFindDecorations(newState.doc, prev.matches, activeIndex),
              };
            }

            if (tr.docChanged && prev.query) {
              const matches = findAllMatchesInDoc(newState.doc, prev.query, prev.caseSensitive);
              const activeIndex = matches.length === 0
                ? -1
                : prev.activeIndex < 0
                  ? 0
                  : Math.min(prev.activeIndex, matches.length - 1);
              return {
                ...prev,
                matches,
                activeIndex,
                decorations: buildFindDecorations(newState.doc, matches, activeIndex),
              };
            }

            return prev;
          },
        },

        props: {
          decorations(state): PluginDecorationsResult {
            return (
              FIND_REPLACE_PLUGIN_KEY.getState(state)?.decorations ?? DecorationSet.empty
            ) as unknown as PluginDecorationsResult;
          },
        },
      }),
    ];
  },
});

// ============================================================================
// SmartClipboardExtension
// ============================================================================

export const NOTESPACE_BLOCKS_MIME = "application/x-notespace-blocks";

export interface SmartClipboardExtensionOptions {
  onUploadFiles?: (files: File[], options?: { compact?: boolean; insertPos?: number }) => void | Promise<void>;
}

interface SerializedBlocksClipboardPayload {
  version: 2;
  blocks: NoteBlockNode[];
}

function serializePmNodesToHtml(nodes: readonly ProseMirrorNode[], schema: Schema): string {
  if (typeof document === "undefined" || nodes.length === 0) return "";
  try {
    const serializer = DOMSerializer.fromSchema(schema);
    const container = document.createElement("div");
    const fragment = serializer.serializeFragment(Fragment.fromArray([...nodes]));
    container.appendChild(fragment);
    return container.innerHTML;
  } catch {
    return "";
  }
}

function parseNotespaceBlocksClipboard(raw: string): NoteBlockNode[] | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as SerializedBlocksClipboardPayload | NoteBlockNode[];
    const blocks = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray(parsed.blocks)
        ? parsed.blocks
        : null;
    if (!blocks || blocks.length === 0) return null;
    return blocks.filter(
      (item): item is NoteBlockNode => Boolean(item && typeof item === "object" && typeof item.type === "string"),
    );
  } catch {
    return null;
  }
}

function noteBlocksToPmNodes(blocks: readonly NoteBlockNode[], schema: Schema): ProseMirrorNode[] {
  const freshBlocks = cloneBlocksWithFreshIds(blocks);
  const out: ProseMirrorNode[] = [];
  for (const block of freshBlocks) {
    try {
      const node = schema.nodeFromJSON(block);
      out.push(node);
    } catch {
      // Skip any block incompatible with the current schema
    }
  }
  return out;
}

function looksLikeMarkdownSyntax(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  // Block-level Markdown cues
  if (/^#{1,6}\s+\S/m.test(trimmed)) return true;
  if (/^```/m.test(trimmed)) return true;
  if (/^\$\$/m.test(trimmed)) return true;
  if (/^(?:[-*+]|\d+[.)])\s+\S/m.test(trimmed)) return true;
  if (/^-\s+\[[ xX]\]\s+/m.test(trimmed)) return true;
  if (/^>\s+\S/m.test(trimmed)) return true;
  if (/^---+\s*$/m.test(trimmed)) return true;
  if (/^\|.+\|\s*\n\|[\s:|-]+\|/m.test(trimmed)) return true;
  if (/^<details[\s>]/i.test(trimmed)) return true;

  // Inline Markdown cues
  if (/!\[[^\]]*\]\([^)]+\)/.test(trimmed)) return true;
  if (/\[[^\]]+\]\((?:https?:\/\/|\/)[^)]+\)/.test(trimmed)) return true;
  if (/\*\*[^*\n]+\*\*/.test(trimmed)) return true;
  if (/~~[^~\n]+~~/.test(trimmed)) return true;
  if (/`[^`\n]+`/.test(trimmed)) return true;
  if (/(?:^|[^$\\])\$[^$\n]+\$(?:$|[^0-9])/.test(trimmed)) return true;

  return false;
}

function extractClipboardFiles(clipboardData: DataTransfer): File[] {
  const files: File[] = [];
  if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files.item(i);
      if (file) files.push(file);
    }
    return files;
  }

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i];
      if (item && item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }

  return files;
}

function insertPmBlocksAtSelection(
  view: MinimalEditorView,
  nodes: ProseMirrorNode[],
  inlineIfSingleParagraph: boolean,
): boolean {
  if (nodes.length === 0) return false;
  const { state } = view;
  const { selection } = state;
  const blockSel = getBlockSelectionState(state);

  // If discrete block selection is active, insert immediately after the final selected block
  if (blockSel.selectedBlockIds.length > 0) {
    const lastSelectedId = blockSel.selectedBlockIds[blockSel.selectedBlockIds.length - 1];
    const target = resolveBlockNodeById(state.doc, lastSelectedId);
    if (target) {
      const tr = state.tr.insert(target.end, nodes);
      tr.setMeta(BLOCK_SELECTION_PLUGIN_KEY, { type: "clear" } satisfies BlockSelectionMeta);
      const cursorPos = Math.min(target.end + 1, tr.doc.content.size);
      tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
      view.dispatch(tr.scrollIntoView());
      return true;
    }
  }

  // Inline paste when sanitized content is a single paragraph and cursor is inside a textblock
  if (
    inlineIfSingleParagraph
    && nodes.length === 1
    && nodes[0].type.name === "paragraph"
    && selection.$from.parent.isTextblock
    && !selection.$from.parent.type.spec.code
  ) {
    const inlineSlice = new Slice(nodes[0].content, 0, 0);
    const tr = state.tr.replaceSelection(inlineSlice);
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // Block-level paste: replace an empty current paragraph, or insert via Slice
  const $from = selection.$from;
  if (
    selection.empty
    && $from.depth === 1
    && $from.parent.type.name === "paragraph"
    && $from.parent.content.size === 0
  ) {
    const fromPos = $from.before(1);
    const toPos = $from.after(1);
    const tr = state.tr.replaceWith(fromPos, toPos, nodes);
    const lastInsertedEnd = fromPos + nodes.reduce((sum, n) => sum + n.nodeSize, 0);
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(0, lastInsertedEnd - 1)), -1));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  const slice = new Slice(Fragment.fromArray(nodes), 0, 0);
  const tr = state.tr.replaceSelection(slice);
  view.dispatch(tr.scrollIntoView());
  return true;
}

function collectBlocksForStructuredCopy(state: EditorState): ProseMirrorNode[] | null {
  const blockSel = getBlockSelectionState(state);
  if (blockSel.selectedBlockIds.length > 0) {
    const nodes: ProseMirrorNode[] = [];
    for (const id of blockSel.selectedBlockIds) {
      const resolved = resolveBlockNodeById(state.doc, id);
      if (resolved) nodes.push(resolved.node);
    }
    return nodes.length > 0 ? nodes : null;
  }

  const { selection, doc } = state;
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    return [selection.node];
  }

  if (!selection.empty) {
    const fromTop = findTopLevelBlockAtPos(doc, selection.from);
    const toTop = findTopLevelBlockAtPos(doc, Math.max(selection.from, selection.to - 1));
    // Multi-block text selection: only intercept if spanning multiple top-level blocks
    if (fromTop && toTop && fromTop.pos !== toTop.pos) {
      const nodes: ProseMirrorNode[] = [];
      let offset = 0;
      for (let i = 0; i < doc.childCount; i += 1) {
        const child = doc.child(i);
        const childEnd = offset + child.nodeSize;
        if (childEnd > fromTop.pos && offset < toTop.end) {
          nodes.push(child);
        }
        offset = childEnd;
      }
      return nodes.length > 0 ? nodes : null;
    }
  }

  return null;
}

function writeBlocksToClipboard(
  clipboardData: DataTransfer,
  nodes: readonly ProseMirrorNode[],
  schema: Schema,
): void {
  const blockJsonNodes = nodes.map((n) => n.toJSON() as NoteBlockNode);
  const payload: SerializedBlocksClipboardPayload = {
    version: 2,
    blocks: blockJsonNodes,
  };
  const markdown = blocksToMarkdown(blockJsonNodes);
  const html = serializePmNodesToHtml(nodes, schema);

  clipboardData.setData(NOTESPACE_BLOCKS_MIME, JSON.stringify(payload));
  if (html) {
    clipboardData.setData("text/html", html);
  }
  clipboardData.setData("text/markdown", markdown);
  clipboardData.setData("text/plain", markdown);
}

function resolveTopLevelDropPos(
  view: {
    dom: HTMLElement;
    state: EditorState;
    posAtCoords: (coords: { left: number; top: number }) => { pos: number; inside: number } | null;
    posAtDOM?: (node: Node, offset: number) => number;
  },
  clientX: number,
  clientY: number,
): number | null {
  const doc = view.state.doc;
  const children = Array.from(view.dom.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  );

  let bestEl: HTMLElement | null = null;
  let bestRect: DOMRect | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const child of children) {
    const rect = child.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;
    if (clientY >= rect.top && clientY <= rect.bottom) {
      bestEl = child;
      bestRect = rect;
      bestDist = 0;
      break;
    }
    const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
    if (dist < bestDist) {
      bestDist = dist;
      bestEl = child;
      bestRect = rect;
    }
  }

  if (bestEl && bestRect) {
    const blockId = bestEl.getAttribute("data-block-id")
      ?? bestEl.querySelector("[data-block-id]")?.getAttribute("data-block-id")
      ?? null;
    let resolved: { pos: number; end: number } | null = blockId
      ? resolveBlockNodeById(doc, blockId)
      : null;
    if (!resolved && view.posAtDOM) {
      try {
        const domPos = view.posAtDOM(bestEl, 0);
        const top = findTopLevelBlockAtPos(doc, Math.max(0, Math.min(domPos, doc.content.size)));
        if (top) {
          resolved = { pos: top.pos, end: top.end };
        }
      } catch {
        resolved = null;
      }
    }
    if (resolved) {
      const midY = (bestRect.top + bestRect.bottom) / 2;
      return clientY < midY ? resolved.pos : resolved.end;
    }
  }

  const coords = view.posAtCoords({ left: clientX, top: clientY });
  if (coords) {
    const clampedPos = Math.max(0, Math.min(coords.pos, doc.content.size));
    const top = findTopLevelBlockAtPos(doc, clampedPos);
    return top ? top.end : clampedPos;
  }
  return null;
}

function insertPmBlocksAtPos(
  view: MinimalEditorView,
  nodes: ProseMirrorNode[],
  insertPos: number,
): number {
  if (nodes.length === 0) return insertPos;
  const { state } = view;
  const { doc } = state;
  const isOnlyEmptyParagraph =
    doc.childCount === 1
    && doc.firstChild?.type.name === "paragraph"
    && doc.firstChild.content.size === 0;
  const totalSize = nodes.reduce((sum, node) => sum + node.nodeSize, 0);
  const tr = state.tr;
  let nextPos: number;
  if (isOnlyEmptyParagraph) {
    tr.replaceWith(0, doc.content.size, nodes);
    nextPos = totalSize;
  } else {
    const safePos = Math.max(0, Math.min(insertPos, doc.content.size));
    tr.insert(safePos, nodes);
    nextPos = safePos + totalSize;
  }
  const cursorPos = Math.min(nextPos, tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
  view.dispatch(tr.scrollIntoView());
  return nextPos;
}

export const SmartClipboardExtension = Extension.create<SmartClipboardExtensionOptions>({
  name: "smartClipboard",

  addOptions() {
    return {
      onUploadFiles: undefined,
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const getOnUploadFiles = () => this.options.onUploadFiles;

    return [
      new Plugin({
        key: new PluginKey("notespaceSmartClipboard"),
        props: {
          handleDOMEvents: {
            copy(view, event) {
              const clipboardData = event.clipboardData;
              if (!clipboardData) return false;
              const nodes = collectBlocksForStructuredCopy(view.state);
              if (!nodes) return false;

              writeBlocksToClipboard(clipboardData, nodes, view.state.schema);
              event.preventDefault();
              return true;
            },

            cut(view, event) {
              const clipboardData = event.clipboardData;
              if (!clipboardData) return false;
              const blockSel = getBlockSelectionState(view.state);
              if (blockSel.selectedBlockIds.length === 0) return false;

              const nodes = collectBlocksForStructuredCopy(view.state);
              if (!nodes) return false;

              writeBlocksToClipboard(clipboardData, nodes, view.state.schema);
              event.preventDefault();
              if (deleteBlocks(editor, blockSel.selectedBlockIds)) {
                editor.commands.clearBlockSelection();
              }
              return true;
            },

            dragover(_view, event) {
              if (!editor.isEditable) return false;
              if (!hasPotentialExternalResourceDrop(event.dataTransfer)) return false;
              event.preventDefault();
              if (event.dataTransfer) {
                event.dataTransfer.dropEffect = "copy";
              }
              return false;
            },
          },

          handleDrop(view, event, _slice, moved) {
            if (moved || !editor.isEditable) return false;
            const extracted = extractExternalResourcesFromDataTransfer(event.dataTransfer);
            if (extracted.length === 0) return false;

            event.preventDefault();
            event.stopPropagation();

            let nextInsertPos = resolveTopLevelDropPos(view, event.clientX, event.clientY);
            if (nextInsertPos === null) {
              const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
              if (coords) {
                const clampedPos = Math.max(0, Math.min(coords.pos, view.state.doc.content.size));
                view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(clampedPos))));
              }
            }

            const directBlocks = extracted.flatMap<NoteBlockNode>((item) => {
              if (item.kind === "image-url") {
                return [createExternalImageBlock({ src: item.src, alt: item.label })];
              }
              if (item.kind === "link") {
                const isPdfLink = /\.pdf(?:$|\?|#)/i.test(item.url);
                return [createCompactResourceBlock({
                  mediaType: "file",
                  src: item.url,
                  title: item.label || item.url,
                  mimeType: isPdfLink ? "application/pdf" : "text/uri-list",
                })];
              }
              return [];
            });
            const imageFiles = extracted
              .filter((item): item is Extract<typeof item, { kind: "file" }> => item.kind === "file" && item.resourceType === "image")
              .map((item) => item.file);
            const otherFiles = extracted
              .filter((item): item is Extract<typeof item, { kind: "file" }> => item.kind === "file" && item.resourceType !== "image")
              .map((item) => item.file);

            if (directBlocks.length > 0) {
              const pmNodes = noteBlocksToPmNodes(directBlocks, view.state.schema);
              if (pmNodes.length > 0) {
                if (nextInsertPos !== null) {
                  nextInsertPos = insertPmBlocksAtPos(view, pmNodes, nextInsertPos);
                } else {
                  insertPmBlocksAtSelection(view, pmNodes, false);
                }
              }
            }

            const onUploadFiles = getOnUploadFiles();
            if (onUploadFiles) {
              const uploadOpts = nextInsertPos !== null ? { insertPos: nextInsertPos } : undefined;
              if (imageFiles.length > 0 && otherFiles.length > 0) {
                void (async () => {
                  await onUploadFiles(imageFiles, uploadOpts);
                  await onUploadFiles(otherFiles, { compact: true });
                })();
              } else if (imageFiles.length > 0) {
                void onUploadFiles(imageFiles, uploadOpts);
              } else if (otherFiles.length > 0) {
                void onUploadFiles(otherFiles, { compact: true, ...(uploadOpts ?? {}) });
              }
            }
            return true;
          },

          handlePaste(view, event) {
            const clipboardData = event.clipboardData;
            if (!clipboardData) return false;

            // 1. Files (images / audio / video / PDF / attachments) take top priority
            const files = extractClipboardFiles(clipboardData);
            const onUploadFiles = getOnUploadFiles();
            if (files.length > 0 && onUploadFiles) {
              event.preventDefault();
              void onUploadFiles(files);
              return true;
            }

            // Inside code blocks: always allow raw plain-text paste
            if (view.state.selection.$from.parent.type.spec.code) {
              return false;
            }

            // 2. Internal structured Notespace blocks (clone with fresh unique blockIds!)
            const rawBlocks = clipboardData.getData(NOTESPACE_BLOCKS_MIME);
            if (rawBlocks) {
              const parsedBlocks = parseNotespaceBlocksClipboard(rawBlocks);
              if (parsedBlocks && parsedBlocks.length > 0) {
                const pmNodes = noteBlocksToPmNodes(parsedBlocks, view.state.schema);
                if (pmNodes.length > 0 && insertPmBlocksAtSelection(view, pmNodes, false)) {
                  event.preventDefault();
                  return true;
                }
              }
            }

            // 3. TSV spreadsheet paste inside a table
            const plainText = clipboardData.getData("text/plain");
            if (plainText && plainText.includes("\t") && isInTable(view.state)) {
              if (pasteTsvIntoTable(editor, plainText)) {
                event.preventDefault();
                return true;
              }
            }

            // 4. External HTML sanitized purely through sanitizeExternalHtmlToDoc (zero XSS/scripts/unsafe URLs)
            const html = clipboardData.getData("text/html");
            if (html && html.trim()) {
              const sanitizedDoc = sanitizeExternalHtmlToDoc(html);
              if (!isEmptyNoteDocument(sanitizedDoc)) {
                const pmNodes = noteBlocksToPmNodes(sanitizedDoc.content, view.state.schema);
                if (pmNodes.length > 0 && insertPmBlocksAtSelection(view, pmNodes, true)) {
                  event.preventDefault();
                  return true;
                }
              }
              // Handle pasted <img src="data:image/...;base64,..."> thumbnails that sanitizeExternalHtmlToDoc drops
              const pastedDataImages = extractExternalImagesFromDataTransfer(clipboardData)
                .filter((item): item is { kind: "file"; file: File } => item.kind === "file")
                .map((item) => item.file);
              if (pastedDataImages.length > 0 && onUploadFiles) {
                event.preventDefault();
                void onUploadFiles(pastedDataImages);
                return true;
              }
            }

            // 5. Markdown syntax in plain text
            if (plainText && looksLikeMarkdownSyntax(plainText)) {
              const mdDoc = markdownToNoteDocument(plainText);
              if (!isEmptyNoteDocument(mdDoc)) {
                const pmNodes = noteBlocksToPmNodes(mdDoc.content, view.state.schema);
                if (pmNodes.length > 0 && insertPmBlocksAtSelection(view, pmNodes, true)) {
                  event.preventDefault();
                  return true;
                }
              }
            }

            // 6. Default ProseMirror plain text paste
            return false;
          },
        },
      }),
    ];
  },
});
