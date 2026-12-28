import type { AnyNoteDocument } from "../../entities/note.ts";
import {
  ensureNoteDocument,
  MARKDOWN_EXPORT_POLICY,
  noteDocumentToMarkdown,
  type MarkdownExportOptions,
} from "./model/doc/note-markdown-codec.ts";

export {
  noteCardSurfaceColors,
  renderNoteDocumentSvgBody,
  type CardPalette,
  type NoteExportPropertyBadge,
  type NoteExportTagBadge,
  type NoteThemePalette,
} from "./export/note-svg-renderer.ts";

export {
  ensureNoteDocument,
  MARKDOWN_EXPORT_POLICY,
  noteDocumentToMarkdown,
  type MarkdownExportOptions,
};

/** Serializes any Note document (v2 Canonical Doc JSON, legacy Markdown, or string) into Markdown. */
export function exportNoteDocumentToMarkdown(
  doc: AnyNoteDocument | string | null | undefined,
  options?: MarkdownExportOptions,
): string {
  return noteDocumentToMarkdown(ensureNoteDocument(doc), options);
}
