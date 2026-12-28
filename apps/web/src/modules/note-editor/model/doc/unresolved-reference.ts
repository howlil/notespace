import { emptyNoteDocument, generateBlockId, type NoteDocument } from "../../../../entities/note.ts";

export type UnresolvedReferenceKind = "trashed" | "missing-note" | "missing-block";

export type UnresolvedReferenceCopy = {
  title: string;
  description: string;
};

export type UnresolvedReferenceActions = {
  canRestore: boolean;
  canCreateCard: boolean;
  canRelink: boolean;
  canConvertToPlainText: boolean;
  canOpenTargetCard: boolean;
  canOpenCardLibrary: boolean;
};

export function resolveUnresolvedReferenceKind(options: {
  entryStatus: "loading" | "ready" | "trashed" | "missing" | "failed";
  targetNoteId: string;
  missingBlock?: boolean;
}): UnresolvedReferenceKind | null {
  if (!options.targetNoteId) return "missing-note";
  if (options.entryStatus === "trashed") return "trashed";
  if (options.entryStatus === "missing" || options.entryStatus === "failed") return "missing-note";
  if (options.entryStatus === "ready" && options.missingBlock) return "missing-block";
  return null;
}

export function getUnresolvedReferenceCopy(kind: UnresolvedReferenceKind): UnresolvedReferenceCopy {
  switch (kind) {
    case "trashed":
      return {
        title: "Card is in Trash",
        description: "Restore this card from Trash to reactivate the reference.",
      };
    case "missing-block":
      return {
        title: "Referenced block was deleted",
        description: "The target card still exists, but this specific block was removed.",
      };
    case "missing-note":
    default:
      return {
        title: "Referenced card not found",
        description: "This card was deleted or does not exist yet.",
      };
  }
}

export function getUnresolvedReferenceActions(options: {
  kind: UnresolvedReferenceKind;
  targetNoteId: string;
  canMutateEditor: boolean;
  canOpenLibrary: boolean;
}): UnresolvedReferenceActions {
  const { kind, targetNoteId, canMutateEditor, canOpenLibrary } = options;
  return {
    canRestore: kind === "trashed" && Boolean(targetNoteId),
    canCreateCard: kind === "missing-note",
    canRelink: canMutateEditor,
    canConvertToPlainText: canMutateEditor,
    canOpenTargetCard: kind === "missing-block" && Boolean(targetNoteId),
    canOpenCardLibrary: !canMutateEditor && kind !== "trashed" && canOpenLibrary,
  };
}

export function normalizeRecoveryPlainText(label?: string | null, fallback = "Unresolved reference"): string {
  const cleaned = (label ?? "")
    .replace(/^Unresolved:\s*/i, "")
    .trim();
  if (!cleaned || /^Unresolved reference$/i.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

export function buildCreatedCardDocument(label?: string | null): NoteDocument {
  const title = normalizeRecoveryPlainText(label, "");
  if (!title) {
    return emptyNoteDocument();
  }
  return {
    type: "doc",
    version: 2,
    content: [
      {
        type: "heading",
        attrs: { blockId: generateBlockId(), level: 1 },
        content: [{ type: "text", text: title }],
      },
      {
        type: "paragraph",
        attrs: { blockId: generateBlockId() },
      },
    ],
  };
}
