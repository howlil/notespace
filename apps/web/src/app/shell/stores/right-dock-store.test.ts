import assert from "node:assert/strict";
import test from "node:test";
import {
  RIGHT_DOCK_DEFAULT_WIDTH,
  RIGHT_DOCK_MAX_WIDTH,
  RIGHT_DOCK_STATE_STORAGE_KEY,
  clampRightDockWidth,
  clearPendingAIContext,
  clearRightDockLibraryTagFilter,
  closeRightDock,
  closeSideCard,
  filterRightDockLibraryByTag,
  hydrateRightDockStoreFromStorage,
  openAIWithContext,
  openNoteInSideCards,
  pruneDeletedCard,
  resetRightDockStore,
  rightDockStore,
  selectDockNote,
  setRightDockWidth,
  setSideCardsLayout,
  toggleRightDockMode,
  toggleRecentRightDockPanel,
} from "./right-dock-store.ts";

test("Cmd/Ctrl+3 toggles the last right panel used other than the Card Library", () => {
  resetRightDockStore();
  toggleRightDockMode("outline");
  toggleRightDockMode("library");
  assert.equal(rightDockStore.getSnapshot().mode, "library");
  toggleRecentRightDockPanel();
  assert.deepEqual(
    { open: rightDockStore.getSnapshot().open, mode: rightDockStore.getSnapshot().mode },
    { open: true, mode: "outline" },
  );
  toggleRecentRightDockPanel();
  assert.equal(rightDockStore.getSnapshot().open, false);
  resetRightDockStore();
});

function installMockStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  const mockStorage: Storage = {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };

  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: mockStorage,
  });

  return {
    map,
    restore() {
      if (previous) Object.defineProperty(globalThis, "localStorage", previous);
      else delete (globalThis as Record<string, unknown>).localStorage;
    },
  };
}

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

test("closeSideCard reconciles selectedNoteId, highlightBlockId, and expandedInfoNoteId", () => {
  resetRightDockStore();
  openNoteInSideCards("note-1");
  openNoteInSideCards("note-2", { blockId: "blk-2", expandInfo: true });

  assert.equal(rightDockStore.getSnapshot().selectedNoteId, "note-2");
  assert.equal(rightDockStore.getSnapshot().highlightBlockId, "blk-2");
  assert.equal(rightDockStore.getSnapshot().expandedInfoNoteId, "note-2");

  // Closing an unrelated card preserves current selection and highlight block.
  closeSideCard("note-1");
  assert.equal(rightDockStore.getSnapshot().selectedNoteId, "note-2");
  assert.equal(rightDockStore.getSnapshot().highlightBlockId, "blk-2");
  assert.equal(rightDockStore.getSnapshot().expandedInfoNoteId, "note-2");

  // Reopen another card and close active card: promotes fallback and clears stale block/info.
  openNoteInSideCards("note-3");
  openNoteInSideCards("note-2", { blockId: "blk-2b", expandInfo: true });
  closeSideCard("note-2");
  const afterCloseActive = rightDockStore.getSnapshot();
  assert.equal(afterCloseActive.activeSideCardId, "note-3");
  assert.equal(afterCloseActive.selectedNoteId, "note-3");
  assert.equal(afterCloseActive.highlightBlockId, null);
  assert.equal(afterCloseActive.expandedInfoNoteId, null);

  // Closing the final card clears selectedNoteId and activeSideCardId to null.
  closeSideCard("note-3");
  const afterCloseLast = rightDockStore.getSnapshot();
  assert.equal(afterCloseLast.activeSideCardId, null);
  assert.equal(afterCloseLast.selectedNoteId, null);
});

test("persists and hydrates open, mode, width, sideCardIds, activeSideCardId, and sideCardsLayout safely", () => {
  const storage = installMockStorage();
  try {
    resetRightDockStore();
    setRightDockWidth(480);
    setSideCardsLayout("tabs");
    openNoteInSideCards("card-a");
    openNoteInSideCards("card-b");

    const raw = storage.map.get(RIGHT_DOCK_STATE_STORAGE_KEY);
    assert.ok(raw);
    const saved = JSON.parse(raw) as Record<string, unknown>;
    assert.equal(saved.open, true);
    assert.equal(saved.mode, "sidecards");
    assert.equal(saved.width, 480);
    assert.deepEqual(saved.sideCardIds, ["card-b", "card-a"]);
    assert.equal(saved.activeSideCardId, "card-b");
    assert.equal(saved.sideCardsLayout, "tabs");

    // Reset in memory only, then hydrate from storage
    rightDockStore.setState({
      ...rightDockStore.getSnapshot(),
      open: false,
      mode: "library",
      width: RIGHT_DOCK_DEFAULT_WIDTH,
      sideCardIds: [],
      activeSideCardId: null,
      sideCardsLayout: "stack",
    });
    hydrateRightDockStoreFromStorage();

    const hydrated = rightDockStore.getSnapshot();
    assert.equal(hydrated.open, true);
    assert.equal(hydrated.mode, "sidecards");
    assert.equal(hydrated.width, 480);
    assert.deepEqual(hydrated.sideCardIds, ["card-b", "card-a"]);
    assert.equal(hydrated.activeSideCardId, "card-b");
    assert.equal(hydrated.sideCardsLayout, "tabs");

    // Corrupt storage degrades cleanly to safe defaults
    storage.map.set(RIGHT_DOCK_STATE_STORAGE_KEY, "{broken-json");
    hydrateRightDockStoreFromStorage();
    const fallback = rightDockStore.getSnapshot();
    assert.equal(fallback.open, false);
    assert.equal(fallback.mode, "library");
    assert.deepEqual(fallback.sideCardIds, []);
    assert.equal(fallback.activeSideCardId, null);
    assert.equal(fallback.sideCardsLayout, "stack");

    // Invalid field values inside valid JSON are sanitized
    storage.map.set(RIGHT_DOCK_STATE_STORAGE_KEY, JSON.stringify({
      version: 1,
      open: "yes",
      mode: "bogus",
      width: 99999,
      sideCardIds: ["c1", "", 42, "c1", "c2"],
      activeSideCardId: "not-in-list",
      sideCardsLayout: "invalid",
    }));
    hydrateRightDockStoreFromStorage();
    const sanitized = rightDockStore.getSnapshot();
    assert.equal(sanitized.open, false);
    assert.equal(sanitized.mode, "library");
    assert.equal(sanitized.width, RIGHT_DOCK_MAX_WIDTH);
    assert.deepEqual(sanitized.sideCardIds, ["c1", "c2"]);
    assert.equal(sanitized.activeSideCardId, "c1");
    assert.equal(sanitized.sideCardsLayout, "stack");

    // Tag filter clears cleanly
    filterRightDockLibraryByTag("tag-1");
    assert.equal(rightDockStore.getSnapshot().libraryTagFilterId, "tag-1");
    clearRightDockLibraryTagFilter();
    assert.equal(rightDockStore.getSnapshot().libraryTagFilterId, null);

    // Ask AI with context opens dock in ai mode and clears cleanly
    openAIWithContext({ quote: "Spaced repetition improves retention.", mode: "simple" });
    const aiSnap = rightDockStore.getSnapshot();
    assert.equal(aiSnap.open, true);
    assert.equal(aiSnap.mode, "ai");
    assert.equal(aiSnap.pendingAIContext?.quote, "Spaced repetition improves retention.");
    assert.equal(aiSnap.pendingAIContext?.mode, "simple");
    clearPendingAIContext();
    assert.equal(rightDockStore.getSnapshot().pendingAIContext, null);
  } finally {
    storage.restore();
    resetRightDockStore();
  }
});
