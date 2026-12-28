import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { subscribeEntityEvents, subscribeLibraryChanges } from "../../../platform/api/library-invalidation";
import { getNote, getNotesBatch, restoreTrashedNote, trashNote, updateNote } from "../../../platform/api/note-api";
import {
  createCanvasNoteStore,
  type CanvasNoteEntry,
  type CanvasNoteStore,
  type CanvasNoteStoreDeps,
  type CanvasNoteStoreSnapshot,
  type NoteSaveStatus,
} from "../model/note-store";

const CanvasNoteStoreContext = createContext<CanvasNoteStore | null>(null);
export const CanvasNoteStoreProvider = CanvasNoteStoreContext.Provider;

let sharedNoteStore: CanvasNoteStore | null = null;

export function getSharedNoteStore(): CanvasNoteStore {
  if (!sharedNoteStore) {
    const store = createCanvasNoteStore({
      getNote,
      getNotesBatch,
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
export function useCanvasNoteStore(deps: Omit<CanvasNoteStoreDeps, "getNote" | "getNotesBatch" | "trashNote" | "restoreNote">): CanvasNoteStore {
  const latest = useLatest(deps);
  const [store] = useState(() => createCanvasNoteStore({
    getNote,
    getNotesBatch,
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

const LOADING_NOTE_ENTRY: CanvasNoteEntry = { status: "loading" };
const MISSING_NOTE_ENTRY: CanvasNoteEntry = { status: "missing" };

export function useCanvasNoteSnapshot(store: CanvasNoteStore): CanvasNoteStoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Subscribes only to the aggregate save status, avoiding re-renders when individual note entries load or change. */
export function useCanvasNoteSaveStatus(store: CanvasNoteStore): NoteSaveStatus {
  const cacheRef = useRef<NoteSaveStatus>(store.getSnapshot().save);
  return useSyncExternalStore(
    store.subscribe,
    () => {
      const next = store.getSnapshot().save;
      const prev = cacheRef.current;
      if (prev.state === next.state && prev.message === next.message && prev.recover === next.recover) {
        return prev;
      }
      cacheRef.current = next;
      return next;
    },
    () => cacheRef.current,
  );
}

/** Read-only lookup for embeds and references; subscribes only to `entries[noteId]`. */
export function useReferencedCanvasNote(noteId: string): CanvasNoteEntry {
  const store = useSharedNoteStore();
  const getEntry = () => (noteId ? (store.getSnapshot().entries[noteId] ?? LOADING_NOTE_ENTRY) : MISSING_NOTE_ENTRY);
  const entry = useSyncExternalStore(store.subscribe, getEntry, getEntry);
  useEffect(() => {
    if (noteId) store.ensure([noteId]);
  }, [store, noteId]);
  return entry;
}

function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => { ref.current = value; });
  return ref;
}
