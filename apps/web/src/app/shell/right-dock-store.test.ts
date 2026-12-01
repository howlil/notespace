import assert from "node:assert/strict";
import test from "node:test";
import {
  RIGHT_DOCK_MAX_WIDTH,
  clampRightDockWidth,
  closeRightDock,
  closeSideCard,
  openNoteInSideCards,
  pruneDeletedCard,
  resetRightDockStore,
  rightDockStore,
  selectDockNote,
  setRightDockWidth,
  setSideCardsLayout,
  toggleRightDockMode,
} from "./right-dock-store.ts";

test("toggleRightDockMode opens, switches, and collapses when clicking active mode", () => {
  resetRightDockStore();
  assert.equal(rightDockStore.getSnapshot().open, false);

  toggleRightDockMode("library");
  assert.equal(rightDockStore.getSnapshot().open, true);
  assert.equal(rightDockStore.getSnapshot().mode, "library");

  toggleRightDockMode("sidecards");
  assert.equal(rightDockStore.getSnapshot().open, true);
  assert.equal(rightDockStore.getSnapshot().mode, "sidecards");

  toggleRightDockMode("sidecards");
  assert.equal(rightDockStore.getSnapshot().open, false);
});

test("selectDockNote never steals Library mode or reopens a closed dock", () => {
  resetRightDockStore();
  selectDockNote("note-1");
  assert.equal(rightDockStore.getSnapshot().selectedNoteId, "note-1");
  assert.equal(rightDockStore.getSnapshot().open, false);

  toggleRightDockMode("library");
  selectDockNote("note-2");
  assert.equal(rightDockStore.getSnapshot().mode, "library");
  assert.equal(rightDockStore.getSnapshot().selectedNoteId, "note-2");
});

test("openNoteInSideCards deduplicates, activates, and closeSideCard promotes fallback", () => {
  resetRightDockStore();
  openNoteInSideCards("note-a");
  openNoteInSideCards("note-b");
  openNoteInSideCards("note-a");

  const snap = rightDockStore.getSnapshot();
  assert.equal(snap.open, true);
  assert.equal(snap.mode, "sidecards");
  assert.deepEqual(snap.sideCardIds, ["note-b", "note-a"]);
  assert.equal(snap.activeSideCardId, "note-a");

  closeSideCard("note-a");
  assert.deepEqual(rightDockStore.getSnapshot().sideCardIds, ["note-b"]);
  assert.equal(rightDockStore.getSnapshot().activeSideCardId, "note-b");

  setSideCardsLayout("tabs");
  assert.equal(rightDockStore.getSnapshot().sideCardsLayout, "tabs");
  closeRightDock();
  assert.equal(rightDockStore.getSnapshot().open, false);
});

test("openNoteInSideCards supports expandInfo for unified Side Panel Info disclosure", () => {
  resetRightDockStore();
  openNoteInSideCards("note-info", { expandInfo: true });

  const expandedSnap = rightDockStore.getSnapshot();
  assert.equal(expandedSnap.open, true);
  assert.equal(expandedSnap.mode, "sidecards");
  assert.equal(expandedSnap.expandedInfoNoteId, "note-info");

  openNoteInSideCards("note-plain");
  assert.equal(rightDockStore.getSnapshot().expandedInfoNoteId, null);
});

test("clampRightDockWidth enforces 300..760 bounds", () => {
  resetRightDockStore();
  assert.equal(RIGHT_DOCK_MAX_WIDTH, 760);
  assert.equal(clampRightDockWidth(180), 300);
  assert.equal(clampRightDockWidth(900), 760);
  setRightDockWidth(420);
  assert.equal(rightDockStore.getSnapshot().width, 420);
});

test("openNoteInSideCards populates sideCardLocateTarget with increasing token and closeSideCard clears matching target", () => {
  resetRightDockStore();
  openNoteInSideCards("note-other");
  openNoteInSideCards("pdf-1", { page: 4, highlightId: "h-1" });

  const firstTarget = rightDockStore.getSnapshot().sideCardLocateTarget;
  assert.ok(firstTarget);
  assert.equal(firstTarget.noteId, "pdf-1");
  assert.equal(firstTarget.page, 4);
  assert.equal(firstTarget.highlightId, "h-1");

  openNoteInSideCards("pdf-1", { page: 4, highlightId: "h-1" });
  const secondTarget = rightDockStore.getSnapshot().sideCardLocateTarget;
  assert.ok(secondTarget);
  assert.equal(secondTarget.noteId, "pdf-1");
  assert.equal(secondTarget.page, 4);
  assert.equal(secondTarget.highlightId, "h-1");
  assert.ok(secondTarget.token > firstTarget.token);

  closeSideCard("note-other");
  assert.deepEqual(rightDockStore.getSnapshot().sideCardLocateTarget, secondTarget);

  closeSideCard("pdf-1");
  assert.equal(rightDockStore.getSnapshot().sideCardLocateTarget, null);
});

test("pruneDeletedCard removes deleted note from all dock references and promotes fallback side card", () => {
  resetRightDockStore();
  openNoteInSideCards("note-keep");
  openNoteInSideCards("note-del", { blockId: "blk-1", expandInfo: true, page: 3, highlightId: "h-9" });

  const before = rightDockStore.getSnapshot();
  assert.equal(before.selectedNoteId, "note-del");
  assert.equal(before.highlightBlockId, "blk-1");
  assert.deepEqual(before.sideCardIds, ["note-del", "note-keep"]);
  assert.equal(before.activeSideCardId, "note-del");
  assert.equal(before.expandedInfoNoteId, "note-del");
  assert.equal(before.sideCardLocateTarget?.noteId, "note-del");

  // Pruning an unrelated note is a no-op and preserves state reference.
  pruneDeletedCard("note-other");
  assert.equal(rightDockStore.getSnapshot(), before);

  pruneDeletedCard("note-del");
  const after = rightDockStore.getSnapshot();
  assert.equal(after.selectedNoteId, null);
  assert.equal(after.highlightBlockId, null);
  assert.deepEqual(after.sideCardIds, ["note-keep"]);
  assert.equal(after.activeSideCardId, "note-keep");
  assert.equal(after.expandedInfoNoteId, null);
  assert.equal(after.sideCardLocateTarget, null);

  // Pruning the last remaining side card clears activeSideCardId to null.
  pruneDeletedCard("note-keep");
  const finalSnap = rightDockStore.getSnapshot();
  assert.deepEqual(finalSnap.sideCardIds, []);
  assert.equal(finalSnap.activeSideCardId, null);
});
