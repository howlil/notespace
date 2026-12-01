let revision = 0;
const listeners = new Set<() => void>();

export type LibraryEntityEvent =
  | { kind: "workspace-renamed"; workspaceId: string; title: string }
  | { kind: "workspace-deleted"; workspaceId: string }
  | { kind: "card-renamed"; noteId: string; title: string }
  | { kind: "card-deleted"; noteId: string }
  | { kind: "card-restored"; noteId: string };

const entityListeners = new Set<(event: LibraryEntityEvent) => void>();

export function notifyLibraryChanged() {
  revision += 1;
  for (const listener of listeners) listener();
}

export function subscribeLibraryChanges(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLibraryRevision() {
  return revision;
}

export function notifyEntityEvent(event: LibraryEntityEvent) {
  for (const listener of entityListeners) listener(event);
}

export function subscribeEntityEvents(listener: (event: LibraryEntityEvent) => void) {
  entityListeners.add(listener);
  return () => {
    entityListeners.delete(listener);
  };
}
