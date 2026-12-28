import assert from "node:assert/strict";
import test from "node:test";
import { withCanvasNoteReference } from "../../../../../entities/note.ts";
import { withCanvasWorkspaceShortcut } from "../../../../../entities/workspace-shortcut.ts";
import {
  buildWorkspaceOutlineTree,
  collectDescendantFrameIds,
  collectNestedSectionCascadeIds,
  computeAutoGrownSectionUpdates,
  computeFitSectionBounds,
  computeNestedSectionCascadeDeltas,
  computeSectionBoundsAroundElements,
  computeTidySectionLayout,
  findDeepestContainingFrame,
  isElementContainedInFrame,
  readSectionParentFrameId,
  withSectionParentFrameId,
  wouldCreateSectionCycle,
} from "./section-model.ts";

test("computeSectionBoundsAroundElements computes padded bounding box and ignores deleted elements", () => {
  assert.equal(computeSectionBoundsAroundElements([]), null);
  assert.equal(computeSectionBoundsAroundElements([{ x: 0, y: 0, width: 100, height: 100, isDeleted: true }]), null);

  const bounds = computeSectionBoundsAroundElements([
    { x: 100, y: 200, width: 120, height: 80 },
    { x: 300, y: 150, width: 100, height: 200 },
    { x: -999, y: -999, width: 10, height: 10, isDeleted: true },
  ], 32);

  assert.deepEqual(bounds, {
    x: 68,
    y: 118,
    width: 364,
    height: 264,
  });
});

test("isElementContainedInFrame and findDeepestContainingFrame select smallest frame with deterministic ID tie-break", () => {
  const outer = { id: "frame-outer", x: 0, y: 0, width: 500, height: 500 };
  const innerB = { id: "frame-b", x: 50, y: 50, width: 200, height: 200 };
  const innerA = { id: "frame-a", x: 50, y: 50, width: 200, height: 200 };
  const card = { id: "card-1", x: 100, y: 100, width: 80, height: 60 };
  const outside = { id: "card-2", x: 600, y: 600, width: 80, height: 60 };

  assert.equal(isElementContainedInFrame(card, outer), true);
  assert.equal(isElementContainedInFrame(outside, outer), false);
  assert.equal(isElementContainedInFrame(outer, outer), false);

  const deepest = findDeepestContainingFrame(card, [outer, innerB, innerA]);
  assert.equal(deepest?.id, "frame-a");
  assert.equal(findDeepestContainingFrame(outside, [outer, innerB, innerA]), null);
});

test("computeFitSectionBounds preserves frame bounds when empty and wraps members when present", () => {
  const frame = { x: 10, y: 20, width: 300, height: 200 };
  assert.deepEqual(computeFitSectionBounds(frame, []), frame);

  const fitted = computeFitSectionBounds(frame, [
    { x: 50, y: 60, width: 100, height: 80 },
    { x: 200, y: 90, width: 120, height: 100 },
  ], 28);
  assert.deepEqual(fitted, {
    x: 22,
    y: 32,
    width: 326,
    height: 186,
  });
});

test("computeTidySectionLayout arranges members deterministically in rows within frame width", () => {
  const frame = { x: 0, y: 0, width: 300, height: 400 };
  const layout = computeTidySectionLayout(frame, [
    { id: "c", x: 180, y: 30, width: 100, height: 50 },
    { id: "a", x: 40, y: 25, width: 100, height: 80 },
    { id: "b", x: 50, y: 120, width: 100, height: 40 },
  ], 16, 28);

  assert.deepEqual(layout, [
    { id: "a", x: 28, y: 28 },
    { id: "c", x: 144, y: 28 },
    { id: "b", x: 28, y: 124 },
  ]);
});

test("computeTidySectionLayout leaves bound connectors to follow their endpoints", () => {
  const layout = computeTidySectionLayout({ x: 0, y: 0, width: 300, height: 400 }, [
    { id: "arrow", x: 0, y: 0, width: 60, height: 10, startBinding: { elementId: "a" }, endBinding: null },
    { id: "a", x: 40, y: 25, width: 100, height: 80 },
  ], 16, 28);

  assert.deepEqual(layout, [{ id: "a", x: 28, y: 28 }]);
});

test("buildWorkspaceOutlineTree groups children under live frames and surfaces ungrouped notes and shortcuts", () => {
  const tree = buildWorkspaceOutlineTree(
    [
      { id: "f1", type: "frame", name: "Research", x: 0, y: 0, width: 400, height: 400 },
      {
        id: "n1",
        type: "rectangle",
        frameId: "f1",
        x: 20,
        y: 20,
        width: 200,
        height: 100,
        customData: withCanvasNoteReference(undefined, { noteId: "note-1", instanceId: "inst-1" }),
      },
      {
        id: "s1",
        type: "rectangle",
        frameId: "f1",
        x: 20,
        y: 140,
        width: 200,
        height: 80,
        customData: withCanvasWorkspaceShortcut(undefined, { targetWorkspaceId: "ws-2" }),
      },
      {
        id: "r1",
        type: "rectangle",
        frameId: "f1",
        x: 240,
        y: 20,
        width: 100,
        height: 60,
      },
      {
        id: "n2",
        type: "rectangle",
        frameId: null,
        x: 500,
        y: 20,
        width: 200,
        height: 100,
        customData: withCanvasNoteReference(undefined, { noteId: "note-2", instanceId: "inst-2" }),
      },
      {
        id: "s2",
        type: "rectangle",
        frameId: "missing-frame",
        x: 500,
        y: 140,
        width: 200,
        height: 80,
        customData: withCanvasWorkspaceShortcut(undefined, { targetWorkspaceId: "ws-missing" }),
      },
      {
        id: "r2",
        type: "ellipse",
        frameId: null,
        x: 500,
        y: 250,
        width: 80,
        height: 80,
      },
    ],
    (noteId) => (noteId === "note-1" ? "First Note" : undefined),
    (workspaceId) => (workspaceId === "ws-2" ? "Sub-project" : undefined),
  );

  assert.deepEqual(tree, {
    sections: [
      {
        elementId: "f1",
        label: "Research",
        children: [
          { elementId: "n1", noteId: "note-1", label: "First Note", kind: "note" },
          { elementId: "s1", label: "Sub-project", kind: "shortcut" },
          { elementId: "r1", label: "rectangle", kind: "object" },
        ],
      },
    ],
    ungrouped: [
      { elementId: "n2", noteId: "note-2", label: "Untitled note", kind: "note" },
      { elementId: "s2", label: "Unavailable workspace", kind: "shortcut" },
    ],
  });
});

test("buildWorkspaceOutlineTree includes native mindmaps in ungrouped with mindmap: prefix", () => {
  const tree = buildWorkspaceOutlineTree(
    [],
    (noteId) => (noteId === "note-src" ? "Research Paper" : undefined),
    () => undefined,
    [
      {
        id: "mm-1",
        version: 1,
        rootId: "r1",
        x: 0,
        y: 0,
        layout: "right",
        edgeStyle: "bezier",
        nodes: [{ id: "r1", parentId: null, text: "Architecture Map", order: 0 }],
      },
      {
        id: "mm-2",
        version: 1,
        rootId: "r2",
        x: 200,
        y: 0,
        layout: "balanced",
        edgeStyle: "elbow",
        nodes: [{ id: "r2", parentId: null, text: "", order: 0 }],
      },
      {
        id: "mm-3",
        version: 1,
        rootId: "r3",
        x: 400,
        y: 0,
        layout: "right",
        edgeStyle: "bezier",
        nodes: [{ id: "r3", parentId: null, text: "", order: 0, noteId: "note-src" }],
      },
    ],
  );

  assert.deepEqual(tree.ungrouped, [
    { elementId: "mindmap:mm-1", label: "Architecture Map", kind: "mindmap" },
    { elementId: "mindmap:mm-2", label: "Mindmap", kind: "mindmap" },
    { elementId: "mindmap:mm-3", noteId: "note-src", label: "Research Paper", kind: "mindmap" },
  ]);
});

test("nested sections enforce strictly larger parent, prevent cycles, cascade movement, and render nested outline tree", () => {
  const outer = { id: "f-outer", type: "frame", name: "Outer", x: 0, y: 0, width: 600, height: 600 };
  const inner = {
    id: "f-inner",
    type: "frame",
    name: "Inner",
    x: 40,
    y: 40,
    width: 260,
    height: 240,
    customData: withSectionParentFrameId(undefined, "f-outer"),
  };
  const sameSize = { id: "f-same", type: "frame", name: "Same", x: 40, y: 40, width: 260, height: 240 };
  const deep = {
    id: "f-deep",
    type: "frame",
    name: "Deep",
    x: 60,
    y: 60,
    width: 120,
    height: 120,
    customData: withSectionParentFrameId(undefined, "f-inner"),
  };
  const card = {
    id: "card-1",
    type: "rectangle",
    frameId: "f-deep",
    x: 70,
    y: 70,
    width: 80,
    height: 60,
    customData: withCanvasNoteReference(undefined, { noteId: "note-1", instanceId: "inst-1" }),
  };

  assert.equal(readSectionParentFrameId(inner), "f-outer");
  assert.equal(withSectionParentFrameId(inner.customData, null), undefined);

  // Strictly larger parent selection and cycle guard
  assert.equal(findDeepestContainingFrame(deep, [outer, inner, sameSize, deep])?.id, "f-inner");
  assert.equal(findDeepestContainingFrame(inner, [sameSize, inner]), null);
  assert.equal(wouldCreateSectionCycle("f-outer", "f-deep", [outer, inner, deep]), true);
  assert.equal(wouldCreateSectionCycle("f-deep", "f-outer", [outer, inner, deep]), false);
  assert.equal(findDeepestContainingFrame(outer, [outer, inner, deep]), null);

  // Recursive descendant + member cascade
  assert.deepEqual(
    Array.from(collectDescendantFrameIds(new Set(["f-outer"]), [outer, inner, deep, card])).sort(),
    ["f-deep", "f-inner"],
  );
  assert.deepEqual(
    Array.from(collectNestedSectionCascadeIds(new Set(["f-outer"]), [outer, inner, deep, card])).sort(),
    ["card-1", "f-deep", "f-inner"],
  );

  // Moving outer translates nested child sections and their members by (dx, dy) without double-moving
  const preDrag = new Map([
    ["f-outer", { x: 0, y: 0 }],
    ["f-inner", { x: 40, y: 40 }],
    ["f-deep", { x: 60, y: 60 }],
    ["card-1", { x: 70, y: 70 }],
  ]);
  const movedOuter = { ...outer, x: 200, y: 150 };
  const deltas = computeNestedSectionCascadeDeltas([movedOuter, inner, deep, card], preDrag);
  assert.deepEqual(deltas.get("f-inner"), { dx: 200, dy: 150 });
  assert.deepEqual(deltas.get("f-deep"), { dx: 200, dy: 150 });
  assert.deepEqual(deltas.get("card-1"), { dx: 200, dy: 150 });

  // Outline tree nests childrenSections recursively
  const tree = buildWorkspaceOutlineTree(
    [outer, inner, deep, card],
    (id) => (id === "note-1" ? "Deep Card" : undefined),
    () => undefined,
  );
  assert.equal(tree.sections.length, 1);
  assert.equal(tree.sections[0]?.elementId, "f-outer");
  assert.equal(tree.sections[0]?.childrenSections?.[0]?.elementId, "f-inner");
  assert.equal(tree.sections[0]?.childrenSections?.[0]?.childrenSections?.[0]?.elementId, "f-deep");
  assert.equal(tree.sections[0]?.childrenSections?.[0]?.childrenSections?.[0]?.children[0]?.label, "Deep Card");
});

test("computeAutoGrownSectionUpdates expands containing and ancestor nested sections with 28px padding and never shrinks", () => {
  const outer = { id: "f-outer", type: "frame", x: 0, y: 0, width: 400, height: 300 };
  const inner = {
    id: "f-inner",
    type: "frame",
    x: 40,
    y: 40,
    width: 300,
    height: 200,
    customData: withSectionParentFrameId(undefined, "f-outer"),
  };
  const card = {
    id: "card-1",
    type: "rectangle",
    frameId: "f-inner",
    x: 60,
    y: 60,
    width: 240,
    height: 260, // bottom is 320, past both inner (240) and outer (300)
  };

  const updates = computeAutoGrownSectionUpdates([outer, inner, card], ["card-1"], 28);
  assert.deepEqual(updates.get("f-inner"), {
    x: 32,
    y: 32,
    width: 308, // right stays max(340, 300+28)=340 -> 340 - 32 = 308
    height: 316, // bottom becomes 320+28=348 -> 348 - 32 = 316
  });
  assert.deepEqual(updates.get("f-outer"), {
    x: 0,
    y: 0,
    width: 400,
    height: 376, // inner bottom 348 + 28 = 376
  });

  // Card comfortably inside does not shrink or update section
  const smallCard = { id: "card-small", type: "rectangle", frameId: "f-inner", x: 80, y: 80, width: 100, height: 80 };
  const noUpdates = computeAutoGrownSectionUpdates([outer, inner, smallCard], ["card-small"], 28);
  assert.equal(noUpdates.size, 0);
});
