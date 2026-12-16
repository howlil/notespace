import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { subscribeEntityEvents, subscribeLibraryChanges } from "../../platform/api/library-invalidation";
import { getNote, restoreTrashedNote, trashNote, updateNote } from "../../platform/api/note-api";
import {
  createCanvasNoteStore,
  type CanvasNoteEntry,
  type CanvasNoteStore,
  type CanvasNoteStoreDeps,
  type CanvasNoteStoreSnapshot,
} from "./model/note-store";

const CanvasNoteStoreContext = createContext<CanvasNoteStore | null>(null);
export const CanvasNoteStoreProvider = CanvasNoteStoreContext.Provider;

let sharedNoteStore: CanvasNoteStore | null = null;

export function getSharedNoteStore(): CanvasNoteStore {
  if (!sharedNoteStore) {
    const store = createCanvasNoteStore({
      getNote,
      updateNote,
      trashNote,
      restoreNote: restoreTrashedNote,
    });
    subscribeLibraryChanges(() => {
      for (const [noteId, entry] of Object.entries(store.getSnapshot().entries)) {
        if (entry.status === "trashed" || entry.status === "missing") {
          store.refresh(noteId);
        }
      }
    });
    subscribeEntityEvents((event) => {
      if (event.kind === "card-deleted") {
        store.markDeleted(event.noteId);
        if (store.getSnapshot().entries[event.noteId]) {
          store.refresh(event.noteId);
        }
      } else if (event.kind === "card-restored") {
        if (store.getSnapshot().entries[event.noteId]) {
          store.refresh(event.noteId);
        }
      }
    });
    sharedNoteStore = store;
  }
  return sharedNoteStore;
}

export function useSharedNoteStore(): CanvasNoteStore {
  return useContext(CanvasNoteStoreContext) ?? getSharedNoteStore();
}

/** One store per mounted workspace session: a Canvas re-reads its referenced Notes on entry. */
export function useCanvasNoteStore(deps: Omit<CanvasNoteStoreDeps, "getNote" | "trashNote" | "restoreNote">): CanvasNoteStore {
  const latest = useLatest(deps);
  const [store] = useState(() => createCanvasNoteStore({
    getNote,
    trashNote,
    restoreNote: restoreTrashedNote,
    updateNote: (noteId, document, expectedRevision) => latest.current.updateNote(noteId, document, expectedRevision),
  }));
  useEffect(() => {
    store.reconnectSync();
    const unsubscribeLibrary = subscribeLibraryChanges(() => {
      for (const [noteId, entry] of Object.entries(store.getSnapshot().entries)) {
        if (entry.status === "trashed" || entry.status === "missing") {
          store.refresh(noteId);
        }
      }
    });
    const unsubscribeEntity = subscribeEntityEvents((event) => {
      if (event.kind === "card-deleted") {
        store.markDeleted(event.noteId);
        if (store.getSnapshot().entries[event.noteId]) {
          store.refresh(event.noteId);
        }
      } else if (event.kind === "card-restored") {
        if (store.getSnapshot().entries[event.noteId]) {
          store.refresh(event.noteId);
        }
      }
    });
    return () => {
      unsubscribeLibrary();
      unsubscribeEntity();
      store.dispose();
    };
  }, [store]);
  return store;
}

export function useCanvasNoteSnapshot(store: CanvasNoteStore): CanvasNoteStoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Read-only lookup for embeds and references; shares the active NoteStore cache and in-flight loads. */
export function useReferencedCanvasNote(noteId: string): CanvasNoteEntry {
  const store = useSharedNoteStore();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  useEffect(() => {
    if (noteId) store.ensure([noteId]);
  }, [store, noteId]);
  if (!noteId) return { status: "missing" };
  return snapshot.entries[noteId] ?? { status: "loading" };
}

function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => { ref.current = value; });
  return ref;
}
