import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildMindmapEdgePath,
  computeDropTarget,
  computeNativeMindmapLayout,
  estimateMindmapNodeSize,
} from "./mindmap-layout.ts";
import { parseNativeMindmaps, type NativeMindmap } from "./mindmap-types.ts";

function makeSampleMindmap(
  layout: NativeMindmap["layout"] = "right",
  edgeStyle: NativeMindmap["edgeStyle"] = "bezier",
): NativeMindmap {
  return {
    id: "mm-1",
    version: 1,
    rootId: "root",
    x: 100,
    y: 200,
    layout,
    edgeStyle,
    nodes: [
      { id: "root", parentId: null, text: "Root Topic", order: 0, branchColor: "blue" },
      { id: "c1", parentId: "root", text: "Branch A", order: 0, branchColor: "green" },
      { id: "c2", parentId: "root", text: "Branch B", order: 1, branchColor: "orange" },
      { id: "c3", parentId: "root", text: "Branch C", order: 2 },
      { id: "g1", parentId: "c1", text: "Leaf 1", order: 0 },
      { id: "g2", parentId: "c1", text: "Leaf 2", order: 1 },
    ],
  };
}

describe("estimateMindmapNodeSize", () => {
  it("respects hierarchy min/max width bounds for root, branch, leaf, and linked card", () => {
    const rootSize = estimateMindmapNodeSize(
      { id: "r", parentId: null, text: "Hi", order: 0 },
      0,
    );
    assert.ok(rootSize.width >= 160 && rootSize.width <= 280);

    const longRoot = estimateMindmapNodeSize(
      { id: "r2", parentId: null, text: "A".repeat(120), order: 0 },
      0,
    );
    assert.equal(longRoot.width, 280);
    assert.ok(longRoot.height > rootSize.height);

    const branchSize = estimateMindmapNodeSize(
      { id: "b", parentId: "r", text: "X", order: 0 },
      1,
    );
    assert.ok(branchSize.width >= 130 && branchSize.width <= 260);

    const leafSize = estimateMindmapNodeSize(
      { id: "l", parentId: "b", text: "Y", order: 0 },
      2,
    );
    assert.ok(leafSize.width >= 110 && leafSize.width <= 260);

    const cardSize = estimateMindmapNodeSize(
      { id: "card", parentId: "b", text: "Fallback", order: 0, noteId: "note-1" },
      2,
      {
        noteId: "note-1",
        title: "Card Title",
        excerpt: "Some concise excerpt from a PDF highlight card.",
        sourceLocationLabel: "p. 14",
      },
    );
    assert.ok(cardSize.width >= 200 && cardSize.width <= 270);
    assert.ok(cardSize.height >= 70);
  });
});

describe("computeNativeMindmapLayout", () => {
  it("lays out right direction without vertical overlaps and respects measuredSizes", () => {
    const mm = makeSampleMindmap("right", "bezier");
    const measured = new Map([["c1", { width: 190, height: 60 }]]);
    const result = computeNativeMindmapLayout(mm, { measuredSizes: measured });

    const root = result.nodeById.get("root")!;
    const c1 = result.nodeById.get("c1")!;
    const c2 = result.nodeById.get("c2")!;
    const g1 = result.nodeById.get("g1")!;
    const g2 = result.nodeById.get("g2")!;

    assert.equal(root.x, 100);
    assert.equal(root.y, 200);
    assert.equal(c1.width, 190);
    assert.equal(c1.height, 60);
    assert.ok(c1.x > root.x + root.width);
    assert.ok(g1.x > c1.x + c1.width);
    assert.ok(g2.y > g1.y + g1.height);
    assert.ok(c2.y > g2.y + g2.height);
    assert.equal(result.edges.length, 5);
    assert.ok(result.edges.every((e) => e.path.startsWith("M ") && e.path.includes(" C ")));
  });

  it("lays out left direction growing strictly left of root", () => {
    const mm = makeSampleMindmap("left", "elbow");
    const result = computeNativeMindmapLayout(mm);
    const root = result.nodeById.get("root")!;
    const c1 = result.nodeById.get("c1")!;
    const g1 = result.nodeById.get("g1")!;

    assert.ok(c1.x + c1.width < root.x);
    assert.ok(g1.x + g1.width < c1.x);
    assert.equal(c1.side, "left");
    assert.equal(g1.side, "left");
    assert.ok(result.edges.some((e) => e.path.includes(" Q ") || e.path.includes(" L ")));
  });

  it("lays out balanced direction symmetrically left and right and respects explicit side", () => {
    const mm = makeSampleMindmap("balanced", "bezier");
    mm.nodes[3] = { ...mm.nodes[3]!, side: "left" };
    const result = computeNativeMindmapLayout(mm);
    const root = result.nodeById.get("root")!;
    const c1 = result.nodeById.get("c1")!; // index 0 -> right
    const c2 = result.nodeById.get("c2")!; // index 1 -> left
    const c3 = result.nodeById.get("c3")!; // explicit left
    const g1 = result.nodeById.get("g1")!; // child of right branch -> grows right

    assert.equal(c1.side, "right");
    assert.equal(c2.side, "left");
    assert.equal(c3.side, "left");
    assert.equal(g1.side, "right");
    assert.ok(c1.x > root.x + root.width);
    assert.ok(c2.x + c2.width < root.x);
    assert.ok(c3.x + c3.width < root.x);
    assert.ok(g1.x > c1.x + c1.width);
  });

  it("lays out down direction top-down with horizontal sibling ordering", () => {
    const mm = makeSampleMindmap("down", "elbow");
    const result = computeNativeMindmapLayout(mm);
    const root = result.nodeById.get("root")!;
    const c1 = result.nodeById.get("c1")!;
    const c2 = result.nodeById.get("c2")!;
    const g1 = result.nodeById.get("g1")!;
    const g2 = result.nodeById.get("g2")!;

    assert.ok(c1.y > root.y + root.height);
    assert.equal(c1.y, c2.y);
    assert.ok(c2.x > c1.x + c1.width);
    assert.ok(g1.y > c1.y + c1.height);
    assert.ok(g2.x > g1.x + g1.width);
  });

  it("hides collapsed subtrees and tracks collapsedCountById", () => {
    const mm = makeSampleMindmap("right");
    mm.nodes[1] = { ...mm.nodes[1]!, collapsed: true };
    const result = computeNativeMindmapLayout(mm);

    assert.equal(result.hiddenIds.has("g1"), true);
    assert.equal(result.hiddenIds.has("g2"), true);
    assert.equal(result.nodeById.has("g1"), false);
    assert.equal(result.collapsedCountById.get("c1"), 2);
    assert.equal(result.edges.length, 3);
  });

  it("builds valid bezier and elbow SVG paths for both orientations", () => {
    const bezierH = buildMindmapEdgePath({ x: 0, y: 0 }, { x: 100, y: 40 }, "bezier", "horizontal");
    assert.ok(bezierH.includes(" C "));
    const elbowH = buildMindmapEdgePath({ x: 0, y: 0 }, { x: 100, y: 40 }, "elbow", "horizontal");
    assert.ok(elbowH.includes(" Q "));
    const straightH = buildMindmapEdgePath({ x: 0, y: 20 }, { x: 100, y: 20 }, "elbow", "horizontal");
    assert.equal(straightH, "M 0 20 L 100 20");
    const elbowV = buildMindmapEdgePath({ x: 50, y: 0 }, { x: 120, y: 80 }, "elbow", "vertical");
    assert.ok(elbowV.includes(" Q "));
  });
});

describe("computeDropTarget", () => {
  it("returns reparent when hovering center of another node and prevents cycles", () => {
    const mm = makeSampleMindmap("right");
    const layout = computeNativeMindmapLayout(mm);
    const c2 = layout.nodeById.get("c2")!;
    const g1 = layout.nodeById.get("g1")!;

    const reparent = computeDropTarget({
      layout,
      draggedNodeId: "g1",
      point: { x: c2.x + c2.width / 2, y: c2.y + c2.height / 2 },
    });
    assert.deepEqual(reparent, { kind: "reparent", targetNodeId: "c2" });

    // Dragging c1 onto its own descendant g1 must be rejected.
    const cycleAttempt = computeDropTarget({
      layout,
      draggedNodeId: "c1",
      point: { x: g1.x + g1.width / 2, y: g1.y + g1.height / 2 },
    });
    assert.equal(cycleAttempt, null);
  });

  it("returns reorder with insertion indicatorLine when hovering top/bottom edge or gap", () => {
    const mm = makeSampleMindmap("right");
    const layout = computeNativeMindmapLayout(mm);
    const c2 = layout.nodeById.get("c2")!;

    const target = computeDropTarget({
      layout,
      draggedNodeId: "c3",
      point: { x: c2.x + c2.width / 2, y: c2.y + 2 },
    });
    assert.ok(target && target.kind === "reorder");
    assert.equal(target.parentId, "root");
    assert.equal(target.insertIndex, 1);
    assert.ok(target.indicatorLine.y1 === target.indicatorLine.y2);
  });

  it("returns detach when dragging far outside mindmap bounds with allowDetach enabled", () => {
    const mm = makeSampleMindmap("right");
    const layout = computeNativeMindmapLayout(mm);

    const detach = computeDropTarget({
      layout,
      draggedNodeId: "c2",
      point: { x: layout.bounds.maxX + 200, y: layout.bounds.maxY + 200 },
      allowDetach: true,
    });
    assert.deepEqual(detach, { kind: "detach" });
  });
});

describe("parseNativeMindmaps", () => {
  it("defensively validates, deduplicates, and repairs malformed mindmap trees", () => {
    const parsed = parseNativeMindmaps([
      null,
      { id: "bad-version", version: 2, rootId: "r", x: 0, y: 0, nodes: [] },
      {
        id: "mm-ok",
        version: 1,
        rootId: "missing-root",
        x: Number.NaN,
        y: 50,
        layout: "invalid-layout",
        edgeStyle: "elbow",
        nodes: [
          { id: "r", parentId: null, text: "Root", order: 0 },
          { id: "a", parentId: "b", text: "Cycle A", order: 0 },
          { id: "b", parentId: "a", text: "Cycle B", order: 1 },
          { id: "orphan", parentId: "ghost", text: "Orphan", order: 2 },
        ],
      },
      {
        id: "mm-ok",
        version: 1,
        rootId: "r2",
        x: 1,
        y: 2,
        nodes: [{ id: "r2", parentId: null, text: "Duplicate", order: 0 }],
      },
    ]);

    assert.equal(parsed.length, 1);
    const mm = parsed[0]!;
    assert.equal(mm.rootId, "r");
    assert.equal(mm.x, 0);
    assert.equal(mm.layout, "right");
    assert.equal(mm.edgeStyle, "elbow");
    // Cycles & orphans are safely reattached so layout never infinite-loops.
    const layout = computeNativeMindmapLayout(mm);
    assert.equal(layout.nodes.length, 4);
  });
});
