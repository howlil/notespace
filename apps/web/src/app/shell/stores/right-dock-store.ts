import { createStore } from "../../../shared/lib/store.ts";

export type RightDockMode = "library" | "sidecards" | "info" | "outline" | "ai";
export type SideCardsLayout = "tabs" | "stack";

const WIDTH_STORAGE_KEY = "notespace-right-dock-width";
export const RIGHT_DOCK_STATE_STORAGE_KEY = "notespace-right-dock-state-v1";
export const RIGHT_DOCK_MIN_WIDTH = 300;
export const RIGHT_DOCK_MAX_WIDTH = 760;
export const RIGHT_DOCK_DEFAULT_WIDTH = 368;
const MAX_PERSISTED_SIDE_CARDS = 50;

const VALID_MODES = new Set<RightDockMode>(["library", "sidecards", "info", "outline", "ai"]);
const VALID_LAYOUTS = new Set<SideCardsLayout>(["tabs", "stack"]);

export function clampRightDockWidth(width: number): number {
  if (!Number.isFinite(width)) return RIGHT_DOCK_DEFAULT_WIDTH;
  return Math.max(RIGHT_DOCK_MIN_WIDTH, Math.min(RIGHT_DOCK_MAX_WIDTH, Math.round(width)));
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

function readLegacyStoredWidth(): number {
  const storage = getStorage();
  if (!storage) return RIGHT_DOCK_DEFAULT_WIDTH;
  try {
    const raw = storage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return RIGHT_DOCK_DEFAULT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampRightDockWidth(parsed) : RIGHT_DOCK_DEFAULT_WIDTH;
  } catch {
    return RIGHT_DOCK_DEFAULT_WIDTH;
  }
}

type PersistedRightDockPayloadV1 = {
  version: 1;
  open: boolean;
  mode: RightDockMode;
  width: number;
  sideCardIds: string[];
  activeSideCardId: string | null;
  sideCardsLayout: SideCardsLayout;
};

type PersistedRightDockFields = Omit<PersistedRightDockPayloadV1, "version">;

function defaultPersistedFields(): PersistedRightDockFields {
  return {
    open: false,
    mode: "library",
    width: readLegacyStoredWidth(),
    sideCardIds: [],
    activeSideCardId: null,
    sideCardsLayout: "stack",
  };
}

function sanitizePersistedRightDockPayload(parsed: unknown): PersistedRightDockFields | null {
  if (!parsed || typeof parsed !== "object") return null;
  const data = parsed as Record<string, unknown>;
  if (data.version !== undefined && data.version !== 1) return null;

  const open = typeof data.open === "boolean" ? data.open : false;
  const mode: RightDockMode = typeof data.mode === "string" && VALID_MODES.has(data.mode as RightDockMode)
    ? (data.mode as RightDockMode)
    : "library";
  const width = typeof data.width === "number" && Number.isFinite(data.width)
    ? clampRightDockWidth(data.width)
    : readLegacyStoredWidth();

  const seenIds = new Set<string>();
  const sideCardIds: string[] = [];
  if (Array.isArray(data.sideCardIds)) {
    for (const item of data.sideCardIds) {
      if (typeof item === "string" && item.length > 0 && !seenIds.has(item)) {
        seenIds.add(item);
        sideCardIds.push(item);
        if (sideCardIds.length >= MAX_PERSISTED_SIDE_CARDS) break;
      }
    }
  }

  const activeSideCardId = typeof data.activeSideCardId === "string" && seenIds.has(data.activeSideCardId)
    ? data.activeSideCardId
    : (sideCardIds[0] ?? null);

  const sideCardsLayout: SideCardsLayout = typeof data.sideCardsLayout === "string"
    && VALID_LAYOUTS.has(data.sideCardsLayout as SideCardsLayout)
    ? (data.sideCardsLayout as SideCardsLayout)
    : "stack";

  return {
    open,
    mode,
    width,
    sideCardIds,
    activeSideCardId,
    sideCardsLayout,
  };
}

function readPersistedFields(): PersistedRightDockFields {
  const storage = getStorage();
  if (!storage) return defaultPersistedFields();
  try {
    const raw = storage.getItem(RIGHT_DOCK_STATE_STORAGE_KEY);
    if (!raw) return defaultPersistedFields();
    const parsed: unknown = JSON.parse(raw);
    return sanitizePersistedRightDockPayload(parsed) ?? defaultPersistedFields();
  } catch {
    return defaultPersistedFields();
  }
}

function writePersistedState(state: RightDockState) {
  const storage = getStorage();
  if (!storage) return;
  const payload: PersistedRightDockPayloadV1 = {
    version: 1,
    open: state.open,
    mode: state.mode,
    width: state.width,
    sideCardIds: state.sideCardIds.slice(0, MAX_PERSISTED_SIDE_CARDS),
    activeSideCardId: state.activeSideCardId,
    sideCardsLayout: state.sideCardsLayout,
  };
  try {
    storage.setItem(RIGHT_DOCK_STATE_STORAGE_KEY, JSON.stringify(payload));
    storage.setItem(WIDTH_STORAGE_KEY, String(state.width));
  } catch {
    // Storage unavailable; degrade silently in memory.
  }
}

function persistedFieldsChanged(prev: RightDockState, next: RightDockState): boolean {
  return (
    prev.open !== next.open
    || prev.mode !== next.mode
    || prev.width !== next.width
    || prev.activeSideCardId !== next.activeSideCardId
    || prev.sideCardsLayout !== next.sideCardsLayout
    || prev.sideCardIds !== next.sideCardIds
  );
}

export type SideCardLocateTarget = {
  noteId: string;
  page?: number;
  highlightId?: string;
  timestampSeconds?: number;
  token: number;
};

export type PendingAIContext = {
  noteId?: string;
  noteTitle?: string;
  quote?: string;
  prompt?: string;
  mode?: "direct" | "mentor" | "simple" | "quiz" | "synthesize";
  token: number;
};

let nextLocateToken = 1;
let nextAIContextToken = 1;

export interface RightDockState {
  open: boolean;
  mode: RightDockMode;
  width: number;
  selectedNoteId: string | null;
  sideCardIds: string[];
  activeSideCardId: string | null;
  sideCardsLayout: SideCardsLayout;
  highlightBlockId: string | null;
  expandedInfoNoteId: string | null;
  sideCardLocateTarget: SideCardLocateTarget | null;
  libraryTagFilterId: string | null;
  libraryTagFilterToken: number;
  pendingAIContext: PendingAIContext | null;
}

function createInitialRightDockState(): RightDockState {
  const persisted = readPersistedFields();
  return {
    open: persisted.open,
    mode: persisted.mode,
    width: persisted.width,
    selectedNoteId: null,
    sideCardIds: persisted.sideCardIds,
    activeSideCardId: persisted.activeSideCardId,
    sideCardsLayout: persisted.sideCardsLayout,
    highlightBlockId: null,
    expandedInfoNoteId: null,
    sideCardLocateTarget: null,
    libraryTagFilterId: null,
    libraryTagFilterToken: 0,
    pendingAIContext: null,
  };
}

export const rightDockStore = createStore<RightDockState>(createInitialRightDockState());

/** The panel Heptabase's Cmd/Ctrl+3 returns to: the last one used other than the Card Library. */
let recentNonLibraryMode: RightDockMode = rightDockStore.getSnapshot().mode === "library"
  ? "sidecards"
  : rightDockStore.getSnapshot().mode;

function commitRightDockState(updater: (current: RightDockState) => RightDockState) {
  rightDockStore.setState((current) => {
    const next = updater(current);
    if (Object.is(next, current)) return current;
    if (next.mode !== "library") recentNonLibraryMode = next.mode;
    if (persistedFieldsChanged(current, next)) {
      writePersistedState(next);
    }
    return next;
  });
}

export function hydrateRightDockStoreFromStorage() {
  const persisted = readPersistedFields();
  if (persisted.mode !== "library") recentNonLibraryMode = persisted.mode;
  rightDockStore.setState((current) => ({
    ...current,
    open: persisted.open,
    mode: persisted.mode,
    width: persisted.width,
    sideCardIds: persisted.sideCardIds,
    activeSideCardId: persisted.activeSideCardId,
    sideCardsLayout: persisted.sideCardsLayout,
  }));
}

export function toggleRightDockMode(mode: RightDockMode) {
  commitRightDockState((current) => {
    if (current.open && current.mode === mode) {
      return { ...current, open: false };
    }
    return { ...current, open: true, mode };
  });
}

/** Heptabase Cmd/Ctrl+3: show or hide the most recently used right panel other than the Card Library. */
export function toggleRecentRightDockPanel() {
  toggleRightDockMode(recentNonLibraryMode);
}

export function openRightDockMode(mode: RightDockMode) {
  commitRightDockState((current) => (
    current.open && current.mode === mode ? current : { ...current, open: true, mode }
  ));
}

export function openAIWithContext(ctx: Omit<PendingAIContext, "token">) {
  const token = nextAIContextToken++;
  commitRightDockState((current) => ({
    ...current,
    open: true,
    mode: "ai",
    pendingAIContext: { ...ctx, token },
  }));
}

export function clearPendingAIContext() {
  rightDockStore.setState((current) => (
    current.pendingAIContext === null ? current : { ...current, pendingAIContext: null }
  ));
}

export function filterRightDockLibraryByTag(tagId: string) {
  commitRightDockState((current) => ({
    ...current,
    open: true,
    mode: "library",
    libraryTagFilterId: tagId,
    libraryTagFilterToken: current.libraryTagFilterToken + 1,
  }));
}

export function clearRightDockLibraryTagFilter() {
  rightDockStore.setState((current) => (
    current.libraryTagFilterId === null ? current : { ...current, libraryTagFilterId: null }
  ));
}

export function closeRightDock() {
  commitRightDockState((current) => (
    current.open ? { ...current, open: false } : current
  ));
}

export function toggleRightDock() {
  commitRightDockState((current) => ({ ...current, open: !current.open }));
}

let placeNoteDialogHandler: ((noteId: string) => void) | null = null;

export function registerPlaceNoteDialogHandler(handler: ((noteId: string) => void) | null) {
  placeNoteDialogHandler = handler;
  return () => {
    if (placeNoteDialogHandler === handler) {
      placeNoteDialogHandler = null;
    }
  };
}

export function requestPlaceNoteDialog(noteId: string) {
  placeNoteDialogHandler?.(noteId);
}

export function setRightDockWidth(width: number) {
  const clamped = clampRightDockWidth(width);
  commitRightDockState((current) => (
    current.width === clamped ? current : { ...current, width: clamped }
  ));
}

/**
 * Updates the contextual selected Note ID without stealing the user's chosen Library view
 * or reopening a closed dock.
 */
export function selectDockNote(noteId: string | null) {
  rightDockStore.setState((current) => (
    current.selectedNoteId === noteId ? current : { ...current, selectedNoteId: noteId }
  ));
}

export function openNoteInSideCards(
  noteId: string,
  options?: {
    focusDock?: boolean;
    blockId?: string | null;
    expandInfo?: boolean;
    page?: number;
    highlightId?: string;
    timestampSeconds?: number;
  },
) {
  commitRightDockState((current) => {
    const exists = current.sideCardIds.includes(noteId);
    const nextSideCardIds = exists ? current.sideCardIds : [noteId, ...current.sideCardIds];
    const shouldFocus = options?.focusDock !== false;
    const hasLocateTarget =
      options?.page !== undefined
      || options?.highlightId !== undefined
      || options?.timestampSeconds !== undefined;
    const nextLocateTarget: SideCardLocateTarget | null = hasLocateTarget
      ? {
          noteId,
          ...(options?.page !== undefined ? { page: options.page } : {}),
          ...(options?.highlightId !== undefined ? { highlightId: options.highlightId } : {}),
          ...(options?.timestampSeconds !== undefined ? { timestampSeconds: options.timestampSeconds } : {}),
          token: nextLocateToken++,
        }
      : current.sideCardLocateTarget;
    return {
      ...current,
      open: shouldFocus ? true : current.open,
      mode: shouldFocus ? "sidecards" : current.mode,
      selectedNoteId: noteId,
      sideCardIds: nextSideCardIds,
      activeSideCardId: noteId,
      highlightBlockId: options?.blockId ?? null,
      expandedInfoNoteId: options?.expandInfo ? noteId : null,
      sideCardLocateTarget: nextLocateTarget,
    };
  });
}

export function closeSideCard(noteId: string) {
  commitRightDockState((current) => {
    if (!current.sideCardIds.includes(noteId)) return current;
    const nextSideCardIds = current.sideCardIds.filter((id) => id !== noteId);
    const nextActive = current.activeSideCardId === noteId
      ? (nextSideCardIds[0] ?? null)
      : current.activeSideCardId;
    const matchesSelected = current.selectedNoteId === noteId;
    const matchesActive = current.activeSideCardId === noteId;
    const nextSelectedNoteId = matchesSelected ? nextActive : current.selectedNoteId;
    const nextHighlightBlockId = (matchesSelected || matchesActive) ? null : current.highlightBlockId;
    const nextExpandedInfoNoteId = current.expandedInfoNoteId === noteId ? null : current.expandedInfoNoteId;
    const nextLocateTarget = current.sideCardLocateTarget?.noteId === noteId
      ? null
      : current.sideCardLocateTarget;
    return {
      ...current,
      selectedNoteId: nextSelectedNoteId,
      sideCardIds: nextSideCardIds,
      activeSideCardId: nextActive,
      highlightBlockId: nextHighlightBlockId,
      expandedInfoNoteId: nextExpandedInfoNoteId,
      sideCardLocateTarget: nextLocateTarget,
    };
  });
}

export function setActiveSideCard(noteId: string) {
  commitRightDockState((current) => (
    current.activeSideCardId === noteId && current.selectedNoteId === noteId
      ? current
      : { ...current, activeSideCardId: noteId, selectedNoteId: noteId }
  ));
}

export function setSideCardsLayout(sideCardsLayout: SideCardsLayout) {
  commitRightDockState((current) => (
    current.sideCardsLayout === sideCardsLayout ? current : { ...current, sideCardsLayout }
  ));
}

export function setDockHighlightBlockId(highlightBlockId: string | null) {
  rightDockStore.setState((current) => (
    current.highlightBlockId === highlightBlockId ? current : { ...current, highlightBlockId }
  ));
}

export function pruneDeletedCard(noteId: string) {
  commitRightDockState((current) => {
    const matchesSelected = current.selectedNoteId === noteId;
    const inSideCards = current.sideCardIds.includes(noteId);
    const matchesActiveSideCard = current.activeSideCardId === noteId;
    const matchesExpandedInfo = current.expandedInfoNoteId === noteId;
    const matchesLocateTarget = current.sideCardLocateTarget?.noteId === noteId;

    if (
      !matchesSelected
      && !inSideCards
      && !matchesActiveSideCard
      && !matchesExpandedInfo
      && !matchesLocateTarget
    ) {
      return current;
    }

    const nextSideCardIds = inSideCards
      ? current.sideCardIds.filter((id) => id !== noteId)
      : current.sideCardIds;
    const nextActiveSideCardId = matchesActiveSideCard
      ? (nextSideCardIds[0] ?? null)
      : current.activeSideCardId;

    return {
      ...current,
      selectedNoteId: matchesSelected ? null : current.selectedNoteId,
      highlightBlockId: (matchesSelected || matchesActiveSideCard) ? null : current.highlightBlockId,
      sideCardIds: nextSideCardIds,
      activeSideCardId: nextActiveSideCardId,
      expandedInfoNoteId: matchesExpandedInfo ? null : current.expandedInfoNoteId,
      sideCardLocateTarget: matchesLocateTarget ? null : current.sideCardLocateTarget,
    };
  });
}

export function resetRightDockStore() {
  const storage = getStorage();
  if (storage) {
    try {
      storage.removeItem(RIGHT_DOCK_STATE_STORAGE_KEY);
      storage.removeItem(WIDTH_STORAGE_KEY);
    } catch {
      // Ignore storage errors during reset.
    }
  }
  rightDockStore.setState({
    open: false,
    mode: "library",
    width: RIGHT_DOCK_DEFAULT_WIDTH,
    selectedNoteId: null,
    sideCardIds: [],
    activeSideCardId: null,
    sideCardsLayout: "stack",
    highlightBlockId: null,
    expandedInfoNoteId: null,
    sideCardLocateTarget: null,
    libraryTagFilterId: null,
    libraryTagFilterToken: 0,
    pendingAIContext: null,
  });
}
