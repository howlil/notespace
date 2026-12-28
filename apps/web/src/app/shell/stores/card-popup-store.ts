import { createStore } from "../../../shared/lib/store.ts";

/**
 * The Card Popup (Heptabase): one card edited in place over the current page, without leaving it.
 * It is the fourth Card surface beside Canvas, Side Cards and the full page; no URL carries it.
 */
export interface CardPopupState {
  noteId: string | null;
  /** Bumped on every open so re-opening the same card refocuses it. */
  token: number;
}

const initialCardPopupState: CardPopupState = { noteId: null, token: 0 };

export const cardPopupStore = createStore<CardPopupState>(initialCardPopupState);

export function openCardPopup(noteId: string) {
  const id = noteId.trim();
  if (!id) return;
  cardPopupStore.setState((current) => ({ noteId: id, token: current.token + 1 }));
}

export function closeCardPopup() {
  cardPopupStore.setState((current) => (current.noteId === null ? current : { ...current, noteId: null }));
}

/** Closes the popup when its card was trashed or deleted elsewhere. */
export function pruneCardPopup(noteId: string) {
  cardPopupStore.setState((current) => (current.noteId === noteId ? { ...current, noteId: null } : current));
}

export function resetCardPopupStore() {
  cardPopupStore.setState(initialCardPopupState);
}
