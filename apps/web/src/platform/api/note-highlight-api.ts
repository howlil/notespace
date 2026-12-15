import type { NoteDocument, NoteHighlightTone } from "../../entities/note";
import { json, request } from "./client";
import { notifyLibraryChanged } from "./library-invalidation";
import type { Note } from "./note-api";

export type NoteHighlightKind = "text" | "area" | "timestamp";

export type NoteHighlightRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type NoteHighlight = {
  id: string;
  sourceNoteId: string;
  highlightNoteId: string;
  kind: NoteHighlightKind;
  color: NoteHighlightTone;
  page: number;
  rects: NoteHighlightRect[];
  timestampSeconds: number;
  quote: string;
  cropAssetSrc: string;
  sourceAssetId?: string;
  sourceSha256?: string;
  quotePrefix?: string;
  quoteSuffix?: string;
  /** Server-derived against the pinned source revision: "" legacy, "current", "changed", "missing". */
  sourceRevision?: string;
  /** Derived in the Highlights overview: source card in Trash or permanently deleted. */
  sourceState?: "trashed" | "missing";
  label: string;
  excerpt: string;
  createdAt: string;
};

export type CreateNoteHighlightInput = {
  kind: NoteHighlightKind;
  color?: NoteHighlightTone;
  page?: number;
  rects?: NoteHighlightRect[];
  timestampSeconds?: number;
  quote?: string;
  annotation?: string;
  cropAssetSrc?: string;
  sourceAssetId?: string;
  quotePrefix?: string;
  quoteSuffix?: string;
  document?: NoteDocument;
};

export type CreateNoteHighlightResult = {
  highlight: NoteHighlight;
  note: Note;
};

export type UpdateNoteHighlightInput = {
  color: NoteHighlightTone;
};

export async function listNoteHighlights(sourceNoteId: string): Promise<NoteHighlight[]> {
  const items = await request<NoteHighlight[] | null>(`/api/notes/${encodeURIComponent(sourceNoteId)}/highlights`);
  return Array.isArray(items) ? items : [];
}

export async function createNoteHighlight(
  sourceNoteId: string,
  input: CreateNoteHighlightInput,
): Promise<CreateNoteHighlightResult> {
  const created = await request<CreateNoteHighlightResult>(`/api/notes/${encodeURIComponent(sourceNoteId)}/highlights`, {
    method: "POST",
    ...json(input),
  });
  notifyLibraryChanged();
  return created;
}

export async function updateNoteHighlight(
  sourceNoteId: string,
  highlightId: string,
  input: UpdateNoteHighlightInput,
): Promise<NoteHighlight> {
  const updated = await request<NoteHighlight>(
    `/api/notes/${encodeURIComponent(sourceNoteId)}/highlights/${encodeURIComponent(highlightId)}`,
    {
      method: "PATCH",
      ...json(input),
    },
  );
  notifyLibraryChanged();
  return updated;
}

export async function deleteNoteHighlight(sourceNoteId: string, highlightId: string): Promise<void> {
  await request<void>(
    `/api/notes/${encodeURIComponent(sourceNoteId)}/highlights/${encodeURIComponent(highlightId)}`,
    { method: "DELETE" },
  );
  notifyLibraryChanged();
}
