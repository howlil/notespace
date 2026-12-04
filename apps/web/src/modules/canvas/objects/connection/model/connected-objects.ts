import type { ConnectedObject } from "../../../../../entities/connected-object.ts";
import { readCanvasNoteReference } from "../../../../../entities/note.ts";
import { readCanvasWorkspaceShortcut } from "../../../../../entities/workspace-shortcut.ts";
import { readConnectionLabel } from "./connection-model.ts";

type Binding = { elementId: string } | null | undefined;

export type NeighborElement = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  containerId?: string | null;
  name?: string | null;
  text?: string;
  customData?: Record<string, unknown> | null;
  startBinding?: Binding;
  endBinding?: Binding;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
};

const NONE: ReadonlyMap<string, ConnectedObject[]> = new Map();

function describe(
  element: NeighborElement,
  boundText: string | undefined,
  readNoteLabel: (noteId: string) => string | undefined,
  readWorkspaceTitle: (workspaceId: string) => string | undefined,
): Pick<ConnectedObject, "kind" | "label" | "noteId"> {
  const note = readCanvasNoteReference(element);
  if (note) return { kind: "note", noteId: note.noteId, label: readNoteLabel(note.noteId)?.trim() || "Untitled note" };
  const shortcut = readCanvasWorkspaceShortcut(element);
  if (shortcut) return { kind: "workspace", label: readWorkspaceTitle(shortcut.targetWorkspaceId)?.trim() || "Unavailable workspace" };
  if (element.type === "frame" || element.type === "magicframe") return { kind: "section", label: element.name?.trim() || "Untitled section" };
  const text = (element.text ?? boundText)?.trim();
  return { kind: "object", label: text || element.type.charAt(0).toUpperCase() + element.type.slice(1) };
}

function direction(own: string | null | undefined, other: string | null | undefined): ConnectedObject["direction"] {
  if (own && other) return "both";
  if (other) return "out";
  return own ? "in" : "none";
}

/**
 * Direct neighbors of every Card on a board, keyed by Card, in scene order. Derived from
 * bindings only: free ends, missing targets and a Card connected to itself list nothing.
 * Parallel connections are listed one by one.
 */
export function listConnectedObjects(
  elements: readonly NeighborElement[],
  readNoteLabel: (noteId: string) => string | undefined,
  readWorkspaceTitle: (workspaceId: string) => string | undefined,
): ReadonlyMap<string, ConnectedObject[]> {
  const arrows = elements.filter((element) => !element.isDeleted && element.type === "arrow" && element.startBinding && element.endBinding);
  if (arrows.length === 0) return NONE;

  const live = new Map<string, NeighborElement>();
  const boundText = new Map<string, string>();
  for (const element of elements) {
    if (element.isDeleted) continue;
    live.set(element.id, element);
    if (element.containerId && element.text) boundText.set(element.containerId, element.text);
  }

  const byNote = new Map<string, ConnectedObject[]>();
  for (const arrow of arrows) {
    const start = live.get(arrow.startBinding!.elementId);
    const end = live.get(arrow.endBinding!.elementId);
    if (!start || !end) continue;
    const sides = [
      { self: start, other: end, own: arrow.startArrowhead, far: arrow.endArrowhead },
      { self: end, other: start, own: arrow.endArrowhead, far: arrow.startArrowhead },
    ];
    for (const side of sides) {
      const noteId = readCanvasNoteReference(side.self)?.noteId;
      if (!noteId || side.self.id === side.other.id || readCanvasNoteReference(side.other)?.noteId === noteId) continue;
      const entry: ConnectedObject = {
        connectionId: arrow.id,
        elementId: side.other.id,
        ...describe(side.other, boundText.get(side.other.id), readNoteLabel, readWorkspaceTitle),
        connectionLabel: readConnectionLabel(arrow) || boundText.get(arrow.id)?.trim() || "",
        direction: direction(side.own, side.far),
      };
      const list = byNote.get(noteId);
      if (list) list.push(entry);
      else byNote.set(noteId, [entry]);
    }
  }
  return byNote;
}
