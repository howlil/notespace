import type { Note } from "../../../platform/api/note-api";
import {
  areNoteDocumentsEqual,
  emptyNoteDocument,
  noteFirstLine,
  type NoteDocument,
} from "../../../entities/note.ts";
import { ensureNoteDocument } from "./doc/note-markdown-codec.ts";

export { areNoteDocumentsEqual };

export const NOTE_SYNC_CHANNEL_NAME = "notespace-note-sync";

export type NoteSyncBroadcastMessage = {
  type: "note-updated";
  noteId: string;
  revision: number;
  document: NoteDocument;
  updatedAt: string;
  label: string;
  tabId: string;
};

export type NoteSaveState = "saved" | "pending" | "saving" | "error" | "conflict";
export type NoteSaveStatus = { state: NoteSaveState; message?: string; recover?: () => Promise<void> };

export type NoteExternalUpdateReason =
  | "queue"
  | "seed"
  | "refresh"
  | "replace"
  | "conflict-server"
  | "restore";

export type NoteExternalUpdateEvent = {
  noteId: string;
  note: Note;
  document: NoteDocument;
  revision: number;
  reason: NoteExternalUpdateReason;
  sourceId?: string;
};

export type CanvasNoteEntry =
  | { status: "loading" }
  | { status: "ready"; note: Note }
  /** The Note is in Trash: readable, but not editable, expandable or placeable until restored. */
  | { status: "trashed"; note: Note }
  | { status: "missing" }
  | { status: "failed"; message: string };

export type CanvasNoteStoreSnapshot = {
  entries: Readonly<Record<string, CanvasNoteEntry>>;
  /** Per-Note save state; Notes that are saved are absent. */
  saves: Readonly<Record<string, NoteSaveState>>;
  /** Latest server Note fetched upon a 409 conflict so UI can present an explicit choice. */
  conflicts: Readonly<Record<string, Note>>;
  save: NoteSaveStatus;
};

export type CanvasNoteStoreDeps = {
  getNote: (noteId: string) => Promise<Note>;
  getNotesBatch?: (noteIds: readonly string[]) => Promise<{ notes: Note[]; missingIds: string[] }>;
  updateNote: (noteId: string, document: NoteDocument, expectedRevision: number) => Promise<Note>;
  trashNote?: (noteId: string) => Promise<void>;
  restoreNote?: (noteId: string) => Promise<void>;
  onExternalUpdate?: (event: NoteExternalUpdateEvent) => void;
  debounceMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Enables same-browser cross-tab sync via BroadcastChannel (defaults to true when available). */
  broadcastSync?: boolean;
  /** Optional channel name override (defaults to `notespace-note-sync`). */
  broadcastChannelName?: string;
  /** Optional unique identifier for this tab/store instance. */
  tabId?: string;
};

export type CanvasNoteStore = {
  subscribe: (listener: () => void) => () => void;
  /** Subscribes to external document updates (peer surfaces, server refresh/seed/restore) with sourceId for loop-free multi-surface sync. */
  onExternalUpdate: (listener: (event: NoteExternalUpdateEvent) => void) => () => void;
  getSnapshot: () => CanvasNoteStoreSnapshot;
  getDocuments: () => Record<string, NoteDocument>;
  /** Ensures every id has an entry; missing/failed entries wait for an explicit retry. */
  ensure: (noteIds: Iterable<string>) => void;
  /** Seeds an already-fetched Note if it is absent, not ready/trashed, newer, or changed trash state. */
  seed: (note: Note) => void;
  /** Cancels any pending local draft/timer and replaces the cached Note with authoritative server state (e.g. version restore). */
  replaceFromServer: (note: Note) => void;
  /** Resolves a 409 conflict by explicitly overwriting the server with the local draft on the latest server revision. */
  resolveConflictKeepLocal: (noteId: string) => Promise<void>;
  /** Resolves a 409 conflict by discarding the conflicting local draft and adopting the latest server version. */
  resolveConflictKeepServer: (noteId: string) => Promise<void>;
  /** Silently re-fetches a Note without flashing loading for already-loaded entries. */
  refresh: (noteId: string) => void;
  retry: (noteId: string) => void;
  /** Immediately transitions a cached Note after external trash/deletion and cancels pending saves. */
  markDeleted: (noteId: string) => void;
  /** Saves any pending draft, moves the Note to Trash, then re-reads it so every card shows the Trash state. */
  trash: (noteId: string) => Promise<void>;
  /** Restores a trashed Note, then re-reads it so every card shows it again. */
  restore: (noteId: string) => Promise<void>;
  /** The document the store holds right now for a ready Note, including drafts not yet saved. */
  readDocument: (noteId: string) => NoteDocument | undefined;
  queue: (noteId: string, document: NoteDocument, options?: { sourceId?: string }) => void;
  flush: (noteId: string) => Promise<void>;
  flushAll: () => Promise<void>;
  /** Re-opens cross-tab BroadcastChannel sync if previously disposed. */
  reconnectSync: () => void;
  /** Closes cross-tab BroadcastChannel sync resources. */
  dispose: () => void;
};

type PendingSave = { document?: NoteDocument; revision: number; timer?: unknown; inFlight?: Promise<void> };

const savePriority: NoteSaveState[] = ["conflict", "error", "saving", "pending"];

export function aggregateSaveStatus(statuses: Iterable<NoteSaveStatus>): NoteSaveStatus {
  const all = [...statuses];
  for (const state of savePriority) {
    const match = all.find((status) => status.state === state);
    if (match) return match;
  }
  return { state: "saved" };
}

function normalizeStoreNote(note: Note): Note {
  const normalizedDoc = note.document ? ensureNoteDocument(note.document) : emptyNoteDocument();
  if (normalizedDoc === note.document) return note;
  return { ...note, document: normalizedDoc };
}

function entryForNote(note: Note): CanvasNoteEntry {
  const normalized = normalizeStoreNote(note);
  return normalized.deletedAt ? { status: "trashed", note: normalized } : { status: "ready", note: normalized };
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

let nextTabSeq = 0;

function generateTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  nextTabSeq += 1;
  return `tab-${Date.now()}-${nextTabSeq}`;
}

function isNoteSyncBroadcastMessage(data: unknown): data is NoteSyncBroadcastMessage {
  if (typeof data !== "object" || data === null) return false;
  const msg = data as Partial<NoteSyncBroadcastMessage>;
  return (
    msg.type === "note-updated"
    && typeof msg.noteId === "string"
    && msg.noteId.length > 0
    && typeof msg.revision === "number"
    && Number.isFinite(msg.revision)
    && typeof msg.tabId === "string"
    && msg.tabId.length > 0
    && typeof msg.document === "object"
    && msg.document !== null
  );
}

export function createCanvasNoteStore(deps: CanvasNoteStoreDeps): CanvasNoteStore {
  const debounceMs = deps.debounceMs ?? 350;
  const setTimer = deps.setTimer ?? ((callback: () => void, ms: number) => globalThis.setTimeout(callback, ms));
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
  const broadcastEnabled = deps.broadcastSync !== false;
  const broadcastChannelName = deps.broadcastChannelName ?? NOTE_SYNC_CHANNEL_NAME;
  const tabId = deps.tabId ?? generateTabId();
  let syncChannel: BroadcastChannel | null = null;
  const listeners = new Set<() => void>();
  const externalUpdateListeners = new Set<(event: NoteExternalUpdateEvent) => void>();
  if (deps.onExternalUpdate) {
    externalUpdateListeners.add(deps.onExternalUpdate);
  }
  const loads = new Map<string, Promise<void>>();
  const loadTokens = new Map<string, number>();
  let nextLoadToken = 0;
  const pending = new Map<string, PendingSave>();
  const saveStates = new Map<string, NoteSaveStatus>();
  let entries: Record<string, CanvasNoteEntry> = {};
  let conflicts: Record<string, Note> = {};
  let snapshot: CanvasNoteStoreSnapshot = { entries, saves: {}, conflicts, save: { state: "saved" } };

  const broadcastNoteUpdated = (saved: Note) => {
    if (!syncChannel) return;
    const normalized = normalizeStoreNote(saved);
    const message: NoteSyncBroadcastMessage = {
      type: "note-updated",
      noteId: normalized.id,
      revision: normalized.revision,
      document: normalized.document,
      updatedAt: normalized.updatedAt,
      label: noteFirstLine(normalized.document).trim() || "Untitled card",
      tabId,
    };
    try {
      syncChannel.postMessage(message);
    } catch {
      // Channel may be closed or unavailable in restricted contexts.
    }
  };

  const publish = () => {
    const next = aggregateSaveStatus(saveStates.values());
    const previous = snapshot.save;
    const save = next.state === previous.state && next.message === previous.message && next.recover === previous.recover ? previous : next;
    const saves = Object.fromEntries([...saveStates].map(([noteId, status]) => [noteId, status.state]));
    snapshot = { entries, saves, conflicts, save };
    for (const listener of listeners) listener();
  };
  const emitExternalUpdate = (
    note: Note,
    reason: NoteExternalUpdateReason,
    sourceId?: string,
  ) => {
    if (note.deletedAt || externalUpdateListeners.size === 0) return;
    const event: NoteExternalUpdateEvent = {
      noteId: note.id,
      note,
      document: note.document,
      revision: note.revision,
      reason,
      ...(sourceId !== undefined ? { sourceId } : {}),
    };
    for (const listener of externalUpdateListeners) {
      listener(event);
    }
  };
  const setEntry = (noteId: string, entry: CanvasNoteEntry) => {
    entries = { ...entries, [noteId]: entry };
  };
  const clearConflict = (noteId: string) => {
    if (noteId in conflicts) {
      const next = { ...conflicts };
      delete next[noteId];
      conflicts = next;
    }
  };
  const reportSave = (noteId: string, status: NoteSaveStatus) => {
    if (status.state === "saved") {
      saveStates.delete(noteId);
      clearConflict(noteId);
    } else {
      saveStates.set(noteId, status);
    }
  };
  const reportFailure = (noteId: string, error: unknown, fallback: string) => {
    const conflict = errorStatus(error) === 409;
    reportSave(noteId, {
      state: conflict ? "conflict" : "error",
      message: errorMessage(error, fallback),
      recover: conflict ? () => resolveConflictKeepLocal(noteId) : () => flush(noteId),
    });
    publish();
    if (conflict) {
      void deps.getNote(noteId).then((serverNote) => {
        if (saveStates.get(noteId)?.state === "conflict") {
          conflicts = { ...conflicts, [noteId]: normalizeStoreNote(serverNote) };
          publish();
        }
      }).catch(() => undefined);
    }
  };
  // A newer local draft stays authoritative over an older acknowledgement so the editor never rewinds.
  const acknowledge = (noteId: string, saved: Note, newerDraft: NoteDocument | undefined, sentDocument: NoteDocument) => {
    const normalizedSaved = normalizeStoreNote(saved);
    const nextNote = newerDraft ? { ...normalizedSaved, document: newerDraft } : normalizedSaved;
    setEntry(noteId, { status: "ready", note: nextNote });
    publish();
    if (!newerDraft && !areNoteDocumentsEqual(normalizedSaved.document, sentDocument)) {
      emitExternalUpdate(normalizedSaved, "replace");
    }
  };

  const load = (noteId: string, options?: { deferPublish?: boolean }) => {
    const token = ++nextLoadToken;
    loadTokens.set(noteId, token);
    setEntry(noteId, { status: "loading" });
    if (!options?.deferPublish) publish();
    const request = deps.getNote(noteId).then((note) => {
      if (loadTokens.get(noteId) !== token) return;
      setEntry(noteId, entryForNote(note));
    }, (error: unknown) => {
      if (loadTokens.get(noteId) !== token) return;
      setEntry(noteId, errorStatus(error) === 404
        ? { status: "missing" }
        : { status: "failed", message: errorMessage(error, "Could not load this Note.") });
    }).finally(() => {
      if (loadTokens.get(noteId) === token) {
        loads.delete(noteId);
        publish();
      }
    });
    loads.set(noteId, request);
  };

  const loadBatch = (noteIds: readonly string[]) => {
    if (noteIds.length === 0) return;
    const nextEntries = { ...entries };
    const tokens = new Map<string, number>();
    for (const noteId of noteIds) {
      const token = ++nextLoadToken;
      loadTokens.set(noteId, token);
      tokens.set(noteId, token);
      nextEntries[noteId] = { status: "loading" };
    }
    entries = nextEntries;
    publish();

    if (!deps.getNotesBatch || noteIds.length === 1) {
      for (const noteId of noteIds) {
        const token = tokens.get(noteId)!;
        const request = deps.getNote(noteId).then((note) => {
          if (loadTokens.get(noteId) !== token) return;
          setEntry(noteId, entryForNote(note));
        }, (error: unknown) => {
          if (loadTokens.get(noteId) !== token) return;
          setEntry(noteId, errorStatus(error) === 404
            ? { status: "missing" }
            : { status: "failed", message: errorMessage(error, "Could not load this Note.") });
        }).finally(() => {
          if (loadTokens.get(noteId) === token) {
            loads.delete(noteId);
            publish();
          }
        });
        loads.set(noteId, request);
      }
      return;
    }

    const batchSize = 100;
    for (let start = 0; start < noteIds.length; start += batchSize) {
      const chunk = noteIds.slice(start, start + batchSize);
      const request = deps.getNotesBatch(chunk).then((result) => {
        const byId = new Map(result.notes.map((note) => [note.id, note]));
        const missingSet = new Set(result.missingIds);
        let updatedEntries: Record<string, CanvasNoteEntry> | null = null;
        for (const noteId of chunk) {
          if (loadTokens.get(noteId) !== tokens.get(noteId)) continue;
          const note = byId.get(noteId);
          if (!updatedEntries) updatedEntries = { ...entries };
          if (note) {
            updatedEntries[noteId] = entryForNote(note);
          } else if (missingSet.has(noteId) || !byId.has(noteId)) {
            updatedEntries[noteId] = { status: "missing" };
          }
        }
        if (updatedEntries) entries = updatedEntries;
      }, (error: unknown) => {
        const message = errorMessage(error, "Could not load this Note.");
        let updatedEntries: Record<string, CanvasNoteEntry> | null = null;
        for (const noteId of chunk) {
          if (loadTokens.get(noteId) !== tokens.get(noteId)) continue;
          if (!updatedEntries) updatedEntries = { ...entries };
          updatedEntries[noteId] = { status: "failed", message };
        }
        if (updatedEntries) entries = updatedEntries;
      }).finally(() => {
        let shouldPublish = false;
        for (const noteId of chunk) {
          if (loadTokens.get(noteId) === tokens.get(noteId)) {
            loads.delete(noteId);
            shouldPublish = true;
          }
        }
        if (shouldPublish) publish();
      });
      for (const noteId of chunk) {
        loads.set(noteId, request);
      }
    }
  };

  const flush = (noteId: string): Promise<void> => {
    const entry = pending.get(noteId);
    if (!entry) return Promise.resolve();
    if (entry.timer !== undefined) {
      clearTimer(entry.timer);
      entry.timer = undefined;
    }
    if (entry.inFlight) return entry.inFlight;
    const run = async () => {
      reportSave(noteId, { state: "saving" });
      publish();
      while (entry.document) {
        const document = entry.document;
        entry.document = undefined;
        try {
          const previousRevision = entry.revision;
          const saved = await deps.updateNote(noteId, document, entry.revision);
          entry.revision = saved.revision;
          acknowledge(noteId, saved, entry.document, document);
          if (saved.revision > previousRevision) {
            broadcastNoteUpdated(saved);
          }
        } catch (error) {
          entry.document ??= document;
          throw error;
        }
      }
      pending.delete(noteId);
      reportSave(noteId, { state: "saved" });
      publish();
    };
    entry.inFlight = run().catch((error: unknown) => {
      reportFailure(noteId, error, "Could not save this Note.");
      throw error;
    }).finally(() => {
      entry.inFlight = undefined;
    });
    return entry.inFlight;
  };

  async function resolveConflictKeepLocal(noteId: string): Promise<void> {
    const entry = pending.get(noteId);
    const document = entry?.document;
    if (!entry || !document) return;
    reportSave(noteId, { state: "saving" });
    publish();
    try {
      const latest = await deps.getNote(noteId);
      const saved = await deps.updateNote(noteId, document, latest.revision);
      entry.revision = saved.revision;
      if (entry.document === document) entry.document = undefined;
      clearConflict(noteId);
      acknowledge(noteId, saved, entry.document, document);
      if (saved.revision > latest.revision) {
        broadcastNoteUpdated(saved);
      }
    } catch (error) {
      reportFailure(noteId, error, "Could not save your local draft over the server version.");
      throw error;
    }
    if (entry.document) return flush(noteId);
    pending.delete(noteId);
    reportSave(noteId, { state: "saved" });
    publish();
  }

  async function resolveConflictKeepServer(noteId: string): Promise<void> {
    const entry = pending.get(noteId);
    if (entry?.timer !== undefined) {
      clearTimer(entry.timer);
      entry.timer = undefined;
    }
    if (entry) {
      entry.document = undefined;
      pending.delete(noteId);
    }
    const latest = normalizeStoreNote(conflicts[noteId] ?? await deps.getNote(noteId));
    clearConflict(noteId);
    reportSave(noteId, { state: "saved" });
    setEntry(noteId, entryForNote(latest));
    publish();
    emitExternalUpdate(latest, "conflict-server");
  }

  function replaceFromServer(note: Note) {
    const normalized = normalizeStoreNote(note);
    const entry = pending.get(normalized.id);
    if (entry?.timer !== undefined) {
      clearTimer(entry.timer);
      entry.timer = undefined;
    }
    if (entry) {
      entry.document = undefined;
      pending.delete(normalized.id);
    }
    clearConflict(normalized.id);
    reportSave(normalized.id, { state: "saved" });
    setEntry(normalized.id, entryForNote(normalized));
    publish();
    emitExternalUpdate(normalized, "replace");
  }

  const handleBroadcastMessage = (event: MessageEvent<unknown>) => {
    const msg = event.data;
    if (!isNoteSyncBroadcastMessage(msg) || msg.tabId === tabId) return;
    const current = entries[msg.noteId];
    if (!current || (current.status !== "ready" && current.status !== "trashed")) return;
    if (msg.revision <= current.note.revision) return;

    const remoteNote = normalizeStoreNote({
      ...current.note,
      revision: msg.revision,
      document: msg.document,
      updatedAt: typeof msg.updatedAt === "string" && msg.updatedAt ? msg.updatedAt : current.note.updatedAt,
      deletedAt: undefined,
    });

    const pendingEntry = pending.get(msg.noteId);
    const saveStatus = saveStates.get(msg.noteId)?.state;
    const hasLocalDirty = Boolean(
      (pendingEntry && (pendingEntry.document !== undefined || pendingEntry.timer !== undefined || pendingEntry.inFlight !== undefined))
      || saveStatus === "pending"
      || saveStatus === "saving"
      || saveStatus === "conflict"
      || saveStatus === "error",
    );

    if (!hasLocalDirty) {
      replaceFromServer(remoteNote);
      return;
    }

    // Cancel pending auto-save timer so local draft is preserved for explicit user resolution.
    if (pendingEntry?.timer !== undefined) {
      clearTimer(pendingEntry.timer);
      pendingEntry.timer = undefined;
    }
    conflicts = { ...conflicts, [msg.noteId]: remoteNote };
    reportSave(msg.noteId, {
      state: "conflict",
      message: "Edited elsewhere — server version is newer.",
      recover: () => resolveConflictKeepLocal(msg.noteId),
    });
    publish();
  };

  const connectSync = () => {
    if (!broadcastEnabled || syncChannel || typeof BroadcastChannel === "undefined") return;
    try {
      const channel = new BroadcastChannel(broadcastChannelName);
      channel.onmessage = handleBroadcastMessage;
      // Node only (no-op in browsers): an open channel must not keep the test runner alive.
      (channel as { unref?: () => void }).unref?.();
      syncChannel = channel;
    } catch {
      syncChannel = null;
    }
  };

  const dispose = () => {
    if (!syncChannel) return;
    try {
      syncChannel.onmessage = null;
      syncChannel.close();
    } catch {
      // Ignore close errors.
    }
    syncChannel = null;
  };

  connectSync();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onExternalUpdate(listener) {
      externalUpdateListeners.add(listener);
      return () => { externalUpdateListeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    getDocuments() {
      const documents: Record<string, NoteDocument> = {};
      for (const [noteId, entry] of Object.entries(entries)) {
        if (entry.status === "ready") documents[noteId] = entry.note.document;
      }
      return documents;
    },
    readDocument(noteId) {
      const entry = entries[noteId];
      return entry?.status === "ready" ? entry.note.document : undefined;
    },
    ensure(noteIds) {
      const toLoad: string[] = [];
      for (const noteId of new Set(noteIds)) {
        if (noteId && !entries[noteId] && !loads.has(noteId)) toLoad.push(noteId);
      }
      if (toLoad.length > 0) loadBatch(toLoad);
    },
    seed(note) {
      const normalized = normalizeStoreNote(note);
      if (pending.has(normalized.id)) return;
      const existing = entries[normalized.id];
      const existingLoaded = existing && (existing.status === "ready" || existing.status === "trashed");
      const trashChanged = existingLoaded
        ? Boolean(normalized.deletedAt) !== (existing.status === "trashed")
        : true;
      const shouldUpdate = !existing
        || !existingLoaded
        || normalized.revision > existing.note.revision
        || trashChanged;
      if (!shouldUpdate) return;
      const prevDoc = existing?.status === "ready" ? existing.note.document : undefined;
      setEntry(normalized.id, entryForNote(normalized));
      publish();
      if (!normalized.deletedAt && (!prevDoc || !areNoteDocumentsEqual(prevDoc, normalized.document))) {
        emitExternalUpdate(normalized, "seed");
      }
    },
    replaceFromServer,
    resolveConflictKeepLocal,
    resolveConflictKeepServer,
    refresh(noteId) {
      if (!noteId || pending.has(noteId) || loads.has(noteId)) return;
      const token = ++nextLoadToken;
      loadTokens.set(noteId, token);
      const existing = entries[noteId];
      if (!existing) {
        setEntry(noteId, { status: "loading" });
        publish();
      }
      const request = deps.getNote(noteId).then((note) => {
        if (loadTokens.get(noteId) !== token || pending.has(noteId)) return;
        const normalized = normalizeStoreNote(note);
        const current = entries[noteId];
        const currentLoaded = current && (current.status === "ready" || current.status === "trashed");
        // Revision guard: never rewind a newer cached revision on a stale refresh response.
        if (currentLoaded && normalized.revision < current.note.revision) return;
        const trashChanged = currentLoaded
          ? Boolean(normalized.deletedAt) !== (current.status === "trashed")
          : true;
        const docChanged = current?.status === "ready"
          ? !areNoteDocumentsEqual(current.note.document, normalized.document)
          : true;
        if (currentLoaded && normalized.revision === current.note.revision && !trashChanged && !docChanged) {
          return;
        }
        setEntry(noteId, entryForNote(normalized));
        publish();
        if (!normalized.deletedAt && docChanged) {
          emitExternalUpdate(normalized, "refresh");
        }
      }, (error: unknown) => {
        if (loadTokens.get(noteId) !== token || pending.has(noteId)) return;
        if (errorStatus(error) === 404) {
          setEntry(noteId, { status: "missing" });
          publish();
        } else if (!existing || (existing.status !== "ready" && existing.status !== "trashed")) {
          setEntry(noteId, { status: "failed", message: errorMessage(error, "Could not load this Note.") });
          publish();
        }
      }).finally(() => {
        if (loadTokens.get(noteId) === token) {
          loads.delete(noteId);
        }
      });
      loads.set(noteId, request);
    },
    retry(noteId) {
      const entry = entries[noteId];
      if (entry?.status === "missing" || entry?.status === "failed" || entry?.status === "trashed") load(noteId);
    },
    markDeleted(noteId) {
      if (!noteId) return;
      let changed = false;
      const pendingEntry = pending.get(noteId);
      if (pendingEntry) {
        if (pendingEntry.timer !== undefined) {
          clearTimer(pendingEntry.timer);
          pendingEntry.timer = undefined;
        }
        pendingEntry.document = undefined;
        pending.delete(noteId);
        changed = true;
      }
      if (saveStates.delete(noteId)) {
        changed = true;
      }
      if (loads.delete(noteId)) {
        loadTokens.set(noteId, ++nextLoadToken);
      }
      const existing = entries[noteId];
      if (existing) {
        if (existing.status === "ready") {
          setEntry(noteId, {
            status: "trashed",
            note: { ...existing.note, deletedAt: existing.note.deletedAt ?? new Date().toISOString() },
          });
          changed = true;
        } else if (existing.status !== "missing") {
          setEntry(noteId, { status: "missing" });
          changed = true;
        }
      }
      if (changed) publish();
    },
    async trash(noteId) {
      if (!deps.trashNote) throw new Error("Moving a Note to Trash is unavailable.");
      // A failed flush keeps the draft and aborts: Trash must never strand unsaved text.
      await flush(noteId);
      await deps.trashNote(noteId);
      loadTokens.set(noteId, ++nextLoadToken);
      loads.delete(noteId);
      setEntry(noteId, entryForNote(await deps.getNote(noteId)));
      publish();
    },
    async restore(noteId) {
      if (!deps.restoreNote) throw new Error("Restoring a Note is unavailable.");
      await deps.restoreNote(noteId);
      loadTokens.set(noteId, ++nextLoadToken);
      loads.delete(noteId);
      const restored = normalizeStoreNote(await deps.getNote(noteId));
      setEntry(noteId, entryForNote(restored));
      publish();
      emitExternalUpdate(restored, "restore");
    },
    queue(noteId, document, options) {
      const current = entries[noteId];
      if (current?.status !== "ready") return;
      const normalized = ensureNoteDocument(document);
      if (areNoteDocumentsEqual(current.note.document, normalized)) {
        return;
      }
      const entry = pending.get(noteId) ?? { revision: current.note.revision };
      entry.document = normalized;
      if (entry.timer !== undefined) clearTimer(entry.timer);
      entry.timer = setTimer(() => {
        entry.timer = undefined;
        // Failures are already visible as this Note's save state and retry; never a second toast.
        void flush(noteId).catch(() => undefined);
      }, debounceMs);
      pending.set(noteId, entry);
      const nextNote: Note = { ...current.note, document: normalized };
      setEntry(noteId, { status: "ready", note: nextNote });
      reportSave(noteId, { state: "pending" });
      publish();
      emitExternalUpdate(nextNote, "queue", options?.sourceId);
    },
    flush,
    async flushAll() {
      await Promise.all([...pending.keys()].map((noteId) => flush(noteId)));
    },
    reconnectSync: connectSync,
    dispose,
  };
}
