import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dedupeQuickOpenSearchResults,
  destinationFromSearchResult,
  filterLocalQuickOpenDestinations,
  filterQuickOpenDestinations,
  matchSnippet,
  resolveQuickOpenAction,
  searchResultHref,
  splitHighlightSegments,
  UNPLACED_NOTE_TOAST_MESSAGE,
  type QuickOpenSearchResult,
} from "./quick-open-model.ts";

const result = (overrides: Partial<QuickOpenSearchResult> = {}): QuickOpenSearchResult => ({
  type: "workspace",
  parentId: "parent-1",
  parentTitle: "Backend",
  workspaceId: "workspace/a",
  workspaceTitle: "Distributed Systems",
  excerpt: "Raft",
  ...overrides,
});

test("Quick Open maps workspace results to canonical routes", () => {
  assert.equal(
    searchResultHref(result({ type: "workspace", workspaceId: "workspace/a" })),
    "/workspaces/workspace%2Fa",
  );
});

test("Quick Open destination preserves parent context", () => {
  const destination = destinationFromSearchResult(result());
  assert.equal(destination.kind, "workspace");
  assert.equal(destination.title, "Distributed Systems");
  assert.equal(destination.context, "Backend");
  assert.equal(destination.workspaceId, "workspace/a");

  const rootDest = destinationFromSearchResult(result({ parentId: null, parentTitle: "" }));
  assert.equal(rootDest.context, "Root workspace");
});

test("Quick Open routes unplaced Note search results to their canonical card page", () => {
  const note = result({ type: "note", noteId: "note-1", workspaceId: "", workspaceTitle: "", excerpt: "  First line title\nSecond line" });
  const destination = destinationFromSearchResult(note);
  assert.equal(searchResultHref(note), "/cards/note-1");
  assert.equal(destination.context, "Unplaced Canvas Note");
  assert.equal(destination.title, "First line title");
});

test("Quick Open distinguishes multiple Note instances and defaults empty excerpt titles", () => {
  const first = destinationFromSearchResult(result({
    type: "note",
    noteId: "note-1",
    instanceId: "inst-1",
    workspaceId: "workspace-a",
    excerpt: "",
  }));
  const second = destinationFromSearchResult(result({
    type: "note",
    noteId: "note-2",
    instanceId: "inst-2",
    workspaceId: "workspace-a",
    excerpt: "\n  Second Note Headline  ",
  }));

  assert.equal(first.title, "Canvas Note");
  assert.equal(second.title, "Second Note Headline");
  assert.notEqual(first.key, second.key);
});

test("Quick Open Enter opens unplaced Notes even on Canvas (Heptabase parity), while Shift+Enter places", () => {
  const unplaced = destinationFromSearchResult(result({
    type: "note",
    noteId: "note-orphan",
    workspaceId: "",
    workspaceTitle: "",
    excerpt: "  Orphan   heading \nBody line",
  }));

  assert.equal(unplaced.workspaceId, undefined);
  assert.equal(unplaced.title, "Orphan heading");
  assert.deepEqual(
    resolveQuickOpenAction(unplaced, { canPlaceOnCanvas: true }),
    { type: "navigate-card", noteId: "note-orphan" },
  );
  assert.deepEqual(
    resolveQuickOpenAction(unplaced, { canPlaceOnCanvas: true, placeRequested: true }),
    { type: "place-note", noteId: "note-orphan" },
  );
  assert.deepEqual(
    resolveQuickOpenAction(unplaced, { canPlaceOnCanvas: false }),
    { type: "navigate-card", noteId: "note-orphan" },
  );
  assert.deepEqual(
    resolveQuickOpenAction({ ...unplaced, noteId: undefined }, { canPlaceOnCanvas: false }),
    { type: "toast-unplaced-note", message: UNPLACED_NOTE_TOAST_MESSAGE },
  );
});

test("Quick Open navigates placed Notes and Workspaces, and supports Shift+Enter place & canvas focus", () => {
  const placedNote = destinationFromSearchResult(result({
    type: "note",
    noteId: "note-9",
    workspaceId: "ws-2",
    workspaceTitle: "Design",
    excerpt: "Placed card",
  }));
  assert.deepEqual(
    resolveQuickOpenAction(placedNote, { canPlaceOnCanvas: true }),
    { type: "navigate-workspace", workspaceId: "ws-2", noteId: "note-9" },
  );
  assert.deepEqual(
    resolveQuickOpenAction(placedNote, { canPlaceOnCanvas: true, placeRequested: true }),
    { type: "place-note", noteId: "note-9" },
  );

  const workspace = destinationFromSearchResult(result({
    type: "workspace",
    workspaceId: "ws-7",
  }));
  assert.deepEqual(
    resolveQuickOpenAction(workspace, { canPlaceOnCanvas: false }),
    { type: "navigate-workspace", workspaceId: "ws-7", noteId: undefined },
  );
  assert.deepEqual(
    resolveQuickOpenAction(
      { key: "canvas-el-1", title: "Section A", context: "On this canvas", href: "#", kind: "canvas", elementId: "el-1" },
      { canPlaceOnCanvas: true },
    ),
    { type: "focus-canvas-element", elementId: "el-1" },
  );
  assert.equal(resolveQuickOpenAction(undefined, { canPlaceOnCanvas: true }), null);
});

test("dedupeQuickOpenSearchResults deduplicates notes by noteId and aggregates placementCount", () => {
  const deduped = dedupeQuickOpenSearchResults([
    result({ type: "workspace", workspaceId: "ws-1", workspaceTitle: "Alpha" }),
    result({ type: "note", noteId: "n-1", workspaceId: "ws-1", workspaceTitle: "Alpha", excerpt: "Shared card" }),
    result({ type: "note", noteId: "n-1", workspaceId: "ws-2", workspaceTitle: "Beta", excerpt: "Shared card" }),
    result({ type: "note", noteId: "n-2", workspaceId: "ws-3", workspaceTitle: "Gamma", excerpt: "API counted", placementCount: 4 }),
    result({ type: "workspace", workspaceId: "ws-1", workspaceTitle: "Alpha duplicate" }),
  ]);

  assert.equal(deduped.length, 3);
  assert.equal(deduped[0].kind, "workspace");
  assert.equal(deduped[1].noteId, "n-1");
  assert.equal(deduped[1].placementCount, 2);
  assert.equal(deduped[2].noteId, "n-2");
  assert.equal(deduped[2].placementCount, 4);
});

test("filterQuickOpenDestinations and filterLocalQuickOpenDestinations handle entity chips and 1-char queries", () => {
  const items = [
    destinationFromSearchResult(result({ type: "workspace", workspaceId: "ws-1", workspaceTitle: "Architecture" })),
    destinationFromSearchResult(result({ type: "note", noteId: "n-1", workspaceId: "", workspaceTitle: "", excerpt: "Alpha unplaced" })),
    destinationFromSearchResult(result({ type: "note", noteId: "n-2", workspaceId: "ws-1", workspaceTitle: "Architecture", excerpt: "Canvas note" })),
    { key: "canvas-1", title: "Apex section", context: "On this canvas · frame", href: "#", kind: "canvas" as const, elementId: "sec-1" },
  ];

  assert.equal(filterQuickOpenDestinations(items, "all").length, 4);
  assert.equal(filterQuickOpenDestinations(items, "workspaces").length, 1);
  assert.equal(filterQuickOpenDestinations(items, "cards").length, 2);
  assert.equal(filterQuickOpenDestinations(items, "canvas").length, 2);

  // 1-char query filters locally across title and context
  const oneChar = filterLocalQuickOpenDestinations(items, "a");
  assert.equal(oneChar.length, 4);
  const singleZ = filterLocalQuickOpenDestinations(items, "z");
  assert.equal(singleZ.length, 0);
  const singleX = filterLocalQuickOpenDestinations(items, "x");
  assert.deepEqual(singleX.map((d) => d.key), ["canvas-1"]);
});

test("splitHighlightSegments splits case-insensitive matches safely including regex metacharacters", () => {
  assert.deepEqual(splitHighlightSegments("Distributed Systems", ""), [
    { text: "Distributed Systems", match: false },
  ]);
  assert.deepEqual(splitHighlightSegments("Distributed Systems", "sys"), [
    { text: "Distributed ", match: false },
    { text: "Sys", match: true },
    { text: "tems", match: false },
  ]);
  assert.deepEqual(splitHighlightSegments("C++ (core) [v2]", "c++ [v2]"), [
    { text: "C++", match: true },
    { text: " (core) ", match: false },
    { text: "[v2]", match: true },
  ]);
});

test("a Note result is titled by the server title and explains a body-only match with its snippet", () => {
  const note = result({
    type: "note", noteId: "note-1", workspaceId: "ws-1", workspaceTitle: "Reading",
    title: "Opening heading", excerpt: "…says nothing.\nThe zeppelin appears only here…",
  });
  const destination = destinationFromSearchResult(note);
  assert.equal(destination.title, "Opening heading");
  assert.equal(matchSnippet(destination, "zeppelin"), "…says nothing. The zeppelin appears only here…");
  // The title already explains the hit, and an unrelated query has nothing to show.
  assert.equal(matchSnippet(destination, "heading"), null);
  assert.equal(matchSnippet(destination, "unrelated"), null);
  assert.equal(matchSnippet(destination, "  "), null);
  assert.equal(matchSnippet(destinationFromSearchResult(result()), "raft"), null);
});
