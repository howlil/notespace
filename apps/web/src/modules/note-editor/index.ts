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
export {
  BlockNoteEditor,
  type BlockNoteEditorProps,
  type NoteActivationPoint,
} from "./BlockNoteEditor";
export { MarkdownNoteEditor, type MarkdownNoteEditorProps } from "./MarkdownNoteEditor";
export { NoteLinkPopover, type NoteLinkPopoverProps } from "./NoteLinkPopover";
export { NoteConflictBanner, type NoteConflictBannerProps } from "./NoteConflictBanner";
export {
  UnresolvedReferencePopover,
  type UnresolvedReferencePopoverProps,
} from "./UnresolvedReferencePopover";
export { NoteTableToolbar, type NoteTableToolbarProps } from "./NoteTableToolbar";
export { NoteVersionHistoryDialog, type NoteVersionHistoryDialogProps } from "./NoteVersionHistoryDialog";
export { NoteInfoContent, type NoteInfoContentProps } from "./NoteInfoContent";
export { NoteMentionPopover, type NoteMentionPopoverProps } from "./NoteMentionPopover";
export { NoteReadView } from "./NoteReadView";
export { NoteMediaEmbed, PdfCleanPreview } from "./NoteMediaEmbed";
export {
  NoteSourcePanel,
  type NoteSourcePanelProps,
  type SourceHighlightsMindmapInput,
} from "./NoteSourcePanel";
export { PdfInteractiveReader, type PdfInteractiveReaderProps } from "./PdfInteractiveReader";
export { PDF_HIGHLIGHT_SWATCHES } from "./model/pdf-geometry";
export {
  exportTranscript,
  formatTranscriptClock,
  formatTranscriptEditLines,
  parseTranscriptInput,
  type TranscriptExportFormat,
  type TranscriptSegment,
} from "./model/note-transcript";
export {
  extractPrimaryMediaFromMarkdown,
  extractSourceLocationFromMarkdown,
  formatHighlightCardMarkdown,
  formatSourceMediaMarkdown,
  formatTimestamp,
  parseInlinePdfCardLink,
  parseMediaLink,
  parseMediaPlaceholder,
  parseSourceLocationFromHref,
  parseTimestampSeconds,
  parseYouTubeVideoId,
  restorePrimaryMediaDirectiveInMarkdown,
  stripPrimaryMediaDirectiveFromMarkdown,
  withMediaWidth,
  type NoteMediaItem,
  type NoteMediaType,
  type SourceLocation,
} from "./model/note-media";
export {
  extractHighlightCardView,
  restoreHighlightSourceBlock,
  type HighlightCardView,
} from "./model/note-doc-helpers";
export {
  appendBlocksToNoteDocument,
  appendImageBlocksToNoteDocument,
  createCompactResourceBlock,
  createExternalImageBlock,
  extractExternalImagesFromDataTransfer,
  extractExternalResourcesFromDataTransfer,
  hasPotentialExternalImageDrop,
  hasPotentialExternalResourceDrop,
  type ExtractedExternalImage,
  type ExtractedExternalResource,
} from "./model/external-image-drop";
export { NoteCardPreview } from "./NoteCardPreview";
export { BUILTIN_CARD_TEMPLATES, type NoteTemplateItem } from "./NoteSlashPopover";
export { CardFilterMenu, type CardFilterMenuProps } from "./CardFilterMenu";
export { TagPickerChips, type TagPickerChipsProps } from "./TagPickerChips";
export { CardTagPropertiesSection, TagPropertyValueCell } from "./TagPropertyEditors";
export {
  TAG_OPTION_COLORS,
  TAG_PROPERTY_KINDS,
  SYSTEM_FILTER_FIELDS,
  TAG_DB_MEMBERSHIP_FILTER_FIELDS,
  evaluateTagFilter,
  isCompleteFilterRule,
  operatorNeedsValue,
  operatorsForField,
  type FilterOperatorOption,
  formatPropertyDisplayValue,
  serializeTagTableCsv,
  serializeTagTableExcelXml,
  serializeTagTableTsv,
  sortTagCards,
  KANBAN_CHECKED_COLUMN,
  KANBAN_NONE_COLUMN,
  KANBAN_UNCHECKED_COLUMN,
  applyCardOrderToGroup,
  buildTagTree,
  collectTagDescendantIds,
  computeUpdatedCardOrder,
  groupCardsByKanbanColumn,
  isKanbanGroupKind,
  isValidTagParent,
  kanbanColumnIdsForValue,
  kanbanColumnsForProperty,
  kanbanOrderGroupKey,
  kanbanValueAfterMove,
  moveCardInOrder,
  type KanbanColumn,
  type TagCardRecord,
  type TagTreeNode,
} from "./model/tag-database";
export {
  ROLLUP_AGGREGATIONS,
  TABLE_SUMMARY_MODES,
  TAG_SYSTEM_COLUMNS,
  coercePastedPropertyValue,
  computeColumnSummary,
  evaluateFormulaValue,
  evaluateRollupValue,
  normalizeTagViewDisplayConfig,
  parseClipboardGrid,
  resolveCardPropertyValue,
  type FormulaContext,
} from "./model/tag-database-computed";
export {
  NO_SELECTION,
  TITLE_FIELD,
  enterSelection,
  escapeSelection,
  extendSelection,
  extendSelectionTo,
  moveSelection,
  reconcileSelection,
  selectCell,
  selectRowRange,
  selectedAddresses,
  serializeSelectedCells,
  type CellAddress,
  type TableGrid,
  type TableSelection,
} from "./model/table-selection";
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
export type {
  CardPropertyValue,
  NotePropertiesResponse,
  NotePropertyDisplay,
  RollupAggregation,
  TableSummaryMode,
  Tag,
  TagDatabase,
  TagFilterGroup,
  TagFilterOperator,
  TagFilterRule,
  TagProperty,
  TagPropertyConfig,
  TagPropertyKind,
  TagPropertyOption,
  TagSortRule,
  TagSystemColumnId,
  TagView,
  TagViewDisplayConfig,
  TagViewKind,
} from "../../platform/api/tag-api";
export type { NoteHighlight } from "../../platform/api/note-highlight-api";
export type {
  HighlightSourceSummary,
  HighlightsOverview,
} from "../../platform/api/note-transcript-api";
export type {
  JournalDayEntry,
  JournalDueTodo,
  JournalOverview,
} from "../../platform/api/journal-api";
export {
  detectMentionTrigger,
  formatNoteMentionLink,
  type MentionTrigger,
  type MentionTriggerKind,
} from "./model/mention-trigger";
export { extractMarkdownHeadings, type MarkdownHeadingItem } from "./model/note-headings";
export {
  noteCardSurfaceColors,
  renderNoteDocumentSvgBody,
  type NoteExportPropertyBadge,
  type NoteExportTagBadge,
} from "./export/note-svg-renderer";
export {
  extractAnnotationFromHighlightSummary,
  updateHighlightNoteAnnotation,
  formatHighlightsForNotes,
  type HighlightForNotes,
  type HighlightSummaryLike,
} from "./model/highlight-annotation";
export {
  emitHighlightSyncEvent,
  subscribeHighlightSync,
  rememberHighlightTone,
  readCachedHighlightTone,
  hydrateHighlightTones,
  forgetHighlightTone,
  type HighlightSyncEvent,
  type HighlightSyncEventType,
  type HighlightSyncFilter,
} from "./highlight-sync";
export {
  InlineMarkPopover,
  HIGHLIGHT_SWATCH_COLORS,
  type InlineMarkPopoverProps,
} from "./InlineMarkPopover";
export {
  markdownToNoteDocument,
  noteDocumentToMarkdown,
  ensureNoteDocument,
} from "./model/note-markdown-codec";
export {
  extractPrimaryMediaFromDoc,
  stripPrimaryMediaFromDoc,
  restorePrimaryMediaInDoc,
  splitCardDocTitleAndBody,
  joinCardDocTitleAndBody,
  noteDocBodyExcerpt,
  toggleTaskInDoc,
  toggleCollapseInDoc,
  extractDocHeadings,
  findBlockById,
  findBlockPreviewInDoc,
  type DocHeadingItem,
  type CardDocSections,
} from "./model/note-doc-helpers";
