import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_NAV_STORAGE_KEY,
  MAX_CLOSED_TABS,
  MAX_NAV_HISTORY,
  MAX_PERSISTED_NAV_HISTORY,
  browserNavStore,
  canGoBack,
  canGoForward,
  clearUnpinnedTabsInGroup,
  closeTab,
  consumeExplicitHomeNavigation,
  createPinnedFolder,
  createTabGroup,
  deactivateActiveTab,
  deletePinnedFolder,
  deleteTabGroup,
  destinationKey,
  getRestorableActiveTarget,
  getTabCurrentDestination,
  goBack,
  goForward,
  hydrateBrowserNavStoreFromStorage,
  jumpToHistoryIndex,
  markExplicitHomeNavigation,
  movePinToFolder,
  moveTabToGroup,
  navigateActiveTabInPlace,
  openBackgroundTab,
  openDestinationInCurrentTab,
  pinTab,
  pruneDeletedCard,
  pruneDeletedWorkspace,
  renamePinnedFolder,
  renameTabGroup,
  reopenClosedTab,
  reorderPinnedFolders,
  reorderTabGroups,
  reorderTabs,
  resetBrowserNavStore,
  selectAdjacentTab,
  selectTab,
  switchTabGroup,
  syncEntityTitle,
  syncRouteToNavigation,
  togglePinnedFolder,
  unpinTab,
} from "./browser-nav-store.ts";

function installMockStorage(initial: Record<string, string> = {}, options?: { throwOnSet?: boolean }) {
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
      if (options?.throwOnSet) {
        throw new Error("QuotaExceededError");
      }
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
      if (previous) {
        Object.defineProperty(globalThis, "localStorage", previous);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    },
  };
}

test("single-entity tabs, always-reuse deduplication (normal + pinned), and non-mutating pinned tabs", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-1" }, "Networking");
    const ws1Id = browserNavStore.getSnapshot().activeTabId!;
    pinTab(ws1Id);

    // Navigating to another workspace from a pinned tab opens a NEW normal tab without mutating the pinned tab!
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-2" }, "TCP/IP");
    const snap = browserNavStore.getSnapshot();
    assert.equal(snap.tabs.length, 2);
    const pinnedTab = snap.tabs.find((t) => t.id === ws1Id)!;
    assert.deepEqual(pinnedTab.target, { kind: "workspace", workspaceId: "ws-1" });
    assert.equal(pinnedTab.title, "Networking");
    assert.equal(pinnedTab.pinned, true);

    const ws2Id = snap.activeTabId!;
    assert.notEqual(ws2Id, ws1Id);

    // Opening ws-1 again reuses the existing pinned tab in active group instead of creating a duplicate.
    openDestinationInCurrentTab({ kind: "workspace", workspaceId: "ws-1" }, "Networking");
    assert.equal(browserNavStore.getSnapshot().activeTabId, ws1Id);
    assert.equal(browserNavStore.getSnapshot().tabs.length, 2);

    // Opening ws-2 in background reuses the existing normal tab without switching activeTabId.
    const bgReuseId = openBackgroundTab({ kind: "workspace", workspaceId: "ws-2" }, "TCP/IP");
    assert.equal(bgReuseId, ws2Id);
    assert.equal(browserNavStore.getSnapshot().activeTabId, ws1Id);
    assert.equal(browserNavStore.getSnapshot().tabs.length, 2);

    // Opening a brand-new card in background adds 1 normal tab without changing active tab.
    const cardTabId = openBackgroundTab({ kind: "card", noteId: "note-1" }, "HTTP");
    assert.equal(browserNavStore.getSnapshot().activeTabId, ws1Id);
    assert.equal(browserNavStore.getSnapshot().tabs.length, 3);
    assert.deepEqual(getTabCurrentDestination(browserNavStore.getSnapshot().tabs.find((t) => t.id === cardTabId)), {
      kind: "card",
      noteId: "note-1",
    });
  } finally {
    resetBrowserNavStore();
  }
});

test("global per-window Back/Forward navigation spans apps and tabs, truncates forward branch, and preserves temporary tabs", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "map" }, "Map");
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-a" }, "Alpha");
    syncRouteToNavigation({ kind: "card", noteId: "card-1" }, "Card One");
    syncRouteToNavigation({ kind: "cards" }, "Cards");

    assert.equal(canGoBack(browserNavStore.getSnapshot()), true);
    assert.equal(canGoForward(browserNavStore.getSnapshot()), false);
    assert.equal(browserNavStore.getSnapshot().activeTabId, null);
    assert.equal(browserNavStore.getSnapshot().tabs.length, 2);

    // Back from Cards -> Card One activates card-1 tab without closing anything.
    assert.deepEqual(goBack(), { kind: "card", noteId: "card-1" });
    assert.equal(browserNavStore.getSnapshot().tabs.length, 2);
    const cardTab = browserNavStore.getSnapshot().tabs.find((t) => t.target.kind === "card")!;
    assert.equal(browserNavStore.getSnapshot().activeTabId, cardTab.id);

    // Back from temporary tab Card One -> Alpha keeps Card One open!
    assert.deepEqual(goBack(), { kind: "workspace", workspaceId: "ws-a" });
    assert.equal(browserNavStore.getSnapshot().tabs.length, 2);

    // Back -> Map deactivates activeTabId
    assert.deepEqual(goBack(), { kind: "map" });
    assert.equal(browserNavStore.getSnapshot().activeTabId, null);
    assert.equal(canGoBack(browserNavStore.getSnapshot()), false);
    assert.equal(canGoForward(browserNavStore.getSnapshot()), true);

    // Forward -> Alpha
    assert.deepEqual(goForward(), { kind: "workspace", workspaceId: "ws-a" });
    // Navigating to a new destination truncates forward branch (Card One & Cards).
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-b" }, "Beta");
    assert.equal(canGoForward(browserNavStore.getSnapshot()), false);
    assert.deepEqual(
      browserNavStore.getSnapshot().history.map((h) => destinationKey(h.destination)),
      ["map", "workspace:ws-a", "workspace:ws-b"],
    );

    // Jump directly to index 0 (Map)
    assert.deepEqual(jumpToHistoryIndex(0), { kind: "map" });
    assert.equal(browserNavStore.getSnapshot().historyIndex, 0);
  } finally {
    resetBrowserNavStore();
  }
});

test("pinned tabs are protected from closeTab and clearUnpinnedTabsInGroup; close falls back to adjacent -> pinned -> null", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-pin" }, "Pinned");
    const pinnedId = browserNavStore.getSnapshot().activeTabId!;
    pinTab(pinnedId);

    // Attempting to close a pinned tab is a protected no-op.
    assert.equal(closeTab(pinnedId), false);
    assert.equal(browserNavStore.getSnapshot().tabs.length, 1);

    const n1 = openBackgroundTab({ kind: "workspace", workspaceId: "ws-1" }, "One");
    const n2 = openBackgroundTab({ kind: "workspace", workspaceId: "ws-2" }, "Two");
    const n3 = openBackgroundTab({ kind: "card", noteId: "note-3" }, "Three");

    selectTab(n2);
    // Closing active n2 falls back to adjacent n3.
    assert.equal(closeTab(n2), true);
    assert.equal(browserNavStore.getSnapshot().activeTabId, n3);

    // Closing inactive n1 keeps active n3 untouched!
    assert.equal(closeTab(n1), true);
    assert.equal(browserNavStore.getSnapshot().activeTabId, n3);

    // Closing last normal tab n3 falls back to pinned tab in active group.
    assert.equal(closeTab(n3), true);
    assert.equal(browserNavStore.getSnapshot().activeTabId, pinnedId);

    // Reopen closed normal tab, then clear unpinned preserves pinned tab.
    const reopened = reopenClosedTab();
    assert.ok(reopened);
    assert.equal(reopened.id, n3);
    clearUnpinnedTabsInGroup(browserNavStore.getSnapshot().activeGroupId);
    assert.equal(browserNavStore.getSnapshot().tabs.length, 1);
    assert.equal(browserNavStore.getSnapshot().tabs[0].id, pinnedId);
    assert.equal(browserNavStore.getSnapshot().activeTabId, pinnedId);

    // Unpinning and closing the final tab leaves activeTabId = null (fallback to /map).
    unpinTab(pinnedId);
    assert.equal(closeTab(pinnedId), true);
    assert.equal(browserNavStore.getSnapshot().tabs.length, 0);
    assert.equal(browserNavStore.getSnapshot().activeTabId, null);
  } finally {
    resetBrowserNavStore();
  }
});

test("TabGroups restore lastActiveTabId (normal & pinned), preserve pinned status on moveTabToGroup, and protect last group", () => {
  resetBrowserNavStore();
  try {
    const defaultGroupId = browserNavStore.getSnapshot().activeGroupId;
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-a" }, "Alpha");
    const pinnedAlphaId = browserNavStore.getSnapshot().activeTabId!;
    pinTab(pinnedAlphaId);
    selectTab(pinnedAlphaId);

    const workGroupId = createTabGroup("Work");
    renameTabGroup(workGroupId, "Engineering");
    assert.equal(browserNavStore.getSnapshot().activeGroupId, workGroupId);
    assert.equal(browserNavStore.getSnapshot().activeTabId, null);

    syncRouteToNavigation({ kind: "card", noteId: "note-work" }, "Spec");
    const workTabId = browserNavStore.getSnapshot().activeTabId!;

    // Switch back to Default restores pinnedAlphaId (pinned tab restoration!).
    switchTabGroup(defaultGroupId);
    assert.equal(browserNavStore.getSnapshot().activeTabId, pinnedAlphaId);

    // Switch back to Engineering restores workTabId.
    switchTabGroup(workGroupId);
    assert.equal(browserNavStore.getSnapshot().activeTabId, workTabId);

    // Move pinnedAlphaId into Engineering preserves pinned: true at Engineering's pinned root!
    moveTabToGroup(pinnedAlphaId, workGroupId);
    const moved = browserNavStore.getSnapshot().tabs.find((t) => t.id === pinnedAlphaId)!;
    assert.equal(moved.groupId, workGroupId);
    assert.equal(moved.pinned, true);
    assert.equal(moved.folderId, null);
    assert.ok(browserNavStore.getSnapshot().groups.find((g) => g.id === workGroupId)!.pinnedTabIds.includes(pinnedAlphaId));

    // Reorder groups
    reorderTabGroups(workGroupId, defaultGroupId);
    assert.equal(browserNavStore.getSnapshot().groups[0].id, workGroupId);

    // Deleting active Engineering group falls back to Default group.
    deleteTabGroup(workGroupId);
    assert.equal(browserNavStore.getSnapshot().groups.length, 1);
    assert.equal(browserNavStore.getSnapshot().activeGroupId, defaultGroupId);

    // Cannot delete last remaining group (TG-12).
    deleteTabGroup(defaultGroupId);
    assert.equal(browserNavStore.getSnapshot().groups.length, 1);
  } finally {
    resetBrowserNavStore();
  }
});

test("Tab Folders: create, rename, toggle, assign, reorder folders & root pins, delete promotes children", () => {
  resetBrowserNavStore();
  try {
    const ws1 = openBackgroundTab({ kind: "workspace", workspaceId: "ws-1" }, "One");
    const ws2 = openBackgroundTab({ kind: "workspace", workspaceId: "ws-2" }, "Two");
    pinTab(ws1);
    pinTab(ws2);

    // Reorder root pinned tabs
    reorderTabs(ws2, ws1);
    assert.deepEqual(browserNavStore.getSnapshot().groups[0].pinnedTabIds, [ws2, ws1]);

    const folderA = createPinnedFolder("Backend");
    const folderB = createPinnedFolder("Frontend");
    renamePinnedFolder(folderA, "Core Systems");
    togglePinnedFolder(folderA);
    assert.equal(browserNavStore.getSnapshot().pinnedFolders[0].collapsed, true);

    // Reorder folders (TF-09)
    reorderPinnedFolders(folderB, folderA);
    assert.deepEqual(
      browserNavStore.getSnapshot().pinnedFolders.map((f) => f.id),
      [folderB, folderA],
    );

    // Assign pin into folder, then delete folder promotes child back to pinned root.
    movePinToFolder(ws1, folderA);
    assert.equal(browserNavStore.getSnapshot().tabs.find((t) => t.id === ws1)?.folderId, folderA);
    deletePinnedFolder(folderA);
    const promoted = browserNavStore.getSnapshot().tabs.find((t) => t.id === ws1)!;
    assert.equal(promoted.pinned, true);
    assert.equal(promoted.folderId, null);
    assert.ok(browserNavStore.getSnapshot().groups[0].pinnedTabIds.includes(ws1));

    // Ctrl+Tab cycling covers pinned + normal tabs in order
    const ws3 = openBackgroundTab({ kind: "workspace", workspaceId: "ws-3" }, "Three");
    selectTab(ws2);
    assert.deepEqual(selectAdjacentTab(1), { kind: "workspace", workspaceId: "ws-1" });
    assert.deepEqual(selectAdjacentTab(1), { kind: "workspace", workspaceId: "ws-3" });
    assert.deepEqual(selectAdjacentTab(-1), { kind: "workspace", workspaceId: "ws-1" });
    assert.equal(ws3.length > 0, true);
  } finally {
    resetBrowserNavStore();
  }
});

test("entity rename sync and entity deletion pruning across tabs and global history", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-1" }, "Old Name");
    const wsTabId = browserNavStore.getSnapshot().activeTabId!;
    syncRouteToNavigation({ kind: "card", noteId: "card-1" }, "Old Card");
    const cardTabId = browserNavStore.getSnapshot().activeTabId!;

    // Rename updates tab label AND history without changing tab ID (INV-09).
    syncEntityTitle({ kind: "workspace", workspaceId: "ws-1" }, "New Name");
    syncEntityTitle({ kind: "card", noteId: "card-1" }, "New Card");
    const renamedSnap = browserNavStore.getSnapshot();
    assert.equal(renamedSnap.tabs.find((t) => t.id === wsTabId)?.title, "New Name");
    assert.equal(renamedSnap.tabs.find((t) => t.id === cardTabId)?.title, "New Card");
    assert.equal(renamedSnap.history[0].title, "New Name");
    assert.equal(renamedSnap.history[1].title, "New Card");

    // Pruning deleted card removes tab and skips card in history cleanly.
    pruneDeletedCard("card-1");
    assert.equal(browserNavStore.getSnapshot().tabs.some((t) => t.id === cardTabId), false);
    assert.equal(browserNavStore.getSnapshot().activeTabId, wsTabId);
    assert.equal(browserNavStore.getSnapshot().history.length, 1);

    // Pruning deleted workspace removes remaining tab and clears activeTabId.
    pruneDeletedWorkspace("ws-1");
    assert.equal(browserNavStore.getSnapshot().tabs.length, 0);
    assert.equal(browserNavStore.getSnapshot().activeTabId, null);
    assert.equal(browserNavStore.getSnapshot().history.length, 0);
  } finally {
    resetBrowserNavStore();
  }
});

test("pruneDeletedCard and pruneDeletedWorkspace also prune closedTabs so Ctrl+Shift+T cannot reopen deleted entities", () => {
  resetBrowserNavStore();
  try {
    const keepWsTab = openBackgroundTab({ kind: "workspace", workspaceId: "ws-keep" }, "Keep WS");
    const delCardTab = openBackgroundTab({ kind: "card", noteId: "card-del" }, "Deleted Card");
    const delWsTab = openBackgroundTab({ kind: "workspace", workspaceId: "ws-del" }, "Deleted WS");

    closeTab(keepWsTab);
    closeTab(delCardTab);
    closeTab(delWsTab);
    assert.equal(browserNavStore.getSnapshot().closedTabs.length, 3);

    pruneDeletedCard("card-del");
    assert.equal(
      browserNavStore.getSnapshot().closedTabs.some(
        (record) => record.tab.target.kind === "card" && record.tab.target.noteId === "card-del",
      ),
      false,
    );
    assert.equal(browserNavStore.getSnapshot().closedTabs.length, 2);

    pruneDeletedWorkspace("ws-del");
    assert.equal(
      browserNavStore.getSnapshot().closedTabs.some(
        (record) => record.tab.target.kind === "workspace" && record.tab.target.workspaceId === "ws-del",
      ),
      false,
    );
    assert.equal(browserNavStore.getSnapshot().closedTabs.length, 1);

    const reopened = reopenClosedTab();
    assert.ok(reopened);
    assert.deepEqual(reopened.target, { kind: "workspace", workspaceId: "ws-keep" });
    assert.equal(reopenClosedTab(), null);
  } finally {
    resetBrowserNavStore();
  }
});

test("bounded retention, v1->v2 migration, and corrupted storage recovery", () => {
  resetBrowserNavStore();
  try {
    for (let i = 0; i < MAX_NAV_HISTORY + 15; i += 1) {
      syncRouteToNavigation({ kind: "workspace", workspaceId: `ws-h-${i}` }, `WS ${i}`);
    }
    assert.equal(browserNavStore.getSnapshot().history.length, MAX_NAV_HISTORY);

    for (let i = 0; i < MAX_CLOSED_TABS + 10; i += 1) {
      const id = openBackgroundTab({ kind: "workspace", workspaceId: `ws-c-${i}` }, `Close ${i}`);
      closeTab(id);
    }
    assert.equal(browserNavStore.getSnapshot().closedTabs.length, MAX_CLOSED_TABS);
    deactivateActiveTab();
    assert.equal(browserNavStore.getSnapshot().activeTabId, null);
  } finally {
    resetBrowserNavStore();
  }

  // Test seamless v1 -> v2 migration
  const v1Payload = {
    version: 1,
    activeGroupId: "g1",
    activeTabId: "t-pin",
    groups: [{ id: "g1", name: "Engineering", tabIds: ["t-open", "t-map"], lastActiveTabId: "t-open" }],
    pinnedFolders: [{ id: "f1", groupId: "g1", name: "Docs", collapsed: false, tabIds: ["t-pin"] }],
    tabs: [
      {
        id: "t-pin",
        groupId: "g1",
        pinned: true,
        folderId: "f1",
        pinAnchor: { kind: "workspace", workspaceId: "ws-pin" },
        title: "Pinned WS",
        history: [{ destination: { kind: "cards" }, title: "Cards", visitedAt: 1 }],
        cursor: 0,
      },
      {
        id: "t-open",
        groupId: "g1",
        pinned: false,
        folderId: null,
        title: "Open Card",
        history: [{ destination: { kind: "card", noteId: "n-1" }, title: "Open Card", visitedAt: 2 }],
        cursor: 0,
      },
      {
        id: "t-map",
        groupId: "g1",
        pinned: false,
        folderId: null,
        title: "Map",
        history: [{ destination: { kind: "map" }, title: "Map", visitedAt: 3 }],
        cursor: 0,
      },
    ],
  };

  const v1Storage = installMockStorage({ [BROWSER_NAV_STORAGE_KEY]: JSON.stringify(v1Payload) });
  try {
    hydrateBrowserNavStoreFromStorage();
    const migrated = browserNavStore.getSnapshot();
    assert.equal(migrated.storageWarning, null);
    assert.equal(migrated.tabs.length, 2); // non-content "Map" tab dropped cleanly
    const pin = migrated.tabs.find((t) => t.id === "t-pin")!;
    assert.deepEqual(pin.target, { kind: "workspace", workspaceId: "ws-pin" });
    assert.equal(pin.folderId, "f1");
    assert.equal(migrated.activeTabId, "t-pin");
  } finally {
    v1Storage.restore();
    resetBrowserNavStore();
  }

  // Corrupted storage recovery & write failure fallback
  const badStorage = installMockStorage({ [BROWSER_NAV_STORAGE_KEY]: "{not-valid-json" });
  try {
    hydrateBrowserNavStoreFromStorage();
    const recovered = browserNavStore.getSnapshot();
    assert.ok(recovered.storageWarning);
    assert.equal(recovered.groups.length, 1);
    assert.equal(recovered.tabs.length, 0);
  } finally {
    badStorage.restore();
    resetBrowserNavStore();
  }

  const failingStorage = installMockStorage({}, { throwOnSet: true });
  try {
    resetBrowserNavStore();
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-mem" }, "Memory Only");
    const state = browserNavStore.getSnapshot();
    assert.ok(state.storageWarning);
    assert.equal(state.tabs.length, 1);
  } finally {
    failingStorage.restore();
    resetBrowserNavStore();
  }
});

test("navigateActiveTabInPlace drills Parent -> Child -> Grandchild in-place and preserves global Back", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-parent" }, "Parent");
    const initialTabId = browserNavStore.getSnapshot().activeTabId!;

    navigateActiveTabInPlace({ kind: "workspace", workspaceId: "ws-child" }, "Child");
    let snap = browserNavStore.getSnapshot();
    assert.equal(snap.tabs.length, 1);
    assert.equal(snap.activeTabId, initialTabId);
    assert.deepEqual(snap.tabs[0].target, { kind: "workspace", workspaceId: "ws-child" });
    assert.equal(snap.tabs[0].title, "Child");

    navigateActiveTabInPlace({ kind: "workspace", workspaceId: "ws-grandchild" }, "Grandchild");
    snap = browserNavStore.getSnapshot();
    assert.equal(snap.tabs.length, 1);
    assert.equal(snap.activeTabId, initialTabId);
    assert.deepEqual(snap.tabs[0].target, { kind: "workspace", workspaceId: "ws-grandchild" });
    assert.equal(snap.tabs[0].title, "Grandchild");

    assert.deepEqual(goBack(), { kind: "workspace", workspaceId: "ws-child" });
    assert.deepEqual(goBack(), { kind: "workspace", workspaceId: "ws-parent" });
  } finally {
    resetBrowserNavStore();
  }
});

test("navigateActiveTabInPlace does not mutate a pinned active tab", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-pin" }, "Pinned Parent");
    const pinnedId = browserNavStore.getSnapshot().activeTabId!;
    pinTab(pinnedId);

    navigateActiveTabInPlace({ kind: "workspace", workspaceId: "ws-child" }, "Child");
    const snap = browserNavStore.getSnapshot();
    assert.equal(snap.tabs.length, 2);
    const pinnedTab = snap.tabs.find((t) => t.id === pinnedId)!;
    assert.deepEqual(pinnedTab.target, { kind: "workspace", workspaceId: "ws-pin" });
    assert.equal(pinnedTab.title, "Pinned Parent");
    assert.equal(pinnedTab.pinned, true);

    const activeTab = snap.tabs.find((t) => t.id === snap.activeTabId)!;
    assert.notEqual(activeTab.id, pinnedId);
    assert.equal(activeTab.pinned, false);
    assert.deepEqual(activeTab.target, { kind: "workspace", workspaceId: "ws-child" });
  } finally {
    resetBrowserNavStore();
  }
});

test("navigateActiveTabInPlace reuses an already-open tab in the same group without duplicates", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "workspace", workspaceId: "ws-parent" }, "Parent");
    const parentTabId = browserNavStore.getSnapshot().activeTabId!;
    const existingChildId = openBackgroundTab({ kind: "workspace", workspaceId: "ws-child" }, "Child");

    navigateActiveTabInPlace({ kind: "workspace", workspaceId: "ws-child" }, "Child");
    const snap = browserNavStore.getSnapshot();
    assert.equal(snap.tabs.length, 2);
    assert.equal(snap.activeTabId, existingChildId);
    assert.deepEqual(snap.tabs.find((t) => t.id === parentTabId)?.target, {
      kind: "workspace",
      workspaceId: "ws-parent",
    });
  } finally {
    resetBrowserNavStore();
  }
});

test("tags destination participates in global Back/Forward history without collapsing to home", () => {
  resetBrowserNavStore();
  try {
    syncRouteToNavigation({ kind: "map" }, "Map");
    syncRouteToNavigation({ kind: "tags" }, "Tags");
    syncRouteToNavigation({ kind: "cards" }, "Cards");

    const backToTags = goBack();
    assert.deepEqual(backToTags, { kind: "tags" });
    const backToMap = goBack();
    assert.deepEqual(backToMap, { kind: "map" });
    const forwardToTags = goForward();
    assert.deepEqual(forwardToTags, { kind: "tags" });
  } finally {
    resetBrowserNavStore();
  }
});

test("persists and hydrates bounded history (<=50), historyIndex, closedTabs (<=30), and resolves getRestorableActiveTarget", () => {
  const storage = installMockStorage();
  try {
    resetBrowserNavStore();
    for (let i = 0; i < MAX_PERSISTED_NAV_HISTORY + 12; i += 1) {
      syncRouteToNavigation({ kind: "workspace", workspaceId: `ws-hist-${i}` }, `WS ${i}`);
    }
    const cardTabId = openBackgroundTab({ kind: "card", noteId: "note-restore" }, "Restore Card");
    const closedOne = openBackgroundTab({ kind: "workspace", workspaceId: "ws-closed-1" }, "Closed One");
    closeTab(closedOne);
    selectTab(cardTabId);
    assert.deepEqual(goBack(), { kind: "workspace", workspaceId: `ws-hist-${MAX_PERSISTED_NAV_HISTORY + 11}` });

    const persistedRaw = storage.map.get(BROWSER_NAV_STORAGE_KEY);
    assert.ok(persistedRaw);
    const parsed = JSON.parse(persistedRaw) as {
      history: unknown[];
      historyIndex: number;
      closedTabs: unknown[];
    };
    assert.equal(parsed.history.length, MAX_PERSISTED_NAV_HISTORY);
    assert.equal(parsed.historyIndex, MAX_PERSISTED_NAV_HISTORY - 2);
    assert.equal(parsed.closedTabs.length, 1);

    // Rehydrate fresh from storage
    browserNavStore.setState({
      ...browserNavStore.getSnapshot(),
      tabs: [],
      history: [],
      historyIndex: -1,
      closedTabs: [],
      activeTabId: null,
    });
    hydrateBrowserNavStoreFromStorage();

    const hydrated = browserNavStore.getSnapshot();
    assert.equal(hydrated.history.length, MAX_PERSISTED_NAV_HISTORY);
    assert.equal(hydrated.historyIndex, MAX_PERSISTED_NAV_HISTORY - 2);
    assert.equal(canGoBack(hydrated), true);
    assert.equal(canGoForward(hydrated), true);
    assert.equal(hydrated.closedTabs.length, 1);

    const restorableWs = getRestorableActiveTarget();
    assert.ok(restorableWs);
    assert.equal(restorableWs.route, `/workspaces/ws-hist-${MAX_PERSISTED_NAV_HISTORY + 11}`);
    assert.deepEqual(restorableWs.target, {
      kind: "workspace",
      workspaceId: `ws-hist-${MAX_PERSISTED_NAV_HISTORY + 11}`,
    });

    // Forward restores card tab target route
    assert.deepEqual(goForward(), { kind: "card", noteId: "note-restore" });
    const restorableCard = getRestorableActiveTarget();
    assert.ok(restorableCard);
    assert.equal(restorableCard.route, "/cards/note-restore");

    // Reopen closed tab still works after cold-start hydration
    const reopened = reopenClosedTab();
    assert.ok(reopened);
    assert.deepEqual(reopened.target, { kind: "workspace", workspaceId: "ws-closed-1" });

    // Deactivating active tab clears restorable target while preserving tabs
    deactivateActiveTab();
    assert.equal(getRestorableActiveTarget(), null);
    assert.ok(browserNavStore.getSnapshot().tabs.length > 0);
  } finally {
    storage.restore();
    resetBrowserNavStore();
  }
});

test("hydrates legacy v2 payloads without history/closedTabs and sanitizes corrupt entries safely", () => {
  const payload = {
    version: 2,
    activeGroupId: "default",
    activeTabId: "tab-1",
    groups: [{ id: "default", name: "Default", tabIds: ["tab-1"], pinnedTabIds: [], lastActiveTabId: "tab-1" }],
    pinnedFolders: [],
    tabs: [
      {
        id: "tab-1",
        groupId: "default",
        target: { kind: "card", noteId: "n-1" },
        pinned: false,
        folderId: null,
        title: "Card 1",
      },
    ],
    history: [
      { destination: { kind: "invalid" }, title: "Bad", groupId: "default", visitedAt: 1 },
      { destination: { kind: "map" }, title: "Map", groupId: "missing-group", visitedAt: 2 },
    ],
    historyIndex: 99,
    closedTabs: [
      { bad: true },
      {
        closedAt: 10,
        tab: {
          id: "tab-old",
          groupId: "missing-group",
          target: { kind: "workspace", workspaceId: "ws-old" },
          pinned: true,
          folderId: "f-x",
          title: "Old WS",
        },
      },
    ],
  };

  const storage = installMockStorage({ [BROWSER_NAV_STORAGE_KEY]: JSON.stringify(payload) });
  try {
    hydrateBrowserNavStoreFromStorage();
    const snap = browserNavStore.getSnapshot();
    assert.equal(snap.storageWarning, null);
    assert.equal(snap.history.length, 1);
    assert.equal(snap.history[0].groupId, "default");
    assert.equal(snap.historyIndex, 0);
    assert.equal(snap.closedTabs.length, 1);
    assert.equal(snap.closedTabs[0].tab.groupId, "default");
    assert.equal(snap.closedTabs[0].tab.pinned, false);
    assert.equal(snap.closedTabs[0].tab.folderId, null);
    assert.equal(getRestorableActiveTarget()?.route, "/cards/n-1");

    // Explicit Home flag is one-shot
    assert.equal(consumeExplicitHomeNavigation(), false);
    markExplicitHomeNavigation();
    assert.equal(consumeExplicitHomeNavigation(), true);
    assert.equal(consumeExplicitHomeNavigation(), false);
  } finally {
    storage.restore();
    resetBrowserNavStore();
  }
});
