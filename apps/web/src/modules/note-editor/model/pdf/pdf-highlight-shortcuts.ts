import { NOTE_HIGHLIGHT_TONES, type NoteHighlightTone } from "../../../../entities/note.ts";

export type PendingHighlightShortcut =
  | { type: "save"; tone?: NoteHighlightTone; placeOnCanvas: boolean }
  | { type: "annotate" };

export type ActiveHighlightShortcut =
  | { type: "delete" }
  | { type: "color"; tone: NoteHighlightTone };

type ShortcutKey = {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
};

/**
 * Maps a key pressed while the selection toolbar is visible to its action:
 * S = highlight, N = highlight + annotate, D = highlight + place on Whiteboard
 * (only where placement exists), 1-7 = pick tone and save, Enter = save.
 * Modified keys never match so browser and reader shortcuts keep their own owner.
 */
export function resolvePendingHighlightShortcut(
  event: ShortcutKey,
  options: { canPlaceOnCanvas: boolean },
): PendingHighlightShortcut | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key >= "1" && event.key <= "7") {
    const tone = NOTE_HIGHLIGHT_TONES[Number(event.key) - 1];
    return tone ? { type: "save", tone, placeOnCanvas: false } : null;
  }
  if (event.key === "Enter") return { type: "save", placeOnCanvas: false };
  switch (event.key.toLowerCase()) {
    case "s":
      return { type: "save", placeOnCanvas: false };
    case "n":
      return { type: "annotate" };
    case "d":
      return options.canPlaceOnCanvas ? { type: "save", placeOnCanvas: true } : null;
    default:
      return null;
  }
}

/**
 * Maps a key pressed while an existing highlight popover is open (and not editing text):
 * Delete/Backspace = delete highlight immediately, 1-7 = change highlight color.
 */
export function resolveActiveHighlightShortcut(
  event: ShortcutKey,
  options: { canDelete: boolean; canChangeColor: boolean },
): ActiveHighlightShortcut | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if ((event.key === "Backspace" || event.key === "Delete") && options.canDelete) {
    return { type: "delete" };
  }
  if (options.canChangeColor && event.key >= "1" && event.key <= "7") {
    const tone = NOTE_HIGHLIGHT_TONES[Number(event.key) - 1];
    return tone ? { type: "color", tone } : null;
  }
  return null;
}
