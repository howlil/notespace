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
  useCanvasNoteSaveStatus,
  useCanvasNoteSnapshot,
  useCanvasNoteStore,
  useReferencedCanvasNote,
  useSharedNoteStore,
} from "./store/use-note-store";
export {
  NoteSurfaceActionsProvider,
  useNoteSurfaceActions,
  type NoteSurfaceActions,
  type SideCardOpenOptions,
} from "./surfaces/note-surface-actions";
export { renderNoteLatex } from "./lib/note-math";
export { InternalNoteLink, NoteEmbedCard, NoteBlockReferenceCard } from "./surfaces/NoteReferenceCards";
export {
  BlockNoteEditor,
  type BlockNoteEditorProps,
  type NoteActivationPoint,
} from "./editor/BlockNoteEditor";
export { NoteLinkPopover, type NoteLinkPopoverProps } from "./editor/NoteLinkPopover";
export { NoteConflictBanner, type NoteConflictBannerProps } from "./surfaces/NoteConflictBanner";
export {
  UnresolvedReferencePopover,
  type UnresolvedReferencePopoverProps,
} from "./editor/UnresolvedReferencePopover";
export { NoteTableToolbar, type NoteTableToolbarProps } from "./editor/NoteTableToolbar";
export { NoteVersionHistoryDialog, type NoteVersionHistoryDialogProps } from "./surfaces/NoteVersionHistoryDialog";
export { NoteInfoContent, type NoteInfoContentProps } from "./surfaces/NoteInfoContent";
export { NoteMentionPopover, type NoteMentionPopoverProps } from "./editor/NoteMentionPopover";
export { NoteReadView } from "./surfaces/NoteReadView";
export { NoteMediaEmbed, PdfCleanPreview } from "./blocks/NoteMediaEmbed";
export {
  NoteSourcePanel,
  type NoteSourcePanelProps,
  type SourceHighlightsMindmapInput,
} from "./pdf/NoteSourcePanel";
export { PdfInteractiveReader, type PdfInteractiveReaderProps } from "./pdf/PdfInteractiveReader";
export {
  triggerPdfReindex,
  usePdfIndexStatus,
  type PdfIndexState,
  type PdfIndexStatusKind,
} from "./store/pdf-index-status";
export {
  enqueuePdfBackgroundIndex,
  type PdfBackgroundIndexJob,
} from "./pdf/pdf-background-indexer";
export {
  PDF_HIGHLIGHT_SWATCHES,
  createOptimisticHighlightId,
  isOptimisticHighlightId,
} from "./model/pdf/pdf-geometry";
export {
  exportTranscript,
  formatTranscriptClock,
  formatTranscriptEditLines,
  parseTranscriptInput,
  type TranscriptExportFormat,
  type TranscriptSegment,
} from "./model/pdf/note-transcript";
export {
  extractSourceLocationFromMarkdown,
  formatHighlightCardMarkdown,
  formatSourceMediaMarkdown,
  formatTimestamp,
  parseInlinePdfCardLink,
  parseMediaLink,
  parseSourceLocationFromHref,
  parseTimestampSeconds,
  parseYouTubeVideoId,
  withMediaWidth,
  type NoteMediaItem,
  type NoteMediaType,
  type SourceLocation,
} from "./model/doc/note-media";
export {
  extractHighlightCardView,
  restoreHighlightSourceBlock,
  type HighlightCardView,
} from "./model/doc/note-doc-helpers";
export {
  appendBlocksToNoteDocument,
  createCompactResourceBlock,
  createExternalImageBlock,
  extractExternalImagesFromDataTransfer,
  extractExternalResourcesFromDataTransfer,
  hasPotentialExternalResourceDrop,
  insertBlocksIntoNoteDocument,
  type ExtractedExternalImage,
  type ExtractedExternalResource,
  type NoteDocumentBlockInsertionTarget,
} from "./model/doc/external-image-drop";
export { NoteCardPreview } from "./surfaces/NoteCardPreview";
export { BUILTIN_CARD_TEMPLATES, type NoteTemplateItem } from "./editor/NoteSlashPopover";
export { CardFilterMenu, type CardFilterMenuProps } from "./surfaces/CardFilterMenu";
export { TagPickerChips, type TagPickerChipsProps } from "./blocks/TagPickerChips";
export { CardTagPropertiesSection, TagPropertyValueCell } from "./blocks/TagPropertyEditors";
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
} from "./model/tag-database/tag-database";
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
} from "./model/tag-database/tag-database-computed";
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
} from "./model/tag-database/table-selection";
export { DockedCardLibraryView } from "./surfaces/DockedCardLibraryView";
export { DockedSideCardsView, type SideCardsLayout } from "./surfaces/DockedSideCardsView";
export { CardDetailView } from "./surfaces/CardDetailView";
export { useNoteCollection } from "./store/use-note-collection";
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
  type MentionTrigger,
  type MentionTriggerKind,
} from "./model/doc/mention-trigger";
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
} from "./model/pdf/highlight-annotation";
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
} from "./store/highlight-sync";
export {
  InlineMarkPopover,
  HIGHLIGHT_SWATCH_COLORS,
  type InlineMarkPopoverProps,
} from "./editor/InlineMarkPopover";
export {
  markdownToNoteDocument,
  noteDocumentToMarkdown,
  ensureNoteDocument,
} from "./model/doc/note-markdown-codec";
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
} from "./model/doc/note-doc-helpers";
