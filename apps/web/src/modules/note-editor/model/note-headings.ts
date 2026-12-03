import {
  isLegacyMarkdownNoteDocument,
  type AnyNoteDocument,
} from "../../../entities/note.ts";
import { extractDocHeadings } from "./note-doc-helpers.ts";
import { ensureNoteDocument } from "./note-markdown-codec.ts";

export type NoteHeadingItem = {
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  blockId: string;
  isToggleHeading: boolean;
  ancestorToggleIds: string[];
};

export type MarkdownHeadingItem = NoteHeadingItem;

/**
 * Extracts H1–H6 headings and toggle headings from a Canonical Doc JSON v2 document
 * (also accepting legacy Markdown envelopes or raw Markdown strings), preserving each
 * heading's `blockId` and `ancestorToggleIds` for Outline navigation and auto-expand.
 */
export function extractNoteHeadings(
  input: AnyNoteDocument | string | null | undefined,
): NoteHeadingItem[] {
  if (!input) return [];
  if (typeof input === "string" && !input.trim()) return [];
  if (isLegacyMarkdownNoteDocument(input) && !input.text.trim()) return [];
  try {
    const doc = ensureNoteDocument(input);
    return extractDocHeadings(doc).map((heading) => ({
      depth: heading.level,
      level: heading.level,
      text: heading.text,
      blockId: heading.blockId,
      isToggleHeading: heading.isToggleHeading,
      ancestorToggleIds: heading.ancestorToggleIds,
    }));
  } catch {
    return [];
  }
}

/**
 * Alias retained for existing Outline callers (`DockedOutlineView.tsx` etc.).
 * Supports Canonical Doc JSON v2, legacy Markdown documents, and raw Markdown strings.
 */
export function extractMarkdownHeadings(
  document: AnyNoteDocument | string | null | undefined,
): MarkdownHeadingItem[] {
  return extractNoteHeadings(document);
}
