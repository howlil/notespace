export type SpatialUndoActionKind = "canvas" | "mindmap" | "note-remove";

export type SpatialUndoEntry<TNoteRemove = unknown> =
  | { kind: "canvas"; id: string }
  | { kind: "mindmap"; id: string }
  | { kind: "note-remove"; id: string; payload: TNoteRemove };

export interface SpatialUndoTimeline<TNoteRemove = unknown> {
  push: (entry: SpatialUndoEntry<TNoteRemove>) => void;
  undo: () => SpatialUndoEntry<TNoteRemove> | null;
  redo: () => SpatialUndoEntry<TNoteRemove> | null;
  peekUndo: () => SpatialUndoEntry<TNoteRemove> | null;
  peekRedo: () => SpatialUndoEntry<TNoteRemove> | null;
  consumeUndoById: (id: string) => SpatialUndoEntry<TNoteRemove> | null;
  canUndo: () => boolean;
  canRedo: () => boolean;
  clear: () => void;
  size: () => { undo: number; redo: number };
}

/**
 * Lightweight chronological timeline unifying Canvas (Excalidraw), Native Mindmap, and
 * Note-card removal actions so Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z replay in exact order.
 */
export function createSpatialUndoTimeline<TNoteRemove = unknown>(
  maxEntries = 100,
): SpatialUndoTimeline<TNoteRemove> {
  const limit = Math.max(1, maxEntries);
  const undoStack: SpatialUndoEntry<TNoteRemove>[] = [];
  const redoStack: SpatialUndoEntry<TNoteRemove>[] = [];

  return {
    push(entry) {
      undoStack.push(entry);
      if (undoStack.length > limit) {
        undoStack.splice(0, undoStack.length - limit);
      }
      redoStack.length = 0;
    },
    undo() {
      const entry = undoStack.pop();
      if (!entry) return null;
      redoStack.push(entry);
      if (redoStack.length > limit) {
        redoStack.splice(0, redoStack.length - limit);
      }
      return entry;
    },
    redo() {
      const entry = redoStack.pop();
      if (!entry) return null;
      undoStack.push(entry);
      if (undoStack.length > limit) {
        undoStack.splice(0, undoStack.length - limit);
      }
      return entry;
    },
    peekUndo() {
      return undoStack.length > 0 ? undoStack[undoStack.length - 1]! : null;
    },
    peekRedo() {
      return redoStack.length > 0 ? redoStack[redoStack.length - 1]! : null;
    },
    consumeUndoById(id) {
      const idx = undoStack.findIndex((entry) => entry.id === id);
      if (idx === -1) return null;
      const [removed] = undoStack.splice(idx, 1);
      return removed ?? null;
    },
    canUndo() {
      return undoStack.length > 0;
    },
    canRedo() {
      return redoStack.length > 0;
    },
    clear() {
      undoStack.length = 0;
      redoStack.length = 0;
    },
    size() {
      return { undo: undoStack.length, redo: redoStack.length };
    },
  };
}
