import assert from "node:assert/strict";
import test from "node:test";
import {
  getLibraryRevision,
  notifyEntityEvent,
  notifyLibraryChanged,
  subscribeEntityEvents,
  subscribeLibraryChanges,
  type LibraryEntityEvent,
} from "./library-invalidation.ts";

test("library invalidation increments revision monotonically and manages subscriptions", () => {
  const start = getLibraryRevision();
  let calls = 0;
  const unsubscribe = subscribeLibraryChanges(() => {
    calls += 1;
  });

  notifyLibraryChanged();
  notifyLibraryChanged();
  assert.equal(getLibraryRevision(), start + 2);
  assert.equal(calls, 2);

  unsubscribe();
  notifyLibraryChanged();
  assert.equal(getLibraryRevision(), start + 3);
  assert.equal(calls, 2);
});

test("entity event subscriptions deliver card and workspace lifecycle events and unsubscribe cleanly", () => {
  const received: LibraryEntityEvent[] = [];
  const unsubscribe = subscribeEntityEvents((event) => {
    received.push(event);
  });

  notifyEntityEvent({ kind: "card-renamed", noteId: "note-1", title: "Renamed" });
  notifyEntityEvent({ kind: "card-deleted", noteId: "note-1" });
  notifyEntityEvent({ kind: "card-restored", noteId: "note-1" });
  notifyEntityEvent({ kind: "workspace-renamed", workspaceId: "ws-1", title: "Board" });
  notifyEntityEvent({ kind: "workspace-deleted", workspaceId: "ws-1" });

  assert.deepEqual(received, [
    { kind: "card-renamed", noteId: "note-1", title: "Renamed" },
    { kind: "card-deleted", noteId: "note-1" },
    { kind: "card-restored", noteId: "note-1" },
    { kind: "workspace-renamed", workspaceId: "ws-1", title: "Board" },
    { kind: "workspace-deleted", workspaceId: "ws-1" },
  ]);

  unsubscribe();
  notifyEntityEvent({ kind: "card-deleted", noteId: "note-2" });
  notifyEntityEvent({ kind: "card-restored", noteId: "note-2" });
  assert.equal(received.length, 5);
});
