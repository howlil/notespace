import assert from "node:assert/strict";
import test from "node:test";
import type { Note } from "../../../platform/api/note-api";
import { isNoteDocumentV2, notePlainText, type NoteDocument } from "../../../entities/note.ts";
import {
  NOTE_SYNC_CHANNEL_NAME,
  aggregateSaveStatus,
  areNoteDocumentsEqual,
  createCanvasNoteStore,
  type CanvasNoteStoreDeps,
  type NoteExternalUpdateEvent,
  type NoteSyncBroadcastMessage,
} from "./note-store.ts";

const doc = (text: string): NoteDocument => ({
  type: "doc",
  version: 2,
  content: [
    {
      type: "paragraph",
      attrs: { blockId: "p1" },
      ...(text ? { content: [{ type: "text", text }] } : {}),
    },
  ],
});
const source = (document: NoteDocument): string => {
  assert.equal(isNoteDocumentV2(document), true);
  return notePlainText(document);
};
const note = (id: string, revision: number, document = doc(`r${revision}`)): Note => ({
  id,
  schemaVersion: 2,
  revision,
  document,
  createdAt: "",
  updatedAt: "",
});
const httpError = (status: number, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function manualTimers() {
  const callbacks = new Map<number, () => void>();
  let next = 0;
  return {
    setTimer: (callback: () => void) => { next += 1; callbacks.set(next, callback); return next; },
    clearTimer: (handle: unknown) => { callbacks.delete(handle as number); },
    runAll: () => { const pending = [...callbacks.values()]; callbacks.clear(); pending.forEach((callback) => callback()); },
    get size() { return callbacks.size; },
  };
}

function setup(overrides: Partial<CanvasNoteStoreDeps> = {}) {
  const timers = manualTimers();
  const errors: string[] = [];
  const store = createCanvasNoteStore({
    getNote: async (id) => note(id, 1),
    updateNote: async (id, document, expectedRevision) => note(id, expectedRevision + 1, document),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    broadcastSync: false,
    ...overrides,
  });
  return { store, timers, errors };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("ensure loads each referenced Note once and exposes loading, ready, missing and failed entries", async () => {
  const calls: string[] = [];
  const { store } = setup({
    getNote: async (id) => {
      calls.push(id);
      if (id === "gone") throw httpError(404);
      if (id === "broken") throw httpError(500, "Server unavailable");
      return note(id, 3);
    },
  });
  store.ensure(["a", "a", "gone", "broken"]);
  store.ensure(["a"]);
  assert.deepEqual(store.getSnapshot().entries.a, { status: "loading" });
  await settle();
  const { entries } = store.getSnapshot();
  assert.deepEqual(calls, ["a", "gone", "broken"]);
  assert.equal(entries.a?.status === "ready" && entries.a.note.revision, 3);
  assert.deepEqual(entries.gone, { status: "missing" });
  assert.deepEqual(entries.broken, { status: "failed", message: "Server unavailable" });
  store.ensure(["gone", "broken"]);
  assert.equal(calls.length, 3, "missing and failed entries wait for an explicit retry");
  store.retry("broken");
  await settle();
  assert.equal(calls.length, 4);
});

test("queued edits debounce into one save and report pending, saving, then saved", async () => {
  const saves: Array<{ text: string; revision: number }> = [];
  const { store, timers } = setup({
    updateNote: async (id, document, expectedRevision) => {
      saves.push({ text: source(document), revision: expectedRevision });
      return note(id, expectedRevision + 1, document);
    },
  });
  const states: string[] = [];
  store.subscribe(() => states.push(store.getSnapshot().save.state));
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("one"));
  store.queue("a", doc("two"));
  assert.equal(timers.size, 1);
  assert.equal(store.getSnapshot().save.state, "pending");
  assert.deepEqual(store.getSnapshot().saves, { a: "pending" });
  timers.runAll();
  await settle();
  assert.deepEqual(saves, [{ text: "two", revision: 1 }]);
  const entry = store.getSnapshot().entries.a;
  assert.equal(entry?.status === "ready" && entry.note.revision, 2);
  assert.equal(store.getSnapshot().save.state, "saved");
  assert.deepEqual(store.getSnapshot().saves, {}, "saved Notes carry no per-card indicator");
  assert.ok(states.includes("saving"));
});

test("an acknowledgement never rewinds a newer local draft typed during the save", async () => {
  const first = deferred<Note>();
  const second = deferred<Note>();
  const saved: string[] = [];
  const { store } = setup({
    updateNote: (_id, document) => {
      saved.push(source(document));
      return saved.length === 1 ? first.promise : second.promise;
    },
  });
  const text = () => {
    const entry = store.getSnapshot().entries.a;
    return entry?.status === "ready" ? source(entry.note.document) : undefined;
  };
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("older"));
  const flushing = store.flush("a");
  store.queue("a", doc("newer"));
  first.resolve(note("a", 2, doc("older")));
  await settle();
  assert.equal(text(), "newer", "the first acknowledgement must not show the older document");
  second.resolve(note("a", 3, doc("newer")));
  await flushing;
  const entry = store.getSnapshot().entries.a;
  assert.deepEqual(saved, ["older", "newer"]);
  assert.equal(entry?.status === "ready" && source(entry.note.document), "newer");
  assert.equal(entry?.status === "ready" && entry.note.revision, 3);
});

test("a failed save keeps the newest draft and a later flush persists it", async () => {
  let fail = true;
  const first = deferred<Note>();
  const persisted: string[] = [];
  const { store } = setup({
    updateNote: (id, document, expectedRevision) => {
      if (fail) { fail = false; return first.promise; }
      persisted.push(source(document));
      return Promise.resolve(note(id, expectedRevision + 1, document));
    },
  });
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("older"));
  const flushing = store.flush("a");
  store.queue("a", doc("newest"));
  first.reject(httpError(429, "Too many requests"));
  await assert.rejects(flushing, /Too many requests/);
  assert.deepEqual({ state: store.getSnapshot().save.state, message: store.getSnapshot().save.message }, { state: "error", message: "Too many requests" });
  await store.flushAll();
  assert.deepEqual(persisted, ["newest"]);
  assert.equal(store.getSnapshot().save.state, "saved");
});

test("a 409 conflict exposes recover, which rebases the draft on the latest revision", async () => {
  const writes: number[] = [];
  let latestRevision = 1;
  const { store } = setup({
    getNote: async (id) => note(id, latestRevision),
    updateNote: async (id, document, expectedRevision) => {
      writes.push(expectedRevision);
      if (expectedRevision !== latestRevision) throw httpError(409, "Stale revision");
      latestRevision += 1;
      return note(id, latestRevision, document);
    },
  });
  store.ensure(["a"]);
  await settle();
  latestRevision = 5;
  store.queue("a", doc("mine"));
  await assert.rejects(store.flush("a"), /Stale revision/);
  const conflict = store.getSnapshot().save;
  assert.equal(conflict.state, "conflict");
  assert.ok(conflict.recover);
  await conflict.recover();
  assert.deepEqual(writes, [1, 5]);
  const entry = store.getSnapshot().entries.a;
  assert.equal(entry?.status === "ready" && entry.note.revision, 6);
  assert.equal(store.getSnapshot().save.state, "saved");
});

test("debounced save failures surface only as the Note's save state, never as a second message", async () => {
  const { store, timers, errors } = setup({ updateNote: async () => { throw httpError(500, "Disk full"); } });
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("x"));
  timers.runAll();
  await settle();
  assert.equal(store.getSnapshot().save.state, "error");
  assert.equal(store.getSnapshot().save.message, "Disk full");
  assert.deepEqual(errors, [], "no toast-level message for a background save failure");
});

test("queue ignores Notes that are not loaded and the save summary prefers the most urgent state", () => {
  const { store, timers } = setup();
  store.queue("unknown", doc("x"));
  assert.equal(timers.size, 0);
  assert.equal(store.getSnapshot().save.state, "saved");
  assert.equal(aggregateSaveStatus([{ state: "pending" }, { state: "conflict" }, { state: "error" }]).state, "conflict");
  assert.equal(aggregateSaveStatus([]).state, "saved");
});

test("a failed non-conflict save exposes retry that resends the retained draft", async () => {
  let fail = true;
  const persisted: string[] = [];
  const { store } = setup({
    updateNote: async (id, document, expectedRevision) => {
      if (fail) { fail = false; throw httpError(500, "Server unavailable"); }
      persisted.push(source(document));
      return note(id, expectedRevision + 1, document);
    },
  });
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("draft"));
  await assert.rejects(store.flush("a"), /Server unavailable/);
  const failed = store.getSnapshot().save;
  assert.equal(failed.state, "error");
  assert.ok(failed.recover, "error states must offer a retry");
  await failed.recover?.();
  assert.deepEqual(persisted, ["draft"]);
  assert.equal(store.getSnapshot().save.state, "saved");
});

test("getDocuments and readDocument return only ready Note documents including queued local edits", async () => {
  const { store } = setup({
    getNote: async (id) => {
      if (id === "gone") throw httpError(404);
      return note(id, 1, doc(`loaded-${id}`));
    },
  });
  store.ensure(["a", "gone"]);
  await settle();
  assert.deepEqual(store.getDocuments(), { a: doc("loaded-a") });
  assert.deepEqual(store.readDocument("a"), doc("loaded-a"));
  assert.equal(store.readDocument("gone"), undefined);
  store.queue("a", doc("edited-a"));
  assert.deepEqual(store.getDocuments(), { a: doc("edited-a") });
  assert.deepEqual(store.readDocument("a"), doc("edited-a"));
});

test("a Note read with deletedAt becomes a trashed entry and returns to ready after restore", async () => {
  let trashed = true;
  const restored: string[] = [];
  const { store } = setup({
    getNote: async (id) => (trashed ? { ...note(id, 4), deletedAt: "2026-01-01T00:00:00Z" } : note(id, 4)),
    restoreNote: async (id) => { restored.push(id); trashed = false; },
  });
  store.ensure(["a"]);
  await settle();
  const entry = store.getSnapshot().entries.a;
  assert.equal(entry?.status, "trashed");
  // A trashed Note is not editable: queued drafts are ignored until it is restored.
  store.queue("a", doc("ignored"));
  assert.equal(store.getSnapshot().saves.a, undefined);

  await store.restore("a");
  assert.deepEqual(restored, ["a"]);
  assert.equal(store.getSnapshot().entries.a?.status, "ready");
});

test("retry refreshes a trashed Note entry after an external restore or permanent delete in Settings", async () => {
  let state: "trashed" | "ready" | "deleted" = "trashed";
  const { store } = setup({
    getNote: async (id) => {
      if (state === "deleted") throw httpError(404);
      if (state === "trashed") return { ...note(id, 2), deletedAt: "2026-01-01T00:00:00Z" };
      return note(id, 2);
    },
  });
  store.ensure(["a"]);
  await settle();
  assert.equal(store.getSnapshot().entries.a?.status, "trashed");

  state = "ready";
  store.retry("a");
  await settle();
  assert.equal(store.getSnapshot().entries.a?.status, "ready");

  state = "trashed";
  store.ensure(["b"]);
  await settle();
  assert.equal(store.getSnapshot().entries.b?.status, "trashed");

  state = "deleted";
  store.retry("b");
  await settle();
  assert.equal(store.getSnapshot().entries.b?.status, "missing");
});

test("trash saves the pending draft first, then re-reads the Note as trashed", async () => {
  const order: string[] = [];
  let trashed = false;
  const { store, timers } = setup({
    getNote: async (id) => (trashed ? { ...note(id, 2), deletedAt: "2026-01-01T00:00:00Z" } : note(id, 1)),
    updateNote: async (id, document, expectedRevision) => { order.push("update"); return note(id, expectedRevision + 1, document); },
    trashNote: async () => { order.push("trash"); trashed = true; },
  });
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("draft"));
  assert.equal(timers.size, 1);

  await store.trash("a");
  assert.deepEqual(order, ["update", "trash"]);
  assert.equal(store.getSnapshot().entries.a?.status, "trashed");
  assert.equal(store.getSnapshot().saves.a, undefined);
});

test("trash aborts and keeps the draft when the pending save fails", async () => {
  let trashCalls = 0;
  const { store } = setup({
    updateNote: async () => { throw httpError(409, "conflict"); },
    trashNote: async () => { trashCalls += 1; },
  });
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("draft"));

  await assert.rejects(() => store.trash("a"));
  assert.equal(trashCalls, 0);
  assert.equal(store.getSnapshot().saves.a, "conflict");
  assert.equal(store.getSnapshot().entries.a?.status, "ready");
});

test("seed populates missing entries, updates newer revisions or trash state, ignores stale revisions, and protects pending drafts", async () => {
  const { store } = setup({
    getNote: async () => { throw httpError(404); },
  });
  store.seed(note("a", 2, doc("v2")));
  assert.equal(store.getSnapshot().entries.a?.status, "ready");
  assert.equal(source(store.readDocument("a")!), "v2");

  // Ignores stale or equal revision with same trash state
  store.seed(note("a", 1, doc("stale")));
  assert.equal(source(store.readDocument("a")!), "v2");

  // Updates newer revision
  store.seed(note("a", 3, doc("v3")));
  assert.equal(source(store.readDocument("a")!), "v3");

  // Updates trash state even at same revision
  store.seed({ ...note("a", 3, doc("v3")), deletedAt: "2026-01-01T00:00:00Z" });
  assert.equal(store.getSnapshot().entries.a?.status, "trashed");

  // Restores from trashed when deletedAt clears
  store.seed(note("a", 3, doc("v3-restored")));
  assert.equal(store.getSnapshot().entries.a?.status, "ready");
  assert.equal(source(store.readDocument("a")!), "v3-restored");

  // Protects pending local draft from being overwritten by seed
  store.queue("a", doc("local-draft"));
  store.seed(note("a", 10, doc("remote-v10")));
  assert.equal(source(store.readDocument("a")!), "local-draft");

  // Replaces missing entry when seeded
  store.ensure(["missing-note"]);
  await settle();
  assert.equal(store.getSnapshot().entries["missing-note"]?.status, "missing");
  store.seed(note("missing-note", 1, doc("found")));
  assert.equal(store.getSnapshot().entries["missing-note"]?.status, "ready");
  assert.equal(source(store.readDocument("missing-note")!), "found");
});

test("refresh silently re-fetches without flashing loading, handles 404, guards stale revisions, and skips pending drafts", async () => {
  let current = note("a", 2, doc("initial"));
  let failMode: "none" | "404" | "500" = "none";
  const pendingGet = deferred<Note>();
  let useDeferred = false;

  const { store } = setup({
    getNote: async () => {
      if (useDeferred) return pendingGet.promise;
      if (failMode === "404") throw httpError(404);
      if (failMode === "500") throw httpError(500, "Server error");
      return current;
    },
  });

  store.ensure(["a"]);
  await settle();
  assert.equal(store.getSnapshot().entries.a?.status, "ready");

  // Silent refresh does not flash loading
  useDeferred = true;
  current = note("a", 3, doc("updated"));
  const statuses: string[] = [];
  const unsub = store.subscribe(() => {
    const entry = store.getSnapshot().entries.a;
    if (entry) statuses.push(entry.status);
  });
  store.refresh("a");
  assert.equal(store.getSnapshot().entries.a?.status, "ready");
  assert.deepEqual(statuses, []);
  pendingGet.resolve(current);
  await settle();
  unsub();
  assert.equal(source(store.readDocument("a")!), "updated");
  useDeferred = false;

  // Revision guard: stale lower revision on refresh is ignored
  current = note("a", 1, doc("stale-rewind"));
  store.refresh("a");
  await settle();
  assert.equal(source(store.readDocument("a")!), "updated");

  // Non-404 error preserves existing ready entry
  failMode = "500";
  store.refresh("a");
  await settle();
  assert.equal(store.getSnapshot().entries.a?.status, "ready");

  // Skips refresh when pending draft exists
  failMode = "none";
  current = note("a", 5, doc("remote"));
  store.queue("a", doc("local-draft"));
  store.refresh("a");
  await settle();
  assert.equal(source(store.readDocument("a")!), "local-draft");

  // 404 marks non-pending entry as missing
  await store.flush("a");
  failMode = "404";
  store.refresh("a");
  await settle();
  assert.equal(store.getSnapshot().entries.a?.status, "missing");
});

test("markDeleted cancels pending drafts, transitions ready->trashed->missing, fences in-flight loads, and ignores unknown notes", async () => {
  const inflight = deferred<Note>();
  const { store, timers } = setup({
    getNote: async (id) => (id === "loading-note" ? inflight.promise : note(id, 1, doc("initial"))),
  });

  // Unknown note is a no-op and does not notify subscribers.
  let notifications = 0;
  const unsub = store.subscribe(() => { notifications += 1; });
  store.markDeleted("never-loaded");
  assert.equal(store.getSnapshot().entries["never-loaded"], undefined);
  assert.equal(notifications, 0);
  unsub();

  // Ready note with queued draft cancels timer, clears save status, and becomes trashed immediately.
  store.ensure(["a"]);
  await settle();
  store.queue("a", doc("unsaved"));
  assert.equal(timers.size, 1);
  assert.equal(store.getSnapshot().saves.a, "pending");

  store.markDeleted("a");
  assert.equal(timers.size, 0);
  assert.equal(store.getSnapshot().saves.a, undefined);
  assert.equal(store.getSnapshot().save.state, "saved");
  const trashedEntry = store.getSnapshot().entries.a;
  assert.equal(trashedEntry?.status, "trashed");
  assert.ok(trashedEntry?.status === "trashed" && trashedEntry.note.deletedAt);
  assert.equal(store.readDocument("a"), undefined);

  // Subsequent markDeleted on an already-trashed entry transitions it to missing (permanent delete).
  store.markDeleted("a");
  assert.deepEqual(store.getSnapshot().entries.a, { status: "missing" });

  // In-flight load started before markDeleted is fenced and cannot revert missing back to ready.
  store.ensure(["loading-note"]);
  assert.deepEqual(store.getSnapshot().entries["loading-note"], { status: "loading" });
  store.markDeleted("loading-note");
  assert.deepEqual(store.getSnapshot().entries["loading-note"], { status: "missing" });
  inflight.resolve(note("loading-note", 1, doc("stale")));
  await settle();
  assert.deepEqual(store.getSnapshot().entries["loading-note"], { status: "missing" });
});

test("409 conflict captures server snapshot without blind overwrite and supports keep-server vs keep-local + replaceFromServer", async () => {
  let serverNote = note("a", 2, doc("server-v2"));
  const { store } = setup({
    getNote: async () => serverNote,
    updateNote: async (id, document, expectedRevision) => {
      if (expectedRevision !== serverNote.revision) throw httpError(409, "conflict");
      serverNote = note(id, expectedRevision + 1, document);
      return serverNote;
    },
  });
  store.seed(note("a", 1, doc("initial-v1")));
  store.queue("a", doc("local-draft"));
  await assert.rejects(() => store.flush("a"));
  await settle();

  assert.equal(store.getSnapshot().saves.a, "conflict");
  assert.equal(source(store.getSnapshot().conflicts.a!.document), "server-v2");
  // Server was NOT overwritten automatically.
  assert.equal(source(serverNote.document), "server-v2");

  // Keep server discards conflicting draft and adopts server snapshot.
  await store.resolveConflictKeepServer("a");
  assert.equal(store.getSnapshot().saves.a, undefined);
  assert.equal(store.getSnapshot().conflicts.a, undefined);
  assert.equal(source(store.readDocument("a")!), "server-v2");

  // Trigger conflict again, then explicitly keep local.
  serverNote = note("a", 5, doc("server-v5"));
  store.queue("a", doc("my-override"));
  await assert.rejects(() => store.flush("a"));
  await settle();
  await store.resolveConflictKeepLocal("a");
  assert.equal(store.getSnapshot().saves.a, undefined);
  assert.equal(source(serverNote.document), "my-override");
  assert.equal(serverNote.revision, 6);

  // replaceFromServer cancels pending drafts (e.g. version history restore).
  store.queue("a", doc("unsaved-before-restore"));
  store.replaceFromServer(note("a", 7, doc("restored-v1")));
  assert.equal(store.getSnapshot().saves.a, undefined);
  assert.equal(source(store.readDocument("a")!), "restored-v1");
});

test("multi-surface live sync emits onExternalUpdate with sourceId and suppresses structurally identical feedback loops", async () => {
  const events: NoteExternalUpdateEvent[] = [];
  const { store, timers } = setup({
    onExternalUpdate: (event) => events.push(event),
  });

  // Legacy markdown note seeded from historical data is automatically normalized to v2
  const legacyNote = {
    id: "n1",
    schemaVersion: 1,
    revision: 1,
    document: { type: "markdown", text: "# Legacy Heading" } as unknown as NoteDocument,
    createdAt: "",
    updatedAt: "",
  };
  store.seed(legacyNote);
  const loadedDoc = store.readDocument("n1")!;
  assert.equal(isNoteDocumentV2(loadedDoc), true);
  assert.equal(source(loadedDoc), "Legacy Heading");
  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "seed");

  // Queueing a structurally identical document is a complete no-op (zero feedback loop)
  const cloneSame = structuredClone(loadedDoc);
  assert.equal(areNoteDocumentsEqual(loadedDoc, cloneSame), true);
  store.queue("n1", cloneSame, { sourceId: "surface-A" });
  assert.equal(timers.size, 0);
  assert.equal(store.getSnapshot().saves.n1, undefined);
  assert.equal(events.length, 1);

  // Surface A edits -> emits external update carrying sourceId so Surface B syncs while A skips self
  const edited = doc("Edited from A");
  store.queue("n1", edited, { sourceId: "surface-A" });
  assert.equal(events.length, 2);
  assert.equal(events[1].reason, "queue");
  assert.equal(events[1].sourceId, "surface-A");
  assert.equal(source(events[1].document), "Edited from A");

  // Flushing own save does not echo an extra external update when server echoes the same document
  await store.flush("n1");
  assert.equal(events.length, 2);

  // replaceFromServer emits external update without sourceId so all surfaces adopt it
  store.replaceFromServer(note("n1", 3, doc("Restored revision")));
  assert.equal(events.length, 3);
  assert.equal(events[2].reason, "replace");
  assert.equal(events[2].sourceId, undefined);
  assert.equal(source(events[2].document), "Restored revision");
});

function installMockBroadcastChannel() {
  const original = globalThis.BroadcastChannel;
  const channels = new Map<string, Set<MockBroadcastChannel>>();
  const posted: Array<{ channel: string; data: unknown }> = [];

  class MockBroadcastChannel {
    readonly name: string;
    onmessage: ((event: MessageEvent) => void) | null = null;
    closed = false;

    constructor(name: string) {
      this.name = name;
      let peers = channels.get(name);
      if (!peers) {
        peers = new Set();
        channels.set(name, peers);
      }
      peers.add(this);
    }

    postMessage(data: unknown) {
      if (this.closed) throw new Error("Channel is closed");
      posted.push({ channel: this.name, data });
      const peers = channels.get(this.name);
      if (!peers) return;
      for (const peer of peers) {
        if (peer === this || peer.closed) continue;
        peer.onmessage?.({ data } as MessageEvent);
      }
    }

    close() {
      this.closed = true;
      channels.get(this.name)?.delete(this);
    }
  }

  (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;

  return {
    posted,
    restore() {
      (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = original;
    },
  };
}

test("BroadcastChannel sync broadcasts saved revisions and updates clean peer tabs live", async () => {
  const mock = installMockBroadcastChannel();
  try {
    const tabBEvents: NoteExternalUpdateEvent[] = [];
    const tabA = setup({
      broadcastSync: true,
      tabId: "tab-A",
      updateNote: async (id, document, expectedRevision) => ({
        ...note(id, expectedRevision + 1, document),
        updatedAt: "2026-12-03T12:00:00Z",
      }),
    });
    const tabB = setup({
      broadcastSync: true,
      tabId: "tab-B",
      onExternalUpdate: (event) => tabBEvents.push(event),
    });

    tabA.store.seed(note("shared-1", 1, doc("Initial")));
    tabB.store.seed(note("shared-1", 1, doc("Initial")));
    tabBEvents.length = 0;

    // Tab A edits and saves -> revision advances to 2 -> broadcasts to Tab B
    tabA.store.queue("shared-1", doc("Updated in Tab A"));
    await tabA.store.flush("shared-1");

    assert.equal(mock.posted.length, 1);
    assert.equal(mock.posted[0].channel, NOTE_SYNC_CHANNEL_NAME);
    const payload = mock.posted[0].data as NoteSyncBroadcastMessage;
    assert.equal(payload.type, "note-updated");
    assert.equal(payload.noteId, "shared-1");
    assert.equal(payload.revision, 2);
    assert.equal(payload.updatedAt, "2026-12-03T12:00:00Z");
    assert.equal(payload.label, "Updated in Tab A");
    assert.equal(payload.tabId, "tab-A");

    // Tab B had no local dirty edits -> adopts new revision live and fires onExternalUpdate
    const tabBEntry = tabB.store.getSnapshot().entries["shared-1"];
    assert.equal(tabBEntry?.status, "ready");
    assert.equal(tabBEntry?.status === "ready" && tabBEntry.note.revision, 2);
    assert.equal(source(tabB.store.readDocument("shared-1")!), "Updated in Tab A");
    assert.equal(tabBEvents.length, 1);
    assert.equal(tabBEvents[0].reason, "replace");

    // Disposed store stops receiving broadcasts until reconnectSync is called
    tabB.store.dispose();
    tabA.store.queue("shared-1", doc("While B disposed"));
    await tabA.store.flush("shared-1");
    assert.equal(source(tabB.store.readDocument("shared-1")!), "Updated in Tab A");

    tabB.store.reconnectSync();
    tabA.store.queue("shared-1", doc("After B reconnected"));
    await tabA.store.flush("shared-1");
    assert.equal(source(tabB.store.readDocument("shared-1")!), "After B reconnected");

    tabA.store.dispose();
    tabB.store.dispose();
  } finally {
    mock.restore();
  }
});

test("BroadcastChannel sync surfaces conflict instead of overwriting local unsaved edits in peer tab", async () => {
  const mock = installMockBroadcastChannel();
  try {
    let serverNote = note("shared-2", 1, doc("Initial"));
    const tabA = setup({
      broadcastSync: true,
      tabId: "tab-A",
      getNote: async () => serverNote,
      updateNote: async (id, document, expectedRevision) => {
        serverNote = { ...note(id, expectedRevision + 1, document), updatedAt: "2026-12-03T12:05:00Z" };
        return serverNote;
      },
    });
    const tabB = setup({
      broadcastSync: true,
      tabId: "tab-B",
      getNote: async () => serverNote,
      updateNote: async (id, document, expectedRevision) => {
        serverNote = { ...note(id, expectedRevision + 1, document), updatedAt: "2026-12-03T12:06:00Z" };
        return serverNote;
      },
    });

    tabA.store.seed(serverNote);
    tabB.store.seed(serverNote);

    // Tab B has unsaved local dirty edits waiting on debounce timer
    tabB.store.queue("shared-2", doc("Tab B unsaved draft"));
    assert.equal(tabB.timers.size, 1);
    assert.equal(tabB.store.getSnapshot().saves["shared-2"], "pending");

    // Tab A saves a newer revision
    tabA.store.queue("shared-2", doc("Tab A saved edit"));
    await tabA.store.flush("shared-2");

    // Tab B MUST NOT overwrite its local draft; it cancels pending auto-save and surfaces conflict
    assert.equal(tabB.timers.size, 0);
    assert.equal(source(tabB.store.readDocument("shared-2")!), "Tab B unsaved draft");
    assert.equal(tabB.store.getSnapshot().saves["shared-2"], "conflict");
    assert.equal(source(tabB.store.getSnapshot().conflicts["shared-2"]!.document), "Tab A saved edit");
    assert.equal(tabB.store.getSnapshot().conflicts["shared-2"]!.revision, 2);

    // Explicit resolution: Reload server version adopts Tab A's newer revision cleanly
    await tabB.store.resolveConflictKeepServer("shared-2");
    assert.equal(tabB.store.getSnapshot().saves["shared-2"], undefined);
    assert.equal(tabB.store.getSnapshot().conflicts["shared-2"], undefined);
    assert.equal(source(tabB.store.readDocument("shared-2")!), "Tab A saved edit");

    tabA.store.dispose();
    tabB.store.dispose();
  } finally {
    mock.restore();
  }
});

test("ensure batches multi-note loads into a single getNotesBatch call and coalesces publish notifications", async () => {
  const batchCalls: Array<readonly string[]> = [];
  let singleCalls = 0;
  let publishCount = 0;

  const { store } = setup({
    getNote: async (id) => {
      singleCalls += 1;
      return note(id, 1, doc(`single-${id}`));
    },
    getNotesBatch: async (ids) => {
      batchCalls.push([...ids]);
      return {
        notes: ids.filter((id) => id !== "missing-1").map((id) => note(id, 1, doc(`batch-${id}`))),
        missingIds: ids.includes("missing-1") ? ["missing-1"] : [],
      };
    },
  });

  store.subscribe(() => {
    publishCount += 1;
  });

  store.ensure(["n1", "n2", "n3", "missing-1", "n1"]);
  assert.equal(singleCalls, 0);
  assert.equal(batchCalls.length, 1);
  assert.deepEqual(batchCalls[0], ["n1", "n2", "n3", "missing-1"]);
  assert.equal(publishCount, 1, "initial loading state publishes once for the entire batch");

  await settle();
  assert.equal(publishCount, 2, "batch completion publishes once for the entire batch");
  assert.equal(source(store.readDocument("n1")!), "batch-n1");
  assert.equal(source(store.readDocument("n2")!), "batch-n2");
  assert.equal(source(store.readDocument("n3")!), "batch-n3");
  assert.deepEqual(store.getSnapshot().entries["missing-1"], { status: "missing" });
});
