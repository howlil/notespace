import assert from "node:assert/strict";
import test from "node:test";
import { createSpatialUndoTimeline } from "./spatial-undo-timeline.ts";

test("createSpatialUndoTimeline replays canvas, mindmap, and note-remove entries in exact chronological order", () => {
  const timeline = createSpatialUndoTimeline<{ noteId: string }>(10);
  assert.equal(timeline.canUndo(), false);
  assert.equal(timeline.canRedo(), false);

  timeline.push({ kind: "canvas", id: "c1" });
  timeline.push({ kind: "mindmap", id: "m1" });
  timeline.push({ kind: "note-remove", id: "n1", payload: { noteId: "note-1" } });

  assert.deepEqual(timeline.size(), { undo: 3, redo: 0 });
  assert.equal(timeline.peekUndo()?.id, "n1");

  const u1 = timeline.undo();
  assert.equal(u1?.kind, "note-remove");
  assert.equal(u1?.kind === "note-remove" ? u1.payload.noteId : null, "note-1");

  const u2 = timeline.undo();
  assert.equal(u2?.kind, "mindmap");
  assert.equal(u2?.id, "m1");

  const r1 = timeline.redo();
  assert.equal(r1?.kind, "mindmap");
  assert.equal(r1?.id, "m1");

  // Pushing a new action clears redo stack
  timeline.push({ kind: "canvas", id: "c2" });
  assert.equal(timeline.canRedo(), false);
  assert.equal(timeline.peekUndo()?.id, "c2");
});

test("createSpatialUndoTimeline consumeUndoById prevents double-undo after toast restore and enforces maxEntries", () => {
  const timeline = createSpatialUndoTimeline<string>(3);
  timeline.push({ kind: "canvas", id: "1" });
  timeline.push({ kind: "note-remove", id: "2", payload: "removed-card" });
  timeline.push({ kind: "mindmap", id: "3" });
  timeline.push({ kind: "canvas", id: "4" });

  // Oldest entry ("1") evicted at maxEntries = 3
  assert.deepEqual(timeline.size(), { undo: 3, redo: 0 });

  // Toast Undo consumes entry "2" directly
  const consumed = timeline.consumeUndoById("2");
  assert.equal(consumed?.id, "2");
  assert.equal(timeline.consumeUndoById("2"), null);

  assert.equal(timeline.undo()?.id, "4");
  assert.equal(timeline.undo()?.id, "3");
  assert.equal(timeline.undo(), null);
});
