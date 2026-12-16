import {
  isMindmapLayoutDirection,
  normalizeBranchColor,
  type MindmapLayoutDirection,
  type NativeMindmap,
  type NativeMindmapNode,
} from "./mindmap-types.ts";

const LEGACY_MINDMAP_KEY = "notespaceMindmap";
const LEGACY_MINDMAP_EDGE_KEY = "notespaceMindmapEdge";
const LEGACY_NOTE_KEY = "notespaceNote";

type LegacyNodeRecord = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  strokeColor?: string;
  mindmapId: string;
  parentId: string | null;
  label?: string;
  collapsed?: boolean;
  layout?: MindmapLayoutDirection;
  branchColor?: string;
  order: number;
  noteId?: string;
};

export type LegacyMindmapMigrationResult = {
  mindmaps: NativeMindmap[];
  migratedElementIds: Set<string>;
  migratedCount: number;
};

function readObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function readLegacyNoteId(customData: Record<string, unknown> | null): string | undefined {
  const noteRef = readObject(customData?.[LEGACY_NOTE_KEY]);
  if (!noteRef) return undefined;
  const noteId = typeof noteRef.noteId === "string" ? noteRef.noteId.trim() : "";
  return noteId.length > 0 ? noteId : undefined;
}

function readLegacyNode(element: Record<string, unknown>): LegacyNodeRecord | null {
  if (element.isDeleted === true) return null;
  const id = typeof element.id === "string" ? element.id.trim() : "";
  if (!id) return null;
  const customData = readObject(element.customData);
  const rawMeta = readObject(customData?.[LEGACY_MINDMAP_KEY]);
  if (!rawMeta || rawMeta.version !== 1) return null;
  const mindmapId = typeof rawMeta.mindmapId === "string" ? rawMeta.mindmapId.trim() : "";
  if (!mindmapId) return null;

  const parentId =
    typeof rawMeta.parentId === "string" && rawMeta.parentId.trim().length > 0
      ? rawMeta.parentId.trim()
      : null;
  const label = typeof rawMeta.label === "string" ? rawMeta.label : undefined;
  const collapsed = rawMeta.collapsed === true ? true : undefined;
  const layout = isMindmapLayoutDirection(rawMeta.layout) ? rawMeta.layout : undefined;
  const rawBranchColor =
    typeof rawMeta.branchColor === "string"
      ? rawMeta.branchColor
      : typeof element.strokeColor === "string"
        ? element.strokeColor
        : undefined;
  const branchColor = normalizeBranchColor(rawBranchColor);
  const order =
    typeof rawMeta.order === "number" && Number.isFinite(rawMeta.order) ? rawMeta.order : 0;
  const x = typeof element.x === "number" && Number.isFinite(element.x) ? element.x : 0;
  const y = typeof element.y === "number" && Number.isFinite(element.y) ? element.y : 0;
  const width =
    typeof element.width === "number" && Number.isFinite(element.width) ? element.width : 160;
  const height =
    typeof element.height === "number" && Number.isFinite(element.height) ? element.height : 48;
  const strokeColor =
    typeof element.strokeColor === "string" ? element.strokeColor : undefined;
  const noteId = readLegacyNoteId(customData);

  return {
    id,
    x,
    y,
    width,
    height,
    strokeColor,
    mindmapId,
    parentId,
    label,
    collapsed,
    layout,
    branchColor,
    order,
    noteId,
  };
}

function readLegacyEdgeMindmapId(element: Record<string, unknown>): { id: string; mindmapId: string } | null {
  const id = typeof element.id === "string" ? element.id.trim() : "";
  if (!id) return null;
  const customData = readObject(element.customData);
  const edgeMeta = readObject(customData?.[LEGACY_MINDMAP_EDGE_KEY]);
  if (!edgeMeta || edgeMeta.version !== 1) return null;
  const mindmapId = typeof edgeMeta.mindmapId === "string" ? edgeMeta.mindmapId.trim() : "";
  if (!mindmapId) return null;
  return { id, mindmapId };
}

export function migrateLegacyExcalidrawMindmaps(
  rawElements: readonly Record<string, unknown>[],
  existingMindmaps: readonly NativeMindmap[] = [],
): LegacyMindmapMigrationResult {
  const existingIds = new Set(existingMindmaps.map((m) => m.id));
  const migratedElementIds = new Set<string>();

  // Index bound text elements by containerId so legacy Excalidraw shape text is recovered.
  const boundTextByContainerId = new Map<string, { id: string; text: string }>();
  for (const el of rawElements) {
    if (el.isDeleted === true) continue;
    if (el.type !== "text") continue;
    const id = typeof el.id === "string" ? el.id.trim() : "";
    const containerId = typeof el.containerId === "string" ? el.containerId.trim() : "";
    if (!id || !containerId) continue;
    const text = typeof el.text === "string" ? el.text : "";
    boundTextByContainerId.set(containerId, { id, text });
  }

  // Group legacy mindmap nodes by mindmapId.
  const groups = new Map<string, LegacyNodeRecord[]>();
  const edgeIdsByMindmapId = new Map<string, string[]>();

  for (const el of rawElements) {
    const edge = readLegacyEdgeMindmapId(el);
    if (edge) {
      const list = edgeIdsByMindmapId.get(edge.mindmapId) ?? [];
      list.push(edge.id);
      edgeIdsByMindmapId.set(edge.mindmapId, list);
      continue;
    }

    const legacyNode = readLegacyNode(el);
    if (!legacyNode) continue;
    const list = groups.get(legacyNode.mindmapId) ?? [];
    list.push(legacyNode);
    groups.set(legacyNode.mindmapId, list);
  }

  // Also sweep any lingering legacy edge elements belonging to already-migrated mindmaps.
  for (const [mmId, edgeIds] of edgeIdsByMindmapId.entries()) {
    if (existingIds.has(mmId) || groups.has(mmId)) {
      for (const edgeId of edgeIds) migratedElementIds.add(edgeId);
    }
  }

  const newlyMigrated: NativeMindmap[] = [];

  for (const [mindmapId, legacyNodes] of groups.entries()) {
    for (const ln of legacyNodes) {
      migratedElementIds.add(ln.id);
      const boundText = boundTextByContainerId.get(ln.id);
      if (boundText) migratedElementIds.add(boundText.id);
    }

    if (existingIds.has(mindmapId)) {
      continue;
    }

    const byId = new Map(legacyNodes.map((n) => [n.id, n]));
    const rootCandidates = legacyNodes
      .filter((n) => n.parentId === null || !byId.has(n.parentId))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const root =
      rootCandidates[0] ??
      [...legacyNodes].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))[0]!;

    // Build parent map with cycle & orphan recovery.
    const parentById = new Map<string, string | null>();
    for (const ln of legacyNodes) {
      if (ln.id === root.id) {
        parentById.set(ln.id, null);
      } else if (!ln.parentId || ln.parentId === ln.id || !byId.has(ln.parentId)) {
        parentById.set(ln.id, root.id);
      } else {
        parentById.set(ln.id, ln.parentId);
      }
    }

    for (const ln of legacyNodes) {
      if (ln.id === root.id) continue;
      const seen = new Set<string>([ln.id]);
      let cursor = parentById.get(ln.id) ?? null;
      while (cursor && cursor !== root.id) {
        if (seen.has(cursor)) {
          parentById.set(ln.id, root.id);
          break;
        }
        seen.add(cursor);
        cursor = parentById.get(cursor) ?? null;
      }
    }

    // Group siblings to normalize deterministic order.
    const siblingOrderById = new Map<string, number>();
    const childrenByParent = new Map<string, LegacyNodeRecord[]>();
    for (const ln of legacyNodes) {
      const parentId = parentById.get(ln.id);
      if (!parentId) {
        siblingOrderById.set(ln.id, 0);
        continue;
      }
      const list = childrenByParent.get(parentId) ?? [];
      list.push(ln);
      childrenByParent.set(parentId, list);
    }
    for (const siblings of childrenByParent.values()) {
      siblings.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
      siblings.forEach((sib, idx) => siblingOrderById.set(sib.id, idx));
    }

    const nodes: NativeMindmapNode[] = legacyNodes.map((ln) => {
      const isRoot = ln.id === root.id;
      const boundText = boundTextByContainerId.get(ln.id)?.text.trim();
      const labelText = ln.label?.trim();
      const text = labelText || boundText || (ln.noteId ? "" : isRoot ? "Central Topic" : "Topic");
      return {
        id: ln.id,
        parentId: parentById.get(ln.id) ?? null,
        text,
        order: siblingOrderById.get(ln.id) ?? ln.order,
        ...(ln.collapsed ? { collapsed: true } : {}),
        ...(ln.branchColor ? { branchColor: ln.branchColor } : {}),
        ...(ln.noteId ? { noteId: ln.noteId } : {}),
      };
    });

    const layout: MindmapLayoutDirection = root.layout ?? "right";
    newlyMigrated.push({
      id: mindmapId,
      version: 1,
      rootId: root.id,
      x: root.x,
      y: root.y,
      layout,
      edgeStyle: "bezier",
      nodes,
    });
  }

  return {
    mindmaps: [...existingMindmaps, ...newlyMigrated],
    migratedElementIds,
    migratedCount: newlyMigrated.length,
  };
}
