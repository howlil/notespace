import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceContent, Snapshot } from "../../../entities/workspace";
import {
  acknowledgeCanvasSnapshot,
  advanceCanvasVersion,
  applyCanvasSnapshot,
  hasUnpersistedCanvasEdits,
  isStaleWorkspaceCanvasVersion,
  sameCanvasSnapshot,
} from "./workspace-session-state.ts";
import { Autosave } from "./autosave.ts";
import { APIError } from "../../../platform/api/client.ts";
import { saveWorkspaceCanvasWith } from "./granular-save-core.ts";

const canvasA: Snapshot = { format: "excalidraw", version: 1, data: { elements: [], appState: {}, files: {} } };
const canvasB: Snapshot = { format: "excalidraw", version: 1, data: { elements: [{ id: "shape-1" }], appState: {}, files: {} } };

function content(): WorkspaceContent {
  return {
    title: "Workspace",
    canvas: canvasA,
  };
}

test("canvas transition changes only the authored canvas", () => {
  const before = content();
  const after = applyCanvasSnapshot(before, canvasB);
  assert.deepEqual(after.canvas, canvasB);
  assert.equal(after.title, before.title);
});

test("stale Workspace payloads cannot replace a newer Canvas acknowledgement", () => {
  assert.equal(isStaleWorkspaceCanvasVersion(3, 2), true);
  assert.equal(isStaleWorkspaceCanvasVersion(3, 3), false);
  assert.equal(isStaleWorkspaceCanvasVersion(3, 4), false);
});

test("acknowledgement preserves newer local edits and adopts remote elements", () => {
  const before = content();
  before.canvas = { ...canvasA, data: { elements: [{ id: "local", version: 3, versionNonce: 1, x: 30 }] } };
  const saved = { ...canvasA, data: { elements: [{ id: "local", version: 2, x: 20 }, { id: "remote", version: 1 }] } };
  const after = acknowledgeCanvasSnapshot(before, saved);
  assert.deepEqual(after.canvas.data.elements, [(before.canvas.data.elements as unknown[])[0], saved.data.elements[1]]);
  assert.equal(after.title, before.title);
});

test("conflict acknowledgement rebases queued edits so the next save keeps remote objects", async () => {
  let current = content();
  current.canvas = canvasB;
  let stored: { canvas: Snapshot; version: number; updatedAt: string } = {
    canvas: { ...canvasA, data: { elements: [{ id: "remote", version: 1 }] } }, version: 2, updatedAt: "",
  };
  let first = true;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const saver = new Autosave<Snapshot>(1, async (snapshot, version) => {
    const saved = await saveWorkspaceCanvasWith({
      getCanvas: async () => stored,
      updateCanvas: async (_id, canvas, expectedVersion) => {
        if (expectedVersion !== stored.version) throw new APIError(409, "conflict");
        if (first) { first = false; await wait; }
        stored = { canvas, version: expectedVersion + 1, updatedAt: "" };
        return stored;
      },
      publishConflict: () => assert.fail("independent edits must merge"),
    }, "workspace", snapshot, version);
    current = acknowledgeCanvasSnapshot(current, saved.canvas);
    saver.replacePending(current.canvas);
    return saved;
  });
  saver.schedule(current.canvas);
  const saving = saver.flush();
  current = applyCanvasSnapshot(current, { ...canvasA, data: { elements: [{ id: "shape-1", version: 2, x: 50 }] } });
  saver.schedule(current.canvas);
  release();
  await saving;
  const elements = stored.canvas.data.elements as Array<{ id: string; x?: number }>;
  assert.deepEqual(elements.map((element) => element.id).sort(), ["remote", "shape-1"]);
  assert.equal(elements.find((element) => element.id === "shape-1")?.x, 50);
  assert.equal(saver.dirty, false);
});

test("advanceCanvasVersion is monotonic and never regresses to a stale version", () => {
  assert.equal(advanceCanvasVersion(5, 3), 5);
  assert.equal(advanceCanvasVersion(5, 5), 5);
  assert.equal(advanceCanvasVersion(5, 6), 6);
});

test("hasUnpersistedCanvasEdits ignores object key ordering and undefined keys while catching real edits", () => {
  const localOrder: Snapshot = {
    format: "excalidraw",
    version: 1,
    data: {
      elements: [{ id: "note-1", type: "rectangle", version: 2, versionNonce: 10, x: 100 }],
      appState: { viewBackgroundColor: "#fff", gridModeEnabled: false, objectsSnapModeEnabled: undefined },
      files: {},
    },
  };
  const serverSortedOrder: Snapshot = {
    format: "excalidraw",
    version: 1,
    data: {
      appState: { gridModeEnabled: false, viewBackgroundColor: "#fff" },
      elements: [{ version: 2, versionNonce: 10, x: 100, type: "rectangle", id: "note-1" }],
      files: {},
    },
  };

  assert.equal(sameCanvasSnapshot(localOrder, serverSortedOrder), true);
  assert.equal(hasUnpersistedCanvasEdits(localOrder, serverSortedOrder), false);

  const editedLocal: Snapshot = {
    ...localOrder,
    data: {
      ...localOrder.data,
      elements: [{ id: "note-1", type: "rectangle", version: 3, versionNonce: 11, x: 140 }],
    },
  };
  assert.equal(hasUnpersistedCanvasEdits(editedLocal, serverSortedOrder), true);
});

test("external acknowledgement rebases queued pending snapshot during an active save without losing version bump", async () => {
  const persisted: Array<{ snapshot: Snapshot; version: number }> = [];
  let releaseFirst!: () => void;
  const waitFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });

  const saver = new Autosave<Snapshot>(1, async (snapshot, version) => {
    persisted.push({ snapshot, version });
    if (persisted.length === 1) {
      await waitFirst;
      return { version: 2 };
    }
    return { version: version + 1 };
  }, 60_000);

  const beforeDelete: Snapshot = {
    format: "excalidraw",
    version: 1,
    data: { elements: [{ id: "note-1", version: 1, versionNonce: 1, isDeleted: false }], appState: {}, files: {} },
  };
  const queuedBeforeDelete: Snapshot = {
    format: "excalidraw",
    version: 1,
    data: {
      elements: [
        { id: "note-1", version: 1, versionNonce: 1, isDeleted: false },
        { id: "stroke-1", version: 1, versionNonce: 2 },
      ],
      appState: {},
      files: {},
    },
  };
  const externalDeleted: Snapshot = {
    format: "excalidraw",
    version: 1,
    data: {
      elements: [{ id: "note-1", version: 2, versionNonce: 3, isDeleted: true }],
      appState: {},
      files: {},
    },
  };

  saver.schedule(beforeDelete);
  const flushing = saver.flush();
  saver.schedule(queuedBeforeDelete);

  let current = applyCanvasSnapshot(content(), queuedBeforeDelete);
  current = acknowledgeCanvasSnapshot(current, externalDeleted);
  assert.equal(hasUnpersistedCanvasEdits(current.canvas, externalDeleted), true);

  // External delete advanced server version to 5 while first autosave was still active.
  saver.acknowledgeExternalVersion(5, current.canvas);
  releaseFirst();
  await flushing;

  assert.equal(persisted.length, 2);
  assert.equal(persisted[1]!.version, 5);
  const savedElements = persisted[1]!.snapshot.data.elements as Array<{ id: string; isDeleted?: boolean }>;
  assert.equal(savedElements.find((el) => el.id === "note-1")?.isDeleted, true);
  assert.equal(Boolean(savedElements.find((el) => el.id === "stroke-1")), true);
});
