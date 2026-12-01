import assert from "node:assert/strict";
import test from "node:test";
import type { Snapshot } from "../../../entities/workspace";
import { readCanvasWorkspaceShortcut } from "../../../entities/workspace-shortcut.ts";
import {
  MAP_TILE_DEFAULT_HEIGHT,
  MAP_TILE_DEFAULT_WIDTH,
  syncMapCanvasSnapshot,
} from "./map-canvas-sync.ts";

function emptySnapshot(elements: unknown[] = []): Snapshot {
  return {
    format: "excalidraw",
    version: 1,
    data: { elements, appState: {}, files: {} },
  };
}

test("syncMapCanvasSnapshot auto-places root workspaces without overlapping and ignores children", () => {
  const { snapshot, changed } = syncMapCanvasSnapshot(emptySnapshot(), [
    { id: "root-a", parentId: null },
    { id: "child-1", parentId: "root-a" },
    { id: "root-b", parentId: null },
  ]);

  assert.equal(changed, true);
  const elements = snapshot.data.elements as Array<Record<string, unknown>>;
  assert.equal(elements.length, 2);
  assert.equal(readCanvasWorkspaceShortcut(elements[0])?.targetWorkspaceId, "root-a");
  assert.equal(readCanvasWorkspaceShortcut(elements[1])?.targetWorkspaceId, "root-b");
  assert.notEqual(elements[0].x, elements[1].x);
  assert.equal(elements[0].width, MAP_TILE_DEFAULT_WIDTH);
  assert.equal(elements[0].height, MAP_TILE_DEFAULT_HEIGHT);

  const secondPass = syncMapCanvasSnapshot(snapshot, [
    { id: "root-a", parentId: null },
    { id: "root-b", parentId: null },
  ]);
  assert.equal(secondPass.changed, false);
  assert.equal(secondPass.snapshot, snapshot);
});

test("syncMapCanvasSnapshot preserves dragged/resized tiles and user-drawn elements while pruning deleted roots", () => {
  const arrow = { id: "arrow-1", type: "arrow", x: 10, y: 10, width: 120, height: 20, isDeleted: false };
  const initial = syncMapCanvasSnapshot(emptySnapshot([arrow]), [
    { id: "root-a", parentId: null },
    { id: "root-b", parentId: null },
  ]).snapshot;

  const elements = (initial.data.elements as Array<Record<string, unknown>>).map((el) => (
    readCanvasWorkspaceShortcut(el)?.targetWorkspaceId === "root-a"
      ? { ...el, x: 520, y: 310, width: 420, height: 260 }
      : el
  ));

  const next = syncMapCanvasSnapshot(emptySnapshot(elements), [
    { id: "root-a", parentId: null },
    { id: "root-c", parentId: null },
  ]);

  assert.equal(next.changed, true);
  const nextElements = next.snapshot.data.elements as Array<Record<string, unknown>>;
  assert.equal(nextElements.length, 3);
  assert.equal(nextElements[0].id, "arrow-1");
  const tileA = nextElements.find((el) => readCanvasWorkspaceShortcut(el)?.targetWorkspaceId === "root-a");
  assert.equal(tileA?.x, 520);
  assert.equal(tileA?.y, 310);
  assert.equal(tileA?.width, 420);
  assert.equal(tileA?.height, 260);
  assert.equal(nextElements.some((el) => readCanvasWorkspaceShortcut(el)?.targetWorkspaceId === "root-b"), false);
  assert.equal(nextElements.some((el) => readCanvasWorkspaceShortcut(el)?.targetWorkspaceId === "root-c"), true);
});
