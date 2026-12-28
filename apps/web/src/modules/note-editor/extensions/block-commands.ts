import type { Editor } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import {
  cloneBlocksWithFreshIds,
  generateBlockId,
  isValidNoteBlockId,
  NOTE_HIGHLIGHT_TONES,
  NOTE_TEXT_COLOR_TONES,
  normalizeNoteHexColor,
  noteFirstLine,
  type NoteBlockNode,
  type NoteCalloutTone,
  type NoteDocument,
  type NoteHighlightValue,
  type NoteListStyle,
  type NoteTextColorValue,
} from "../../../entities/note";
import { blocksToMarkdown } from "../model/doc/note-markdown-codec";
import { ADDRESSABLE_BLOCK_TYPE_SET, TEXT_STYLED_BLOCK_TYPES } from "./block-identity";
import type { ToggleHeadingLevel } from "./toggle-node";

export type BlockTransformTarget =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "heading5"
  | "heading6"
  | "bulletList"
  | "orderedList"
  | "letterList"
  | "romanList"
  | "taskList"
  | "toggle"
  | "toggleHeading1"
  | "toggleHeading2"
  | "toggleHeading3"
  | "blockquote"
  | "callout"
  | "codeBlock";

export interface ResolvedBlockNode {
  node: ProseMirrorNode;
  pos: number;
  end: number;
  depth: number;
  parent: ProseMirrorNode;
  parentPos: number;
  indexInParent: number;
  blockId: string;
}

export interface ExtractedNoteDoc {
  title: string;
  doc: NoteDocument;
  range: { from: number; to: number };
}

const TEXT_STYLED_BLOCK_TYPE_SET: ReadonlySet<string> = new Set(TEXT_STYLED_BLOCK_TYPES);
const LIST_CONTAINER_TYPES: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);
const LIST_ITEM_TYPES: ReadonlySet<string> = new Set(["listItem", "taskItem"]);
const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);
const TEXT_COLOR_TONE_SET: ReadonlySet<string> = new Set(NOTE_TEXT_COLOR_TONES);

function readBlockId(node: ProseMirrorNode | null | undefined): string {
  const raw = node?.attrs?.blockId;
  return typeof raw === "string" && isValidNoteBlockId(raw) ? raw : "";
}

function normalizeBgColor(value: NoteHighlightValue | null | undefined): NoteHighlightValue | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (HIGHLIGHT_TONE_SET.has(trimmed)) return trimmed as NoteHighlightValue;
  return normalizeNoteHexColor(trimmed);
}

function normalizeTextColor(value: NoteTextColorValue | null | undefined): NoteTextColorValue | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (TEXT_COLOR_TONE_SET.has(trimmed)) return trimmed as NoteTextColorValue;
  return normalizeNoteHexColor(trimmed);
}

function isEmptyParagraph(node: ProseMirrorNode): boolean {
  return node.type.name === "paragraph" && node.content.size === 0;
}

/**
 * Resolves the top-level block in `doc` enclosing (or nearest to) `pos`.
 */
export function findTopLevelBlockAtPos(doc: ProseMirrorNode, pos: number): ResolvedBlockNode | null {
  if (doc.childCount === 0) return null;
  const safePos = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(safePos);

  if ($pos.depth >= 1) {
    const node = $pos.node(1);
    const blockPos = $pos.before(1);
    const indexInParent = $pos.index(0);
    return {
      node,
      pos: blockPos,
      end: blockPos + node.nodeSize,
      depth: 1,
      parent: doc,
      parentPos: 0,
      indexInParent,
      blockId: readBlockId(node),
    };
  }

  // Depth 0: position sits directly between top-level blocks
  const indexAfter = $pos.index(0);
  if (indexAfter < doc.childCount) {
    const node = doc.child(indexAfter);
    const blockPos = safePos;
    return {
      node,
      pos: blockPos,
      end: blockPos + node.nodeSize,
      depth: 1,
      parent: doc,
      parentPos: 0,
      indexInParent: indexAfter,
      blockId: readBlockId(node),
    };
  }

  if (indexAfter > 0) {
    const prevIdx = indexAfter - 1;
    const node = doc.child(prevIdx);
    const blockPos = safePos - node.nodeSize;
    return {
      node,
      pos: blockPos,
      end: safePos,
      depth: 1,
      parent: doc,
      parentPos: 0,
      indexInParent: prevIdx,
      blockId: readBlockId(node),
    };
  }

  return null;
}

/**
 * Resolves any addressable block node in `doc` by its stable `attrs.blockId`.
 */
export function resolveBlockNodeById(doc: ProseMirrorNode, blockId: string): ResolvedBlockNode | null {
  if (!blockId) return null;
  let result: ResolvedBlockNode | null = null;

  doc.descendants((node, pos) => {
    if (result) return false;
    if (readBlockId(node) === blockId) {
      const $before = doc.resolve(pos);
      const parent = $before.parent;
      const parentDepth = $before.depth;
      const parentPos = parentDepth === 0 ? 0 : $before.before(parentDepth);
      const indexInParent = $before.index(parentDepth);
      result = {
        node,
        pos,
        end: pos + node.nodeSize,
        depth: parentDepth + 1,
        parent,
        parentPos,
        indexInParent,
        blockId,
      };
      return false;
    }
    return true;
  });

  return result;
}

function buildResolvedBlockAtPos(doc: ProseMirrorNode, pos: number, node: ProseMirrorNode): ResolvedBlockNode {
  const $before = doc.resolve(pos);
  const parentDepth = $before.depth;
  return {
    node,
    pos,
    end: pos + node.nodeSize,
    depth: parentDepth + 1,
    parent: $before.parent,
    parentPos: parentDepth === 0 ? 0 : $before.before(parentDepth),
    indexInParent: $before.index(parentDepth),
    blockId: readBlockId(node),
  };
}

function deduplicateAndPruneNested(blocks: ResolvedBlockNode[]): ResolvedBlockNode[] {
  if (blocks.length <= 1) return blocks;
  const sorted = [...blocks].sort((a, b) => a.pos - b.pos || b.end - a.end);
  const kept: ResolvedBlockNode[] = [];
  for (const candidate of sorted) {
    const prev = kept.at(-1);
    if (prev && candidate.pos >= prev.pos && candidate.end <= prev.end) {
      continue;
    }
    kept.push(candidate);
  }
  return kept;
}

function findLogicalActiveBlock(state: EditorState): ResolvedBlockNode | null {
  const { doc, selection } = state;

  if (selection instanceof NodeSelection && ADDRESSABLE_BLOCK_TYPE_SET.has(selection.node.type.name)) {
    return buildResolvedBlockAtPos(doc, selection.from, selection.node);
  }

  const $from = selection.$from;

  // Inside toggleSummary -> target enclosing toggle block
  if ($from.parent.type.name === "toggleSummary") {
    for (let d = $from.depth - 1; d >= 1; d -= 1) {
      const candidate = $from.node(d);
      if (candidate.type.name === "toggle") {
        return buildResolvedBlockAtPos(doc, $from.before(d), candidate);
      }
    }
  }

  // Walk upward to find the nearest logical addressable block
  for (let d = $from.depth; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (!ADDRESSABLE_BLOCK_TYPE_SET.has(node.type.name)) continue;

    // If this paragraph is the primary child of a listItem/taskItem, target the listItem/taskItem
    if (
      node.type.name === "paragraph"
      && d >= 2
      && LIST_ITEM_TYPES.has($from.node(d - 1).type.name)
      && $from.index(d - 1) === 0
    ) {
      const itemNode = $from.node(d - 1);
      return buildResolvedBlockAtPos(doc, $from.before(d - 1), itemNode);
    }

    return buildResolvedBlockAtPos(doc, $from.before(d), node);
  }

  return findTopLevelBlockAtPos(doc, selection.from);
}

function resolveTargetBlocks(state: EditorState, blockIds?: string[]): ResolvedBlockNode[] {
  const { doc, selection } = state;

  if (blockIds && blockIds.length > 0) {
    const resolved: ResolvedBlockNode[] = [];
    for (const id of blockIds) {
      const match = resolveBlockNodeById(doc, id);
      if (match) resolved.push(match);
    }
    return deduplicateAndPruneNested(resolved);
  }

  // Multi-block text selection: collect all spanned top-level blocks
  if (!selection.empty) {
    const fromTop = findTopLevelBlockAtPos(doc, selection.from);
    const toPos = selection.to > selection.from ? selection.to - 1 : selection.to;
    const toTop = findTopLevelBlockAtPos(doc, toPos);

    if (fromTop && toTop && fromTop.pos !== toTop.pos) {
      const spanned: ResolvedBlockNode[] = [];
      let offset = 0;
      for (let i = 0; i < doc.childCount; i += 1) {
        const child = doc.child(i);
        const childEnd = offset + child.nodeSize;
        if (childEnd > fromTop.pos && offset < toTop.end) {
          spanned.push({
            node: child,
            pos: offset,
            end: childEnd,
            depth: 1,
            parent: doc,
            parentPos: 0,
            indexInParent: i,
            blockId: readBlockId(child),
          });
        }
        offset = childEnd;
      }
      if (spanned.length > 0) return spanned;
    }
  }

  const active = findLogicalActiveBlock(state);
  return active ? [active] : [];
}

function clonePmNodeRecursiveFreshIds(node: ProseMirrorNode): ProseMirrorNode {
  if (node.isText) return node;
  const nextAttrs = ADDRESSABLE_BLOCK_TYPE_SET.has(node.type.name)
    ? { ...node.attrs, blockId: generateBlockId() }
    : node.attrs;
  if (node.childCount === 0) {
    return node.type.create(nextAttrs, null, node.marks);
  }
  const children: ProseMirrorNode[] = [];
  node.forEach((child) => {
    children.push(clonePmNodeRecursiveFreshIds(child));
  });
  return node.type.create(nextAttrs, children, node.marks);
}

/**
 * Clones a ProseMirror block node assigning fresh unique `blockId`s via `cloneBlocksWithFreshIds`.
 */
export function clonePmBlockWithFreshIds(node: ProseMirrorNode, schema: Schema): ProseMirrorNode {
  try {
    const rawJson = node.toJSON() as NoteBlockNode;
    const [clonedJson] = cloneBlocksWithFreshIds([rawJson]);
    if (clonedJson) {
      return schema.nodeFromJSON(clonedJson);
    }
  } catch {
    // Fallback to direct ProseMirror tree clone if schema contains transient attributes
  }
  return clonePmNodeRecursiveFreshIds(node);
}

function extractInlineAndExtraBlocks(
  block: ProseMirrorNode,
  schema: Schema,
): { inline: Fragment; extraBlocks: ProseMirrorNode[]; bgColor: NoteHighlightValue | null; textColor: NoteTextColorValue | null } {
  const bgColor = normalizeBgColor(block.attrs?.bgColor as NoteHighlightValue | null | undefined);
  const textColor = normalizeTextColor(block.attrs?.textColor as NoteTextColorValue | null | undefined);

  if (block.type.name === "paragraph" || block.type.name === "heading") {
    return { inline: block.content, extraBlocks: [], bgColor, textColor };
  }

  if (block.type.name === "codeBlock") {
    const text = block.textContent;
    const inline = text ? Fragment.from(schema.text(text)) : Fragment.empty;
    return { inline, extraBlocks: [], bgColor, textColor };
  }

  if (block.type.name === "toggle") {
    const summary = block.childCount > 0 ? block.child(0) : null;
    const content = block.childCount > 1 ? block.child(1) : null;
    const extraBlocks: ProseMirrorNode[] = [];
    if (content) {
      content.forEach((child) => {
        if (!isEmptyParagraph(child)) {
          extraBlocks.push(child);
        }
      });
    }
    return {
      inline: summary ? summary.content : Fragment.empty,
      extraBlocks,
      bgColor,
      textColor,
    };
  }

  if (block.type.name === "blockquote" || LIST_ITEM_TYPES.has(block.type.name)) {
    const children: ProseMirrorNode[] = [];
    block.forEach((child) => children.push(child));
    const first = children[0];
    if (first && (first.type.name === "paragraph" || first.type.name === "heading")) {
      return {
        inline: first.content,
        extraBlocks: children.slice(1),
        bgColor: bgColor ?? normalizeBgColor(first.attrs?.bgColor as NoteHighlightValue | null | undefined),
        textColor: textColor ?? normalizeTextColor(first.attrs?.textColor as NoteTextColorValue | null | undefined),
      };
    }
    const text = block.textContent;
    return {
      inline: text ? Fragment.from(schema.text(text)) : Fragment.empty,
      extraBlocks: [],
      bgColor,
      textColor,
    };
  }

  const fallbackText = block.textContent;
  return {
    inline: fallbackText ? Fragment.from(schema.text(fallbackText)) : Fragment.empty,
    extraBlocks: [],
    bgColor,
    textColor,
  };
}

function getHeadingLevelForTarget(target: BlockTransformTarget): 1 | 2 | 3 | 4 | 5 | 6 | null {
  switch (target) {
    case "heading1": return 1;
    case "heading2": return 2;
    case "heading3": return 3;
    case "heading4": return 4;
    case "heading5": return 5;
    case "heading6": return 6;
    default: return null;
  }
}

function getToggleHeadingLevelForTarget(target: BlockTransformTarget): ToggleHeadingLevel | null {
  switch (target) {
    case "toggle": return 0;
    case "toggleHeading1": return 1;
    case "toggleHeading2": return 2;
    case "toggleHeading3": return 3;
    default: return null;
  }
}

function getListTargetSpec(
  target: BlockTransformTarget,
): { listType: "bulletList" | "orderedList" | "taskList"; itemType: "listItem" | "taskItem"; listStyle?: NoteListStyle } | null {
  switch (target) {
    case "bulletList":
      return { listType: "bulletList", itemType: "listItem" };
    case "orderedList":
      return { listType: "orderedList", itemType: "listItem", listStyle: "decimal" };
    case "letterList":
      return { listType: "orderedList", itemType: "listItem", listStyle: "lower-alpha" };
    case "romanList":
      return { listType: "orderedList", itemType: "listItem", listStyle: "lower-roman" };
    case "taskList":
      return { listType: "taskList", itemType: "taskItem" };
    default:
      return null;
  }
}

function convertListToListTarget(
  listNode: ProseMirrorNode,
  target: BlockTransformTarget,
  schema: Schema,
): ProseMirrorNode | null {
  const spec = getListTargetSpec(target);
  if (!spec) return null;
  const listType = schema.nodes[spec.listType];
  const itemType = schema.nodes[spec.itemType];
  if (!listType || !itemType) return null;

  const listBlockId = readBlockId(listNode) || generateBlockId();
  const nextItems: ProseMirrorNode[] = [];

  listNode.forEach((item) => {
    const itemId = readBlockId(item) || generateBlockId();
    const attrs = spec.itemType === "taskItem"
      ? { blockId: itemId, checked: Boolean(item.attrs?.checked) }
      : { blockId: itemId };
    nextItems.push(itemType.create(attrs, item.content));
  });

  if (nextItems.length === 0) return null;

  const listAttrs: Record<string, unknown> = { blockId: listBlockId };
  if (spec.listType === "orderedList") {
    listAttrs.start = typeof listNode.attrs?.start === "number" ? listNode.attrs.start : 1;
    listAttrs.listStyle = spec.listStyle ?? "decimal";
  }

  return listType.create(listAttrs, nextItems);
}

function buildTransformedBlocks(
  source: ProseMirrorNode,
  target: BlockTransformTarget,
  schema: Schema,
): ProseMirrorNode[] | null {
  const preservedId = readBlockId(source) || generateBlockId();
  const paragraphType = schema.nodes.paragraph;
  if (!paragraphType) return null;

  // List container -> List container conversion (preserves all items & blockIds)
  if (LIST_CONTAINER_TYPES.has(source.type.name) && getListTargetSpec(target)) {
    const converted = convertListToListTarget(source, target, schema);
    return converted ? [converted] : null;
  }

  // List container -> Non-list target: transform each list item in order
  if (LIST_CONTAINER_TYPES.has(source.type.name)) {
    const flattened: ProseMirrorNode[] = [];
    source.forEach((item, _offset, idx) => {
      const converted = buildTransformedBlocks(item, target, schema);
      if (converted) {
        if (idx === 0 && converted[0] && ADDRESSABLE_BLOCK_TYPE_SET.has(converted[0].type.name)) {
          // Ensure outer list blockId stays preserved if item didn't carry it
          const first = converted[0];
          if (!readBlockId(first)) {
            converted[0] = first.type.create({ ...first.attrs, blockId: preservedId }, first.content, first.marks);
          }
        }
        flattened.push(...converted);
      }
    });
    return flattened.length > 0 ? flattened : null;
  }

  // Toggle -> Toggle (heading level update in place without losing open state or body)
  const toggleLevel = getToggleHeadingLevelForTarget(target);
  if (toggleLevel !== null) {
    const toggleType = schema.nodes.toggle;
    const summaryType = schema.nodes.toggleSummary;
    const contentType = schema.nodes.toggleContent;
    if (!toggleType || !summaryType || !contentType) return null;

    if (source.type.name === "toggle") {
      return [
        toggleType.create(
          {
            ...source.attrs,
            blockId: preservedId,
            headingLevel: toggleLevel,
          },
          source.content,
        ),
      ];
    }

    const { inline, extraBlocks, bgColor, textColor } = extractInlineAndExtraBlocks(source, schema);
    const bodyChildren = extraBlocks.length > 0
      ? extraBlocks
      : [paragraphType.create({ blockId: generateBlockId() })];
    return [
      toggleType.create(
        {
          blockId: preservedId,
          open: true,
          headingLevel: toggleLevel,
          ...(bgColor ? { bgColor } : {}),
          ...(textColor ? { textColor } : {}),
        },
        [summaryType.create(null, inline), contentType.create(null, bodyChildren)],
      ),
    ];
  }

  // Blockquote / Callout
  if (target === "blockquote" || target === "callout") {
    const blockquoteType = schema.nodes.blockquote;
    if (!blockquoteType) return null;

    const existingTone = typeof source.attrs?.calloutTone === "string"
      ? (source.attrs.calloutTone as NoteCalloutTone)
      : null;
    const nextTone: NoteCalloutTone | null = target === "callout" ? (existingTone ?? "note") : null;

    if (source.type.name === "blockquote") {
      return [
        blockquoteType.create(
          {
            ...source.attrs,
            blockId: preservedId,
            calloutTone: nextTone,
          },
          source.content,
        ),
      ];
    }

    const { inline, extraBlocks, bgColor, textColor } = extractInlineAndExtraBlocks(source, schema);
    const innerPara = paragraphType.create(
      {
        blockId: generateBlockId(),
        ...(textColor ? { textColor } : {}),
      },
      inline,
    );
    return [
      blockquoteType.create(
        {
          blockId: preservedId,
          calloutTone: nextTone,
          ...(bgColor ? { bgColor } : {}),
        },
        [innerPara, ...extraBlocks],
      ),
    ];
  }

  // Code block
  if (target === "codeBlock") {
    const codeBlockType = schema.nodes.codeBlock;
    if (!codeBlockType) return null;

    if (source.type.name === "codeBlock") {
      return [source];
    }

    const lines: string[] = [];
    if (source.type.name === "toggle") {
      const summaryText = source.child(0)?.textContent ?? "";
      if (summaryText) lines.push(summaryText);
      const content = source.child(1);
      content?.forEach((child) => {
        if (child.textContent) lines.push(child.textContent);
      });
    } else if (source.type.name === "blockquote" || LIST_ITEM_TYPES.has(source.type.name)) {
      source.forEach((child) => {
        lines.push(child.textContent);
      });
    } else {
      lines.push(source.textContent);
    }

    const plainText = lines.join("\n");
    return [
      codeBlockType.create(
        { blockId: preservedId, language: "", wrap: false },
        plainText ? schema.text(plainText) : null,
      ),
    ];
  }

  // Paragraph or Heading 1..6
  const headingLevel = getHeadingLevelForTarget(target);
  if (target === "paragraph" || headingLevel !== null) {
    const { inline, extraBlocks, bgColor, textColor } = extractInlineAndExtraBlocks(source, schema);
    const primaryNode = headingLevel !== null
      ? schema.nodes.heading?.create(
          {
            blockId: preservedId,
            level: headingLevel,
            ...(bgColor ? { bgColor } : {}),
            ...(textColor ? { textColor } : {}),
          },
          inline,
        )
      : paragraphType.create(
          {
            blockId: preservedId,
            ...(bgColor ? { bgColor } : {}),
            ...(textColor ? { textColor } : {}),
          },
          inline,
        );
    if (!primaryNode) return null;
    return [primaryNode, ...extraBlocks];
  }

  // Non-list block -> List target
  const listSpec = getListTargetSpec(target);
  if (listSpec) {
    const listType = schema.nodes[listSpec.listType];
    const itemType = schema.nodes[listSpec.itemType];
    if (!listType || !itemType) return null;

    const { inline, extraBlocks, bgColor, textColor } = extractInlineAndExtraBlocks(source, schema);
    const itemPara = paragraphType.create(
      {
        blockId: generateBlockId(),
        ...(bgColor ? { bgColor } : {}),
        ...(textColor ? { textColor } : {}),
      },
      inline,
    );
    const itemAttrs = listSpec.itemType === "taskItem"
      ? { blockId: generateBlockId(), checked: false }
      : { blockId: generateBlockId() };
    const itemNode = itemType.create(itemAttrs, [itemPara, ...extraBlocks]);

    const listAttrs: Record<string, unknown> = { blockId: preservedId };
    if (listSpec.listType === "orderedList") {
      listAttrs.start = 1;
      listAttrs.listStyle = listSpec.listStyle ?? "decimal";
    }
    return [listType.create(listAttrs, [itemNode])];
  }

  return null;
}

function buildListItemFromBlock(
  source: ProseMirrorNode,
  itemTypeName: "listItem" | "taskItem",
  schema: Schema,
  itemBlockId: string,
): ProseMirrorNode | null {
  const itemType = schema.nodes[itemTypeName];
  const paragraphType = schema.nodes.paragraph;
  if (!itemType || !paragraphType) return null;

  const { inline, extraBlocks, bgColor, textColor } = extractInlineAndExtraBlocks(source, schema);
  const para = paragraphType.create(
    {
      blockId: generateBlockId(),
      ...(bgColor ? { bgColor } : {}),
      ...(textColor ? { textColor } : {}),
    },
    inline,
  );
  const attrs = itemTypeName === "taskItem"
    ? { blockId: itemBlockId, checked: Boolean(source.attrs?.checked) }
    : { blockId: itemBlockId };
  return itemType.create(attrs, [para, ...extraBlocks]);
}

function safeReplaceTargetListItem(
  tr: Transaction,
  target: ResolvedBlockNode,
  replacementBlocks: ProseMirrorNode[],
): boolean {
  const listParent = target.parent;
  if (!LIST_CONTAINER_TYPES.has(listParent.type.name)) return false;

  const mappedParentPos = tr.mapping.map(target.parentPos);
  const liveList = tr.doc.nodeAt(mappedParentPos);
  if (!liveList || !LIST_CONTAINER_TYPES.has(liveList.type.name)) return false;

  const beforeItems: ProseMirrorNode[] = [];
  const afterItems: ProseMirrorNode[] = [];
  liveList.forEach((child, _offset, idx) => {
    if (idx < target.indexInParent) beforeItems.push(child);
    else if (idx > target.indexInParent) afterItems.push(child);
  });

  const outNodes: ProseMirrorNode[] = [];
  if (beforeItems.length > 0) {
    outNodes.push(liveList.type.create(liveList.attrs, beforeItems));
  }
  outNodes.push(...replacementBlocks);
  if (afterItems.length > 0) {
    const afterAttrs = { ...liveList.attrs, blockId: generateBlockId() };
    outNodes.push(liveList.type.create(afterAttrs, afterItems));
  }

  tr.replaceWith(mappedParentPos, mappedParentPos + liveList.nodeSize, outNodes);
  return true;
}

/**
 * Transforms target or active block(s) into `target`, preserving compatible inline text, marks, and `blockId`
 * in a single undoable transaction.
 */
export function turnBlocksInto(
  editor: Editor,
  target: BlockTransformTarget,
  blockIds?: string[],
): boolean {
  const { state, view } = editor;
  const { schema } = state;
  const targets = resolveTargetBlocks(state, blockIds);
  if (targets.length === 0) return false;

  const tr = state.tr;
  const listSpec = getListTargetSpec(target);

  // Special case: multiple contiguous non-list sibling blocks turned into a single list
  const canMergeIntoSingleList = Boolean(listSpec)
    && targets.length > 1
    && targets.every(
      (item, idx) =>
        item.parentPos === targets[0].parentPos
        && !LIST_CONTAINER_TYPES.has(item.node.type.name)
        && !LIST_ITEM_TYPES.has(item.node.type.name)
        && (idx === 0 || item.indexInParent === targets[idx - 1].indexInParent + 1),
    );

  if (canMergeIntoSingleList && listSpec) {
    const listType = schema.nodes[listSpec.listType];
    if (!listType) return false;
    const listItems: ProseMirrorNode[] = [];
    for (let i = 0; i < targets.length; i += 1) {
      const itemId = i === 0 ? generateBlockId() : (targets[i].blockId || generateBlockId());
      const built = buildListItemFromBlock(targets[i].node, listSpec.itemType, schema, itemId);
      if (built) listItems.push(built);
    }
    if (listItems.length === 0) return false;
    const listAttrs: Record<string, unknown> = {
      blockId: targets[0].blockId || generateBlockId(),
    };
    if (listSpec.listType === "orderedList") {
      listAttrs.start = 1;
      listAttrs.listStyle = listSpec.listStyle ?? "decimal";
    }
    const listNode = listType.create(listAttrs, listItems);
    const rangeStart = targets[0].pos;
    const rangeEnd = targets[targets.length - 1].end;
    tr.replaceWith(rangeStart, rangeEnd, listNode);
    const cursorPos = Math.min(rangeStart + 3, tr.doc.content.size);
    tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
    view.dispatch(tr.scrollIntoView());
    return true;
  }

  // Transform in reverse document order so earlier positions remain exact
  let firstReplacedPos = targets[0].pos;
  for (let i = targets.length - 1; i >= 0; i -= 1) {
    const item = targets[i];

    // If targeting a single listItem/taskItem directly:
    if (LIST_ITEM_TYPES.has(item.node.type.name) && LIST_CONTAINER_TYPES.has(item.parent.type.name)) {
      if (listSpec) {
        // Convert the parent list container when turning a list item into another list style/kind
        const mappedParentPos = tr.mapping.map(item.parentPos);
        const liveList = tr.doc.nodeAt(mappedParentPos);
        if (liveList) {
          const converted = convertListToListTarget(liveList, target, schema);
          if (converted) {
            tr.replaceWith(mappedParentPos, mappedParentPos + liveList.nodeSize, converted);
            firstReplacedPos = mappedParentPos;
          }
        }
        continue;
      }

      const converted = buildTransformedBlocks(item.node, target, schema);
      if (converted && converted.length > 0) {
        safeReplaceTargetListItem(tr, item, converted);
        firstReplacedPos = tr.mapping.map(item.pos);
      }
      continue;
    }

    const converted = buildTransformedBlocks(item.node, target, schema);
    if (!converted || converted.length === 0) continue;

    tr.replaceWith(item.pos, item.end, converted);
    firstReplacedPos = item.pos;
  }

  if (!tr.docChanged) return false;

  const anchorPos = Math.max(1, Math.min(firstReplacedPos + 1, tr.doc.content.size));
  tr.setSelection(TextSelection.near(tr.doc.resolve(anchorPos)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Duplicates target or active block(s) immediately below them with fresh unique `blockId`s
 * in a single undoable transaction.
 */
export function duplicateBlocks(editor: Editor, blockIds?: string[]): boolean {
  const { state, view } = editor;
  const targets = resolveTargetBlocks(state, blockIds);
  if (targets.length === 0) return false;

  const tr = state.tr;
  const allSameParent = targets.every((item) => item.parentPos === targets[0].parentPos);
  let focusPos = targets[targets.length - 1].end;

  if (allSameParent) {
    const clones = targets.map((item) => clonePmBlockWithFreshIds(item.node, state.schema));
    const insertPos = targets[targets.length - 1].end;
    tr.insert(insertPos, clones);
    focusPos = insertPos + 1;
  } else {
    for (let i = targets.length - 1; i >= 0; i -= 1) {
      const item = targets[i];
      const clone = clonePmBlockWithFreshIds(item.node, state.schema);
      tr.insert(item.end, clone);
      focusPos = item.end + 1;
    }
  }

  if (!tr.docChanged) return false;
  const clamped = Math.max(0, Math.min(focusPos, tr.doc.content.size));
  tr.setSelection(TextSelection.near(tr.doc.resolve(clamped)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function deleteResolvedBlocksInTransaction(
  tr: Transaction,
  targets: ResolvedBlockNode[],
  schema: Schema,
): number {
  const paragraphType = schema.nodes.paragraph;
  let lastDeletePos = targets[0]?.pos ?? 0;

  // Delete in reverse document order so positions stay valid
  for (let i = targets.length - 1; i >= 0; i -= 1) {
    const target = targets[i];
    const from = tr.mapping.map(target.pos, 1);
    const to = tr.mapping.map(target.end, -1);
    if (to <= from) continue;

    const $before = tr.doc.resolve(from);
    const parent = $before.parent;
    const parentDepth = $before.depth;

    if (parent.childCount <= 1) {
      // Deleting the final child of a container: preserve schema invariants
      if (parentDepth === 0) {
        if (paragraphType) {
          tr.replaceWith(0, tr.doc.content.size, paragraphType.create({ blockId: generateBlockId() }));
          lastDeletePos = 1;
        }
        continue;
      }

      if (LIST_CONTAINER_TYPES.has(parent.type.name)) {
        // Remove the now-empty list container itself
        const listPos = $before.before(parentDepth);
        const listEnd = $before.after(parentDepth);
        const grandParent = $before.node(parentDepth - 1);
        if (grandParent.childCount <= 1 && paragraphType) {
          tr.replaceWith(listPos, listEnd, paragraphType.create({ blockId: generateBlockId() }));
        } else {
          tr.delete(listPos, listEnd);
        }
        lastDeletePos = listPos;
        continue;
      }

      // Containers requiring `block+` (`toggleContent`, `blockquote`, `tableCell`, `listItem`, etc.)
      if (paragraphType) {
        tr.replaceWith(from, to, paragraphType.create({ blockId: generateBlockId() }));
        lastDeletePos = from + 1;
      }
      continue;
    }

    tr.delete(from, to);
    lastDeletePos = from;
  }

  // Final safety check: ensure doc always retains at least one block
  if (tr.doc.childCount === 0 && paragraphType) {
    tr.insert(0, paragraphType.create({ blockId: generateBlockId() }));
    lastDeletePos = 1;
  }

  return lastDeletePos;
}

/**
 * Deletes target or active block(s) in a single undoable transaction,
 * ensuring the document always retains at least one paragraph.
 */
export function deleteBlocks(editor: Editor, blockIds?: string[]): boolean {
  const { state, view } = editor;
  const targets = resolveTargetBlocks(state, blockIds);
  if (targets.length === 0) return false;

  const tr = state.tr;
  const cursorHint = deleteResolvedBlocksInTransaction(tr, targets, state.schema);
  if (!tr.docChanged) return false;

  const clamped = Math.max(0, Math.min(cursorHint, tr.doc.content.size));
  tr.setSelection(TextSelection.near(tr.doc.resolve(clamped)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Moves logical block(s) up (`-1`) or down (`1`) by one sibling position in a single undoable transaction.
 */
export function moveBlocksByDelta(
  editor: Editor,
  delta: -1 | 1,
  blockIds?: string[],
): boolean {
  const { state, view } = editor;
  let targets = resolveTargetBlocks(state, blockIds);
  if (targets.length === 0) return false;

  // If caller did not specify explicit blockIds and cursor is at boundary of a list, lift movement to parent list
  if (!blockIds?.length && targets.length === 1) {
    const only = targets[0];
    const atTopBoundary = delta === -1 && only.indexInParent === 0;
    const atBottomBoundary = delta === 1 && only.indexInParent === only.parent.childCount - 1;
    if ((atTopBoundary || atBottomBoundary) && LIST_CONTAINER_TYPES.has(only.parent.type.name)) {
      const parentResolved = buildResolvedBlockAtPos(state.doc, only.parentPos, only.parent);
      targets = [parentResolved];
    }
  }

  const parentPos = targets[0].parentPos;
  const parent = targets[0].parent;
  const sameParentTargets = targets.filter((item) => item.parentPos === parentPos);
  if (sameParentTargets.length === 0) return false;

  const childCount = parent.childCount;
  if (childCount <= 1) return false;

  const children: ProseMirrorNode[] = [];
  const childOffsets: number[] = [];
  let runningPos = parentPos === 0 && parent === state.doc ? 0 : parentPos + 1;
  for (let i = 0; i < childCount; i += 1) {
    const child = parent.child(i);
    children.push(child);
    childOffsets.push(runningPos);
    runningPos += child.nodeSize;
  }

  const selectedIndices = new Set(sameParentTargets.map((item) => item.indexInParent));
  const order = children.map((node, index) => ({ node, selected: selectedIndices.has(index) }));
  let moved = false;

  if (delta === -1) {
    for (let i = 1; i < order.length; i += 1) {
      if (order[i].selected && !order[i - 1].selected) {
        const tmp = order[i - 1];
        order[i - 1] = order[i];
        order[i] = tmp;
        moved = true;
      }
    }
  } else {
    for (let i = order.length - 2; i >= 0; i -= 1) {
      if (order[i].selected && !order[i + 1].selected) {
        const tmp = order[i + 1];
        order[i + 1] = order[i];
        order[i] = tmp;
        moved = true;
      }
    }
  }

  if (!moved) return false;

  // Replace only the minimal contiguous span of modified children
  let firstDiff = 0;
  while (firstDiff < order.length && order[firstDiff].node === children[firstDiff]) {
    firstDiff += 1;
  }
  let lastDiff = order.length - 1;
  while (lastDiff >= firstDiff && order[lastDiff].node === children[lastDiff]) {
    lastDiff -= 1;
  }
  if (firstDiff > lastDiff) return false;

  const replaceFrom = childOffsets[firstDiff];
  const replaceTo = childOffsets[lastDiff] + children[lastDiff].nodeSize;
  const replacementSlice = order.slice(firstDiff, lastDiff + 1).map((entry) => entry.node);

  // Preserve cursor offset inside the first moved block
  const primaryBlockId = sameParentTargets[0].blockId;
  const relativeCursorOffset = Math.max(1, state.selection.from - sameParentTargets[0].pos);

  const tr = state.tr.replaceWith(replaceFrom, replaceTo, replacementSlice);

  const relocated = primaryBlockId ? resolveBlockNodeById(tr.doc, primaryBlockId) : null;
  if (relocated) {
    const desired = Math.min(relocated.pos + relativeCursorOffset, Math.max(relocated.pos, relocated.end - 1));
    tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(0, Math.min(desired, tr.doc.content.size)))));
  }

  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Sets or clears block background and/or text color on target or active block(s)
 * in a single undoable transaction.
 */
export function setBlocksColor(
  editor: Editor,
  colors: {
    bgColor?: NoteHighlightValue | null;
    textColor?: NoteTextColorValue | null;
  },
  blockIds?: string[],
): boolean {
  const { state, view } = editor;
  const targets = resolveTargetBlocks(state, blockIds);
  if (targets.length === 0) return false;

  const hasBg = Object.prototype.hasOwnProperty.call(colors, "bgColor");
  const hasText = Object.prototype.hasOwnProperty.call(colors, "textColor");
  if (!hasBg && !hasText) return false;

  const nextBg = hasBg ? normalizeBgColor(colors.bgColor) : undefined;
  const nextText = hasText ? normalizeTextColor(colors.textColor) : undefined;

  const tr = state.tr;
  let modified = false;

  const applyToNode = (node: ProseMirrorNode, pos: number) => {
    if (TEXT_STYLED_BLOCK_TYPE_SET.has(node.type.name)) {
      if (hasBg && node.attrs.bgColor !== nextBg) {
        tr.setNodeAttribute(pos, "bgColor", nextBg ?? null);
        modified = true;
      }
      if (hasText && node.attrs.textColor !== nextText) {
        tr.setNodeAttribute(pos, "textColor", nextText ?? null);
        modified = true;
      }
      return;
    }

    // For list containers or list items, apply color to direct text-styled descendant blocks
    if (LIST_CONTAINER_TYPES.has(node.type.name) || LIST_ITEM_TYPES.has(node.type.name)) {
      node.descendants((desc, relPos) => {
        if (TEXT_STYLED_BLOCK_TYPE_SET.has(desc.type.name)) {
          const absPos = pos + 1 + relPos;
          if (hasBg && desc.attrs.bgColor !== nextBg) {
            tr.setNodeAttribute(absPos, "bgColor", nextBg ?? null);
            modified = true;
          }
          if (hasText && desc.attrs.textColor !== nextText) {
            tr.setNodeAttribute(absPos, "textColor", nextText ?? null);
            modified = true;
          }
          return false;
        }
        return true;
      });
    }
  };

  for (const target of targets) {
    applyToNode(target.node, target.pos);
  }

  if (!modified) return false;
  view.dispatch(tr);
  return true;
}

/**
 * Indents the active list item, task item, or paragraph/heading block.
 */
export function indentBlocks(editor: Editor): boolean {
  if (editor.isActive("taskItem")) {
    return editor.commands.sinkListItem("taskItem");
  }
  if (editor.isActive("listItem")) {
    return editor.commands.sinkListItem("listItem");
  }
  return editor.commands.increaseBlockIndent();
}

/**
 * Outdents the active list item, task item, or paragraph/heading block.
 */
export function outdentBlocks(editor: Editor): boolean {
  if (editor.isActive("taskItem")) {
    return editor.commands.liftListItem("taskItem");
  }
  if (editor.isActive("listItem")) {
    return editor.commands.liftListItem("listItem");
  }
  return editor.commands.decreaseBlockIndent();
}

function adaptNodesForDestinationParent(
  nodes: ProseMirrorNode[],
  destParent: ProseMirrorNode,
  schema: Schema,
): ProseMirrorNode[] {
  const destName = destParent.type.name;
  const out: ProseMirrorNode[] = [];

  for (const node of nodes) {
    if (destName === "bulletList" || destName === "orderedList") {
      if (node.type.name === "listItem") {
        out.push(node);
      } else if (node.type.name === "taskItem") {
        const listItemType = schema.nodes.listItem;
        if (listItemType) {
          out.push(listItemType.create({ blockId: readBlockId(node) || generateBlockId() }, node.content));
        }
      } else if (LIST_CONTAINER_TYPES.has(node.type.name)) {
        const listItemType = schema.nodes.listItem;
        node.forEach((child) => {
          if (child.type.name === "listItem") out.push(child);
          else if (listItemType) {
            out.push(listItemType.create({ blockId: readBlockId(child) || generateBlockId() }, child.content));
          }
        });
      } else {
        const listItemType = schema.nodes.listItem;
        if (listItemType) {
          out.push(listItemType.create({ blockId: generateBlockId() }, [node]));
        }
      }
      continue;
    }

    if (destName === "taskList") {
      const taskItemType = schema.nodes.taskItem;
      if (node.type.name === "taskItem") {
        out.push(node);
      } else if (node.type.name === "listItem" && taskItemType) {
        out.push(taskItemType.create({ blockId: readBlockId(node) || generateBlockId(), checked: false }, node.content));
      } else if (LIST_CONTAINER_TYPES.has(node.type.name) && taskItemType) {
        node.forEach((child) => {
          if (child.type.name === "taskItem") out.push(child);
          else {
            out.push(taskItemType.create({ blockId: readBlockId(child) || generateBlockId(), checked: false }, child.content));
          }
        });
      } else if (taskItemType) {
        out.push(taskItemType.create({ blockId: generateBlockId(), checked: false }, [node]));
      }
      continue;
    }

    // Destination expects general blocks (`doc`, `toggleContent`, `blockquote`, `listItem`, `taskItem`, etc.)
    if (node.type.name === "listItem") {
      const bulletListType = schema.nodes.bulletList;
      if (bulletListType) {
        out.push(bulletListType.create({ blockId: generateBlockId() }, [node]));
      }
      continue;
    }
    if (node.type.name === "taskItem") {
      const taskListType = schema.nodes.taskList;
      if (taskListType) {
        out.push(taskListType.create({ blockId: generateBlockId() }, [node]));
      }
      continue;
    }

    out.push(node);
  }

  return out;
}

/**
 * Reorders (or duplicates when `duplicate === true`) source block(s) relative to `targetBlockId`
 * in a single undoable transaction, guarding against cyclic nesting.
 */
export function reorderBlocksByDrop(
  editor: Editor,
  sourceBlockIds: string[],
  targetBlockId: string,
  position: "before" | "after" | "inside",
  duplicate = false,
): boolean {
  if (sourceBlockIds.length === 0 || !targetBlockId) return false;
  const { state, view } = editor;
  const { doc, schema } = state;

  const sources = resolveTargetBlocks(state, sourceBlockIds);
  if (sources.length === 0) return false;

  const initialTarget = resolveBlockNodeById(doc, targetBlockId);
  if (!initialTarget) return false;

  // Cyclic nesting & self-drop guard
  for (const source of sources) {
    const targetInsideOrEqualSource = initialTarget.pos >= source.pos && initialTarget.end <= source.end;
    if (targetInsideOrEqualSource) {
      if (!duplicate || position === "inside") {
        return false;
      }
    }
  }

  const rawNodesToInsert = duplicate
    ? sources.map((item) => clonePmBlockWithFreshIds(item.node, schema))
    : sources.map((item) => item.node);

  const tr = state.tr;

  if (!duplicate) {
    deleteResolvedBlocksInTransaction(tr, sources, schema);
  }

  // Re-locate target in post-deletion document via its stable blockId
  const liveTarget = resolveBlockNodeById(tr.doc, targetBlockId);
  if (!liveTarget) return false;

  let insertPos: number;
  let replaceEnd: number | null = null;
  let destParent: ProseMirrorNode = liveTarget.parent;

  if (position === "inside" && liveTarget.node.type.name === "toggle") {
    // Expand collapsed toggle so user sees dropped content immediately
    if (liveTarget.node.attrs.open === false) {
      tr.setNodeAttribute(liveTarget.pos, "open", true);
    }
    const updatedToggle = tr.doc.nodeAt(liveTarget.pos);
    if (!updatedToggle || updatedToggle.childCount < 2) return false;
    const summaryNode = updatedToggle.child(0);
    const contentNode = updatedToggle.child(1);
    const contentStart = liveTarget.pos + 1 + summaryNode.nodeSize + 1;
    const contentEnd = liveTarget.pos + updatedToggle.nodeSize - 2;
    destParent = contentNode;

    if (contentNode.childCount === 1 && isEmptyParagraph(contentNode.child(0))) {
      insertPos = contentStart;
      replaceEnd = contentEnd;
    } else {
      insertPos = contentEnd;
    }
  } else if (
    position === "inside"
    && (liveTarget.node.type.name === "blockquote" || LIST_ITEM_TYPES.has(liveTarget.node.type.name))
  ) {
    destParent = liveTarget.node;
    const innerStart = liveTarget.pos + 1;
    const innerEnd = liveTarget.end - 1;
    if (liveTarget.node.childCount === 1 && isEmptyParagraph(liveTarget.node.child(0))) {
      insertPos = innerStart;
      replaceEnd = innerEnd;
    } else {
      insertPos = innerEnd;
    }
  } else if (position === "before") {
    insertPos = liveTarget.pos;
    destParent = liveTarget.parent;
  } else {
    // "after" or fallback when "inside" targets a leaf/textblock
    insertPos = liveTarget.end;
    destParent = liveTarget.parent;
  }

  const adaptedNodes = adaptNodesForDestinationParent(rawNodesToInsert, destParent, schema);
  if (adaptedNodes.length === 0) return false;

  if (replaceEnd !== null) {
    tr.replaceWith(insertPos, replaceEnd, adaptedNodes);
  } else {
    tr.insert(insertPos, adaptedNodes);
  }

  const cursorPos = Math.max(0, Math.min(insertPos + 1, tr.doc.content.size));
  tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

/**
 * Serializes target or active block(s) to Markdown using the canonical `blocksToMarkdown` codec.
 */
export function copyBlocksAsMarkdown(editor: Editor, blockIds?: string[]): string {
  const targets = resolveTargetBlocks(editor.state, blockIds);
  if (targets.length === 0) return "";
  const blockJsonNodes = targets.map((item) => item.node.toJSON() as NoteBlockNode);
  return blocksToMarkdown(blockJsonNodes);
}

/**
 * Extracts target or active block(s) into a standalone Canonical Doc JSON v2 document
 * with fresh unique `blockId`s, derived title, and source document range.
 */
export function extractBlocksToNewNoteDoc(
  editor: Editor,
  blockIds?: string[],
): ExtractedNoteDoc | null {
  const targets = resolveTargetBlocks(editor.state, blockIds);
  if (targets.length === 0) return null;

  const rawBlocks = targets.map((item) => item.node.toJSON() as NoteBlockNode);
  const clonedBlocks = cloneBlocksWithFreshIds(rawBlocks);
  const doc: NoteDocument = {
    type: "doc",
    version: 2,
    content: clonedBlocks,
  };
  const title = noteFirstLine(doc) || "Untitled";
  const range = {
    from: targets[0].pos,
    to: targets[targets.length - 1].end,
  };

  return { title, doc, range };
}
