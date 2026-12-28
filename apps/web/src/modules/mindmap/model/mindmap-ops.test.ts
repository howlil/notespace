import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderSingleMindmapSvg } from "../mindmap-svg-export.ts";
import { computeNativeMindmapLayout } from "./mindmap-layout.ts";
import { parseNativeMindmap } from "./mindmap-types.ts";
import {
  addChildNode,
  addSiblingNode,
  attachCardToNode,
  canRedoHistory,
  canUndoHistory,
  createMindmap,
  createMindmapFromPdfHighlights,
  createMindmapHistory,
  deleteNodeSubtree,
  removeNodeKeepChildren,
  findNextNodeByArrow,
  insertBetweenParentAndChildren,
  insertMarkdownBranches,
  insertParentNode,
  linkNodeToCard,
  looksLikeMarkdownOutline,
  moveMindmapRoot,
  parseMarkdownOutline,
  pushHistory,
  redoHistory,
  reorderSiblingNode,
  reparentNode,
  serializeNativeMindmapMarkdown,
  setMindmapEdgeStyle,
  setMindmapLayout,
  setNodeBranchColor,
  toggleCollapseNode,
  undoHistory,
  unlinkCardFromNode,
  updateNodeNote,
  updateNodeText,
} from "./mindmap-ops.ts";

describe("mindmap tree operations", () => {
  it("creates mindmaps, adds children/siblings, edits text, toggles collapse, and deletes subtrees", () => {
    const mm0 = createMindmap({ x: 10, y: 20, rootText: "Main", id: "mm-1", rootId: "r" });
    const a1 = addChildNode(mm0, "r", { text: "First", id: "n1" });
    const a2 = addSiblingNode(a1.mindmap, "n1", { text: "Second", id: "n2" });
    const a3 = addChildNode(a2.mindmap, "n1", { text: "Child 1", id: "n1-1" });

    assert.equal(a3.mindmap.nodes.length, 4);
    const updated = updateNodeText(a3.mindmap, "n2", "Second Renamed");
    assert.equal(updated.nodes.find((n) => n.id === "n2")?.text, "Second Renamed");

    // Toggle collapse on n1 (has child) succeeds; on n2 (leaf) is a no-op.
    const collapsed = toggleCollapseNode(updated, "n1");
    assert.equal(collapsed.nodes.find((n) => n.id === "n1")?.collapsed, true);
    assert.equal(toggleCollapseNode(collapsed, "n2"), collapsed);

    // Adding a child to a collapsed parent auto-expands it.
    const expanded = addChildNode(collapsed, "n1", { text: "Child 2", id: "n1-2" });
    assert.equal(expanded.mindmap.nodes.find((n) => n.id === "n1")?.collapsed, undefined);

    // Deleting subtree removes node and descendants, returning smart next selection.
    const del = deleteNodeSubtree(expanded.mindmap, "n1");
    assert.equal(del.deletedIds.size, 3);
    assert.equal(del.nextSelectedId, "n2");
    assert.equal(del.mindmap.nodes.length, 2);

    // Deleting root is a no-op.
    const delRoot = deleteNodeSubtree(del.mindmap, "r");
    assert.equal(delRoot.deletedIds.size, 0);
    assert.equal(delRoot.mindmap.nodes.length, 2);
  });

  it("removes one node and lets its children take its place without touching the root", () => {
    let mm = createMindmap({ x: 0, y: 0, id: "mm-1", rootId: "r", layout: "balanced" });
    mm = addChildNode(mm, "r", { text: "A", id: "a", side: "right" }).mindmap;
    mm = addChildNode(mm, "r", { text: "B", id: "b", side: "left" }).mindmap;
    mm = addChildNode(mm, "r", { text: "C", id: "c", side: "right" }).mindmap;
    mm = addChildNode(mm, "b", { text: "D", id: "d" }).mindmap;
    mm = addChildNode(mm, "b", { text: "E", id: "e" }).mindmap;
    mm = addChildNode(mm, "e", { text: "F", id: "f" }).mindmap;

    const removed = removeNodeKeepChildren(mm, "b");
    const rootChildren = removed.mindmap.nodes.filter((n) => n.parentId === "r").sort((x, y) => x.order - y.order);
    assert.deepEqual(rootChildren.map((n) => [n.id, n.order, n.side]), [["a", 0, "right"], ["d", 1, "left"], ["e", 2, "left"], ["c", 3, "right"]]);
    assert.equal(removed.mindmap.nodes.find((n) => n.id === "f")?.parentId, "e");
    assert.equal(removed.mindmap.nodes.some((n) => n.id === "b"), false);
    assert.equal(removed.nextSelectedId, "d");

    assert.equal(removeNodeKeepChildren(mm, "r").mindmap, mm);
    assert.equal(removeNodeKeepChildren(mm, "missing").mindmap, mm);
    assert.equal(removeNodeKeepChildren(mm, "f").nextSelectedId, "e");
  });

  it("reparents and reorders siblings while preventing cycles and root reparenting", () => {
    let mm = createMindmap({ x: 0, y: 0, id: "mm-1", rootId: "r" });
    mm = addChildNode(mm, "r", { text: "A", id: "a" }).mindmap;
    mm = addChildNode(mm, "r", { text: "B", id: "b" }).mindmap;
    mm = addChildNode(mm, "r", { text: "C", id: "c" }).mindmap;
    mm = addChildNode(mm, "a", { text: "A1", id: "a1" }).mindmap;

    // Prevent cycle: cannot move "a" under "a1" or move root.
    assert.equal(reparentNode(mm, "a", "a1"), mm);
    assert.equal(reparentNode(mm, "r", "b"), mm);

    // Reparent "a1" under "b".
    const reparented = reparentNode(mm, "a1", "b");
    assert.equal(reparented.nodes.find((n) => n.id === "a1")?.parentId, "b");

    // Reorder "c" to index 0 under "r" -> order should be c, a, b.
    const reordered = reorderSiblingNode(reparented, "c", "r", 0);
    const orderedRootKids = reordered.nodes
      .filter((n) => n.parentId === "r")
      .sort((x, y) => x.order - y.order)
      .map((n) => n.id);
    assert.deepEqual(orderedRootKids, ["c", "a", "b"]);

    // Move "c" forward to end (insertIndex 3) -> order should be a, b, c.
    const movedForward = reorderSiblingNode(reordered, "c", "r", 3);
    const orderedAgain = movedForward.nodes
      .filter((n) => n.parentId === "r")
      .sort((x, y) => x.order - y.order)
      .map((n) => n.id);
    assert.deepEqual(orderedAgain, ["a", "b", "c"]);
  });

  it("supports layout/edge/color/position updates and card attach/link/unlink", () => {
    let mm = createMindmap({ x: 0, y: 0, id: "mm-1", rootId: "r" });
    mm = setMindmapLayout(mm, "balanced");
    mm = setMindmapEdgeStyle(mm, "elbow");
    mm = setNodeBranchColor(mm, "r", "purple");
    mm = moveMindmapRoot(mm, 120, -40);
    assert.equal(mm.layout, "balanced");
    assert.equal(mm.edgeStyle, "elbow");
    assert.equal(mm.x, 120);
    assert.equal(mm.y, -40);

    const attached = attachCardToNode(mm, "r", {
      noteId: "note-1",
      text: "Research Card",
      highlightColor: "yellow",
      id: "c-card",
    });
    assert.equal(attached.mindmap.nodes.find((n) => n.id === "c-card")?.noteId, "note-1");
    assert.equal(attached.mindmap.nodes.find((n) => n.id === "c-card")?.highlightColor, "yellow");

    const relinked = linkNodeToCard(attached.mindmap, "c-card", {
      noteId: "note-2",
      highlightColor: "green",
    });
    assert.equal(relinked.nodes.find((n) => n.id === "c-card")?.noteId, "note-2");

    const unlinked = unlinkCardFromNode(relinked, "c-card", { fallbackText: "Plain Node" });
    assert.equal(unlinked.nodes.find((n) => n.id === "c-card")?.noteId, undefined);
    assert.equal(unlinked.nodes.find((n) => n.id === "c-card")?.highlightColor, undefined);
  });

  it("inserts an intermediary parent between parent and a single child while keeping order, side, color, and descendants", () => {
    let mm = createMindmap({ x: 0, y: 0, id: "mm-1", rootId: "r", layout: "balanced" });
    mm = addChildNode(mm, "r", { text: "A", id: "a", side: "right" }).mindmap;
    mm = addChildNode(mm, "r", { text: "B", id: "b", side: "left", branchColor: "green" }).mindmap;
    mm = addChildNode(mm, "r", { text: "C", id: "c", side: "right" }).mindmap;
    mm = addChildNode(mm, "b", { text: "B1", id: "b1" }).mindmap;

    const inserted = insertParentNode(mm, "b", { id: "mid", text: "Group B" });
    assert.equal(inserted.nodeId, "mid");
    const rootChildren = inserted.mindmap.nodes
      .filter((n) => n.parentId === "r")
      .sort((x, y) => x.order - y.order);
    assert.deepEqual(
      rootChildren.map((n) => [n.id, n.order, n.side, n.branchColor]),
      [
        ["a", 0, "right", undefined],
        ["mid", 1, "left", "green"],
        ["c", 2, "right", undefined],
      ],
    );
    const movedB = inserted.mindmap.nodes.find((n) => n.id === "b")!;
    assert.equal(movedB.parentId, "mid");
    assert.equal(movedB.order, 0);
    assert.equal(movedB.side, undefined);
    assert.equal(inserted.mindmap.nodes.find((n) => n.id === "b1")?.parentId, "b");

    // Root and missing nodes are no-ops.
    assert.equal(insertParentNode(mm, "r").nodeId, null);
    assert.equal(insertParentNode(mm, "missing").nodeId, null);
  });

  it("inserts an intermediary node between a parent and all of its children", () => {
    let mm = createMindmap({ x: 0, y: 0, id: "mm-1", rootId: "r", layout: "right" });
    mm = addChildNode(mm, "r", { text: "A", id: "a" }).mindmap;
    mm = addChildNode(mm, "r", { text: "B", id: "b" }).mindmap;
    mm = addChildNode(mm, "b", { text: "B1", id: "b1" }).mindmap;

    const wrapped = insertBetweenParentAndChildren(mm, "r", { id: "wrap", text: "All Branches" });
    assert.equal(wrapped.nodeId, "wrap");
    assert.deepEqual(
      wrapped.mindmap.nodes.filter((n) => n.parentId === "r").map((n) => n.id),
      ["wrap"],
    );
    const wrappedKids = wrapped.mindmap.nodes
      .filter((n) => n.parentId === "wrap")
      .sort((x, y) => x.order - y.order)
      .map((n) => [n.id, n.order]);
    assert.deepEqual(wrappedKids, [["a", 0], ["b", 1]]);
    assert.equal(wrapped.mindmap.nodes.find((n) => n.id === "b1")?.parentId, "b");

    // Leaf node cannot wrap children.
    assert.equal(insertBetweenParentAndChildren(mm, "a").nodeId, null);
  });

  it("stores, clears, parses, and exports per-node hidden notes in Markdown while keeping SVG clean", () => {
    let mm = createMindmap({ x: 0, y: 0, rootText: "Overview", id: "mm-1", rootId: "r" });
    mm = addChildNode(mm, "r", { text: "Phase 1", id: "p1" }).mindmap;
    mm = addChildNode(mm, "p1", { text: "Task", id: "t1" }).mindmap;

    const withNote = updateNodeNote(mm, "p1", "Line one\nLine two");
    assert.equal(withNote.nodes.find((n) => n.id === "p1")?.note, "Line one\nLine two");
    assert.equal(updateNodeNote(withNote, "p1", "Line one\nLine two"), withNote);

    const parsed = parseNativeMindmap(JSON.parse(JSON.stringify(withNote)));
    assert.equal(parsed?.nodes.find((n) => n.id === "p1")?.note, "Line one\nLine two");

    const markdown = serializeNativeMindmapMarkdown(withNote);
    assert.equal(
      markdown,
      [
        "- Overview",
        "  - Phase 1",
        "    > Line one",
        "    > Line two",
        "    - Task",
      ].join("\n"),
    );

    const svg = renderSingleMindmapSvg(withNote);
    assert.equal(svg.includes("Line one"), false);

    const cleared = updateNodeNote(withNote, "p1", "   ");
    assert.equal(cleared.nodes.find((n) => n.id === "p1")?.note, undefined);
  });
});

describe("spatial keyboard navigation", () => {
  it("navigates across root, branches, siblings, and balanced sides", () => {
    let mm = createMindmap({ x: 0, y: 0, layout: "balanced", id: "mm-1", rootId: "r" });
    mm = addChildNode(mm, "r", { text: "R1", id: "r1", side: "right" }).mindmap;
    mm = addChildNode(mm, "r", { text: "R2", id: "r2", side: "right" }).mindmap;
    mm = addChildNode(mm, "r", { text: "L1", id: "l1", side: "left" }).mindmap;
    mm = addChildNode(mm, "l1", { text: "L1-Child", id: "l1c" }).mindmap;

    const layout = computeNativeMindmapLayout(mm);
    assert.equal(findNextNodeByArrow(layout, "r", "ArrowRight"), "r1");
    assert.equal(findNextNodeByArrow(layout, "r", "ArrowLeft"), "l1");
    assert.equal(findNextNodeByArrow(layout, "r1", "ArrowDown"), "r2");
    assert.equal(findNextNodeByArrow(layout, "r2", "ArrowUp"), "r1");
    assert.equal(findNextNodeByArrow(layout, "r1", "ArrowLeft"), "r");
    assert.equal(findNextNodeByArrow(layout, "l1", "ArrowLeft"), "l1c");
    assert.equal(findNextNodeByArrow(layout, "l1c", "ArrowRight"), "l1");
    assert.equal(findNextNodeByArrow(layout, "l1", "ArrowRight"), "r");
  });
});

describe("markdown outline serialization and import", () => {
  it("parses bullets, numbered lists, tabs, and headings into nested branches", () => {
    const md = [
      "- Alpha",
      "  - Alpha 1",
      "    * Alpha 1a",
      "  1. Alpha 2",
      "- Beta",
      "\t- Beta 1",
    ].join("\n");

    assert.equal(looksLikeMarkdownOutline(md), true);
    assert.equal(looksLikeMarkdownOutline("Just a single line"), false);

    const parsed = parseMarkdownOutline(md);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0]!.text, "Alpha");
    assert.equal(parsed[0]!.children.length, 2);
    assert.equal(parsed[0]!.children[0]!.children[0]!.text, "Alpha 1a");
    assert.equal(parsed[1]!.children[0]!.text, "Beta 1");

    const mm = createMindmap({ x: 0, y: 0, rootText: "Project", id: "mm-1", rootId: "r" });
    const inserted = insertMarkdownBranches(mm, "r", md);
    assert.equal(inserted.insertedCount, 6);
    assert.equal(inserted.insertedRootIds.length, 2);

    const serialized = serializeNativeMindmapMarkdown(inserted.mindmap);
    assert.equal(
      serialized,
      [
        "- Project",
        "  - Alpha",
        "    - Alpha 1",
        "      - Alpha 1a",
        "    - Alpha 2",
        "  - Beta",
        "    - Beta 1",
      ].join("\n"),
    );
  });

  it("parses headings combined with bullets", () => {
    const md = ["# Chapter 1", "- Point A", "## Section 1.1", "- Point B"].join("\n");
    const parsed = parseMarkdownOutline(md);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.text, "Chapter 1");
    assert.equal(parsed[0]!.children.length, 2);
    assert.equal(parsed[0]!.children[1]!.text, "Section 1.1");
    assert.equal(parsed[0]!.children[1]!.children[0]!.text, "Point B");
  });
});

describe("createMindmapFromPdfHighlights", () => {
  it("creates flat children for <= 3 highlights and groups by page when > 3 highlights", () => {
    const small = createMindmapFromPdfHighlights({
      x: 50,
      y: 60,
      sourceTitle: "Paper A",
      sourceNoteId: "pdf-1",
      highlights: [
        { highlightNoteId: "h1", quote: "Key insight 1", page: 1, color: "yellow" },
        { highlightNoteId: "h2", quote: "Key insight 2", page: 2, color: "blue" },
      ],
    });
    assert.equal(small.nodes.length, 3);
    assert.equal(small.nodes.find((n) => n.id === small.rootId)?.noteId, "pdf-1");

    const grouped = createMindmapFromPdfHighlights({
      x: 50,
      y: 60,
      sourceTitle: "Paper B",
      sourceNoteId: "pdf-2",
      highlights: [
        { highlightNoteId: "h1", quote: "Quote 1", page: 2, color: "yellow" },
        { highlightNoteId: "h2", quote: "Quote 2", page: 1, color: "green" },
        { highlightNoteId: "h3", quote: "Quote 3", page: 2, color: "blue" },
        { highlightNoteId: "h4", quote: "Quote 4", annotation: "My Note", page: 5, color: "pink" },
      ],
    });
    // Root + 3 page branches (Page 1, Page 2, Page 5) + 4 highlight leaves = 8 nodes.
    assert.equal(grouped.nodes.length, 8);
    const pageBranches = grouped.nodes
      .filter((n) => n.parentId === grouped.rootId)
      .sort((a, b) => a.order - b.order)
      .map((n) => n.text);
    assert.deepEqual(pageBranches, ["Page 1", "Page 2", "Page 5"]);
    assert.ok(grouped.nodes.some((n) => n.noteId === "h4" && n.text === "My Note" && n.highlightColor === "pink"));
  });

  it("supports explicit groupBy color", () => {
    const byColor = createMindmapFromPdfHighlights({
      x: 0,
      y: 0,
      sourceTitle: "Book",
      groupBy: "color",
      highlights: [
        { highlightNoteId: "h1", quote: "Q1", color: "yellow" },
        { highlightNoteId: "h2", quote: "Q2", color: "blue" },
      ],
    });
    const branches = byColor.nodes
      .filter((n) => n.parentId === byColor.rootId)
      .map((n) => n.text);
    assert.deepEqual(branches, ["Yellow", "Blue"]);
  });
});

describe("mindmap undo/redo history", () => {
  it("pushes, undoes, redoes, and truncates future on new edit", () => {
    let h = createMindmapHistory(["v0"], 3);
    assert.equal(canUndoHistory(h), false);
    assert.equal(canRedoHistory(h), false);

    h = pushHistory(h, ["v1"]);
    h = pushHistory(h, ["v2"]);
    assert.equal(canUndoHistory(h), true);

    h = undoHistory(h);
    assert.deepEqual(h.present, ["v1"]);
    assert.equal(canRedoHistory(h), true);

    h = redoHistory(h);
    assert.deepEqual(h.present, ["v2"]);

    h = undoHistory(h);
    h = pushHistory(h, ["v3"]);
    assert.equal(canRedoHistory(h), false);
    assert.deepEqual(h.present, ["v3"]);
  });
});
