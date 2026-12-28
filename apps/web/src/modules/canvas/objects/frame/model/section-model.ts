import { readCanvasNoteReference } from "../../../../../entities/note.ts";
import { readCanvasWorkspaceShortcut } from "../../../../../entities/workspace-shortcut.ts";
import type { NativeMindmap } from "../../../../mindmap";

export type SectionBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SectionElementLike = {
  id: string;
  type?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  frameId?: string | null;
  name?: string | null;
  text?: string;
  customData?: unknown;
  startBinding?: unknown;
  endBinding?: unknown;
};

export type WorkspaceOutlineChild = {
  elementId: string;
  noteId?: string;
  label: string;
  kind: "note" | "shortcut" | "mindmap" | "object";
};

export type WorkspaceOutlineUngroupedItem = {
  elementId: string;
  noteId?: string;
  label: string;
  kind: "note" | "shortcut" | "mindmap";
};

export const SECTION_PARENT_FRAME_KEY = "notespaceParentFrameId";

export type WorkspaceOutlineSection = {
  elementId: string;
  label: string;
  children: WorkspaceOutlineChild[];
  childrenSections?: WorkspaceOutlineSection[];
};

export type WorkspaceOutlineTree = {
  sections: WorkspaceOutlineSection[];
  ungrouped: WorkspaceOutlineUngroupedItem[];
};

function isFrameType(element: { type?: string }): boolean {
  return element.type === "frame" || element.type === "magicframe";
}

export function readSectionParentFrameId(
  element: { customData?: unknown; isDeleted?: boolean } | null | undefined,
): string | null {
  if (!element || element.isDeleted) return null;
  const customData = element.customData;
  if (!customData || typeof customData !== "object") return null;
  const value = (customData as Record<string, unknown>)[SECTION_PARENT_FRAME_KEY];
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function withSectionParentFrameId(
  customData: unknown,
  parentFrameId: string | null,
): Record<string, unknown> | undefined {
  const base = customData && typeof customData === "object"
    ? { ...(customData as Record<string, unknown>) }
    : {};
  if (parentFrameId && parentFrameId.length > 0) {
    base[SECTION_PARENT_FRAME_KEY] = parentFrameId;
    return base;
  }
  delete base[SECTION_PARENT_FRAME_KEY];
  return Object.keys(base).length > 0 ? base : undefined;
}

export function wouldCreateSectionCycle(
  frameId: string,
  candidateParentId: string,
  frames: ReadonlyArray<Pick<SectionElementLike, "id" | "isDeleted" | "customData">>,
): boolean {
  if (frameId === candidateParentId) return true;
  const byId = new Map<string, Pick<SectionElementLike, "id" | "isDeleted" | "customData">>();
  for (const frame of frames) {
    if (!frame.isDeleted) byId.set(frame.id, frame);
  }
  const visited = new Set<string>([frameId]);
  let cursor: string | null = candidateParentId;
  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    const current = byId.get(cursor);
    if (!current) break;
    cursor = readSectionParentFrameId(current);
  }
  return false;
}

export function collectDescendantFrameIds(
  parentFrameIds: ReadonlySet<string>,
  elements: ReadonlyArray<Pick<SectionElementLike, "id" | "type" | "isDeleted" | "customData">>,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const el of elements) {
    if (el.isDeleted || !isFrameType(el)) continue;
    const parentId = readSectionParentFrameId(el);
    if (!parentId) continue;
    const list = childrenByParent.get(parentId);
    if (list) list.push(el.id);
    else childrenByParent.set(parentId, [el.id]);
  }
  const descendants = new Set<string>();
  const queue = Array.from(parentFrameIds);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (parentFrameIds.has(childId) || descendants.has(childId)) continue;
      descendants.add(childId);
      queue.push(childId);
    }
  }
  return descendants;
}

export function collectNestedSectionCascadeIds(
  movedFrameIds: ReadonlySet<string>,
  elements: ReadonlyArray<Pick<SectionElementLike, "id" | "type" | "isDeleted" | "frameId" | "customData">>,
): Set<string> {
  const descendantFrames = collectDescendantFrameIds(movedFrameIds, elements);
  if (descendantFrames.size === 0) return new Set();
  const cascade = new Set<string>(descendantFrames);
  for (const el of elements) {
    if (el.isDeleted || isFrameType(el)) continue;
    if (el.frameId && descendantFrames.has(el.frameId)) {
      cascade.add(el.id);
    }
  }
  return cascade;
}

/**
 * Computes translation deltas for nested child sections (and their members) whose parent section
 * moved during a drag, skipping any element that Excalidraw already translated by itself.
 */
export function computeNestedSectionCascadeDeltas(
  elements: readonly SectionElementLike[],
  preDragPositions: ReadonlyMap<string, { x: number; y: number }>,
): Map<string, { dx: number; dy: number }> {
  const deltas = new Map<string, { dx: number; dy: number }>();
  const movedFrames: Array<{ id: string; dx: number; dy: number }> = [];

  for (const el of elements) {
    if (el.isDeleted || !isFrameType(el)) continue;
    const prev = preDragPositions.get(el.id);
    if (!prev) continue;
    const dx = el.x - prev.x;
    const dy = el.y - prev.y;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      movedFrames.push({ id: el.id, dx, dy });
    }
  }

  if (movedFrames.length === 0) return deltas;

  const movedFrameIdSet = new Set(movedFrames.map((item) => item.id));
  const byId = new Map<string, SectionElementLike>();
  for (const el of elements) {
    if (!el.isDeleted) byId.set(el.id, el);
  }

  // Only cascade from top-most moved frames so a nested frame selected alongside its parent does not double-apply.
  const topMovedFrames = movedFrames.filter((item) => {
    const visited = new Set<string>([item.id]);
    let cursor = readSectionParentFrameId(byId.get(item.id));
    while (cursor && !visited.has(cursor)) {
      if (movedFrameIdSet.has(cursor)) return false;
      visited.add(cursor);
      cursor = readSectionParentFrameId(byId.get(cursor));
    }
    return true;
  });

  for (const frame of topMovedFrames) {
    const cascadeIds = collectNestedSectionCascadeIds(new Set([frame.id]), elements);
    for (const id of cascadeIds) {
      if (deltas.has(id)) continue;
      const el = byId.get(id);
      const prev = preDragPositions.get(id);
      if (!el || !prev) continue;
      // Skip if this descendant already moved during the same drag (e.g. multi-selected with parent).
      if (Math.abs(el.x - prev.x) > 1 || Math.abs(el.y - prev.y) > 1) continue;
      deltas.set(id, { dx: frame.dx, dy: frame.dy });
    }
  }

  return deltas;
}

function normalizedBox(element: { x: number; y: number; width: number; height: number }) {
  const x1 = Math.min(element.x, element.x + element.width);
  const x2 = Math.max(element.x, element.x + element.width);
  const y1 = Math.min(element.y, element.y + element.height);
  const y2 = Math.max(element.y, element.y + element.height);
  return { x1, y1, x2, y2 };
}

export function computeSectionBoundsAroundElements(
  elements: ReadonlyArray<Pick<SectionElementLike, "x" | "y" | "width" | "height" | "isDeleted">>,
  padding = 32,
): SectionBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let count = 0;

  for (const element of elements) {
    if (element.isDeleted) continue;
    const { x1, y1, x2, y2 } = normalizedBox(element);
    minX = Math.min(minX, x1);
    minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2);
    maxY = Math.max(maxY, y2);
    count += 1;
  }

  if (count === 0) return null;
  return {
    x: minX - padding,
    y: minY - padding,
    width: maxX - minX + padding * 2,
    height: maxY - minY + padding * 2,
  };
}

export function isElementContainedInFrame(
  element: Pick<SectionElementLike, "id" | "x" | "y" | "width" | "height" | "isDeleted">,
  frame: Pick<SectionElementLike, "id" | "x" | "y" | "width" | "height" | "isDeleted">,
): boolean {
  if (element.isDeleted || frame.isDeleted || element.id === frame.id) return false;
  const frameBox = normalizedBox(frame);
  const centerX = element.x + element.width / 2;
  const centerY = element.y + element.height / 2;
  return (
    centerX >= frameBox.x1
    && centerX <= frameBox.x2
    && centerY >= frameBox.y1
    && centerY <= frameBox.y2
  );
}

export function findDeepestContainingFrame<
  T extends Pick<SectionElementLike, "id" | "x" | "y" | "width" | "height" | "isDeleted"> & { customData?: unknown },
>(
  element: Pick<SectionElementLike, "id" | "x" | "y" | "width" | "height" | "isDeleted"> & { type?: string },
  frames: readonly T[],
): T | null {
  let best: T | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  const elementIsFrame = isFrameType(element);
  const elementArea = Math.abs(element.width * element.height);

  for (const frame of frames) {
    if (!isElementContainedInFrame(element, frame)) continue;
    const area = Math.abs(frame.width * frame.height);
    if (elementIsFrame) {
      if (area <= elementArea) continue;
      if (wouldCreateSectionCycle(element.id, frame.id, frames)) continue;
    }
    if (
      best === null
      || area < bestArea
      || (area === bestArea && frame.id.localeCompare(best.id) < 0)
    ) {
      best = frame;
      bestArea = area;
    }
  }

  return best;
}

/**
 * Expands containing sections (and any ancestor nested sections) so that every triggered element
 * fits comfortably inside with `padding` margin. Only grows bounds (never shrinks).
 */
export function computeAutoGrownSectionUpdates(
  elements: readonly SectionElementLike[],
  triggerElementIds: readonly string[],
  padding = 28,
): Map<string, SectionBounds> {
  const updates = new Map<string, SectionBounds>();
  if (triggerElementIds.length === 0) return updates;

  const liveFrames = new Map<string, SectionElementLike>();
  const workingBounds = new Map<string, SectionBounds>();
  const byId = new Map<string, SectionElementLike>();

  for (const el of elements) {
    if (el.isDeleted) continue;
    byId.set(el.id, el);
    if (isFrameType(el)) {
      liveFrames.set(el.id, el);
      const box = normalizedBox(el);
      workingBounds.set(el.id, {
        x: box.x1,
        y: box.y1,
        width: box.x2 - box.x1,
        height: box.y2 - box.y1,
      });
    }
  }

  if (liveFrames.size === 0) return updates;

  type QueueItem = {
    childBox: { x1: number; y1: number; x2: number; y2: number };
    parentFrameId: string;
    visited: Set<string>;
  };

  const queue: QueueItem[] = [];
  for (const id of triggerElementIds) {
    const el = byId.get(id);
    if (!el) continue;
    const parentFrameId = isFrameType(el)
      ? readSectionParentFrameId(el)
      : (el.frameId ?? null);
    if (!parentFrameId || !liveFrames.has(parentFrameId) || parentFrameId === el.id) continue;
    queue.push({
      childBox: normalizedBox(el),
      parentFrameId,
      visited: new Set([el.id]),
    });
  }

  while (queue.length > 0) {
    const item = queue.shift()!;
    if (item.visited.has(item.parentFrameId)) continue;
    const frameBounds = workingBounds.get(item.parentFrameId);
    const frameEl = liveFrames.get(item.parentFrameId);
    if (!frameBounds || !frameEl) continue;

    const frameX1 = frameBounds.x;
    const frameY1 = frameBounds.y;
    const frameX2 = frameBounds.x + frameBounds.width;
    const frameY2 = frameBounds.y + frameBounds.height;

    const nextX1 = Math.min(frameX1, item.childBox.x1 - padding);
    const nextY1 = Math.min(frameY1, item.childBox.y1 - padding);
    const nextX2 = Math.max(frameX2, item.childBox.x2 + padding);
    const nextY2 = Math.max(frameY2, item.childBox.y2 + padding);

    if (
      nextX1 < frameX1 - 0.5
      || nextY1 < frameY1 - 0.5
      || nextX2 > frameX2 + 0.5
      || nextY2 > frameY2 + 0.5
    ) {
      const nextBounds: SectionBounds = {
        x: nextX1,
        y: nextY1,
        width: nextX2 - nextX1,
        height: nextY2 - nextY1,
      };
      workingBounds.set(item.parentFrameId, nextBounds);
      updates.set(item.parentFrameId, nextBounds);

      const ancestorId = readSectionParentFrameId(frameEl);
      if (ancestorId && liveFrames.has(ancestorId) && !item.visited.has(ancestorId)) {
        const nextVisited = new Set(item.visited);
        nextVisited.add(item.parentFrameId);
        queue.push({
          childBox: { x1: nextX1, y1: nextY1, x2: nextX2, y2: nextY2 },
          parentFrameId: ancestorId,
          visited: nextVisited,
        });
      }
    }
  }

  return updates;
}

export function computeFitSectionBounds(
  frame: Pick<SectionElementLike, "x" | "y" | "width" | "height">,
  members: ReadonlyArray<Pick<SectionElementLike, "x" | "y" | "width" | "height" | "isDeleted">>,
  padding = 28,
): SectionBounds {
  const computed = computeSectionBoundsAroundElements(members, padding);
  if (!computed) {
    return {
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
    };
  }
  return computed;
}

export function computeTidySectionLayout(
  frame: Pick<SectionElementLike, "x" | "y" | "width" | "height">,
  members: ReadonlyArray<Pick<SectionElementLike, "id" | "x" | "y" | "width" | "height" | "isDeleted" | "startBinding" | "endBinding">>,
  gap = 16,
  padding = 28,
): Array<{ id: string; x: number; y: number }> {
  const liveMembers = members
    // A bound connector is not a block to arrange: it follows the objects it connects.
    .filter((member) => !member.isDeleted && !member.startBinding && !member.endBinding)
    .slice()
    .sort((a, b) => {
      const rowDelta = Math.round(a.y / 24) - Math.round(b.y / 24);
      if (rowDelta !== 0) return rowDelta;
      if (a.x !== b.x) return a.x - b.x;
      return a.id.localeCompare(b.id);
    });

  if (liveMembers.length === 0) return [];

  const maxMemberWidth = liveMembers.reduce((max, member) => Math.max(max, member.width), 0);
  const innerWidth = Math.max(frame.width - padding * 2, maxMemberWidth);
  const startX = frame.x + padding;
  let cursorX = startX;
  let cursorY = frame.y + padding;
  let rowHeight = 0;

  return liveMembers.map((member) => {
    if (cursorX > startX && cursorX + member.width > startX + innerWidth) {
      cursorX = startX;
      cursorY += rowHeight + gap;
      rowHeight = 0;
    }
    const placement = { id: member.id, x: cursorX, y: cursorY };
    cursorX += member.width + gap;
    rowHeight = Math.max(rowHeight, member.height);
    return placement;
  });
}

export function buildWorkspaceOutlineTree(
  elements: readonly SectionElementLike[],
  readNoteLabel: (noteId: string) => string | undefined,
  readWorkspaceTitle: (workspaceId: string) => string | undefined,
  mindmaps: readonly NativeMindmap[] = [],
): WorkspaceOutlineTree {
  const allSections: WorkspaceOutlineSection[] = [];
  const sectionById = new Map<string, WorkspaceOutlineSection>();
  const parentFrameById = new Map<string, string | null>();
  const ungrouped: WorkspaceOutlineUngroupedItem[] = [];

  for (const element of elements) {
    if (element.isDeleted || !isFrameType(element)) continue;
    const section: WorkspaceOutlineSection = {
      elementId: element.id,
      label: element.name?.trim() || "Untitled section",
      children: [],
    };
    allSections.push(section);
    sectionById.set(element.id, section);
    parentFrameById.set(element.id, readSectionParentFrameId(element));
  }

  // Link nested child sections into their live parent section (cycle-safe).
  const rootSections: WorkspaceOutlineSection[] = [];
  for (const section of allSections) {
    const parentId = parentFrameById.get(section.elementId) ?? null;
    const hasValidParent = Boolean(parentId && parentId !== section.elementId && sectionById.has(parentId));
    let cyclic = false;
    if (hasValidParent && parentId) {
      const visited = new Set<string>([section.elementId]);
      let cursor: string | null = parentId;
      while (cursor) {
        if (visited.has(cursor)) {
          cyclic = true;
          break;
        }
        visited.add(cursor);
        cursor = parentFrameById.get(cursor) ?? null;
      }
    }
    if (hasValidParent && !cyclic && parentId) {
      const parent = sectionById.get(parentId)!;
      if (!parent.childrenSections) parent.childrenSections = [];
      parent.childrenSections.push(section);
    } else {
      rootSections.push(section);
    }
  }

  for (const element of elements) {
    if (element.isDeleted || isFrameType(element)) continue;

    const noteRef = readCanvasNoteReference(element);
    const shortcutRef = noteRef ? null : readCanvasWorkspaceShortcut(element);

    let child: WorkspaceOutlineChild;
    if (noteRef) {
      child = {
        elementId: element.id,
        noteId: noteRef.noteId,
        label: readNoteLabel(noteRef.noteId)?.trim() || "Untitled note",
        kind: "note",
      };
    } else if (shortcutRef) {
      child = {
        elementId: element.id,
        label: readWorkspaceTitle(shortcutRef.targetWorkspaceId)?.trim() || "Unavailable workspace",
        kind: "shortcut",
      };
    } else {
      child = {
        elementId: element.id,
        label: element.text?.trim() || element.type || "Object",
        kind: "object",
      };
    }

    const parentSection = element.frameId ? sectionById.get(element.frameId) : undefined;
    if (parentSection) {
      parentSection.children.push(child);
    } else if (child.kind === "note" || child.kind === "shortcut") {
      ungrouped.push({
        elementId: child.elementId,
        ...(child.noteId ? { noteId: child.noteId } : {}),
        label: child.label,
        kind: child.kind,
      });
    }
  }

  for (const mm of mindmaps) {
    const rootNode = mm.nodes.find((node) => node.id === mm.rootId);
    const label =
      rootNode?.text.trim()
      || (rootNode?.noteId ? readNoteLabel(rootNode.noteId)?.trim() : "")
      || "Mindmap";
    ungrouped.push({
      elementId: `mindmap:${mm.id}`,
      ...(rootNode?.noteId ? { noteId: rootNode.noteId } : {}),
      label,
      kind: "mindmap",
    });
  }

  return { sections: rootSections, ungrouped };
}
