import type { NoteHighlightTone } from "../../../entities/note.ts";
import type { ComputedMindmapLayout, MindmapNodeLayout } from "./mindmap-layout.ts";
import {
  normalizeBranchColor,
  type MindmapEdgeStyle,
  type MindmapLayoutDirection,
  type MindmapNodeSide,
  type NativeMindmap,
  type NativeMindmapNode,
} from "./mindmap-types.ts";

let fallbackIdCounter = 0;

function generateMindmapId(prefix: string): string {
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (randomUuid) return `${prefix}-${randomUuid}`;
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`;
}

function sortedChildren(nodes: readonly NativeMindmapNode[], parentId: string): NativeMindmapNode[] {
  return nodes
    .filter((n) => n.parentId === parentId)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

function normalizeOrdersForParents(
  nodes: readonly NativeMindmapNode[],
  parentIds: ReadonlySet<string>,
): NativeMindmapNode[] {
  if (parentIds.size === 0) return [...nodes];
  const orderUpdates = new Map<string, number>();
  for (const parentId of parentIds) {
    const kids = sortedChildren(nodes, parentId);
    kids.forEach((kid, idx) => {
      if (kid.order !== idx) orderUpdates.set(kid.id, idx);
    });
  }
  if (orderUpdates.size === 0) return [...nodes];
  return nodes.map((n) => {
    const nextOrder = orderUpdates.get(n.id);
    return nextOrder !== undefined ? { ...n, order: nextOrder } : n;
  });
}

export function collectDescendantIds(
  nodes: readonly NativeMindmapNode[],
  rootNodeId: string,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parentId) continue;
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node.id);
    childrenByParent.set(node.parentId, list);
  }
  const result = new Set<string>();
  const stack = [rootNodeId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (result.has(current)) continue;
    result.add(current);
    for (const childId of childrenByParent.get(current) ?? []) {
      stack.push(childId);
    }
  }
  return result;
}

export function createMindmap({
  x,
  y,
  rootText = "Central Topic",
  layout = "right",
  edgeStyle = "bezier",
  id,
  rootId,
  branchColor = "blue",
  noteId,
  now = Date.now(),
}: {
  x: number;
  y: number;
  rootText?: string;
  layout?: MindmapLayoutDirection;
  edgeStyle?: MindmapEdgeStyle;
  id?: string;
  rootId?: string;
  branchColor?: string;
  noteId?: string;
  now?: number;
}): NativeMindmap {
  const mmId = id ?? generateMindmapId("mm");
  const rId = rootId ?? generateMindmapId("mn");
  const normalizedColor = normalizeBranchColor(branchColor);
  return {
    id: mmId,
    version: 1,
    rootId: rId,
    x,
    y,
    layout,
    edgeStyle,
    nodes: [
      {
        id: rId,
        parentId: null,
        text: rootText,
        order: 0,
        ...(normalizedColor ? { branchColor: normalizedColor } : {}),
        ...(noteId ? { noteId } : {}),
      },
    ],
    updatedAt: now,
  };
}

function chooseBalancedSide(mindmap: NativeMindmap): MindmapNodeSide {
  const rootChildren = sortedChildren(mindmap.nodes, mindmap.rootId);
  let leftCount = 0;
  let rightCount = 0;
  rootChildren.forEach((child, idx) => {
    const side = child.side ?? (idx % 2 === 0 ? "right" : "left");
    if (side === "left") leftCount += 1;
    else rightCount += 1;
  });
  return rightCount <= leftCount ? "right" : "left";
}

export function addChildNode(
  mindmap: NativeMindmap,
  parentId: string,
  options?: {
    text?: string;
    side?: MindmapNodeSide;
    branchColor?: string;
    noteId?: string;
    highlightColor?: NoteHighlightTone;
    id?: string;
    now?: number;
  },
): { mindmap: NativeMindmap; nodeId: string } {
  const parent = mindmap.nodes.find((n) => n.id === parentId);
  if (!parent) {
    return { mindmap, nodeId: mindmap.rootId };
  }

  const existingKids = sortedChildren(mindmap.nodes, parentId);
  const nextOrder = existingKids.length;
  const nodeId = options?.id ?? generateMindmapId("mn");
  const resolvedSide: MindmapNodeSide | undefined =
    parentId === mindmap.rootId
      ? options?.side ?? (mindmap.layout === "balanced" ? chooseBalancedSide(mindmap) : undefined)
      : undefined;
  const normalizedColor = normalizeBranchColor(options?.branchColor);

  const newNode: NativeMindmapNode = {
    id: nodeId,
    parentId,
    text: options?.text ?? "Topic",
    order: nextOrder,
    ...(resolvedSide ? { side: resolvedSide } : {}),
    ...(normalizedColor ? { branchColor: normalizedColor } : {}),
    ...(options?.noteId ? { noteId: options.noteId } : {}),
    ...(options?.highlightColor ? { highlightColor: options.highlightColor } : {}),
  };

  const nextNodes = mindmap.nodes.map((n) =>
    n.id === parentId && n.collapsed ? { ...n, collapsed: undefined } : n,
  );
  nextNodes.push(newNode);

  return {
    mindmap: {
      ...mindmap,
      nodes: normalizeOrdersForParents(nextNodes, new Set([parentId])),
      updatedAt: options?.now ?? Date.now(),
    },
    nodeId,
  };
}

export function addSiblingNode(
  mindmap: NativeMindmap,
  nodeId: string,
  options?: {
    text?: string;
    position?: "after" | "before";
    id?: string;
    now?: number;
  },
): { mindmap: NativeMindmap; nodeId: string } {
  const target = mindmap.nodes.find((n) => n.id === nodeId);
  if (!target) return { mindmap, nodeId: mindmap.rootId };
  if (target.id === mindmap.rootId || !target.parentId) {
    return addChildNode(mindmap, mindmap.rootId, {
      text: options?.text,
      id: options?.id,
      now: options?.now,
    });
  }

  const parentId = target.parentId;
  const siblings = sortedChildren(mindmap.nodes, parentId);
  const targetIdx = siblings.findIndex((s) => s.id === nodeId);
  const insertIdx = options?.position === "before" ? Math.max(0, targetIdx) : targetIdx + 1;
  const newNodeId = options?.id ?? generateMindmapId("mn");

  const newNode: NativeMindmapNode = {
    id: newNodeId,
    parentId,
    text: options?.text ?? "Topic",
    order: insertIdx,
    ...(target.side ? { side: target.side } : {}),
  };

  const reorderedSiblingIds = siblings.map((s) => s.id);
  reorderedSiblingIds.splice(insertIdx, 0, newNodeId);
  const orderById = new Map(reorderedSiblingIds.map((id, idx) => [id, idx]));

  const nextNodes = mindmap.nodes
    .map((n) => {
      if (n.id === parentId && n.collapsed) return { ...n, collapsed: undefined };
      const nextOrder = orderById.get(n.id);
      return nextOrder !== undefined ? { ...n, order: nextOrder } : n;
    })
    .concat({ ...newNode, order: orderById.get(newNodeId) ?? insertIdx });

  return {
    mindmap: {
      ...mindmap,
      nodes: nextNodes,
      updatedAt: options?.now ?? Date.now(),
    },
    nodeId: newNodeId,
  };
}

export function updateNodeText(
  mindmap: NativeMindmap,
  nodeId: string,
  text: string,
  now = Date.now(),
): NativeMindmap {
  const existing = mindmap.nodes.find((n) => n.id === nodeId);
  if (!existing || existing.text === text) return mindmap;
  return {
    ...mindmap,
    nodes: mindmap.nodes.map((n) => (n.id === nodeId ? { ...n, text } : n)),
    updatedAt: now,
  };
}

/** Updates or clears the lightweight hidden note stored directly on a mindmap node. */
export function updateNodeNote(
  mindmap: NativeMindmap,
  nodeId: string,
  note: string,
  now = Date.now(),
): NativeMindmap {
  const existing = mindmap.nodes.find((n) => n.id === nodeId);
  if (!existing) return mindmap;
  const normalized = note.trim().length > 0 ? note : undefined;
  if (existing.note === normalized) return mindmap;
  return {
    ...mindmap,
    nodes: mindmap.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      if (normalized !== undefined) return { ...n, note: normalized };
      const next = { ...n };
      delete next.note;
      return next;
    }),
    updatedAt: now,
  };
}

/** Inserts a new intermediary parent node between a non-root node and its current parent (Parent -> [New] -> Node). */
export function insertParentNode(
  mindmap: NativeMindmap,
  nodeId: string,
  options?: {
    text?: string;
    id?: string;
    now?: number;
  },
): { mindmap: NativeMindmap; nodeId: string | null } {
  const target = mindmap.nodes.find((n) => n.id === nodeId);
  if (!target || target.id === mindmap.rootId || !target.parentId) {
    return { mindmap, nodeId: null };
  }

  const parentId = target.parentId;
  const newNodeId = options?.id ?? generateMindmapId("mn");
  const inheritedSide = parentId === mindmap.rootId ? target.side : undefined;
  const promotedColor = target.branchColor;

  const newNode: NativeMindmapNode = {
    id: newNodeId,
    parentId,
    text: options?.text ?? "Topic",
    order: target.order,
    ...(inheritedSide ? { side: inheritedSide } : {}),
    ...(promotedColor ? { branchColor: promotedColor } : {}),
  };

  const nextNodes = mindmap.nodes.map((n) => {
    if (n.id === parentId && n.collapsed) {
      const next = { ...n };
      delete next.collapsed;
      return next;
    }
    if (n.id === nodeId) {
      const next: NativeMindmapNode = {
        ...n,
        parentId: newNodeId,
        order: 0,
      };
      delete next.side;
      if (promotedColor && next.branchColor === promotedColor) {
        delete next.branchColor;
      }
      return next;
    }
    return n;
  });
  nextNodes.push(newNode);

  return {
    mindmap: {
      ...mindmap,
      nodes: normalizeOrdersForParents(nextNodes, new Set([parentId])),
      updatedAt: options?.now ?? Date.now(),
    },
    nodeId: newNodeId,
  };
}

/** Inserts a new intermediary node between a parent and all of its direct children (Parent -> [New] -> Children). */
export function insertBetweenParentAndChildren(
  mindmap: NativeMindmap,
  parentId: string,
  options?: {
    text?: string;
    side?: MindmapNodeSide;
    id?: string;
    now?: number;
  },
): { mindmap: NativeMindmap; nodeId: string | null } {
  const parent = mindmap.nodes.find((n) => n.id === parentId);
  if (!parent) return { mindmap, nodeId: null };

  const directChildren = sortedChildren(mindmap.nodes, parentId);
  if (directChildren.length === 0) return { mindmap, nodeId: null };

  const newNodeId = options?.id ?? generateMindmapId("mn");
  const childOrderById = new Map(directChildren.map((child, idx) => [child.id, idx]));
  const resolvedSide: MindmapNodeSide | undefined =
    parentId === mindmap.rootId && mindmap.layout === "balanced"
      ? options?.side ?? directChildren[0]?.side ?? "right"
      : undefined;

  const newNode: NativeMindmapNode = {
    id: newNodeId,
    parentId,
    text: options?.text ?? "Topic",
    order: 0,
    ...(resolvedSide ? { side: resolvedSide } : {}),
  };

  const nextNodes = mindmap.nodes.map((n) => {
    if (n.id === parentId && n.collapsed) {
      const next = { ...n };
      delete next.collapsed;
      return next;
    }
    const nextOrder = childOrderById.get(n.id);
    if (nextOrder !== undefined) {
      const next: NativeMindmapNode = {
        ...n,
        parentId: newNodeId,
        order: nextOrder,
      };
      delete next.side;
      return next;
    }
    return n;
  });
  nextNodes.push(newNode);

  return {
    mindmap: {
      ...mindmap,
      nodes: normalizeOrdersForParents(nextNodes, new Set([parentId, newNodeId])),
      updatedAt: options?.now ?? Date.now(),
    },
    nodeId: newNodeId,
  };
}

export function deleteNodeSubtree(
  mindmap: NativeMindmap,
  nodeId: string,
  now = Date.now(),
): { mindmap: NativeMindmap; deletedIds: Set<string>; nextSelectedId: string | null } {
  const target = mindmap.nodes.find((n) => n.id === nodeId);
  if (!target || nodeId === mindmap.rootId) {
    return { mindmap, deletedIds: new Set(), nextSelectedId: mindmap.rootId };
  }

  const parentId = target.parentId;
  const siblings = parentId ? sortedChildren(mindmap.nodes, parentId) : [];
  const idx = siblings.findIndex((s) => s.id === nodeId);
  const nextSelectedId =
    siblings[idx + 1]?.id ?? siblings[idx - 1]?.id ?? parentId ?? mindmap.rootId;

  const deletedIds = collectDescendantIds(mindmap.nodes, nodeId);
  const remaining = mindmap.nodes.filter((n) => !deletedIds.has(n.id));
  const normalized = parentId
    ? normalizeOrdersForParents(remaining, new Set([parentId]))
    : remaining;

  return {
    mindmap: {
      ...mindmap,
      nodes: normalized,
      updatedAt: now,
    },
    deletedIds,
    nextSelectedId,
  };
}

/** Removes one non-root node; its children take its place among its former siblings. */
export function removeNodeKeepChildren(
  mindmap: NativeMindmap,
  nodeId: string,
  now = Date.now(),
): { mindmap: NativeMindmap; nextSelectedId: string | null } {
  const target = mindmap.nodes.find((n) => n.id === nodeId);
  if (!target?.parentId) return { mindmap, nextSelectedId: null };

  const parentId = target.parentId;
  const siblings = sortedChildren(mindmap.nodes, parentId);
  const children = sortedChildren(mindmap.nodes, nodeId);
  const index = siblings.findIndex((s) => s.id === nodeId);
  const order = [...siblings.slice(0, index), ...children, ...siblings.slice(index + 1)].map((n) => n.id);
  const orderById = new Map(order.map((id, position) => [id, position]));

  const nodes = mindmap.nodes
    .filter((n) => n.id !== nodeId)
    .map((n) => {
      const nextOrder = orderById.get(n.id);
      if (nextOrder === undefined) return n;
      if (n.parentId !== nodeId) return { ...n, order: nextOrder };
      // A promoted node stays on the side of the map its removed parent was on.
      return { ...n, parentId, order: nextOrder, ...(target.side ? { side: target.side } : {}) };
    });

  return {
    mindmap: { ...mindmap, nodes, updatedAt: now },
    nextSelectedId: order[index] ?? order[index - 1] ?? parentId,
  };
}

export function reparentNode(
  mindmap: NativeMindmap,
  nodeId: string,
  newParentId: string,
  options?: {
    insertIndex?: number;
    side?: MindmapNodeSide;
    now?: number;
  },
): NativeMindmap {
  if (nodeId === mindmap.rootId || nodeId === newParentId) return mindmap;
  const node = mindmap.nodes.find((n) => n.id === nodeId);
  const target = mindmap.nodes.find((n) => n.id === newParentId);
  if (!node || !target) return mindmap;

  const descendants = collectDescendantIds(mindmap.nodes, nodeId);
  if (descendants.has(newParentId)) return mindmap;

  const oldParentId = node.parentId;
  const newParentChildren = sortedChildren(mindmap.nodes, newParentId).filter(
    (c) => c.id !== nodeId,
  );
  const clampedIdx =
    options?.insertIndex !== undefined
      ? Math.max(0, Math.min(newParentChildren.length, options.insertIndex))
      : newParentChildren.length;

  const newOrderIds = newParentChildren.map((c) => c.id);
  newOrderIds.splice(clampedIdx, 0, nodeId);
  const newOrderMap = new Map(newOrderIds.map((id, idx) => [id, idx]));

  const nextSide: MindmapNodeSide | undefined =
    newParentId === mindmap.rootId ? (options?.side ?? node.side) : undefined;

  const updatedNodes = mindmap.nodes.map((n) => {
    if (n.id === nodeId) {
      const next: NativeMindmapNode = {
        ...n,
        parentId: newParentId,
        order: newOrderMap.get(nodeId) ?? clampedIdx,
      };
      if (nextSide) next.side = nextSide;
      else delete next.side;
      return next;
    }
    if (n.id === newParentId && n.collapsed) {
      const next = { ...n };
      delete next.collapsed;
      return next;
    }
    const order = newOrderMap.get(n.id);
    if (order !== undefined) return { ...n, order };
    return n;
  });

  const affectedParents = new Set<string>([newParentId]);
  if (oldParentId && oldParentId !== newParentId) affectedParents.add(oldParentId);

  return {
    ...mindmap,
    nodes: normalizeOrdersForParents(updatedNodes, affectedParents),
    updatedAt: options?.now ?? Date.now(),
  };
}

export function reorderSiblingNode(
  mindmap: NativeMindmap,
  nodeId: string,
  targetParentId: string,
  insertIndex: number,
  options?: {
    side?: MindmapNodeSide;
    now?: number;
  },
): NativeMindmap {
  if (nodeId === mindmap.rootId) return mindmap;
  const node = mindmap.nodes.find((n) => n.id === nodeId);
  if (!node) return mindmap;

  const descendants = collectDescendantIds(mindmap.nodes, nodeId);
  if (descendants.has(targetParentId)) return mindmap;

  // Adjust insertIndex if moving forward within the same parent's existing list.
  let effectiveInsertIndex = insertIndex;
  if (node.parentId === targetParentId) {
    const currentSiblings = sortedChildren(mindmap.nodes, targetParentId);
    const oldIdx = currentSiblings.findIndex((s) => s.id === nodeId);
    if (oldIdx >= 0 && oldIdx < insertIndex) {
      effectiveInsertIndex = Math.max(0, insertIndex - 1);
    }
  }

  return reparentNode(mindmap, nodeId, targetParentId, {
    insertIndex: effectiveInsertIndex,
    side: options?.side,
    now: options?.now,
  });
}

export function toggleCollapseNode(
  mindmap: NativeMindmap,
  nodeId: string,
  collapsed?: boolean,
  now = Date.now(),
): NativeMindmap {
  const node = mindmap.nodes.find((n) => n.id === nodeId);
  if (!node) return mindmap;
  const hasChildren = mindmap.nodes.some((n) => n.parentId === nodeId);
  const nextCollapsed = collapsed ?? !node.collapsed;
  if (nextCollapsed && !hasChildren) return mindmap;
  if (Boolean(node.collapsed) === nextCollapsed) return mindmap;

  return {
    ...mindmap,
    nodes: mindmap.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      if (nextCollapsed) return { ...n, collapsed: true };
      const next = { ...n };
      delete next.collapsed;
      return next;
    }),
    updatedAt: now,
  };
}

export function setMindmapLayout(
  mindmap: NativeMindmap,
  layout: MindmapLayoutDirection,
  now = Date.now(),
): NativeMindmap {
  if (mindmap.layout === layout) return mindmap;
  return { ...mindmap, layout, updatedAt: now };
}

export function setMindmapEdgeStyle(
  mindmap: NativeMindmap,
  edgeStyle: MindmapEdgeStyle,
  now = Date.now(),
): NativeMindmap {
  if (mindmap.edgeStyle === edgeStyle) return mindmap;
  return { ...mindmap, edgeStyle, updatedAt: now };
}

export function setNodeBranchColor(
  mindmap: NativeMindmap,
  nodeId: string,
  branchColor: string | undefined,
  now = Date.now(),
): NativeMindmap {
  const node = mindmap.nodes.find((n) => n.id === nodeId);
  if (!node) return mindmap;
  const normalized = branchColor ? normalizeBranchColor(branchColor) : undefined;
  if (node.branchColor === normalized) return mindmap;

  return {
    ...mindmap,
    nodes: mindmap.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      const next = { ...n };
      if (normalized) next.branchColor = normalized;
      else delete next.branchColor;
      return next;
    }),
    updatedAt: now,
  };
}

export function moveMindmapRoot(
  mindmap: NativeMindmap,
  x: number,
  y: number,
  now = Date.now(),
): NativeMindmap {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return mindmap;
  if (mindmap.x === x && mindmap.y === y) return mindmap;
  return { ...mindmap, x, y, updatedAt: now };
}

export function attachCardToNode(
  mindmap: NativeMindmap,
  parentId: string,
  card: {
    noteId: string;
    text?: string;
    highlightColor?: NoteHighlightTone;
    side?: MindmapNodeSide;
    id?: string;
    now?: number;
  },
): { mindmap: NativeMindmap; nodeId: string } {
  return addChildNode(mindmap, parentId, {
    text: card.text ?? "Card",
    noteId: card.noteId,
    highlightColor: card.highlightColor,
    branchColor: card.highlightColor,
    side: card.side,
    id: card.id,
    now: card.now,
  });
}

export function linkNodeToCard(
  mindmap: NativeMindmap,
  nodeId: string,
  card: {
    noteId: string;
    text?: string;
    highlightColor?: NoteHighlightTone;
    now?: number;
  },
): NativeMindmap {
  const node = mindmap.nodes.find((n) => n.id === nodeId);
  if (!node) return mindmap;
  return {
    ...mindmap,
    nodes: mindmap.nodes.map((n) =>
      n.id === nodeId
        ? {
            ...n,
            noteId: card.noteId,
            ...(card.text !== undefined ? { text: card.text } : {}),
            ...(card.highlightColor ? { highlightColor: card.highlightColor } : {}),
          }
        : n,
    ),
    updatedAt: card.now ?? Date.now(),
  };
}

export function unlinkCardFromNode(
  mindmap: NativeMindmap,
  nodeId: string,
  options?: { fallbackText?: string; now?: number },
): NativeMindmap {
  const node = mindmap.nodes.find((n) => n.id === nodeId);
  if (!node || !node.noteId) return mindmap;
  return {
    ...mindmap,
    nodes: mindmap.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      const next = { ...n };
      delete next.noteId;
      delete next.highlightColor;
      if (!next.text.trim() && options?.fallbackText) {
        next.text = options.fallbackText;
      }
      return next;
    }),
    updatedAt: options?.now ?? Date.now(),
  };
}

export type ArrowNavigationKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

function centerOf(node: MindmapNodeLayout): { x: number; y: number } {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

function closestByAxis(
  candidates: readonly MindmapNodeLayout[],
  ref: { x: number; y: number },
  primaryAxis: "x" | "y",
): MindmapNodeLayout | null {
  let best: MindmapNodeLayout | null = null;
  let bestDist = Infinity;
  for (const candidate of candidates) {
    const c = centerOf(candidate);
    const dist =
      primaryAxis === "y"
        ? Math.abs(c.y - ref.y) + Math.abs(c.x - ref.x) * 0.15
        : Math.abs(c.x - ref.x) + Math.abs(c.y - ref.y) * 0.15;
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

export function findNextNodeByArrow(
  layout: ComputedMindmapLayout,
  currentNodeId: string,
  key: ArrowNavigationKey,
): string | null {
  const current = layout.nodeById.get(currentNodeId);
  if (!current) return null;
  const currentCenter = centerOf(current);

  const visibleKids = (layout.childrenByParent.get(current.id) ?? [])
    .map((id) => layout.nodeById.get(id))
    .filter((item): item is MindmapNodeLayout => Boolean(item));

  const parent = current.node.parentId ? layout.nodeById.get(current.node.parentId) ?? null : null;

  if (layout.layout === "down") {
    if (key === "ArrowDown") {
      return closestByAxis(visibleKids, currentCenter, "x")?.id ?? null;
    }
    if (key === "ArrowUp") {
      return parent?.id ?? null;
    }
    // ArrowLeft / ArrowRight: navigate siblings first, then spatial fallback at similar Y.
    if (parent) {
      const siblings = (layout.childrenByParent.get(parent.id) ?? [])
        .map((id) => layout.nodeById.get(id))
        .filter((item): item is MindmapNodeLayout => Boolean(item))
        .sort((a, b) => a.x - b.x);
      const idx = siblings.findIndex((s) => s.id === current.id);
      if (key === "ArrowLeft" && idx > 0) return siblings[idx - 1]!.id;
      if (key === "ArrowRight" && idx >= 0 && idx < siblings.length - 1) return siblings[idx + 1]!.id;
    }
    const candidates = layout.nodes.filter((n) => {
      if (n.id === current.id) return false;
      const c = centerOf(n);
      return key === "ArrowLeft" ? c.x < currentCenter.x - 4 : c.x > currentCenter.x + 4;
    });
    return closestByAxis(candidates, currentCenter, "y")?.id ?? null;
  }

  // Horizontal layouts: right, left, balanced.
  if (key === "ArrowRight" || key === "ArrowLeft") {
    const movingRight = key === "ArrowRight";

    if (current.id === layout.rootId) {
      if (layout.layout === "balanced") {
        const sideKids = visibleKids.filter((k) =>
          movingRight ? k.side === "right" : k.side === "left",
        );
        return closestByAxis(sideKids, currentCenter, "y")?.id ?? null;
      }
      if ((layout.layout === "right" && movingRight) || (layout.layout === "left" && !movingRight)) {
        return closestByAxis(visibleKids, currentCenter, "y")?.id ?? null;
      }
      return null;
    }

    const growsRight = current.side === "right";
    if (movingRight === growsRight) {
      return closestByAxis(visibleKids, currentCenter, "y")?.id ?? null;
    }
    return parent?.id ?? null;
  }

  // ArrowUp / ArrowDown in horizontal layouts.
  const movingUp = key === "ArrowUp";
  if (parent) {
    let siblings = (layout.childrenByParent.get(parent.id) ?? [])
      .map((id) => layout.nodeById.get(id))
      .filter((item): item is MindmapNodeLayout => Boolean(item));
    if (layout.layout === "balanced" && parent.id === layout.rootId) {
      siblings = siblings.filter((s) => s.side === current.side);
    }
    siblings.sort((a, b) => a.y - b.y);
    const idx = siblings.findIndex((s) => s.id === current.id);
    if (movingUp && idx > 0) return siblings[idx - 1]!.id;
    if (!movingUp && idx >= 0 && idx < siblings.length - 1) return siblings[idx + 1]!.id;
  }

  // Spatial fallback to nearest visible node above/below on the same side.
  const candidates = layout.nodes.filter((n) => {
    if (n.id === current.id) return false;
    if (current.side === "left" && n.side === "right") return false;
    if (current.side === "right" && n.side === "left") return false;
    const c = centerOf(n);
    return movingUp ? c.y < currentCenter.y - 4 : c.y > currentCenter.y + 4;
  });

  let best: MindmapNodeLayout | null = null;
  let bestScore = Infinity;
  for (const cand of candidates) {
    const c = centerOf(cand);
    const dy = Math.abs(c.y - currentCenter.y);
    const dx = Math.abs(c.x - currentCenter.x);
    const score = dy + dx * 0.6;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best?.id ?? null;
}

export function serializeNativeMindmapMarkdown(
  mindmap: NativeMindmap,
  resolveLabel?: (node: NativeMindmapNode) => string,
): string {
  const byId = new Map(mindmap.nodes.map((n) => [n.id, n]));
  const lines: string[] = [];
  const visited = new Set<string>();

  const walk = (id: string, depth: number) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = byId.get(id);
    if (!node) return;
    const rawLabel = (resolveLabel ? resolveLabel(node) : node.text).trim() || "Untitled";
    const singleLine = rawLabel.replace(/\r?\n+/g, " ");
    lines.push(`${"  ".repeat(depth)}- ${singleLine}`);
    if (!node.noteId && node.note && node.note.trim().length > 0) {
      const noteIndent = "  ".repeat(depth + 1);
      for (const noteLine of node.note.trimEnd().split(/\r?\n/)) {
        lines.push(noteLine.trim().length > 0 ? `${noteIndent}> ${noteLine}` : `${noteIndent}>`);
      }
    }
    for (const child of sortedChildren(mindmap.nodes, id)) {
      walk(child.id, depth + 1);
    }
  };

  walk(mindmap.rootId, 0);
  return lines.join("\n");
}

export type ParsedOutlineItem = {
  text: string;
  children: ParsedOutlineItem[];
};

export function parseMarkdownOutline(markdown: string): ParsedOutlineItem[] {
  const rawLines = markdown.split(/\r?\n/);
  const roots: ParsedOutlineItem[] = [];
  const stack: Array<{ level: number; item: ParsedOutlineItem }> = [];
  let activeHeadingLevel = 0;

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;

    // Markdown headings (# .. ######)
    const headingMatch = /^\s*(#{1,6})\s+(.+?)\s*#*$/.exec(rawLine);
    if (headingMatch) {
      const headingDepth = headingMatch[1]!.length;
      const text = headingMatch[2]!.trim();
      if (!text) continue;
      const level = headingDepth - 1;
      activeHeadingLevel = headingDepth;
      const item: ParsedOutlineItem = { text, children: [] };
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
        stack.pop();
      }
      if (stack.length === 0) roots.push(item);
      else stack[stack.length - 1]!.item.children.push(item);
      stack.push({ level, item });
      continue;
    }

    // Measure leading indentation (tab = 2 spaces).
    const indentMatch = /^([ \t]*)/.exec(rawLine);
    const indentStr = indentMatch?.[1] ?? "";
    let spaces = 0;
    for (const ch of indentStr) {
      spaces += ch === "\t" ? 2 : 1;
    }

    const stripped = rawLine
      .slice(indentStr.length)
      .replace(/^(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, "")
      .trim();
    if (!stripped) continue;

    const listIndentLevel = Math.floor(spaces / 2);
    const level = activeHeadingLevel > 0 ? activeHeadingLevel + listIndentLevel : listIndentLevel;
    const item: ParsedOutlineItem = { text: stripped, children: [] };

    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
      stack.pop();
    }
    if (stack.length === 0) roots.push(item);
    else stack[stack.length - 1]!.item.children.push(item);
    stack.push({ level, item });
  }

  return roots;
}

export function looksLikeMarkdownOutline(text: string): boolean {
  const nonEmptyLines = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (nonEmptyLines.length < 2) return false;
  return nonEmptyLines.some(
    (line) =>
      /^\s*(?:[-*+]|\d{1,9}[.)])\s+/.test(line) ||
      /^\s*#{1,6}\s+/.test(line) ||
      /^(?: {2,}|\t+)\S/.test(line),
  );
}

export function insertMarkdownBranches(
  mindmap: NativeMindmap,
  targetNodeId: string,
  markdown: string,
  now = Date.now(),
): { mindmap: NativeMindmap; insertedRootIds: string[]; insertedCount: number } {
  const parsed = parseMarkdownOutline(markdown);
  if (parsed.length === 0 || !mindmap.nodes.some((n) => n.id === targetNodeId)) {
    return { mindmap, insertedRootIds: [], insertedCount: 0 };
  }

  let current = mindmap;
  const insertedRootIds: string[] = [];
  let insertedCount = 0;

  const insertItems = (parentId: string, items: readonly ParsedOutlineItem[], topLevel: boolean) => {
    for (const item of items) {
      const added = addChildNode(current, parentId, { text: item.text, now });
      current = added.mindmap;
      insertedCount += 1;
      if (topLevel) insertedRootIds.push(added.nodeId);
      if (item.children.length > 0) {
        insertItems(added.nodeId, item.children, false);
      }
    }
  };

  insertItems(targetNodeId, parsed, true);
  return { mindmap: current, insertedRootIds, insertedCount };
}

export type PdfHighlightMindmapInput = {
  highlightNoteId: string;
  quote: string;
  annotation?: string;
  page?: number;
  color?: NoteHighlightTone;
};

const HIGHLIGHT_COLOR_LABELS: Record<NoteHighlightTone, string> = {
  yellow: "Yellow",
  red: "Red",
  orange: "Orange",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
};

function summarizeHighlightText(highlight: PdfHighlightMindmapInput): string {
  const annotation = highlight.annotation?.trim();
  const quote = highlight.quote.trim().replace(/\s+/g, " ");
  const source = annotation || quote || "Highlight";
  return source.length > 96 ? `${source.slice(0, 95).trimEnd()}…` : source;
}

export function createMindmapFromPdfHighlights({
  x,
  y,
  sourceTitle,
  sourceNoteId,
  highlights,
  groupBy,
  layout = "right",
  edgeStyle = "bezier",
  now = Date.now(),
}: {
  x: number;
  y: number;
  sourceTitle: string;
  sourceNoteId?: string;
  highlights: readonly PdfHighlightMindmapInput[];
  groupBy?: "page" | "color" | "flat";
  layout?: MindmapLayoutDirection;
  edgeStyle?: MindmapEdgeStyle;
  now?: number;
}): NativeMindmap {
  let mindmap = createMindmap({
    x,
    y,
    rootText: sourceTitle.trim() || "PDF Highlights",
    layout,
    edgeStyle,
    branchColor: "blue",
    noteId: sourceNoteId,
    now,
  });

  if (highlights.length === 0) return mindmap;

  const hasPages = highlights.some((h) => typeof h.page === "number" && Number.isFinite(h.page));
  const distinctColors = new Set(highlights.map((h) => h.color ?? "yellow"));

  const effectiveGroupBy: "page" | "color" | "flat" =
    groupBy ??
    (highlights.length > 3 ? (hasPages ? "page" : distinctColors.size > 1 ? "color" : "flat") : "flat");

  if (effectiveGroupBy === "flat") {
    for (const h of highlights) {
      mindmap = attachCardToNode(mindmap, mindmap.rootId, {
        noteId: h.highlightNoteId,
        text: summarizeHighlightText(h),
        highlightColor: h.color,
        now,
      }).mindmap;
    }
    return mindmap;
  }

  if (effectiveGroupBy === "page") {
    const groups = new Map<number, PdfHighlightMindmapInput[]>();
    const unpaged: PdfHighlightMindmapInput[] = [];
    for (const h of highlights) {
      if (typeof h.page === "number" && Number.isFinite(h.page)) {
        const list = groups.get(h.page) ?? [];
        list.push(h);
        groups.set(h.page, list);
      } else {
        unpaged.push(h);
      }
    }
    const sortedPages = Array.from(groups.keys()).sort((a, b) => a - b);
    for (const page of sortedPages) {
      const pageBranch = addChildNode(mindmap, mindmap.rootId, {
        text: `Page ${page}`,
        branchColor: "blue",
        now,
      });
      mindmap = pageBranch.mindmap;
      for (const h of groups.get(page)!) {
        mindmap = attachCardToNode(mindmap, pageBranch.nodeId, {
          noteId: h.highlightNoteId,
          text: summarizeHighlightText(h),
          highlightColor: h.color,
          now,
        }).mindmap;
      }
    }
    if (unpaged.length > 0) {
      const otherBranch = addChildNode(mindmap, mindmap.rootId, {
        text: "Highlights",
        branchColor: "default",
        now,
      });
      mindmap = otherBranch.mindmap;
      for (const h of unpaged) {
        mindmap = attachCardToNode(mindmap, otherBranch.nodeId, {
          noteId: h.highlightNoteId,
          text: summarizeHighlightText(h),
          highlightColor: h.color,
          now,
        }).mindmap;
      }
    }
    return mindmap;
  }

  // Group by highlight color.
  const byColor = new Map<NoteHighlightTone, PdfHighlightMindmapInput[]>();
  for (const h of highlights) {
    const tone: NoteHighlightTone = h.color ?? "yellow";
    const list = byColor.get(tone) ?? [];
    list.push(h);
    byColor.set(tone, list);
  }
  for (const [tone, items] of byColor.entries()) {
    const colorBranch = addChildNode(mindmap, mindmap.rootId, {
      text: HIGHLIGHT_COLOR_LABELS[tone],
      branchColor: tone,
      now,
    });
    mindmap = colorBranch.mindmap;
    for (const h of items) {
      mindmap = attachCardToNode(mindmap, colorBranch.nodeId, {
        noteId: h.highlightNoteId,
        text: summarizeHighlightText(h),
        highlightColor: h.color ?? tone,
        now,
      }).mindmap;
    }
  }
  return mindmap;
}

export type MindmapHistory<T = NativeMindmap[]> = {
  past: T[];
  present: T;
  future: T[];
  maxEntries: number;
};

export function createMindmapHistory<T>(initial: T, maxEntries = 50): MindmapHistory<T> {
  return {
    past: [],
    present: initial,
    future: [],
    maxEntries: Math.max(1, maxEntries),
  };
}

export function pushHistory<T>(history: MindmapHistory<T>, next: T): MindmapHistory<T> {
  if (Object.is(history.present, next)) return history;
  const past = [...history.past, history.present];
  if (past.length > history.maxEntries) {
    past.splice(0, past.length - history.maxEntries);
  }
  return {
    past,
    present: next,
    future: [],
    maxEntries: history.maxEntries,
  };
}

export function canUndoHistory<T>(history: MindmapHistory<T>): boolean {
  return history.past.length > 0;
}

export function canRedoHistory<T>(history: MindmapHistory<T>): boolean {
  return history.future.length > 0;
}

export function undoHistory<T>(history: MindmapHistory<T>): MindmapHistory<T> {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1]!;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    maxEntries: history.maxEntries,
  };
}

export function redoHistory<T>(history: MindmapHistory<T>): MindmapHistory<T> {
  if (history.future.length === 0) return history;
  const next = history.future[0]!;
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
    maxEntries: history.maxEntries,
  };
}
