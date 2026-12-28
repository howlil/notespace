import { createStore } from "../../../shared/lib/store.ts";

export const BROWSER_NAV_STORAGE_KEY = "notespace-browser-nav-v1";
export const MAX_NAV_HISTORY = 100;
export const MAX_PERSISTED_NAV_HISTORY = 50;
export const MAX_CLOSED_TABS = 30;

export type TabTarget =
  | { kind: "card"; noteId: string }
  | { kind: "workspace"; workspaceId: string };

export type NavDestination =
  | { kind: "home" }
  | { kind: "map" }
  | { kind: "cards" }
  | { kind: "journal" }
  | { kind: "highlights" }
  | { kind: "tags" }
  | TabTarget;

export type NavHistoryEntry = {
  destination: NavDestination;
  title: string;
  groupId: string;
  visitedAt: number;
};

export type BrowserTab = {
  id: string;
  groupId: string;
  target: TabTarget;
  pinned: boolean;
  folderId: string | null;
  title: string;
};

export type TabGroup = {
  id: string;
  name: string;
  tabIds: string[];
  pinnedTabIds: string[];
  lastActiveTabId: string | null;
};

export type PinnedFolder = {
  id: string;
  groupId: string;
  name: string;
  collapsed: boolean;
  tabIds: string[];
};

export type ClosedTabRecord = {
  tab: BrowserTab;
  closedAt: number;
};

export interface BrowserNavState {
  tabs: BrowserTab[];
  groups: TabGroup[];
  activeGroupId: string;
  activeTabId: string | null;
  pinnedFolders: PinnedFolder[];
  closedTabs: ClosedTabRecord[];
  history: NavHistoryEntry[];
  historyIndex: number;
  storageWarning: string | null;
}

type PersistedBrowserNavPayloadV2 = {
  version: 2;
  tabs: BrowserTab[];
  groups: TabGroup[];
  activeGroupId: string;
  activeTabId: string | null;
  pinnedFolders: PinnedFolder[];
  history?: NavHistoryEntry[];
  historyIndex?: number;
  closedTabs?: ClosedTabRecord[];
};

export type RestorableActiveTarget = {
  tabId: string;
  target: TabTarget;
  route: string;
};

const DEFAULT_GROUP_ID = "default";
let explicitHomeNavigationRequested = false;

export function markExplicitHomeNavigation(): void {
  explicitHomeNavigationRequested = true;
}

export function consumeExplicitHomeNavigation(): boolean {
  const requested = explicitHomeNavigationRequested;
  explicitHomeNavigationRequested = false;
  return requested;
}

export function resolveTabTargetRoute(target: TabTarget): string {
  if (target.kind === "workspace") {
    return `/workspaces/${encodeURIComponent(target.workspaceId)}`;
  }
  return `/cards/${encodeURIComponent(target.noteId)}`;
}

/**
 * Resolves the active tab's entity target and canonical route (`/workspaces/$id` or `/cards/$id`)
 * when a valid persisted activeTabId exists in the active group.
 */
export function getRestorableActiveTarget(
  state: BrowserNavState = browserNavStore.getSnapshot(),
): RestorableActiveTarget | null {
  if (!state.activeTabId) return null;
  const activeTab = state.tabs.find(
    (tab) => tab.id === state.activeTabId && tab.groupId === state.activeGroupId,
  );
  if (!activeTab || !isValidTabTarget(activeTab.target)) return null;
  return {
    tabId: activeTab.id,
    target: activeTab.target,
    route: resolveTabTargetRoute(activeTab.target),
  };
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export function isTabTarget(dest: NavDestination | null | undefined): dest is TabTarget {
  return Boolean(dest && (dest.kind === "workspace" || dest.kind === "card"));
}

export function destinationKey(dest: NavDestination): string {
  if (dest.kind === "workspace") {
    return `workspace:${dest.workspaceId}`;
  }
  if (dest.kind === "card") {
    return `card:${dest.noteId}`;
  }
  return dest.kind;
}

export function canGoBack(state: Pick<BrowserNavState, "history" | "historyIndex">): boolean {
  return state.history.length > 0 && state.historyIndex > 0;
}

export function canGoForward(state: Pick<BrowserNavState, "history" | "historyIndex">): boolean {
  return state.history.length > 0 && state.historyIndex >= 0 && state.historyIndex < state.history.length - 1;
}

export function getTabCurrentDestination(tab: BrowserTab | null | undefined): TabTarget | null {
  return tab ? tab.target : null;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function createDefaultState(storageWarning: string | null = null): BrowserNavState {
  return {
    tabs: [],
    groups: [{ id: DEFAULT_GROUP_ID, name: "Default", tabIds: [], pinnedTabIds: [], lastActiveTabId: null }],
    activeGroupId: DEFAULT_GROUP_ID,
    activeTabId: null,
    pinnedFolders: [],
    closedTabs: [],
    history: [],
    historyIndex: -1,
    storageWarning,
  };
}

function isValidTabTarget(value: unknown): value is TabTarget {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === "card" && typeof candidate.noteId === "string" && candidate.noteId.length > 0) {
    return true;
  }
  if (candidate.kind === "workspace" && typeof candidate.workspaceId === "string" && candidate.workspaceId.length > 0) {
    return true;
  }
  return false;
}

function isValidDestination(value: unknown): value is NavDestination {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.kind === "home" ||
    candidate.kind === "map" ||
    candidate.kind === "cards" ||
    candidate.kind === "journal" ||
    candidate.kind === "highlights" ||
    candidate.kind === "tags"
  ) {
    return true;
  }
  return isValidTabTarget(value);
}

function isValidTabV2(value: unknown): value is BrowserTab {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.groupId === "string" &&
    candidate.groupId.length > 0 &&
    isValidTabTarget(candidate.target) &&
    typeof candidate.pinned === "boolean" &&
    (candidate.folderId === null || typeof candidate.folderId === "string") &&
    typeof candidate.title === "string"
  );
}

type LegacyV1Tab = {
  id: string;
  groupId: string | null;
  pinned: boolean;
  folderId: string | null;
  pinAnchor?: NavDestination;
  title: string;
  history: Array<{ destination: NavDestination; title: string; visitedAt: number }>;
  cursor: number;
};

function isValidTabV1(value: unknown): value is LegacyV1Tab {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    !candidate.id ||
    (candidate.groupId !== null && typeof candidate.groupId !== "string") ||
    typeof candidate.pinned !== "boolean" ||
    (candidate.folderId !== null && typeof candidate.folderId !== "string") ||
    typeof candidate.title !== "string" ||
    !Array.isArray(candidate.history) ||
    candidate.history.length === 0 ||
    typeof candidate.cursor !== "number" ||
    !Number.isInteger(candidate.cursor) ||
    candidate.cursor < 0 ||
    candidate.cursor >= candidate.history.length
  ) {
    return false;
  }
  return candidate.history.every((entry) => (
    Boolean(entry && typeof entry === "object" && isValidDestination((entry as Record<string, unknown>).destination))
  ));
}

function isValidGroupShape(value: unknown): value is Omit<TabGroup, "pinnedTabIds"> & { pinnedTabIds?: string[] } {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.name === "string" &&
    Array.isArray(candidate.tabIds) &&
    candidate.tabIds.every((id) => typeof id === "string") &&
    (candidate.pinnedTabIds === undefined || (
      Array.isArray(candidate.pinnedTabIds) && candidate.pinnedTabIds.every((id) => typeof id === "string")
    )) &&
    (candidate.lastActiveTabId === null || typeof candidate.lastActiveTabId === "string")
  );
}

function isValidPinnedFolderShape(value: unknown): value is Omit<PinnedFolder, "groupId"> & { groupId?: string } {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    (candidate.groupId === undefined || typeof candidate.groupId === "string") &&
    typeof candidate.name === "string" &&
    typeof candidate.collapsed === "boolean" &&
    Array.isArray(candidate.tabIds) &&
    candidate.tabIds.every((id) => typeof id === "string")
  );
}

function isValidHistoryEntry(value: unknown): value is NavHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    isValidDestination(candidate.destination) &&
    typeof candidate.title === "string" &&
    typeof candidate.groupId === "string" &&
    typeof candidate.visitedAt === "number" &&
    Number.isFinite(candidate.visitedAt)
  );
}

function isValidClosedTabRecord(value: unknown): value is ClosedTabRecord {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    isValidTabV2(candidate.tab) &&
    typeof candidate.closedAt === "number" &&
    Number.isFinite(candidate.closedAt)
  );
}

function sliceHistoryForPersistence(
  history: readonly NavHistoryEntry[],
  historyIndex: number,
): { history: NavHistoryEntry[]; historyIndex: number } {
  if (history.length === 0) {
    return { history: [], historyIndex: -1 };
  }
  const safeIndex = Number.isInteger(historyIndex)
    ? Math.max(0, Math.min(history.length - 1, historyIndex))
    : history.length - 1;

  if (history.length <= MAX_PERSISTED_NAV_HISTORY) {
    return {
      history: history.slice(),
      historyIndex: safeIndex,
    };
  }

  let start = history.length - MAX_PERSISTED_NAV_HISTORY;
  if (safeIndex < start) {
    start = safeIndex;
  }
  const sliced = history.slice(start, start + MAX_PERSISTED_NAV_HISTORY);
  return {
    history: sliced,
    historyIndex: Math.max(0, Math.min(sliced.length - 1, safeIndex - start)),
  };
}

function pickFirstPinnedTabInGroup(
  tabs: BrowserTab[],
  group: TabGroup,
  pinnedFolders: PinnedFolder[],
): string | null {
  const validPinned = new Set(
    tabs.filter((tab) => tab.pinned && tab.groupId === group.id).map((tab) => tab.id),
  );
  for (const folder of pinnedFolders) {
    if (folder.groupId !== group.id) continue;
    for (const id of folder.tabIds) {
      if (validPinned.has(id)) return id;
    }
  }
  for (const id of group.pinnedTabIds) {
    if (validPinned.has(id)) return id;
  }
  const fallback = tabs.find((tab) => tab.pinned && tab.groupId === group.id);
  return fallback?.id ?? null;
}

function pickFallbackActiveTab(
  tabs: BrowserTab[],
  group: TabGroup,
  pinnedFolders: PinnedFolder[],
  closedIndex: number,
): string | null {
  if (group.tabIds.length > 0) {
    const nextIdx = Math.min(closedIndex, group.tabIds.length - 1);
    return group.tabIds[Math.max(0, nextIdx)] ?? null;
  }
  return pickFirstPinnedTabInGroup(tabs, group, pinnedFolders);
}

function isValidTabInGroup(tabs: BrowserTab[], groupId: string, tabId: string | null): boolean {
  if (!tabId) return false;
  return tabs.some((tab) => tab.id === tabId && tab.groupId === groupId);
}

function normalizeAndEnforceInvariants(
  rawTabs: BrowserTab[],
  rawGroups: Array<Omit<TabGroup, "pinnedTabIds"> & { pinnedTabIds?: string[] }>,
  rawFolders: Array<Omit<PinnedFolder, "groupId"> & { groupId?: string }>,
  rawActiveGroupId: unknown,
  rawActiveTabId: unknown,
  rawHistory: unknown = undefined,
  rawHistoryIndex: unknown = undefined,
  rawClosedTabs: unknown = undefined,
): BrowserNavState | null {
  if (rawGroups.length === 0) return null;

  const groupIdSet = new Set(rawGroups.map((g) => g.id));
  const fallbackGroupId = rawGroups[0].id;

  // Normalize folders first so every folder has a valid groupId (INV-03).
  const folderGroupById = new Map<string, string>();
  const normalizedFoldersBase = rawFolders.map((folder) => {
    const folderGroupId = folder.groupId && groupIdSet.has(folder.groupId) ? folder.groupId : fallbackGroupId;
    folderGroupById.set(folder.id, folderGroupId);
    return {
      id: folder.id,
      groupId: folderGroupId,
      name: folder.name.trim() || "Folder",
      collapsed: folder.collapsed,
      tabIds: folder.tabIds,
    };
  });

  // Deduplicate tabs per (groupId, target) and enforce INV-02, INV-03, INV-04.
  const seenEntityPerGroup = new Set<string>();
  const normalizedTabs: BrowserTab[] = [];
  const tabById = new Map<string, BrowserTab>();

  for (const tab of rawTabs) {
    const groupId = groupIdSet.has(tab.groupId)
      ? tab.groupId
      : (tab.folderId ? folderGroupById.get(tab.folderId) : undefined) ?? fallbackGroupId;
    const dedupeKey = `${groupId}::${destinationKey(tab.target)}`;
    if (seenEntityPerGroup.has(dedupeKey)) continue;
    seenEntityPerGroup.add(dedupeKey);

    const validFolderId = tab.pinned && tab.folderId && folderGroupById.get(tab.folderId) === groupId
      ? tab.folderId
      : null;

    const cleanTab: BrowserTab = {
      id: tab.id,
      groupId,
      target: tab.target,
      pinned: tab.pinned,
      folderId: validFolderId,
      title: tab.title || (tab.target.kind === "card" ? "Untitled card" : "Untitled workspace"),
    };
    normalizedTabs.push(cleanTab);
    tabById.set(cleanTab.id, cleanTab);
  }

  // Normalize folder membership arrays.
  const pinnedFolders: PinnedFolder[] = normalizedFoldersBase.map((folder) => {
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const id of folder.tabIds) {
      const tab = tabById.get(id);
      if (tab && tab.pinned && tab.folderId === folder.id && tab.groupId === folder.groupId && !seen.has(id)) {
        seen.add(id);
        kept.push(id);
      }
    }
    for (const tab of normalizedTabs) {
      if (tab.pinned && tab.folderId === folder.id && tab.groupId === folder.groupId && !seen.has(tab.id)) {
        seen.add(tab.id);
        kept.push(tab.id);
      }
    }
    return { ...folder, tabIds: kept };
  });

  // Normalize group tabIds, pinnedTabIds, and lastActiveTabId.
  const groups: TabGroup[] = rawGroups.map((group) => {
    const seenNormal = new Set<string>();
    const tabIds: string[] = [];
    for (const id of group.tabIds) {
      const tab = tabById.get(id);
      if (tab && !tab.pinned && tab.groupId === group.id && !seenNormal.has(id)) {
        seenNormal.add(id);
        tabIds.push(id);
      }
    }
    for (const tab of normalizedTabs) {
      if (!tab.pinned && tab.groupId === group.id && !seenNormal.has(tab.id)) {
        seenNormal.add(tab.id);
        tabIds.push(tab.id);
      }
    }

    const seenPinned = new Set<string>();
    const pinnedTabIds: string[] = [];
    for (const id of group.pinnedTabIds ?? []) {
      const tab = tabById.get(id);
      if (tab && tab.pinned && tab.folderId === null && tab.groupId === group.id && !seenPinned.has(id)) {
        seenPinned.add(id);
        pinnedTabIds.push(id);
      }
    }
    for (const tab of normalizedTabs) {
      if (tab.pinned && tab.folderId === null && tab.groupId === group.id && !seenPinned.has(tab.id)) {
        seenPinned.add(tab.id);
        pinnedTabIds.push(tab.id);
      }
    }

    const lastActiveTabId = isValidTabInGroup(normalizedTabs, group.id, group.lastActiveTabId)
      ? group.lastActiveTabId
      : (tabIds[0] ?? pickFirstPinnedTabInGroup(normalizedTabs, { ...group, tabIds, pinnedTabIds }, pinnedFolders));

    return {
      id: group.id,
      name: group.name.trim() || "Default",
      tabIds,
      pinnedTabIds,
      lastActiveTabId,
    };
  });

  const activeGroupId = typeof rawActiveGroupId === "string" && groupIdSet.has(rawActiveGroupId)
    ? rawActiveGroupId
    : fallbackGroupId;

  const activeTabId = typeof rawActiveTabId === "string" && isValidTabInGroup(normalizedTabs, activeGroupId, rawActiveTabId)
    ? rawActiveTabId
    : null;

  const validHistoryRaw = Array.isArray(rawHistory)
    ? rawHistory.filter(isValidHistoryEntry).map((entry) => ({
        destination: entry.destination,
        title: entry.title,
        groupId: groupIdSet.has(entry.groupId) ? entry.groupId : fallbackGroupId,
        visitedAt: entry.visitedAt,
      }))
    : [];
  const requestedHistoryIndex = typeof rawHistoryIndex === "number" && Number.isInteger(rawHistoryIndex)
    ? rawHistoryIndex
    : validHistoryRaw.length - 1;
  const normalizedHistory = sliceHistoryForPersistence(validHistoryRaw, requestedHistoryIndex);

  const normalizedClosedTabs: ClosedTabRecord[] = Array.isArray(rawClosedTabs)
    ? rawClosedTabs
        .filter(isValidClosedTabRecord)
        .slice(0, MAX_CLOSED_TABS)
        .map((record) => ({
          closedAt: record.closedAt,
          tab: {
            id: record.tab.id,
            groupId: groupIdSet.has(record.tab.groupId) ? record.tab.groupId : fallbackGroupId,
            target: record.tab.target,
            pinned: false,
            folderId: null,
            title: record.tab.title || (record.tab.target.kind === "card" ? "Untitled card" : "Untitled workspace"),
          },
        }))
    : [];

  return {
    tabs: normalizedTabs,
    groups,
    activeGroupId,
    activeTabId,
    pinnedFolders,
    closedTabs: normalizedClosedTabs,
    history: normalizedHistory.history,
    historyIndex: normalizedHistory.historyIndex,
    storageWarning: null,
  };
}

function sanitizeLoadedState(parsed: unknown): BrowserNavState | null {
  if (!parsed || typeof parsed !== "object") return null;
  const data = parsed as Record<string, unknown>;
  if (!Array.isArray(data.tabs) || !Array.isArray(data.groups)) return null;
  if (!data.groups.every(isValidGroupShape) || data.groups.length === 0) return null;

  const rawFolders = Array.isArray(data.pinnedFolders)
    ? data.pinnedFolders.filter(isValidPinnedFolderShape)
    : [];

  if (data.version === 2) {
    if (!data.tabs.every(isValidTabV2)) return null;
    return normalizeAndEnforceInvariants(
      data.tabs,
      data.groups,
      rawFolders,
      data.activeGroupId,
      data.activeTabId,
      data.history,
      data.historyIndex,
      data.closedTabs,
    );
  }

  // Seamless v1 -> v2 upgrade: preserve groups, pinned tabs, folders, and content tabs.
  if (data.version === 1) {
    if (!data.tabs.every(isValidTabV1)) return null;
    const fallbackGroupId = data.groups[0].id;
    const migratedTabs: BrowserTab[] = [];
    for (const legacyTab of data.tabs) {
      const candidateDest = legacyTab.pinned && legacyTab.pinAnchor && isValidTabTarget(legacyTab.pinAnchor)
        ? legacyTab.pinAnchor
        : legacyTab.history[legacyTab.cursor]?.destination;
      if (!isValidTabTarget(candidateDest)) continue;
      migratedTabs.push({
        id: legacyTab.id,
        groupId: legacyTab.groupId ?? fallbackGroupId,
        target: candidateDest,
        pinned: legacyTab.pinned,
        folderId: legacyTab.pinned ? legacyTab.folderId : null,
        title: legacyTab.title,
      });
    }
    return normalizeAndEnforceInvariants(
      migratedTabs,
      data.groups,
      rawFolders,
      data.activeGroupId,
      data.activeTabId,
    );
  }

  return null;
}

function readPersistedState(): BrowserNavState {
  const storage = getStorage();
  if (!storage) return createDefaultState(null);

  try {
    const raw = storage.getItem(BROWSER_NAV_STORAGE_KEY);
    if (!raw) return createDefaultState(null);
    const parsed: unknown = JSON.parse(raw);
    const sanitized = sanitizeLoadedState(parsed);
    if (!sanitized) {
      return createDefaultState("Stored browser navigation data was invalid and has been reset.");
    }
    return sanitized;
  } catch {
    return createDefaultState("Stored browser navigation data was corrupted and has been reset.");
  }
}

function writePersistedState(state: BrowserNavState): string | null {
  const storage = getStorage();
  if (!storage) return null;

  const persistedHistory = sliceHistoryForPersistence(state.history, state.historyIndex);
  const payload: PersistedBrowserNavPayloadV2 = {
    version: 2,
    tabs: state.tabs,
    groups: state.groups,
    activeGroupId: state.activeGroupId,
    activeTabId: state.activeTabId,
    pinnedFolders: state.pinnedFolders,
    history: persistedHistory.history,
    historyIndex: persistedHistory.historyIndex,
    closedTabs: state.closedTabs.slice(0, MAX_CLOSED_TABS),
  };

  try {
    storage.setItem(BROWSER_NAV_STORAGE_KEY, JSON.stringify(payload));
    return null;
  } catch {
    return "Unable to persist browser navigation state; continuing in memory.";
  }
}

export const browserNavStore = createStore<BrowserNavState>(createDefaultState(null));

function commitState(updater: (current: BrowserNavState) => BrowserNavState) {
  browserNavStore.setState((current) => {
    const next = updater(current);
    if (Object.is(next, current)) return current;
    const writeWarning = writePersistedState(next);
    if (writeWarning && writeWarning !== next.storageWarning) {
      return { ...next, storageWarning: writeWarning };
    }
    return next;
  });
}

function findActiveGroup(state: BrowserNavState): TabGroup {
  return state.groups.find((g) => g.id === state.activeGroupId) ?? state.groups[0];
}

function appendGlobalHistory(
  history: NavHistoryEntry[],
  historyIndex: number,
  destination: NavDestination,
  title: string,
  groupId: string,
  visitedAt: number,
): { history: NavHistoryEntry[]; historyIndex: number } {
  const currentEntry = historyIndex >= 0 && historyIndex < history.length ? history[historyIndex] : undefined;
  const key = destinationKey(destination);
  if (currentEntry && destinationKey(currentEntry.destination) === key) {
    if (currentEntry.title === title && currentEntry.groupId === groupId) {
      return { history, historyIndex };
    }
    const nextHistory = history.map((entry, idx) => (
      idx === historyIndex ? { ...entry, title, groupId } : entry
    ));
    return { history: nextHistory, historyIndex };
  }

  const truncated = historyIndex >= 0 ? history.slice(0, historyIndex + 1) : [];
  const appended = [...truncated, { destination, title, groupId, visitedAt }];
  const bounded = appended.length > MAX_NAV_HISTORY
    ? appended.slice(appended.length - MAX_NAV_HISTORY)
    : appended;

  return {
    history: bounded,
    historyIndex: bounded.length - 1,
  };
}

function createNormalTab(groupId: string, target: TabTarget, title: string): BrowserTab {
  return {
    id: nextId("tab"),
    groupId,
    target,
    pinned: false,
    folderId: null,
    title,
  };
}

function insertIntoNormalList(group: TabGroup, tabId: string, afterTabId: string | null): TabGroup {
  if (group.tabIds.includes(tabId)) return group;
  const idx = afterTabId ? group.tabIds.indexOf(afterTabId) : -1;
  const tabIds = idx >= 0
    ? [...group.tabIds.slice(0, idx + 1), tabId, ...group.tabIds.slice(idx + 1)]
    : [...group.tabIds, tabId];
  return { ...group, tabIds };
}

function activateOrCreateTargetInGroup(
  current: BrowserNavState,
  groupId: string,
  target: TabTarget,
  title: string,
  options: { activate: boolean; afterTabId?: string | null },
): {
  tabs: BrowserTab[];
  groups: TabGroup[];
  activeGroupId: string;
  activeTabId: string | null;
  tabId: string;
} {
  const targetKey = destinationKey(target);
  const existing = current.tabs.find(
    (tab) => tab.groupId === groupId && destinationKey(tab.target) === targetKey,
  );

  if (existing) {
    const tabs = existing.title === title
      ? current.tabs
      : current.tabs.map((tab) => (
          destinationKey(tab.target) === targetKey ? { ...tab, title } : tab
        ));
    if (!options.activate) {
      return {
        tabs,
        groups: current.groups,
        activeGroupId: current.activeGroupId,
        activeTabId: current.activeTabId,
        tabId: existing.id,
      };
    }
    const groups = current.groups.map((group) => (
      group.id === groupId ? { ...group, lastActiveTabId: existing.id } : group
    ));
    return {
      tabs,
      groups,
      activeGroupId: groupId,
      activeTabId: existing.id,
      tabId: existing.id,
    };
  }

  const newTab = createNormalTab(groupId, target, title);
  const tabs = [
    ...current.tabs.map((tab) => (
      destinationKey(tab.target) === targetKey && tab.title !== title ? { ...tab, title } : tab
    )),
    newTab,
  ];
  const groups = current.groups.map((group) => {
    if (group.id !== groupId) return group;
    const withTab = options.afterTabId !== undefined
      ? insertIntoNormalList(group, newTab.id, options.afterTabId)
      : { ...group, tabIds: [...group.tabIds, newTab.id] };
    return options.activate ? { ...withTab, lastActiveTabId: newTab.id } : withTab;
  });

  return {
    tabs,
    groups,
    activeGroupId: options.activate ? groupId : current.activeGroupId,
    activeTabId: options.activate ? newTab.id : current.activeTabId,
    tabId: newTab.id,
  };
}

/**
 * Syncs the current URL destination with navigation state:
 * - Content entities (workspace / card) reuse an existing tab (normal or pinned) in the active group,
 *   or create 1 new normal tab without mutating any existing tab's target.
 * - App routes (home / map / cards) deactivate the active tab while preserving group context.
 * - Records the destination in global per-window Back/Forward history (no-op if already at current cursor).
 */
export function syncRouteToNavigation(destination: NavDestination, title: string): void {
  const now = Date.now();
  commitState((current) => {
    const activeGroup = findActiveGroup(current);
    const nextHist = appendGlobalHistory(
      current.history,
      current.historyIndex,
      destination,
      title,
      activeGroup.id,
      now,
    );

    if (isTabTarget(destination)) {
      const result = activateOrCreateTargetInGroup(current, activeGroup.id, destination, title, {
        activate: true,
      });
      if (
        result.tabs === current.tabs &&
        result.groups === current.groups &&
        result.activeTabId === current.activeTabId &&
        result.activeGroupId === current.activeGroupId &&
        nextHist.history === current.history &&
        nextHist.historyIndex === current.historyIndex
      ) {
        return current;
      }
      return {
        ...current,
        tabs: result.tabs,
        groups: result.groups,
        activeGroupId: result.activeGroupId,
        activeTabId: result.activeTabId,
        history: nextHist.history,
        historyIndex: nextHist.historyIndex,
      };
    }

    if (
      current.activeTabId === null &&
      nextHist.history === current.history &&
      nextHist.historyIndex === current.historyIndex
    ) {
      return current;
    }

    return {
      ...current,
      activeTabId: null,
      history: nextHist.history,
      historyIndex: nextHist.historyIndex,
    };
  });
}

export function openDestinationInCurrentTab(destination: NavDestination, title: string): void {
  syncRouteToNavigation(destination, title);
}

/**
 * Navigates the currently active unpinned tab in-place to `destination`, keeping its tab ID,
 * order, and tab count unchanged while recording `destination` in global Back/Forward history.
 * - Reuses an existing tab (normal or pinned) in the active group if one already targets `destination`.
 * - Falls back to opening a new normal tab when there is no active tab or the active tab is pinned.
 */
export function navigateActiveTabInPlace(destination: TabTarget, title: string): void {
  const now = Date.now();
  commitState((current) => {
    const activeGroup = findActiveGroup(current);
    const nextHist = appendGlobalHistory(
      current.history,
      current.historyIndex,
      destination,
      title,
      activeGroup.id,
      now,
    );
    const targetKey = destinationKey(destination);
    const existing = current.tabs.find(
      (tab) => tab.groupId === activeGroup.id && destinationKey(tab.target) === targetKey,
    );
    if (!existing) {
      const activeTab = current.activeTabId
        ? current.tabs.find((tab) => tab.id === current.activeTabId && tab.groupId === activeGroup.id)
        : undefined;
      if (activeTab && !activeTab.pinned) {
        const tabs = current.tabs.map((tab) => (
          tab.id === activeTab.id ? { ...tab, target: destination, title } : tab
        ));
        const groups = activeGroup.lastActiveTabId === activeTab.id
          ? current.groups
          : current.groups.map((group) => (
              group.id === activeGroup.id ? { ...group, lastActiveTabId: activeTab.id } : group
            ));
        return {
          ...current,
          tabs,
          groups,
          history: nextHist.history,
          historyIndex: nextHist.historyIndex,
        };
      }
    }

    const result = activateOrCreateTargetInGroup(current, activeGroup.id, destination, title, {
      activate: true,
    });
    if (
      result.tabs === current.tabs &&
      result.groups === current.groups &&
      result.activeTabId === current.activeTabId &&
      result.activeGroupId === current.activeGroupId &&
      nextHist.history === current.history &&
      nextHist.historyIndex === current.historyIndex
    ) {
      return current;
    }
    return {
      ...current,
      tabs: result.tabs,
      groups: result.groups,
      activeGroupId: result.activeGroupId,
      activeTabId: result.activeTabId,
      history: nextHist.history,
      historyIndex: nextHist.historyIndex,
    };
  });
}

/**
 * Opens an entity in the active group without switching focus away from the current tab.
 * Reuses an existing tab (normal or pinned) in the active group if present.
 */
export function openBackgroundTab(destination: TabTarget, title: string): string {
  let resultId = "";
  commitState((current) => {
    const activeGroup = findActiveGroup(current);
    const result = activateOrCreateTargetInGroup(current, activeGroup.id, destination, title, {
      activate: false,
      afterTabId: current.activeTabId,
    });
    resultId = result.tabId;
    if (result.tabs === current.tabs && result.groups === current.groups) {
      return current;
    }
    return {
      ...current,
      tabs: result.tabs,
      groups: result.groups,
    };
  });
  return resultId;
}

export function selectTab(tabId: string): void {
  const now = Date.now();
  commitState((current) => {
    const tab = current.tabs.find((item) => item.id === tabId);
    if (!tab) return current;

    const targetGroupId = current.groups.some((g) => g.id === tab.groupId)
      ? tab.groupId
      : current.activeGroupId;

    const nextHist = appendGlobalHistory(
      current.history,
      current.historyIndex,
      tab.target,
      tab.title,
      targetGroupId,
      now,
    );

    const groups = current.groups.map((group) => (
      group.id === targetGroupId ? { ...group, lastActiveTabId: tabId } : group
    ));

    return {
      ...current,
      activeGroupId: targetGroupId,
      activeTabId: tabId,
      groups,
      history: nextHist.history,
      historyIndex: nextHist.historyIndex,
    };
  });
}

export function getOrderedGroupTabIds(state: BrowserNavState, groupId: string): string[] {
  const group = state.groups.find((g) => g.id === groupId);
  if (!group) return [];
  const validIds = new Set(state.tabs.filter((t) => t.groupId === groupId).map((t) => t.id));
  const ordered: string[] = [];
  const seen = new Set<string>();

  for (const folder of state.pinnedFolders) {
    if (folder.groupId !== groupId) continue;
    for (const id of folder.tabIds) {
      if (validIds.has(id) && !seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
  }
  for (const id of group.pinnedTabIds) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  for (const id of group.tabIds) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

export function selectAdjacentTab(direction: 1 | -1): TabTarget | null {
  let destination: TabTarget | null = null;
  const now = Date.now();
  commitState((current) => {
    const ordered = getOrderedGroupTabIds(current, current.activeGroupId);
    if (ordered.length === 0) return current;
    const currentIdx = current.activeTabId ? ordered.indexOf(current.activeTabId) : -1;
    const nextIdx = currentIdx === -1
      ? (direction === 1 ? 0 : ordered.length - 1)
      : (currentIdx + direction + ordered.length) % ordered.length;
    const nextTabId = ordered[nextIdx];
    const nextTab = current.tabs.find((t) => t.id === nextTabId);
    if (!nextTab) return current;

    destination = nextTab.target;
    const nextHist = appendGlobalHistory(
      current.history,
      current.historyIndex,
      nextTab.target,
      nextTab.title,
      current.activeGroupId,
      now,
    );
    return {
      ...current,
      activeTabId: nextTab.id,
      groups: current.groups.map((group) => (
        group.id === current.activeGroupId ? { ...group, lastActiveTabId: nextTab.id } : group
      )),
      history: nextHist.history,
      historyIndex: nextHist.historyIndex,
    };
  });
  return destination;
}

/**
 * Closes a normal (unpinned) tab.
 * Pinned tabs are protected and cannot be closed directly (must be unpinned first).
 */
export function closeTab(tabId: string): boolean {
  let closed = false;
  const now = Date.now();
  commitState((current) => {
    const target = current.tabs.find((tab) => tab.id === tabId);
    if (!target || target.pinned) return current;

    closed = true;
    const remainingTabs = current.tabs.filter((tab) => tab.id !== tabId);
    const closedTabs: ClosedTabRecord[] = [
      { tab: target, closedAt: now },
      ...current.closedTabs,
    ].slice(0, MAX_CLOSED_TABS);

    let closedIndex = 0;
    const groups = current.groups.map((group) => {
      const idx = group.tabIds.indexOf(tabId);
      if (idx === -1) return group;
      closedIndex = idx;
      const nextTabIds = group.tabIds.filter((id) => id !== tabId);
      const nextGroup = { ...group, tabIds: nextTabIds };
      const nextLastActive = group.lastActiveTabId === tabId
        ? pickFallbackActiveTab(remainingTabs, nextGroup, current.pinnedFolders, closedIndex)
        : group.lastActiveTabId;
      return { ...nextGroup, lastActiveTabId: nextLastActive };
    });

    let activeTabId = current.activeTabId;
    if (activeTabId === tabId) {
      const activeGroup = groups.find((g) => g.id === current.activeGroupId) ?? groups[0];
      activeTabId = pickFallbackActiveTab(remainingTabs, activeGroup, current.pinnedFolders, closedIndex);
    }

    return {
      ...current,
      tabs: remainingTabs,
      groups,
      closedTabs,
      activeTabId,
    };
  });
  return closed;
}

export function reopenClosedTab(): BrowserTab | null {
  let restored: BrowserTab | null = null;
  const now = Date.now();
  commitState((current) => {
    if (current.closedTabs.length === 0) return current;
    const [latest, ...restClosed] = current.closedTabs;
    const original = latest.tab;

    const targetGroupId = current.groups.some((g) => g.id === original.groupId)
      ? original.groupId
      : current.activeGroupId;

    // If the entity is already open in targetGroupId, focus it rather than duplicating.
    const targetKey = destinationKey(original.target);
    const existing = current.tabs.find(
      (tab) => tab.groupId === targetGroupId && destinationKey(tab.target) === targetKey,
    );
    if (existing) {
      restored = existing;
      const nextHist = appendGlobalHistory(
        current.history,
        current.historyIndex,
        existing.target,
        existing.title,
        targetGroupId,
        now,
      );
      return {
        ...current,
        closedTabs: restClosed,
        activeGroupId: targetGroupId,
        activeTabId: existing.id,
        groups: current.groups.map((group) => (
          group.id === targetGroupId ? { ...group, lastActiveTabId: existing.id } : group
        )),
        history: nextHist.history,
        historyIndex: nextHist.historyIndex,
      };
    }

    const restoredTab: BrowserTab = {
      ...original,
      pinned: false,
      folderId: null,
      groupId: targetGroupId,
    };
    restored = restoredTab;

    const nextHist = appendGlobalHistory(
      current.history,
      current.historyIndex,
      restoredTab.target,
      restoredTab.title,
      targetGroupId,
      now,
    );

    return {
      ...current,
      tabs: [...current.tabs, restoredTab],
      groups: current.groups.map((group) => (
        group.id === targetGroupId
          ? { ...group, tabIds: [...group.tabIds, restoredTab.id], lastActiveTabId: restoredTab.id }
          : group
      )),
      closedTabs: restClosed,
      activeGroupId: targetGroupId,
      activeTabId: restoredTab.id,
      history: nextHist.history,
      historyIndex: nextHist.historyIndex,
    };
  });
  return restored;
}

function navigateHistoryToIndex(targetIndex: number): NavDestination | null {
  let destination: NavDestination | null = null;
  commitState((current) => {
    if (current.history.length === 0) return current;
    const clamped = Math.max(0, Math.min(current.history.length - 1, targetIndex));
    if (clamped === current.historyIndex) {
      destination = current.history[clamped]?.destination ?? null;
      return current;
    }
    const entry = current.history[clamped];
    if (!entry) return current;
    destination = entry.destination;

    const groupId = current.groups.some((g) => g.id === entry.groupId)
      ? entry.groupId
      : current.activeGroupId;

    if (isTabTarget(entry.destination)) {
      const result = activateOrCreateTargetInGroup(current, groupId, entry.destination, entry.title, {
        activate: true,
      });
      return {
        ...current,
        tabs: result.tabs,
        groups: result.groups,
        activeGroupId: result.activeGroupId,
        activeTabId: result.activeTabId,
        historyIndex: clamped,
      };
    }

    return {
      ...current,
      activeGroupId: groupId,
      activeTabId: null,
      historyIndex: clamped,
    };
  });
  return destination;
}

export function goBack(): NavDestination | null {
  const current = browserNavStore.getSnapshot();
  if (!canGoBack(current)) return null;
  return navigateHistoryToIndex(current.historyIndex - 1);
}

export function goForward(): NavDestination | null {
  const current = browserNavStore.getSnapshot();
  if (!canGoForward(current)) return null;
  return navigateHistoryToIndex(current.historyIndex + 1);
}

export function jumpToHistoryIndex(index: number): NavDestination | null {
  return navigateHistoryToIndex(index);
}

export function createTabGroup(name: string): string {
  const trimmed = name.trim() || "Tab group";
  const groupId = nextId("group");
  commitState((current) => ({
    ...current,
    groups: [
      ...current.groups,
      { id: groupId, name: trimmed, tabIds: [], pinnedTabIds: [], lastActiveTabId: null },
    ],
    activeGroupId: groupId,
    activeTabId: null,
  }));
  return groupId;
}

export function renameTabGroup(groupId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  commitState((current) => {
    const exists = current.groups.some((g) => g.id === groupId);
    if (!exists) return current;
    return {
      ...current,
      groups: current.groups.map((group) => (
        group.id === groupId ? { ...group, name: trimmed } : group
      )),
    };
  });
}

export function deleteTabGroup(groupId: string): void {
  const now = Date.now();
  commitState((current) => {
    if (current.groups.length <= 1) return current;
    const targetIdx = current.groups.findIndex((g) => g.id === groupId);
    if (targetIdx === -1) return current;

    const remainingGroups = current.groups.filter((g) => g.id !== groupId);
    const removedTabIds = new Set(
      current.tabs.filter((tab) => tab.groupId === groupId).map((tab) => tab.id),
    );
    const removedNormalTabs = current.tabs.filter((tab) => removedTabIds.has(tab.id) && !tab.pinned);
    const remainingTabs = current.tabs.filter((tab) => !removedTabIds.has(tab.id));
    const pinnedFolders = current.pinnedFolders.filter((folder) => folder.groupId !== groupId);

    const closedTabs: ClosedTabRecord[] = [
      ...removedNormalTabs.map((tab) => ({ tab, closedAt: now })),
      ...current.closedTabs,
    ].slice(0, MAX_CLOSED_TABS);

    const fallbackIdx = Math.min(targetIdx, remainingGroups.length - 1);
    const nextActiveGroupId = current.activeGroupId === groupId
      ? remainingGroups[Math.max(0, fallbackIdx)].id
      : current.activeGroupId;

    const nextActiveGroup = remainingGroups.find((g) => g.id === nextActiveGroupId) ?? remainingGroups[0];
    const activeTabRemoved = current.activeTabId ? removedTabIds.has(current.activeTabId) : false;
    const nextActiveTabId = current.activeGroupId === groupId || activeTabRemoved
      ? (isValidTabInGroup(remainingTabs, nextActiveGroup.id, nextActiveGroup.lastActiveTabId)
          ? nextActiveGroup.lastActiveTabId
          : (nextActiveGroup.tabIds[0] ?? pickFirstPinnedTabInGroup(remainingTabs, nextActiveGroup, pinnedFolders)))
      : current.activeTabId;

    return {
      ...current,
      tabs: remainingTabs,
      groups: remainingGroups,
      pinnedFolders,
      activeGroupId: nextActiveGroupId,
      activeTabId: nextActiveTabId,
      closedTabs,
    };
  });
}

export function switchTabGroup(groupId: string): void {
  commitState((current) => {
    if (current.activeGroupId === groupId) return current;
    const targetGroup = current.groups.find((g) => g.id === groupId);
    if (!targetGroup) return current;

    const nextActiveTabId = isValidTabInGroup(current.tabs, groupId, targetGroup.lastActiveTabId)
      ? targetGroup.lastActiveTabId
      : (targetGroup.tabIds[0] ?? pickFirstPinnedTabInGroup(current.tabs, targetGroup, current.pinnedFolders));

    return {
      ...current,
      activeGroupId: groupId,
      activeTabId: nextActiveTabId,
    };
  });
}

export function reorderTabGroups(sourceGroupId: string, targetGroupId: string): void {
  if (sourceGroupId === targetGroupId) return;
  commitState((current) => {
    const fromIdx = current.groups.findIndex((g) => g.id === sourceGroupId);
    const toIdx = current.groups.findIndex((g) => g.id === targetGroupId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return current;
    const nextGroups = [...current.groups];
    const [moved] = nextGroups.splice(fromIdx, 1);
    nextGroups.splice(toIdx, 0, moved);
    return {
      ...current,
      groups: nextGroups,
    };
  });
}

export function clearUnpinnedTabsInGroup(groupId: string): void {
  const now = Date.now();
  commitState((current) => {
    const targetGroup = current.groups.find((g) => g.id === groupId);
    if (!targetGroup || targetGroup.tabIds.length === 0) return current;

    const removedIds = new Set(targetGroup.tabIds);
    const removedTabs = current.tabs.filter((tab) => removedIds.has(tab.id));
    const remainingTabs = current.tabs.filter((tab) => !removedIds.has(tab.id));
    const closedTabs: ClosedTabRecord[] = [
      ...removedTabs.map((tab) => ({ tab, closedAt: now })),
      ...current.closedTabs,
    ].slice(0, MAX_CLOSED_TABS);

    const firstPinned = pickFirstPinnedTabInGroup(remainingTabs, { ...targetGroup, tabIds: [] }, current.pinnedFolders);

    const groups = current.groups.map((group) => (
      group.id === groupId
        ? {
            ...group,
            tabIds: [],
            lastActiveTabId: group.lastActiveTabId && !removedIds.has(group.lastActiveTabId)
              ? group.lastActiveTabId
              : firstPinned,
          }
        : group
    ));

    const activeTabRemoved = current.activeTabId ? removedIds.has(current.activeTabId) : false;
    const nextActiveTabId = activeTabRemoved ? firstPinned : current.activeTabId;

    return {
      ...current,
      tabs: remainingTabs,
      groups,
      closedTabs,
      activeTabId: nextActiveTabId,
    };
  });
}

/**
 * Moves a tab to another Tab Group.
 * - Normal tabs remain normal in the destination group.
 * - Pinned tabs remain pinned at the destination group's pinned root (folderId = null).
 * - Deduplicates if the destination group already contains the same entity.
 */
export function moveTabToGroup(tabId: string, targetGroupId: string): void {
  commitState((current) => {
    const tab = current.tabs.find((item) => item.id === tabId);
    const targetGroup = current.groups.find((g) => g.id === targetGroupId);
    if (!tab || !targetGroup || tab.groupId === targetGroupId) return current;

    const sourceGroupId = tab.groupId;
    const targetKey = destinationKey(tab.target);
    const existingInTarget = current.tabs.find(
      (item) => item.groupId === targetGroupId && destinationKey(item.target) === targetKey,
    );

    const pinnedFolders = current.pinnedFolders.map((folder) => (
      folder.tabIds.includes(tabId)
        ? { ...folder, tabIds: folder.tabIds.filter((id) => id !== tabId) }
        : folder
    ));

    if (existingInTarget) {
      // Merge into destination tab (preserving pinned if either was pinned) and drop moved tab.
      const shouldBePinned = existingInTarget.pinned || tab.pinned;
      const mergedTargetTab: BrowserTab = {
        ...existingInTarget,
        pinned: shouldBePinned,
        folderId: shouldBePinned ? existingInTarget.folderId : null,
      };
      const remainingTabs = current.tabs
        .filter((item) => item.id !== tabId)
        .map((item) => (item.id === existingInTarget.id ? mergedTargetTab : item));

      const groups = current.groups.map((group) => {
        if (group.id === sourceGroupId) {
          const nextTabIds = group.tabIds.filter((id) => id !== tabId);
          const nextPinnedIds = group.pinnedTabIds.filter((id) => id !== tabId);
          const nextGroup = { ...group, tabIds: nextTabIds, pinnedTabIds: nextPinnedIds };
          const nextLast = group.lastActiveTabId === tabId
            ? pickFallbackActiveTab(remainingTabs, nextGroup, pinnedFolders, 0)
            : group.lastActiveTabId;
          return { ...nextGroup, lastActiveTabId: nextLast };
        }
        if (group.id === targetGroupId) {
          const nextTabIds = shouldBePinned
            ? group.tabIds.filter((id) => id !== existingInTarget.id)
            : group.tabIds;
          const nextPinnedIds = shouldBePinned && mergedTargetTab.folderId === null && !group.pinnedTabIds.includes(existingInTarget.id)
            ? [...group.pinnedTabIds, existingInTarget.id]
            : group.pinnedTabIds;
          return {
            ...group,
            tabIds: nextTabIds,
            pinnedTabIds: nextPinnedIds,
            lastActiveTabId: current.activeTabId === tabId ? existingInTarget.id : group.lastActiveTabId,
          };
        }
        return group;
      });

      return {
        ...current,
        tabs: remainingTabs,
        groups,
        pinnedFolders,
        activeGroupId: current.activeTabId === tabId ? targetGroupId : current.activeGroupId,
        activeTabId: current.activeTabId === tabId ? existingInTarget.id : current.activeTabId,
      };
    }

    const updatedTab: BrowserTab = {
      ...tab,
      groupId: targetGroupId,
      folderId: null,
    };
    const nextTabs = current.tabs.map((item) => (item.id === tabId ? updatedTab : item));

    const groups = current.groups.map((group) => {
      if (group.id === sourceGroupId) {
        const nextTabIds = group.tabIds.filter((id) => id !== tabId);
        const nextPinnedIds = group.pinnedTabIds.filter((id) => id !== tabId);
        const nextGroup = { ...group, tabIds: nextTabIds, pinnedTabIds: nextPinnedIds };
        const nextLast = group.lastActiveTabId === tabId
          ? pickFallbackActiveTab(nextTabs, nextGroup, pinnedFolders, 0)
          : group.lastActiveTabId;
        return { ...nextGroup, lastActiveTabId: nextLast };
      }
      if (group.id === targetGroupId) {
        return {
          ...group,
          tabIds: updatedTab.pinned
            ? group.tabIds
            : (group.tabIds.includes(tabId) ? group.tabIds : [...group.tabIds, tabId]),
          pinnedTabIds: updatedTab.pinned
            ? (group.pinnedTabIds.includes(tabId) ? group.pinnedTabIds : [...group.pinnedTabIds, tabId])
            : group.pinnedTabIds,
          lastActiveTabId: current.activeTabId === tabId ? tabId : group.lastActiveTabId,
        };
      }
      return group;
    });

    return {
      ...current,
      tabs: nextTabs,
      groups,
      pinnedFolders,
      activeGroupId: current.activeTabId === tabId ? targetGroupId : current.activeGroupId,
    };
  });
}

export function pinTab(tabId: string): void {
  commitState((current) => {
    const tab = current.tabs.find((item) => item.id === tabId);
    if (!tab || tab.pinned) return current;

    const updatedTab: BrowserTab = {
      ...tab,
      pinned: true,
      folderId: null,
    };

    const groups = current.groups.map((group) => {
      if (group.id !== tab.groupId) return group;
      return {
        ...group,
        tabIds: group.tabIds.filter((id) => id !== tabId),
        pinnedTabIds: group.pinnedTabIds.includes(tabId)
          ? group.pinnedTabIds
          : [...group.pinnedTabIds, tabId],
      };
    });

    return {
      ...current,
      tabs: current.tabs.map((item) => (item.id === tabId ? updatedTab : item)),
      groups,
    };
  });
}

export function unpinTab(tabId: string): void {
  commitState((current) => {
    const tab = current.tabs.find((item) => item.id === tabId);
    if (!tab || !tab.pinned) return current;

    const updatedTab: BrowserTab = {
      ...tab,
      pinned: false,
      folderId: null,
    };

    const pinnedFolders = current.pinnedFolders.map((folder) => (
      folder.tabIds.includes(tabId)
        ? { ...folder, tabIds: folder.tabIds.filter((id) => id !== tabId) }
        : folder
    ));

    const groups = current.groups.map((group) => {
      if (group.id !== tab.groupId) return group;
      return {
        ...group,
        pinnedTabIds: group.pinnedTabIds.filter((id) => id !== tabId),
        tabIds: group.tabIds.includes(tabId) ? group.tabIds : [...group.tabIds, tabId],
      };
    });

    return {
      ...current,
      tabs: current.tabs.map((item) => (item.id === tabId ? updatedTab : item)),
      groups,
      pinnedFolders,
    };
  });
}

export function createPinnedFolder(name: string, groupId?: string): string {
  const trimmed = name.trim() || "Folder";
  const folderId = nextId("pfolder");
  commitState((current) => {
    const targetGroupId = groupId && current.groups.some((g) => g.id === groupId)
      ? groupId
      : current.activeGroupId;
    return {
      ...current,
      pinnedFolders: [
        ...current.pinnedFolders,
        { id: folderId, groupId: targetGroupId, name: trimmed, collapsed: false, tabIds: [] },
      ],
    };
  });
  return folderId;
}

export function renamePinnedFolder(folderId: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  commitState((current) => ({
    ...current,
    pinnedFolders: current.pinnedFolders.map((folder) => (
      folder.id === folderId ? { ...folder, name: trimmed } : folder
    )),
  }));
}

export function togglePinnedFolder(folderId: string): void {
  commitState((current) => ({
    ...current,
    pinnedFolders: current.pinnedFolders.map((folder) => (
      folder.id === folderId ? { ...folder, collapsed: !folder.collapsed } : folder
    )),
  }));
}

export function deletePinnedFolder(folderId: string): void {
  commitState((current) => {
    const folder = current.pinnedFolders.find((item) => item.id === folderId);
    if (!folder) return current;

    const promotedIds = folder.tabIds.filter((id) =>
      current.tabs.some((tab) => tab.id === id && tab.pinned && tab.folderId === folderId),
    );

    return {
      ...current,
      pinnedFolders: current.pinnedFolders.filter((item) => item.id !== folderId),
      tabs: current.tabs.map((tab) => (
        tab.folderId === folderId ? { ...tab, folderId: null } : tab
      )),
      groups: current.groups.map((group) => {
        if (group.id !== folder.groupId) return group;
        const existing = new Set(group.pinnedTabIds);
        const additions = promotedIds.filter((id) => !existing.has(id));
        return { ...group, pinnedTabIds: [...group.pinnedTabIds, ...additions] };
      }),
    };
  });
}

export function movePinToFolder(tabId: string, folderId: string | null): void {
  commitState((current) => {
    const tab = current.tabs.find((item) => item.id === tabId);
    if (!tab) return current;
    const targetFolder = folderId !== null
      ? current.pinnedFolders.find((f) => f.id === folderId)
      : null;
    if (folderId !== null && !targetFolder) {
      return current;
    }

    const targetGroupId = targetFolder ? targetFolder.groupId : tab.groupId;
    if (targetGroupId !== tab.groupId) {
      // Cross-group move via folder assignment is not allowed unless in same group.
      return current;
    }

    const updatedTab: BrowserTab = {
      ...tab,
      pinned: true,
      folderId,
    };

    const groups = current.groups.map((group) => {
      if (group.id !== tab.groupId) return group;
      const withoutNormal = group.tabIds.filter((id) => id !== tabId);
      const withoutRootPin = group.pinnedTabIds.filter((id) => id !== tabId);
      return {
        ...group,
        tabIds: withoutNormal,
        pinnedTabIds: folderId === null ? [...withoutRootPin, tabId] : withoutRootPin,
      };
    });

    const pinnedFolders = current.pinnedFolders.map((folder) => {
      const withoutTab = folder.tabIds.filter((id) => id !== tabId);
      if (folder.id === folderId) {
        return { ...folder, tabIds: [...withoutTab, tabId] };
      }
      return withoutTab.length === folder.tabIds.length ? folder : { ...folder, tabIds: withoutTab };
    });

    return {
      ...current,
      tabs: current.tabs.map((item) => (item.id === tabId ? updatedTab : item)),
      groups,
      pinnedFolders,
    };
  });
}

function moveIdInArray(ids: string[], sourceId: string, targetId: string): string[] {
  const fromIdx = ids.indexOf(sourceId);
  const toIdx = ids.indexOf(targetId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return ids;
  const copy = [...ids];
  const [moved] = copy.splice(fromIdx, 1);
  copy.splice(toIdx, 0, moved);
  return copy;
}

export function reorderPinnedFolders(sourceFolderId: string, targetFolderId: string): void {
  if (sourceFolderId === targetFolderId) return;
  commitState((current) => {
    const source = current.pinnedFolders.find((f) => f.id === sourceFolderId);
    const target = current.pinnedFolders.find((f) => f.id === targetFolderId);
    if (!source || !target || source.groupId !== target.groupId) return current;

    const fromIdx = current.pinnedFolders.findIndex((f) => f.id === sourceFolderId);
    const toIdx = current.pinnedFolders.findIndex((f) => f.id === targetFolderId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return current;
    const copy = [...current.pinnedFolders];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    return {
      ...current,
      pinnedFolders: copy,
    };
  });
}

export function reorderTabs(sourceTabId: string, targetTabId: string): void {
  if (sourceTabId === targetTabId) return;
  commitState((current) => {
    const source = current.tabs.find((t) => t.id === sourceTabId);
    const target = current.tabs.find((t) => t.id === targetTabId);
    if (!source || !target || source.groupId !== target.groupId) return current;

    if (!source.pinned && !target.pinned) {
      return {
        ...current,
        groups: current.groups.map((group) => (
          group.id === source.groupId
            ? { ...group, tabIds: moveIdInArray(group.tabIds, sourceTabId, targetTabId) }
            : group
        )),
      };
    }

    if (source.pinned && target.pinned && source.folderId && source.folderId === target.folderId) {
      return {
        ...current,
        pinnedFolders: current.pinnedFolders.map((folder) => (
          folder.id === source.folderId
            ? { ...folder, tabIds: moveIdInArray(folder.tabIds, sourceTabId, targetTabId) }
            : folder
        )),
      };
    }

    if (source.pinned && target.pinned && !source.folderId && !target.folderId) {
      return {
        ...current,
        groups: current.groups.map((group) => (
          group.id === source.groupId
            ? { ...group, pinnedTabIds: moveIdInArray(group.pinnedTabIds, sourceTabId, targetTabId) }
            : group
        )),
      };
    }

    return current;
  });
}

export function syncEntityTitle(target: TabTarget, title: string): void {
  const trimmed = title.trim();
  if (!trimmed) return;
  const key = destinationKey(target);
  commitState((current) => {
    let changed = false;
    const tabs = current.tabs.map((tab) => {
      if (destinationKey(tab.target) === key && tab.title !== trimmed) {
        changed = true;
        return { ...tab, title: trimmed };
      }
      return tab;
    });
    const history = current.history.map((entry) => {
      if (destinationKey(entry.destination) === key && entry.title !== trimmed) {
        changed = true;
        return { ...entry, title: trimmed };
      }
      return entry;
    });
    if (!changed) return current;
    return { ...current, tabs, history };
  });
}

export function pruneDeletedEntity(target: TabTarget): void {
  const key = destinationKey(target);
  commitState((current) => {
    const removedIds = new Set(
      current.tabs.filter((tab) => destinationKey(tab.target) === key).map((tab) => tab.id),
    );
    const survivingTabs = current.tabs.filter((tab) => !removedIds.has(tab.id));

    // Prune deleted entity from global Back/Forward history and adjust cursor cleanly.
    const nextHistory: NavHistoryEntry[] = [];
    let nextHistoryIndex = -1;
    current.history.forEach((entry, idx) => {
      if (destinationKey(entry.destination) === key) return;
      nextHistory.push(entry);
      if (idx <= current.historyIndex) {
        nextHistoryIndex = nextHistory.length - 1;
      }
    });
    if (nextHistory.length > 0 && nextHistoryIndex === -1) {
      nextHistoryIndex = 0;
    }

    const closedTabs = current.closedTabs.filter((record) => destinationKey(record.tab.target) !== key);

    if (
      removedIds.size === 0 &&
      nextHistory.length === current.history.length &&
      closedTabs.length === current.closedTabs.length
    ) {
      return current;
    }

    const pinnedFolders = current.pinnedFolders.map((folder) => ({
      ...folder,
      tabIds: folder.tabIds.filter((id) => !removedIds.has(id)),
    }));

    const groups = current.groups.map((group) => {
      const nextTabIds = group.tabIds.filter((id) => !removedIds.has(id));
      const nextPinnedIds = group.pinnedTabIds.filter((id) => !removedIds.has(id));
      const nextGroup = { ...group, tabIds: nextTabIds, pinnedTabIds: nextPinnedIds };
      const nextLastActive = group.lastActiveTabId && !removedIds.has(group.lastActiveTabId)
        ? group.lastActiveTabId
        : pickFallbackActiveTab(survivingTabs, nextGroup, pinnedFolders, 0);
      return { ...nextGroup, lastActiveTabId: nextLastActive };
    });

    let activeTabId = current.activeTabId;
    if (activeTabId && removedIds.has(activeTabId)) {
      const activeGroup = groups.find((g) => g.id === current.activeGroupId) ?? groups[0];
      activeTabId = isValidTabInGroup(survivingTabs, activeGroup.id, activeGroup.lastActiveTabId)
        ? activeGroup.lastActiveTabId
        : pickFallbackActiveTab(survivingTabs, activeGroup, pinnedFolders, 0);
    }

    return {
      ...current,
      tabs: survivingTabs,
      groups,
      pinnedFolders,
      closedTabs,
      history: nextHistory,
      historyIndex: nextHistoryIndex,
      activeTabId,
    };
  });
}

export function pruneDeletedWorkspace(workspaceId: string): void {
  pruneDeletedEntity({ kind: "workspace", workspaceId });
}

export function pruneDeletedCard(noteId: string): void {
  pruneDeletedEntity({ kind: "card", noteId });
}

export function deactivateActiveTab(): void {
  commitState((current) => (
    current.activeTabId === null ? current : { ...current, activeTabId: null }
  ));
}

export function resetBrowserNavStore(): void {
  explicitHomeNavigationRequested = false;
  const storage = getStorage();
  if (storage) {
    try {
      storage.removeItem(BROWSER_NAV_STORAGE_KEY);
    } catch {
      // Ignore storage errors during reset.
    }
  }
  browserNavStore.setState(createDefaultState(null));
}

export function hydrateBrowserNavStoreFromStorage(): void {
  browserNavStore.setState(readPersistedState());
}
