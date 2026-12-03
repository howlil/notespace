import { createStore } from "../../shared/lib/store.ts";

export type RightDockMode = "library" | "sidecards" | "info" | "outline";
export type SideCardsLayout = "tabs" | "stack";

const WIDTH_STORAGE_KEY = "notespace-right-dock-width";
export const RIGHT_DOCK_MIN_WIDTH = 300;
export const RIGHT_DOCK_MAX_WIDTH = 760;
export const RIGHT_DOCK_DEFAULT_WIDTH = 368;

export function clampRightDockWidth(width: number): number {
  if (!Number.isFinite(width)) return RIGHT_DOCK_DEFAULT_WIDTH;
  return Math.max(RIGHT_DOCK_MIN_WIDTH, Math.min(RIGHT_DOCK_MAX_WIDTH, Math.round(width)));
}

function readStoredWidth(): number {
  try {
    if (typeof window === "undefined" || !window.localStorage) return RIGHT_DOCK_DEFAULT_WIDTH;
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return RIGHT_DOCK_DEFAULT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampRightDockWidth(parsed) : RIGHT_DOCK_DEFAULT_WIDTH;
  } catch {
    return RIGHT_DOCK_DEFAULT_WIDTH;
  }
}

function writeStoredWidth(width: number) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(width));
  } catch {
    // Storage unavailable; degrade silently in memory.
  }
}

export type SideCardLocateTarget = {
  noteId: string;
  page?: number;
  highlightId?: string;
  timestampSeconds?: number;
  token: number;
};

let nextLocateToken = 1;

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
}

function createInitialRightDockState(): RightDockState {
  return {
    open: false,
    mode: "library",
    width: readStoredWidth(),
    selectedNoteId: null,
    sideCardIds: [],
    activeSideCardId: null,
    sideCardsLayout: "stack",
    highlightBlockId: null,
    expandedInfoNoteId: null,
    sideCardLocateTarget: null,
    libraryTagFilterId: null,
    libraryTagFilterToken: 0,
  };
}

export const rightDockStore = createStore<RightDockState>(createInitialRightDockState());

export function toggleRightDockMode(mode: RightDockMode) {
  rightDockStore.setState((current) => {
    if (current.open && current.mode === mode) {
      return { ...current, open: false };
    }
    return { ...current, open: true, mode };
  });
}

export function openRightDockMode(mode: RightDockMode) {
  rightDockStore.setState((current) => (
    current.open && current.mode === mode ? current : { ...current, open: true, mode }
  ));
}

export function filterRightDockLibraryByTag(tagId: string) {
  rightDockStore.setState((current) => ({
    ...current,
    open: true,
    mode: "library",
    libraryTagFilterId: tagId,
    libraryTagFilterToken: current.libraryTagFilterToken + 1,
  }));
}

export function closeRightDock() {
  rightDockStore.setState((current) => (
    current.open ? { ...current, open: false } : current
  ));
}

export function toggleRightDock() {
  rightDockStore.setState((current) => ({ ...current, open: !current.open }));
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
  writeStoredWidth(clamped);
  rightDockStore.setState((current) => (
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
  rightDockStore.setState((current) => {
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
  rightDockStore.setState((current) => {
    if (!current.sideCardIds.includes(noteId)) return current;
    const nextSideCardIds = current.sideCardIds.filter((id) => id !== noteId);
    const nextActive = current.activeSideCardId === noteId
      ? (nextSideCardIds[0] ?? null)
      : current.activeSideCardId;
    const nextLocateTarget = current.sideCardLocateTarget?.noteId === noteId
      ? null
      : current.sideCardLocateTarget;
    return {
      ...current,
      sideCardIds: nextSideCardIds,
      activeSideCardId: nextActive,
      sideCardLocateTarget: nextLocateTarget,
    };
  });
}

export function setActiveSideCard(noteId: string) {
  rightDockStore.setState((current) => (
    current.activeSideCardId === noteId && current.selectedNoteId === noteId
      ? current
      : { ...current, activeSideCardId: noteId, selectedNoteId: noteId }
  ));
}

export function setSideCardsLayout(sideCardsLayout: SideCardsLayout) {
  rightDockStore.setState((current) => (
    current.sideCardsLayout === sideCardsLayout ? current : { ...current, sideCardsLayout }
  ));
}

export function setDockHighlightBlockId(highlightBlockId: string | null) {
  rightDockStore.setState((current) => (
    current.highlightBlockId === highlightBlockId ? current : { ...current, highlightBlockId }
  ));
}

export function pruneDeletedCard(noteId: string) {
  rightDockStore.setState((current) => {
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
  });
}
