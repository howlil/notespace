export {
  createCanvasNoteStore,
  aggregateSaveStatus,
  type CanvasNoteEntry,
  type CanvasNoteStore,
  type CanvasNoteStoreDeps,
  type CanvasNoteStoreSnapshot,
  type NoteSaveState,
  type NoteSaveStatus,
} from "./model/note-store";
export {
  CanvasNoteStoreProvider,
  getSharedNoteStore,
  useCanvasNoteSnapshot,
  useCanvasNoteStore,
  useReferencedCanvasNote,
  useSharedNoteStore,
} from "./use-note-store";
export { ensureBlockIdInMarkdown, findBlockPreview, toggleNoteDetails, toggleNoteTask } from "./model/note-markdown";
export {
  NoteSurfaceActionsProvider,
  useNoteSurfaceActions,
  type NoteSurfaceActions,
  type SideCardOpenOptions,
} from "./note-surface-actions";
export { renderNoteLatex } from "./lib/note-math";
export { InternalNoteLink, NoteEmbedCard, NoteBlockReferenceCard } from "./NoteReferenceCards";
export { MarkdownNoteEditor, type NoteActivationPoint } from "./MarkdownNoteEditor";
export { NoteVersionHistoryDialog, type NoteVersionHistoryDialogProps } from "./NoteVersionHistoryDialog";
export { NoteInfoContent, type NoteInfoContentProps } from "./NoteInfoContent";
export { NoteMentionPopover, type NoteMentionPopoverProps } from "./NoteMentionPopover";
export { NoteReadView } from "./NoteReadView";
export { NoteMediaEmbed } from "./NoteMediaEmbed";
export { NoteSourcePanel, type NoteSourcePanelProps } from "./NoteSourcePanel";
export { PdfInteractiveReader, type PdfInteractiveReaderProps } from "./PdfInteractiveReader";
export {
  extractPrimaryMediaFromMarkdown,
  extractSourceLocationFromMarkdown,
  formatHighlightCardMarkdown,
  formatSourceMediaMarkdown,
  formatTimestamp,
  parseMediaLink,
  parseSourceLocationFromHref,
  parseTimestampSeconds,
  parseYouTubeVideoId,
  restorePrimaryMediaDirectiveInMarkdown,
  stripPrimaryMediaDirectiveFromMarkdown,
  type NoteMediaItem,
  type NoteMediaType,
  type SourceLocation,
} from "./model/note-media";
export { NoteCardPreview } from "./NoteCardPreview";
export { TagPickerChips, type TagPickerChipsProps } from "./TagPickerChips";
export { DockedCardLibraryView } from "./DockedCardLibraryView";
export { DockedSideCardsView, type SideCardsLayout } from "./DockedSideCardsView";
export { CardDetailView } from "./CardDetailView";
export { useNoteCollection } from "./use-note-collection";
export type {
  Note,
  NoteCollectionScope,
  NoteOutgoingRefInfo,
  NotePlacedFilter,
  NoteSortMode,
  NoteSummary,
} from "../../platform/api/note-api";
export type { Tag } from "../../platform/api/tag-api";
export {
  detectMentionTrigger,
  formatNoteMentionLink,
  type MentionTrigger,
  type MentionTriggerKind,
} from "./model/mention-trigger";
export { extractMarkdownHeadings, type MarkdownHeadingItem } from "./model/note-headings";
export { noteCardSurfaceColors, renderNoteDocumentSvgBody } from "./export/note-svg-renderer";
