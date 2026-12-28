import {
  resolveBranchPalette,
  type MindmapBranchPaletteEntry,
  type MindmapCardPreview,
  type MindmapEdgeStyle,
  type MindmapLayoutDirection,
  type MindmapNodeSide,
  type MindmapNodeSize,
  type NativeMindmap,
  type NativeMindmapNode,
} from "./mindmap-types.ts";

export type MindmapNodeVisualSide = "root" | "left" | "right" | "down";

export type MindmapNodeLayout = {
  id: string;
  node: NativeMindmapNode;
  depth: number;
  side: MindmapNodeVisualSide;
  x: number;
  y: number;
  width: number;
  height: number;
  resolvedColor: string;
  palette: MindmapBranchPaletteEntry;
};

export type MindmapEdgeLayout = {
  id: string;
  fromId: string;
  toId: string;
  color: string;
  path: string;
  fromPoint: { x: number; y: number };
  toPoint: { x: number; y: number };
};

export type MindmapBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

export type ComputedMindmapLayout = {
  mindmapId: string;
  rootId: string;
  layout: MindmapLayoutDirection;
  edgeStyle: MindmapEdgeStyle;
  nodes: MindmapNodeLayout[];
  nodeById: Map<string, MindmapNodeLayout>;
  edges: MindmapEdgeLayout[];
  bounds: MindmapBounds;
  hiddenIds: Set<string>;
  collapsedCountById: Map<string, number>;
  childrenByParent: Map<string, string[]>;
};

export type ComputeMindmapLayoutOptions = {
  resolveCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
  measuredSizes?: ReadonlyMap<string, MindmapNodeSize>;
};

export type MindmapDropTarget =
  | { kind: "reparent"; targetNodeId: string; side?: MindmapNodeSide }
  | {
      kind: "reorder";
      parentId: string;
      insertIndex: number;
      side?: MindmapNodeSide;
      indicatorLine: { x1: number; y1: number; x2: number; y2: number };
    }
  | { kind: "detach" }
  | null;

const H_GAP = 64;
const V_GAP = 14;
const ROOT_BRANCH_V_GAP = 20;
const DOWN_V_GAP = 56;
const DOWN_H_GAP = 18;

function estimateCharUnits(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  // Wide CJK / full-width characters take ~1.75x Latin character width.
  if (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    code >= 0x1f300
  ) {
    return 1.75;
  }
  if ("ilIjtfr1.,;:'|! ".includes(char)) return 0.58;
  if ("mwMW@#%&".includes(char)) return 1.35;
  return 1;
}

function measureTextBlock(
  text: string,
  charWidth: number,
  maxContentWidth: number,
): { contentWidth: number; lineCount: number } {
  const rawLines = text.split(/\r?\n/);
  let maxWidth = 0;
  let totalLines = 0;

  for (const rawLine of rawLines) {
    const line = rawLine.trimEnd();
    if (!line) {
      totalLines += 1;
      continue;
    }

    let lineWidth = 0;
    for (const ch of line) {
      lineWidth += estimateCharUnits(ch) * charWidth;
    }

    if (lineWidth <= maxContentWidth) {
      maxWidth = Math.max(maxWidth, lineWidth);
      totalLines += 1;
    } else {
      maxWidth = maxContentWidth;
      // Approximate word-wrapped line count.
      const words = line.split(/\s+/);
      let currentWidth = 0;
      let wrappedLines = 1;
      for (const word of words) {
        let wordWidth = 0;
        for (const ch of word) {
          wordWidth += estimateCharUnits(ch) * charWidth;
        }
        const spaceWidth = currentWidth > 0 ? charWidth * 0.58 : 0;
        if (currentWidth + spaceWidth + wordWidth <= maxContentWidth) {
          currentWidth += spaceWidth + wordWidth;
        } else if (wordWidth > maxContentWidth) {
          if (currentWidth > 0) wrappedLines += 1;
          const extra = Math.ceil(wordWidth / Math.max(1, maxContentWidth));
          wrappedLines += Math.max(0, extra - 1);
          currentWidth = wordWidth % maxContentWidth || maxContentWidth;
        } else {
          wrappedLines += 1;
          currentWidth = wordWidth;
        }
      }
      totalLines += wrappedLines;
    }
  }

  return { contentWidth: Math.ceil(maxWidth), lineCount: Math.max(1, totalLines) };
}

export function estimateMindmapNodeSize(
  node: NativeMindmapNode,
  depth: number,
  preview?: MindmapCardPreview | null,
): MindmapNodeSize {
  if (node.noteId) {
    // Match normal Canvas Note Card dimensions (320px wide, 180px..560px tall)
    // so linked/converted cards keep their full card preview instead of shrinking.
    const cardWidth = 320;
    const minHeight = 180;
    const maxHeight = 560;
    const paddingX = 28;
    const maxContentWidth = cardWidth - paddingX;
    const title = preview?.title?.trim() || node.text.trim() || "Linked Card";
    const titleMetrics = measureTextBlock(title, 8.0, maxContentWidth);
    let height = 24 + titleMetrics.lineCount * 22;

    const excerpt = preview?.excerpt?.trim();
    if (excerpt) {
      const excerptMetrics = measureTextBlock(excerpt, 7.0, maxContentWidth);
      height += 8 + excerptMetrics.lineCount * 21;
    }

    if (preview?.sourceLocationLabel || (preview?.tags && preview.tags.length > 0)) {
      height += 24;
    }

    return {
      width: cardWidth,
      height: Math.round(Math.max(minHeight, Math.min(maxHeight, height))),
    };
  }

  const label = node.text.trim() || (depth === 0 ? "Central Topic" : "Topic");
  const noteBadgeExtra = node.note && node.note.trim().length > 0 ? 22 : 0;

  if (depth === 0) {
    const minWidth = 160;
    const maxWidth = 280;
    const paddingX = 34;
    const paddingY = 20;
    const metrics = measureTextBlock(label, 8.2, maxWidth - paddingX - noteBadgeExtra);
    return {
      width: Math.round(Math.max(minWidth, Math.min(maxWidth, metrics.contentWidth + paddingX + noteBadgeExtra))),
      height: Math.round(Math.max(44, metrics.lineCount * 20 + paddingY)),
    };
  }

  if (depth === 1) {
    const minWidth = 130;
    const maxWidth = 260;
    const paddingX = 28;
    const paddingY = 18;
    const metrics = measureTextBlock(label, 7.4, maxWidth - paddingX - noteBadgeExtra);
    return {
      width: Math.round(Math.max(minWidth, Math.min(maxWidth, metrics.contentWidth + paddingX + noteBadgeExtra))),
      height: Math.round(Math.max(38, metrics.lineCount * 18 + paddingY)),
    };
  }

  const minWidth = 110;
  const maxWidth = 260;
  const paddingX = 24;
  const paddingY = 14;
  const metrics = measureTextBlock(label, 6.8, maxWidth - paddingX - noteBadgeExtra);
  return {
    width: Math.round(Math.max(minWidth, Math.min(maxWidth, metrics.contentWidth + paddingX + noteBadgeExtra))),
    height: Math.round(Math.max(32, metrics.lineCount * 17 + paddingY)),
  };
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function buildMindmapEdgePath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  edgeStyle: MindmapEdgeStyle,
  orientation: "horizontal" | "vertical",
): string {
  if (orientation === "horizontal") {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (edgeStyle === "bezier") {
      const c1x = from.x + dx * 0.48;
      const c2x = to.x - dx * 0.48;
      return `M ${fmt(from.x)} ${fmt(from.y)} C ${fmt(c1x)} ${fmt(from.y)}, ${fmt(c2x)} ${fmt(to.y)}, ${fmt(to.x)} ${fmt(to.y)}`;
    }
    if (Math.abs(dy) < 1 || Math.abs(dx) < 2) {
      return `M ${fmt(from.x)} ${fmt(from.y)} L ${fmt(to.x)} ${fmt(to.y)}`;
    }
    const midX = from.x + dx * 0.5;
    const dirX = dx >= 0 ? 1 : -1;
    const dirY = dy >= 0 ? 1 : -1;
    const r = Math.min(10, Math.abs(dx) * 0.35, Math.abs(dy) * 0.5);
    return [
      `M ${fmt(from.x)} ${fmt(from.y)}`,
      `L ${fmt(midX - dirX * r)} ${fmt(from.y)}`,
      `Q ${fmt(midX)} ${fmt(from.y)}, ${fmt(midX)} ${fmt(from.y + dirY * r)}`,
      `L ${fmt(midX)} ${fmt(to.y - dirY * r)}`,
      `Q ${fmt(midX)} ${fmt(to.y)}, ${fmt(midX + dirX * r)} ${fmt(to.y)}`,
      `L ${fmt(to.x)} ${fmt(to.y)}`,
    ].join(" ");
  }

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (edgeStyle === "bezier") {
    const c1y = from.y + dy * 0.48;
    const c2y = to.y - dy * 0.48;
    return `M ${fmt(from.x)} ${fmt(from.y)} C ${fmt(from.x)} ${fmt(c1y)}, ${fmt(to.x)} ${fmt(c2y)}, ${fmt(to.x)} ${fmt(to.y)}`;
  }
  if (Math.abs(dx) < 1 || Math.abs(dy) < 2) {
    return `M ${fmt(from.x)} ${fmt(from.y)} L ${fmt(to.x)} ${fmt(to.y)}`;
  }
  const midY = from.y + dy * 0.5;
  const dirX = dx >= 0 ? 1 : -1;
  const dirY = dy >= 0 ? 1 : -1;
  const r = Math.min(10, Math.abs(dy) * 0.35, Math.abs(dx) * 0.5);
  return [
    `M ${fmt(from.x)} ${fmt(from.y)}`,
    `L ${fmt(from.x)} ${fmt(midY - dirY * r)}`,
    `Q ${fmt(from.x)} ${fmt(midY)}, ${fmt(from.x + dirX * r)} ${fmt(midY)}`,
    `L ${fmt(to.x - dirX * r)} ${fmt(midY)}`,
    `Q ${fmt(to.x)} ${fmt(midY)}, ${fmt(to.x)} ${fmt(midY + dirY * r)}`,
    `L ${fmt(to.x)} ${fmt(to.y)}`,
  ].join(" ");
}

export function resolveBalancedChildSide(
  child: NativeMindmapNode,
  indexAmongRootChildren: number,
): MindmapNodeSide {
  if (child.side === "left" || child.side === "right") return child.side;
  return indexAmongRootChildren % 2 === 0 ? "right" : "left";
}

export function computeNativeMindmapLayout(
  mindmap: NativeMindmap,
  options?: ComputeMindmapLayoutOptions,
): ComputedMindmapLayout {
  const byId = new Map<string, NativeMindmapNode>(mindmap.nodes.map((n) => [n.id, n]));
  const root = byId.get(mindmap.rootId);
  const childrenByParent = new Map<string, string[]>();
  const hiddenIds = new Set<string>();
  const collapsedCountById = new Map<string, number>();
  const nodeById = new Map<string, MindmapNodeLayout>();
  const edges: MindmapEdgeLayout[] = [];

  if (!root) {
    return {
      mindmapId: mindmap.id,
      rootId: mindmap.rootId,
      layout: mindmap.layout,
      edgeStyle: mindmap.edgeStyle,
      nodes: [],
      nodeById,
      edges,
      bounds: {
        minX: mindmap.x,
        minY: mindmap.y,
        maxX: mindmap.x,
        maxY: mindmap.y,
        width: 0,
        height: 0,
      },
      hiddenIds,
      collapsedCountById,
      childrenByParent,
    };
  }

  for (const node of mindmap.nodes) {
    if (!node.parentId || node.parentId === node.id || !byId.has(node.parentId)) continue;
    const list = childrenByParent.get(node.parentId) ?? [];
    list.push(node.id);
    childrenByParent.set(node.parentId, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((aId, bId) => {
      const a = byId.get(aId)!;
      const b = byId.get(bId)!;
      return a.order - b.order || a.id.localeCompare(b.id);
    });
  }

  // Compute depths and guard against cycles.
  const depthById = new Map<string, number>();
  const assignDepth = (id: string, depth: number) => {
    if (depthById.has(id)) return;
    depthById.set(id, depth);
    for (const childId of childrenByParent.get(id) ?? []) {
      assignDepth(childId, depth + 1);
    }
  };
  assignDepth(root.id, 0);

  const countDescendants = (id: string, seen = new Set<string>()): number => {
    seen.add(id);
    let total = 0;
    for (const childId of childrenByParent.get(id) ?? []) {
      if (seen.has(childId)) continue;
      total += 1 + countDescendants(childId, seen);
    }
    return total;
  };

  const markHiddenSubtree = (id: string) => {
    for (const childId of childrenByParent.get(id) ?? []) {
      if (hiddenIds.has(childId)) continue;
      hiddenIds.add(childId);
      markHiddenSubtree(childId);
    }
  };

  for (const node of mindmap.nodes) {
    if (!depthById.has(node.id)) {
      hiddenIds.add(node.id);
      continue;
    }
    if (node.collapsed) {
      const desc = countDescendants(node.id);
      if (desc > 0) collapsedCountById.set(node.id, desc);
      markHiddenSubtree(node.id);
    }
  }

  // Precompute sizes (prefer measured DOM sizes when supplied).
  const sizeById = new Map<string, MindmapNodeSize>();
  const getSize = (id: string): MindmapNodeSize => {
    const cached = sizeById.get(id);
    if (cached) return cached;
    const node = byId.get(id)!;
    const depth = depthById.get(id) ?? 0;
    const measured = options?.measuredSizes?.get(id);
    if (
      measured &&
      Number.isFinite(measured.width) &&
      Number.isFinite(measured.height) &&
      measured.width >= 48 &&
      measured.height >= 24
    ) {
      const sized = { width: Math.ceil(measured.width), height: Math.ceil(measured.height) };
      sizeById.set(id, sized);
      return sized;
    }
    const preview = node.noteId ? options?.resolveCardPreview?.(node.noteId) : undefined;
    const estimated = estimateMindmapNodeSize(node, depth, preview);
    sizeById.set(id, estimated);
    return estimated;
  };

  const visibleChildren = (id: string): string[] =>
    (childrenByParent.get(id) ?? []).filter((cid) => !hiddenIds.has(cid));

  const placeNode = (
    id: string,
    x: number,
    y: number,
    side: MindmapNodeVisualSide,
    inheritedColor?: string,
  ): MindmapNodeLayout => {
    const node = byId.get(id)!;
    const size = getSize(id);
    const depth = depthById.get(id) ?? 0;
    const colorKey = node.branchColor ?? inheritedColor;
    const palette = resolveBranchPalette(colorKey);
    const placed: MindmapNodeLayout = {
      id,
      node,
      depth,
      side,
      x,
      y,
      width: size.width,
      height: size.height,
      resolvedColor: palette.stroke,
      palette,
    };
    nodeById.set(id, placed);
    return placed;
  };

  const vGapForDepth = (parentDepth: number) =>
    parentDepth === 0 ? ROOT_BRANCH_V_GAP : V_GAP;

  const horizontalSpanCache = new Map<string, number>();
  const horizontalSubtreeHeight = (id: string): number => {
    const cached = horizontalSpanCache.get(id);
    if (cached !== undefined) return cached;
    const size = getSize(id);
    const kids = visibleChildren(id);
    if (kids.length === 0) {
      horizontalSpanCache.set(id, size.height);
      return size.height;
    }
    const gap = vGapForDepth(depthById.get(id) ?? 0);
    const total =
      kids.reduce((acc, cid) => acc + horizontalSubtreeHeight(cid), 0) + gap * (kids.length - 1);
    const result = Math.max(size.height, total);
    horizontalSpanCache.set(id, result);
    return result;
  };

  const placeHorizontalBranch = (
    id: string,
    anchorX: number,
    centerY: number,
    dir: "right" | "left",
    inheritedColor?: string,
  ) => {
    const size = getSize(id);
    const x = dir === "right" ? anchorX : anchorX - size.width;
    const y = centerY - size.height / 2;
    const placed = placeNode(id, x, y, dir, inheritedColor);
    const kids = visibleChildren(id);
    if (kids.length === 0) return;

    const gap = vGapForDepth(placed.depth);
    const totalH =
      kids.reduce((acc, cid) => acc + horizontalSubtreeHeight(cid), 0) + gap * (kids.length - 1);
    let cursorY = centerY - totalH / 2;
    const childAnchorX = dir === "right" ? placed.x + placed.width + H_GAP : placed.x - H_GAP;

    for (const kidId of kids) {
      const kidSpan = horizontalSubtreeHeight(kidId);
      const kidCenterY = cursorY + kidSpan / 2;
      const kidNode = byId.get(kidId)!;
      const branchColor = kidNode.branchColor ?? placed.node.branchColor ?? inheritedColor;
      placeHorizontalBranch(kidId, childAnchorX, kidCenterY, dir, branchColor);
      const kidLayout = nodeById.get(kidId)!;
      const fromPoint = {
        x: dir === "right" ? placed.x + placed.width : placed.x,
        y: placed.y + placed.height / 2,
      };
      const toPoint = {
        x: dir === "right" ? kidLayout.x : kidLayout.x + kidLayout.width,
        y: kidLayout.y + kidLayout.height / 2,
      };
      edges.push({
        id: `${placed.id}->${kidLayout.id}`,
        fromId: placed.id,
        toId: kidLayout.id,
        color: kidLayout.resolvedColor,
        path: buildMindmapEdgePath(fromPoint, toPoint, mindmap.edgeStyle, "horizontal"),
        fromPoint,
        toPoint,
      });
      cursorY += kidSpan + gap;
    }
  };

  if (mindmap.layout === "right" || mindmap.layout === "left") {
    const dir = mindmap.layout;
    const rootLayout = placeNode(root.id, mindmap.x, mindmap.y, "root", root.branchColor);
    const kids = visibleChildren(root.id);
    if (kids.length > 0) {
      const gap = ROOT_BRANCH_V_GAP;
      const totalH =
        kids.reduce((acc, cid) => acc + horizontalSubtreeHeight(cid), 0) + gap * (kids.length - 1);
      const rootCenterY = rootLayout.y + rootLayout.height / 2;
      let cursorY = rootCenterY - totalH / 2;
      const childAnchorX =
        dir === "right" ? rootLayout.x + rootLayout.width + H_GAP : rootLayout.x - H_GAP;

      for (const kidId of kids) {
        const kidSpan = horizontalSubtreeHeight(kidId);
        const kidCenterY = cursorY + kidSpan / 2;
        const kidNode = byId.get(kidId)!;
        const branchColor = kidNode.branchColor ?? root.branchColor;
        placeHorizontalBranch(kidId, childAnchorX, kidCenterY, dir, branchColor);
        const kidLayout = nodeById.get(kidId)!;
        const fromPoint = {
          x: dir === "right" ? rootLayout.x + rootLayout.width : rootLayout.x,
          y: rootCenterY,
        };
        const toPoint = {
          x: dir === "right" ? kidLayout.x : kidLayout.x + kidLayout.width,
          y: kidLayout.y + kidLayout.height / 2,
        };
        edges.push({
          id: `${rootLayout.id}->${kidLayout.id}`,
          fromId: rootLayout.id,
          toId: kidLayout.id,
          color: kidLayout.resolvedColor,
          path: buildMindmapEdgePath(fromPoint, toPoint, mindmap.edgeStyle, "horizontal"),
          fromPoint,
          toPoint,
        });
        cursorY += kidSpan + gap;
      }
    }
  } else if (mindmap.layout === "balanced") {
    const rootLayout = placeNode(root.id, mindmap.x, mindmap.y, "root", root.branchColor);
    const kids = visibleChildren(root.id);
    const rightKids: string[] = [];
    const leftKids: string[] = [];

    kids.forEach((kidId, idx) => {
      const kidNode = byId.get(kidId)!;
      const side = resolveBalancedChildSide(kidNode, idx);
      if (side === "left") leftKids.push(kidId);
      else rightKids.push(kidId);
    });

    const rootCenterY = rootLayout.y + rootLayout.height / 2;

    const placeSideGroup = (sideKids: string[], dir: "right" | "left") => {
      if (sideKids.length === 0) return;
      const gap = ROOT_BRANCH_V_GAP;
      const totalH =
        sideKids.reduce((acc, cid) => acc + horizontalSubtreeHeight(cid), 0) +
        gap * (sideKids.length - 1);
      let cursorY = rootCenterY - totalH / 2;
      const childAnchorX =
        dir === "right" ? rootLayout.x + rootLayout.width + H_GAP : rootLayout.x - H_GAP;

      for (const kidId of sideKids) {
        const kidSpan = horizontalSubtreeHeight(kidId);
        const kidCenterY = cursorY + kidSpan / 2;
        const kidNode = byId.get(kidId)!;
        const branchColor = kidNode.branchColor ?? root.branchColor;
        placeHorizontalBranch(kidId, childAnchorX, kidCenterY, dir, branchColor);
        const kidLayout = nodeById.get(kidId)!;
        const fromPoint = {
          x: dir === "right" ? rootLayout.x + rootLayout.width : rootLayout.x,
          y: rootCenterY,
        };
        const toPoint = {
          x: dir === "right" ? kidLayout.x : kidLayout.x + kidLayout.width,
          y: kidLayout.y + kidLayout.height / 2,
        };
        edges.push({
          id: `${rootLayout.id}->${kidLayout.id}`,
          fromId: rootLayout.id,
          toId: kidLayout.id,
          color: kidLayout.resolvedColor,
          path: buildMindmapEdgePath(fromPoint, toPoint, mindmap.edgeStyle, "horizontal"),
          fromPoint,
          toPoint,
        });
        cursorY += kidSpan + gap;
      }
    };

    placeSideGroup(rightKids, "right");
    placeSideGroup(leftKids, "left");
  } else {
    // Top-down ("down") layout.
    const widthCache = new Map<string, number>();
    const subtreeWidth = (id: string): number => {
      const cached = widthCache.get(id);
      if (cached !== undefined) return cached;
      const size = getSize(id);
      const kids = visibleChildren(id);
      if (kids.length === 0) {
        widthCache.set(id, size.width);
        return size.width;
      }
      const total =
        kids.reduce((acc, cid) => acc + subtreeWidth(cid), 0) + DOWN_H_GAP * (kids.length - 1);
      const result = Math.max(size.width, total);
      widthCache.set(id, result);
      return result;
    };

    const placeDown = (id: string, centerX: number, y: number, inheritedColor?: string) => {
      const size = getSize(id);
      const isRoot = id === root.id;
      const placed = placeNode(
        id,
        centerX - size.width / 2,
        y,
        isRoot ? "root" : "down",
        inheritedColor,
      );
      const kids = visibleChildren(id);
      if (kids.length === 0) return;

      const totalW =
        kids.reduce((acc, cid) => acc + subtreeWidth(cid), 0) + DOWN_H_GAP * (kids.length - 1);
      let cursorX = centerX - totalW / 2;
      const childY = placed.y + placed.height + DOWN_V_GAP;

      for (const kidId of kids) {
        const kidSpan = subtreeWidth(kidId);
        const kidCenterX = cursorX + kidSpan / 2;
        const kidNode = byId.get(kidId)!;
        const branchColor = kidNode.branchColor ?? placed.node.branchColor ?? inheritedColor;
        placeDown(kidId, kidCenterX, childY, branchColor);
        const kidLayout = nodeById.get(kidId)!;
        const fromPoint = {
          x: placed.x + placed.width / 2,
          y: placed.y + placed.height,
        };
        const toPoint = {
          x: kidLayout.x + kidLayout.width / 2,
          y: kidLayout.y,
        };
        edges.push({
          id: `${placed.id}->${kidLayout.id}`,
          fromId: placed.id,
          toId: kidLayout.id,
          color: kidLayout.resolvedColor,
          path: buildMindmapEdgePath(fromPoint, toPoint, mindmap.edgeStyle, "vertical"),
          fromPoint,
          toPoint,
        });
        cursorX += kidSpan + DOWN_H_GAP;
      }
    };

    const rootSize = getSize(root.id);
    placeDown(root.id, mindmap.x + rootSize.width / 2, mindmap.y, root.branchColor);
  }

  const placedNodes = Array.from(nodeById.values());
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const node of placedNodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }

  const bounds: MindmapBounds =
    placedNodes.length === 0
      ? { minX: mindmap.x, minY: mindmap.y, maxX: mindmap.x, maxY: mindmap.y, width: 0, height: 0 }
      : {
          minX,
          minY,
          maxX,
          maxY,
          width: maxX - minX,
          height: maxY - minY,
        };

  return {
    mindmapId: mindmap.id,
    rootId: mindmap.rootId,
    layout: mindmap.layout,
    edgeStyle: mindmap.edgeStyle,
    nodes: placedNodes,
    nodeById,
    edges,
    bounds,
    hiddenIds,
    collapsedCountById,
    childrenByParent,
  };
}

function collectLayoutDescendants(
  childrenByParent: ReadonlyMap<string, string[]>,
  startId: string,
): Set<string> {
  const result = new Set<string>();
  const stack = [startId];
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

export function computeDropTarget({
  layout,
  draggedNodeId,
  point,
  allowDetach = false,
  detachMargin = 96,
}: {
  layout: ComputedMindmapLayout;
  draggedNodeId: string;
  point: { x: number; y: number };
  allowDetach?: boolean;
  detachMargin?: number;
}): MindmapDropTarget {
  if (draggedNodeId === layout.rootId) return null;
  if (!layout.nodeById.has(draggedNodeId)) return null;

  const excluded = collectLayoutDescendants(layout.childrenByParent, draggedNodeId);
  const isVertical = layout.layout === "down";

  const makeReorderForSibling = (
    sibling: MindmapNodeLayout,
    placeBefore: boolean,
  ): MindmapDropTarget => {
    const parentId = sibling.node.parentId;
    if (!parentId) return null;
    const allSiblings = (layout.childrenByParent.get(parentId) ?? [])
      .map((id) => layout.nodeById.get(id))
      .filter((item): item is MindmapNodeLayout => Boolean(item));

    const sideFilter: MindmapNodeSide | undefined =
      layout.layout === "balanced" && parentId === layout.rootId && (sibling.side === "left" || sibling.side === "right")
        ? sibling.side
        : undefined;

    const group = sideFilter
      ? allSiblings.filter((item) => item.side === sideFilter)
      : allSiblings;

    const groupIndex = group.findIndex((item) => item.id === sibling.id);
    if (groupIndex < 0) return null;

    // Determine global insert index among parent's ordered children list.
    const globalIndex = allSiblings.findIndex((item) => item.id === sibling.id);
    const insertIndex = placeBefore ? globalIndex : globalIndex + 1;

    if (isVertical) {
      const prev = placeBefore ? group[groupIndex - 1] : sibling;
      const next = placeBefore ? sibling : group[groupIndex + 1];
      const lineX =
        prev && next
          ? (prev.x + prev.width + next.x) / 2
          : placeBefore
            ? sibling.x - DOWN_H_GAP / 2
            : sibling.x + sibling.width + DOWN_H_GAP / 2;
      const topY = Math.min(prev?.y ?? sibling.y, next?.y ?? sibling.y) - 4;
      const botY = Math.max(
        prev ? prev.y + prev.height : sibling.y + sibling.height,
        next ? next.y + next.height : sibling.y + sibling.height,
      ) + 4;
      return {
        kind: "reorder",
        parentId,
        insertIndex,
        indicatorLine: { x1: lineX, y1: topY, x2: lineX, y2: botY },
      };
    }

    const prev = placeBefore ? group[groupIndex - 1] : sibling;
    const next = placeBefore ? sibling : group[groupIndex + 1];
    const gapHalf = parentId === layout.rootId ? ROOT_BRANCH_V_GAP / 2 : V_GAP / 2;
    const lineY =
      prev && next
        ? (prev.y + prev.height + next.y) / 2
        : placeBefore
          ? sibling.y - gapHalf
          : sibling.y + sibling.height + gapHalf;
    const x1 = Math.min(prev?.x ?? sibling.x, next?.x ?? sibling.x);
    const x2 = Math.max(
      prev ? prev.x + prev.width : sibling.x + sibling.width,
      next ? next.x + next.width : sibling.x + sibling.width,
    );
    return {
      kind: "reorder",
      parentId,
      insertIndex,
      ...(sideFilter ? { side: sideFilter } : {}),
      indicatorLine: { x1, y1: lineY, x2, y2: lineY },
    };
  };

  // 1. Direct hit against a visible non-excluded node.
  for (const candidate of layout.nodes) {
    if (excluded.has(candidate.id)) continue;
    const withinX = point.x >= candidate.x && point.x <= candidate.x + candidate.width;
    const withinY = point.y >= candidate.y && point.y <= candidate.y + candidate.height;
    if (!withinX || !withinY) continue;

    if (candidate.id === layout.rootId) {
      const side: MindmapNodeSide | undefined =
        layout.layout === "balanced"
          ? point.x < candidate.x + candidate.width / 2
            ? "left"
            : "right"
          : undefined;
      return {
        kind: "reparent",
        targetNodeId: candidate.id,
        ...(side ? { side } : {}),
      };
    }

    if (isVertical) {
      const relX = (point.x - candidate.x) / Math.max(1, candidate.width);
      if (relX < 0.22) return makeReorderForSibling(candidate, true);
      if (relX > 0.78) return makeReorderForSibling(candidate, false);
    } else {
      const relY = (point.y - candidate.y) / Math.max(1, candidate.height);
      if (relY < 0.24) return makeReorderForSibling(candidate, true);
      if (relY > 0.76) return makeReorderForSibling(candidate, false);
    }

    return {
      kind: "reparent",
      targetNodeId: candidate.id,
    };
  }

  // 2. Gap hit between / adjacent to siblings.
  let bestGapTarget: { dist: number; target: MindmapDropTarget } | null = null;
  for (const candidate of layout.nodes) {
    if (excluded.has(candidate.id) || !candidate.node.parentId) continue;
    if (isVertical) {
      const withinRow = point.y >= candidate.y - 16 && point.y <= candidate.y + candidate.height + 16;
      if (!withinRow) continue;
      const distBefore = Math.abs(point.x - (candidate.x - DOWN_H_GAP / 2));
      const distAfter = Math.abs(point.x - (candidate.x + candidate.width + DOWN_H_GAP / 2));
      if (distBefore <= 24 && (!bestGapTarget || distBefore < bestGapTarget.dist)) {
        const target = makeReorderForSibling(candidate, true);
        if (target) bestGapTarget = { dist: distBefore, target };
      }
      if (distAfter <= 24 && (!bestGapTarget || distAfter < bestGapTarget.dist)) {
        const target = makeReorderForSibling(candidate, false);
        if (target) bestGapTarget = { dist: distAfter, target };
      }
    } else {
      const withinCol = point.x >= candidate.x - 16 && point.x <= candidate.x + candidate.width + 16;
      if (!withinCol) continue;
      const gapHalf = candidate.node.parentId === layout.rootId ? ROOT_BRANCH_V_GAP / 2 : V_GAP / 2;
      const distBefore = Math.abs(point.y - (candidate.y - gapHalf));
      const distAfter = Math.abs(point.y - (candidate.y + candidate.height + gapHalf));
      if (distBefore <= 22 && (!bestGapTarget || distBefore < bestGapTarget.dist)) {
        const target = makeReorderForSibling(candidate, true);
        if (target) bestGapTarget = { dist: distBefore, target };
      }
      if (distAfter <= 22 && (!bestGapTarget || distAfter < bestGapTarget.dist)) {
        const target = makeReorderForSibling(candidate, false);
        if (target) bestGapTarget = { dist: distAfter, target };
      }
    }
  }
  if (bestGapTarget) return bestGapTarget.target;

  // 3. Detach if dragged far outside the mindmap's bounding box.
  if (allowDetach) {
    const outside =
      point.x < layout.bounds.minX - detachMargin ||
      point.x > layout.bounds.maxX + detachMargin ||
      point.y < layout.bounds.minY - detachMargin ||
      point.y > layout.bounds.maxY + detachMargin;
    if (outside) return { kind: "detach" };
  }

  return null;
}
