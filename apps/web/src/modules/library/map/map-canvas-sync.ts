import type { Snapshot, WorkspaceSummary } from "../../../entities/workspace";
import {
  readCanvasWorkspaceShortcut,
  withCanvasWorkspaceShortcut,
} from "../../../entities/workspace-shortcut.ts";

export const MAP_TILE_DEFAULT_WIDTH = 240;
export const MAP_TILE_DEFAULT_HEIGHT = 240;
export const MAP_TILE_GAP_X = 48;
export const MAP_TILE_GAP_Y = 44;
export const MAP_TILE_COLUMNS = 3;
export const MAP_TILE_START_X = 80;
export const MAP_TILE_START_Y = 88;
const SLOT_PADDING = 20;

type RawElement = Record<string, unknown> & {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  isDeleted?: boolean;
  customData?: unknown;
};

function stableHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash >>> 0) || 1;
}

function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  padding = SLOT_PADDING,
): boolean {
  return (
    a.x < b.x + b.width + padding &&
    a.x + a.width + padding > b.x &&
    a.y < b.y + b.height + padding &&
    a.y + a.height + padding > b.y
  );
}

function findNextFreeSlot(
  occupied: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
): { x: number; y: number } {
  const strideX = MAP_TILE_DEFAULT_WIDTH + MAP_TILE_GAP_X;
  const strideY = MAP_TILE_DEFAULT_HEIGHT + MAP_TILE_GAP_Y;
  for (let index = 0; index < occupied.length + 64; index += 1) {
    const col = index % MAP_TILE_COLUMNS;
    const row = Math.floor(index / MAP_TILE_COLUMNS);
    const candidate = {
      x: MAP_TILE_START_X + col * strideX,
      y: MAP_TILE_START_Y + row * strideY,
      width: MAP_TILE_DEFAULT_WIDTH,
      height: MAP_TILE_DEFAULT_HEIGHT,
    };
    if (!occupied.some((box) => boxesOverlap(candidate, box))) {
      return { x: candidate.x, y: candidate.y };
    }
  }
  return {
    x: MAP_TILE_START_X,
    y: MAP_TILE_START_Y + occupied.length * strideY,
  };
}

export function createMapWorkspaceElement(workspaceId: string, x: number, y: number): RawElement {
  const seed = stableHash(`map-tile:${workspaceId}`);
  return {
    id: `map-ws-${workspaceId}`,
    type: "rectangle",
    x,
    y,
    width: MAP_TILE_DEFAULT_WIDTH,
    height: MAP_TILE_DEFAULT_HEIGHT,
    angle: 0,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: { type: 3 },
    seed,
    version: 1,
    versionNonce: stableHash(`nonce:${workspaceId}`),
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    customData: withCanvasWorkspaceShortcut(undefined, { targetWorkspaceId: workspaceId }),
  };
}

/**
 * Reconciles the Map Excalidraw scene with the authoritative list of root
 * workspaces:
 * - preserves all user-drawn Excalidraw elements (arrows, shapes, sections, text);
 * - preserves user-dragged/resized geometry for existing root workspace tiles;
 * - auto-places newly added root workspaces into free grid slots;
 * - removes stale workspace tiles that were deleted or reparented under a parent.
 */
export function syncMapCanvasSnapshot(
  snapshot: Snapshot,
  rootWorkspaces: readonly Pick<WorkspaceSummary, "id" | "parentId">[],
): { snapshot: Snapshot; changed: boolean } {
  const rawElements = Array.isArray(snapshot.data.elements)
    ? (snapshot.data.elements as RawElement[])
    : [];
  const rootIds = new Set(
    rootWorkspaces.filter((workspace) => workspace.parentId === null).map((workspace) => workspace.id),
  );

  let changed = false;
  const seenRootIds = new Set<string>();
  const kept: RawElement[] = [];

  for (const element of rawElements) {
    const shortcut = readCanvasWorkspaceShortcut(element);
    if (!shortcut) {
      kept.push(element);
      continue;
    }
    if (!rootIds.has(shortcut.targetWorkspaceId) || seenRootIds.has(shortcut.targetWorkspaceId)) {
      changed = true;
      continue;
    }
    seenRootIds.add(shortcut.targetWorkspaceId);
    kept.push(element);
  }

  const occupied = kept
    .filter((element) => !element.isDeleted && typeof element.x === "number" && typeof element.y === "number")
    .map((element) => ({
      x: Number(element.x ?? 0),
      y: Number(element.y ?? 0),
      width: Math.max(40, Number(element.width ?? MAP_TILE_DEFAULT_WIDTH)),
      height: Math.max(40, Number(element.height ?? MAP_TILE_DEFAULT_HEIGHT)),
    }));

  for (const workspace of rootWorkspaces) {
    if (workspace.parentId !== null || seenRootIds.has(workspace.id)) continue;
    const slot = findNextFreeSlot(occupied);
    const created = createMapWorkspaceElement(workspace.id, slot.x, slot.y);
    kept.push(created);
    occupied.push({
      x: slot.x,
      y: slot.y,
      width: MAP_TILE_DEFAULT_WIDTH,
      height: MAP_TILE_DEFAULT_HEIGHT,
    });
    seenRootIds.add(workspace.id);
    changed = true;
  }

  if (!changed) {
    return { snapshot, changed: false };
  }

  return {
    changed: true,
    snapshot: {
      ...snapshot,
      data: {
        ...snapshot.data,
        elements: kept,
      },
    },
  };
}
