import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, CopyPlus, Info, MapPin, Maximize2, MoreHorizontal, Pencil, Plus, X } from "lucide-react";
import {
  isEmptyNoteDocument,
  noteFirstLine,
  notePlainText,
  type NoteDocument,
  type NoteHighlightTone,
  type NoteMediaBlockNode,
} from "../../entities/note";
import type { ConnectedObject } from "../../entities/connected-object";
import { duplicateNote } from "../../platform/api/note-api";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import {
  AnchoredPopover,
  AsyncStateView,
  Button,
  Collapsible,
  EmptyState,
  IconButton,
  MenuDivider,
  MenuItem,
  SaveStatusBadge,
  Skeleton,
  cn,
} from "../../shared/ui";
import {
  readCachedHighlightTone,
  subscribeHighlightSync,
} from "./highlight-sync";
import { BlockNoteEditor } from "./BlockNoteEditor";
import { NoteConflictBanner } from "./NoteConflictBanner";
import { NoteInfoContent } from "./NoteInfoContent";
import { NoteReadView } from "./NoteReadView";
import { NoteSourcePanel, type SourceHighlightsMindmapInput } from "./NoteSourcePanel";
import { joinCardDocument, splitCardDocument } from "./model/card-document-sections";
import {
  extractHighlightCardView,
  extractPrimaryMediaFromDoc,
  findBlockPreviewInDoc,
  joinCardDocTitleAndBody,
  restoreHighlightSourceBlock,
  restorePrimaryMediaInDoc,
  splitCardDocTitleAndBody,
  stripPrimaryMediaFromDoc,
  toggleCollapseInDoc,
  toggleTaskInDoc,
} from "./model/note-doc-helpers";
import {
  ensureNoteDocument,
  markdownToNoteDocument,
  noteDocumentToMarkdown,
} from "./model/note-markdown-codec";
import {
  extractSourceLocationFromMarkdown,
  formatTimestamp,
} from "./model/note-media";
import { PDF_HIGHLIGHT_SWATCHES } from "./model/pdf-geometry";
import type { SideCardOpenOptions } from "./note-surface-actions";
import { useCanvasNoteSnapshot, useSharedNoteStore } from "./use-note-store";

export type SideCardsLayout = "tabs" | "stack";

export type DockedSideCardsViewProps = {
  sideCardIds: string[];
  activeSideCardId: string | null;
  highlightBlockId?: string | null;
  locateTarget?: {
    noteId: string;
    page?: number;
    highlightId?: string;
    timestampSeconds?: number;
    token: number;
  } | null;
  activeWorkspaceId?: string;
  expandedInfoNoteId?: string | null;
  onCloseCard: (noteId: string) => void;
  onPlaceNote?: (noteId: string, options?: { clientPoint?: { x: number; y: number } }) => void;
  onPlaceNoteElsewhere?: (noteId: string) => void;
  onCreateMindmapFromHighlights?: (input: SourceHighlightsMindmapInput) => void;
  onFocusNote?: (noteId: string) => void;
  /** Per Card, on the active board; absent when no board is open. */
  connectedObjects?: ReadonlyMap<string, readonly ConnectedObject[]>;
  onFocusElement?: (elementId: string) => void;
  onOpenCardPage?: (noteId: string) => void;
  onOpenNoteInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onFilterByTag?: (tagId: string) => void;
};

function splitSourceCardNotesDoc(doc: NoteDocument): {
  primaryMedia: NoteMediaBlockNode | null;
  notesDoc: NoteDocument;
  restore: (editedNotesDoc: NoteDocument) => NoteDocument;
} {
  const split = splitCardDocTitleAndBody(doc);
  const strippedBody = stripPrimaryMediaFromDoc(split.bodyDoc);
  if (strippedBody.primaryMedia) {
    const media = strippedBody.primaryMedia;
    return {
      primaryMedia: media,
      notesDoc: strippedBody.notesDoc,
      restore: (editedNotesDoc) =>
        joinCardDocTitleAndBody(
          split.title,
          restorePrimaryMediaInDoc(editedNotesDoc, media),
          { titleBlockId: split.titleBlockId, titleKind: split.titleKind },
        ),
    };
  }
  const strippedFull = stripPrimaryMediaFromDoc(doc);
  if (strippedFull.primaryMedia) {
    const media = strippedFull.primaryMedia;
    return {
      primaryMedia: media,
      notesDoc: strippedFull.notesDoc,
      restore: (editedNotesDoc) => restorePrimaryMediaInDoc(editedNotesDoc, media),
    };
  }
  return {
    primaryMedia: null,
    notesDoc: doc,
    restore: (editedNotesDoc) => editedNotesDoc,
  };
}

function stripBareMediaUrlForDisplayDoc(doc: NoteDocument, mediaSrc: string): {
  notesDoc: NoteDocument;
  restore: (editedNotesDoc: NoteDocument) => NoteDocument;
} {
  const text = noteDocumentToMarkdown(doc);
  const trimmedSrc = mediaSrc.trim();
  const split = splitCardDocument(text);
  const bodyLines = split.body.split(/\r?\n/);
  const bodyIndex = bodyLines.findIndex((line) => line.trim() === trimmedSrc);
  if (bodyIndex !== -1) {
    const strippedLine = bodyLines[bodyIndex];
    bodyLines.splice(bodyIndex, 1);
    return {
      notesDoc: markdownToNoteDocument(bodyLines.join("\n").trim()),
      restore: (editedNotesDoc) =>
        markdownToNoteDocument(
          joinCardDocument(
            split.headline,
            [strippedLine, noteDocumentToMarkdown(editedNotesDoc).trim()].filter(Boolean).join("\n\n"),
            split.prefix,
          ),
        ),
    };
  }
  const allLines = text.split(/\r?\n/);
  const fullIndex = allLines.findIndex((line) => line.trim() === trimmedSrc);
  if (fullIndex !== -1) {
    const strippedLine = allLines[fullIndex];
    allLines.splice(fullIndex, 1);
    return {
      notesDoc: markdownToNoteDocument(allLines.join("\n").trim()),
      restore: (editedNotesDoc) =>
        markdownToNoteDocument(
          [strippedLine, noteDocumentToMarkdown(editedNotesDoc).trim()].filter(Boolean).join("\n\n"),
        ),
    };
  }
  return {
    notesDoc: doc,
    restore: (editedNotesDoc) => editedNotesDoc,
  };
}

type HighlightLocateAction = {
  label: string;
  title?: string | null;
  onLocate: () => void;
};

function SideCardActionsMenu({
  label,
  locateSource,
  onDuplicate,
  onEdit,
  editing = false,
  onFocus,
  onPlace,
}: {
  label: string;
  locateSource?: HighlightLocateAction;
  onDuplicate: () => void | Promise<void>;
  onEdit?: () => void;
  editing?: boolean;
  onFocus?: () => void;
  onPlace?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemCount = 1 + (locateSource ? 1 : 0) + (onEdit ? 1 : 0) + (onFocus ? 1 : 0) + (onPlace ? 1 : 0);

  return (
    <>
      <IconButton
        ref={triggerRef}
        type="button"
        size="xs"
        active={open}
        aria-label={`More actions for ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="More actions"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
      >
        <MoreHorizontal size={12} aria-hidden="true" />
      </IconButton>
      <AnchoredPopover
        open={open}
        anchorRef={triggerRef}
        onClose={() => setOpen(false)}
        width={216}
        height={itemCount * 30 + (locateSource ? 18 : 10)}
        horizontalAlignment="end"
        role="menu"
        aria-label={`Actions for ${label}`}
        className="p-1"
      >
        {locateSource && (
          <>
            <MenuItem
              icon={<MapPin size={13} aria-hidden="true" />}
              label={locateSource.label}
              title={locateSource.title ? `${locateSource.label} — ${locateSource.title}` : locateSource.label}
              onClick={() => {
                setOpen(false);
                locateSource.onLocate();
              }}
            />
            {locateSource.title && (
              <div className="truncate px-2.5 pb-1 text-2xs text-muted" title={locateSource.title}>
                {locateSource.title}
              </div>
            )}
            <MenuDivider />
          </>
        )}
        {onEdit && (
          <MenuItem
            icon={<Pencil size={13} aria-hidden="true" />}
            label={editing ? "Done editing" : "Edit card"}
            onClick={() => {
              setOpen(false);
              onEdit();
            }}
          />
        )}
        {onFocus && (
          <MenuItem
            icon={<MapPin size={13} aria-hidden="true" />}
            label="Focus on Canvas"
            onClick={() => {
              setOpen(false);
              onFocus();
            }}
          />
        )}
        {onPlace && (
          <MenuItem
            icon={<Plus size={13} aria-hidden="true" />}
            label="Place on Canvas"
            onClick={() => {
              setOpen(false);
              onPlace();
            }}
          />
        )}
        <MenuItem
          icon={<CopyPlus size={13} aria-hidden="true" />}
          label="Duplicate card"
          onClick={() => {
            setOpen(false);
            void onDuplicate();
          }}
        />
      </AnchoredPopover>
    </>
  );
}

export function DockedSideCardsView({
  sideCardIds,
  activeSideCardId,
  highlightBlockId = null,
  locateTarget = null,
  activeWorkspaceId,
  expandedInfoNoteId = null,
  onCloseCard,
  onPlaceNote,
  onPlaceNoteElsewhere,
  onCreateMindmapFromHighlights,
  onFocusNote,
  connectedObjects,
  onFocusElement,
  onOpenCardPage,
  onOpenNoteInSideCards,
  onFilterByTag,
}: DockedSideCardsViewProps) {
  const { showToast } = useToast();
  const store = useSharedNoteStore();
  const snapshot = useCanvasNoteSnapshot(store);
  const [expandedInfoIds, setExpandedInfoIds] = useState<Record<string, boolean>>({});
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedBlockNoteId, setCopiedBlockNoteId] = useState<string | null>(null);
  const [, setToneRevision] = useState(0);

  useEffect(() => {
    return subscribeHighlightSync(() => {
      setToneRevision((prev) => prev + 1);
    });
  }, []);

  useEffect(() => {
    if (!expandedInfoNoteId) return;
    setExpandedInfoIds((prev) => (prev[expandedInfoNoteId] ? prev : { ...prev, [expandedInfoNoteId]: true }));
  }, [expandedInfoNoteId]);

  useEffect(() => {
    if (activeSideCardId) store.ensure([activeSideCardId]);
    else if (sideCardIds[0]) store.ensure([sideCardIds[0]]);
  }, [activeSideCardId, sideCardIds, store]);

  const handleDocumentChange = useCallback(
    (noteId: string, document: NoteDocument, meta?: { sourceId?: string }) => {
      setSaveError(null);
      store.queue(noteId, document, meta?.sourceId ? { sourceId: meta.sourceId } : undefined);
    },
    [store],
  );

  const handleDuplicateCard = useCallback(async (noteId: string) => {
    try {
      await store.flush(noteId).catch(() => undefined);
      const duplicated = await duplicateNote(noteId);
      store.seed(duplicated);
      if (onOpenNoteInSideCards) {
        onOpenNoteInSideCards(duplicated.id);
      } else {
        onOpenCardPage?.(duplicated.id);
      }
      showToast({ kind: "success", message: "Card duplicated." });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not duplicate card.",
      });
    }
  }, [onOpenCardPage, onOpenNoteInSideCards, showToast, store]);

  const finishEditing = useCallback((noteId: string) => {
    setEditingNoteId((curr) => (curr === noteId ? null : curr));
    void store.flush(noteId).catch(() => undefined);
  }, [store]);

  const handleCopyBlockLink = useCallback((
    noteId: string,
    doc: NoteDocument,
    blockIndex: number,
    existingBlockId?: string,
  ) => {
    const normalizedDoc = ensureNoteDocument(doc);
    const blockId = existingBlockId ?? normalizedDoc.content[blockIndex]?.attrs.blockId;
    if (!blockId) return;
    const excerpt = findBlockPreviewInDoc(normalizedDoc, blockId, 80)
      ?? (normalizedDoc.content[blockIndex]
        ? notePlainText({ type: "doc", version: 2, content: [normalizedDoc.content[blockIndex]] })
        : "");
    const label = (excerpt || "Block").replace(/[[\]\r\n]+/g, " ").trim() || "Block";
    const link = `[${label}](/cards/${encodeURIComponent(noteId)}?blockId=${encodeURIComponent(blockId)})`;
    void navigator.clipboard?.writeText(link).then(() => {
      setCopiedBlockNoteId(noteId);
      window.setTimeout(() => {
        setCopiedBlockNoteId((curr) => (curr === noteId ? null : curr));
      }, 1500);
    }).catch(() => undefined);
  }, []);

  const currentActiveId = activeSideCardId && sideCardIds.includes(activeSideCardId)
    ? activeSideCardId
    : (sideCardIds[0] ?? null);

  if (sideCardIds.length === 0) {
    return (
      <div className="flex h-full flex-col bg-surface p-3">
        <EmptyState
          compact
          className="w-full"
          message="Alt+Click any Canvas Note or select a card from Card Library to read it here."
        />
      </div>
    );
  }

  const isPdfSideCard = (noteId: string): boolean => {
    const entry = snapshot.entries[noteId];
    return entry?.status === "ready"
      && extractPrimaryMediaFromDoc(entry.note.document)?.mediaType === "pdf";
  };

  // Plain cards are always live editors (Heptabase/Notion style) so block drag handles are available.
  const isInlineEditableCard = (noteId: string): boolean => {
    const entry = snapshot.entries[noteId];
    return entry?.status === "ready"
      && entry.note.kind !== "highlight"
      && !extractPrimaryMediaFromDoc(entry.note.document);
  };

  const getHighlightCardTone = (noteId: string): NoteHighlightTone | undefined => {
    const entry = snapshot.entries[noteId];
    if (entry?.status !== "ready" && entry?.status !== "trashed") return undefined;
    if (entry.note.kind !== "highlight") return undefined;
    return readCachedHighlightTone(noteId) ?? "yellow";
  };

  const renderCardSaveIndicator = (noteId: string) => {
    const noteSaveState = snapshot.saves[noteId];
    if (!noteSaveState) return null;
    return (
      <SaveStatusBadge
        state={noteSaveState}
        hideWhenSaved
        onRecover={noteSaveState === "error" ? () => void store.flush(noteId).catch(() => undefined) : undefined}
        className="text-xs font-medium"
      />
    );
  };

  const renderCardConflictBanner = (noteId: string) => {
    if (snapshot.saves[noteId] !== "conflict") return null;
    return (
      <NoteConflictBanner
        variant="compact"
        serverNote={snapshot.conflicts[noteId] ?? null}
        onKeepServer={() => store.resolveConflictKeepServer(noteId)}
        onKeepLocal={() => store.resolveConflictKeepLocal(noteId).catch((err) => {
          showToast({
            kind: "error",
            message: err instanceof Error ? err.message : "Could not overwrite server version.",
          });
        })}
      />
    );
  };

  const renderCardBody = (noteId: string) => {
    const entry = snapshot.entries[noteId] ?? { status: "loading" as const };
    const isEditing = editingNoteId === noteId;
    const asyncStatus = entry.status === "failed" ? "error" : entry.status === "missing" ? "error" : "ready";
    const resolvedStatus = entry.status === "loading" ? "loading" : asyncStatus;
    const errorMessage = entry.status === "failed"
      ? entry.message
      : entry.status === "missing"
        ? "This card could not be found."
        : undefined;

    return (
      <AsyncStateView
        status={resolvedStatus}
        loadingFallback={(
          <div className="grid gap-2 py-2" role="status" aria-live="polite" aria-label="Loading card">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        )}
        errorMessage={errorMessage}
        onRetry={() => store.retry(noteId)}
      >
        {renderCardConflictBanner(noteId)}
        {entry.status === "trashed" && (
          <div className="space-y-2.5">
            <div
              role="status"
              className="flex items-center justify-between gap-2 rounded-md border border-line bg-canvas px-2.5 py-2 text-xs text-muted"
            >
              <span>This card is in Trash.</span>
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => void store.restore(noteId)}
              >
                Restore
              </Button>
            </div>
            <div className="notespace-note-prose text-sm text-ink" data-note-scroll="">
              <NoteReadView
                noteId={noteId}
                document={entry.note.document}
                highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                onCopyBlockLink={(blockIndex, existingBlockId) =>
                  handleCopyBlockLink(noteId, entry.note.document, blockIndex, existingBlockId)}
              />
            </div>
          </div>
        )}
        {entry.status === "ready" && (() => {
          const sourceMedia = extractPrimaryMediaFromDoc(entry.note.document);
          const isPdfSource = sourceMedia?.mediaType === "pdf";
          const cardLocate = locateTarget?.noteId === noteId ? locateTarget : null;

          if (isPdfSource && sourceMedia) {
            const pdfTitle = noteFirstLine(entry.note.document).trim() || "Untitled PDF";
            const sourceNotes = splitSourceCardNotesDoc(entry.note.document);
            const handlePdfNotesChange = (doc: NoteDocument, meta?: { sourceId?: string }) => {
              const latestDoc = store.readDocument(noteId) ?? entry.note.document;
              const latestSplit = splitSourceCardNotesDoc(latestDoc);
              handleDocumentChange(noteId, latestSplit.restore(doc), meta);
            };
            const handleInsertPdfHighlightsToNotes = (markdown: string) => {
              const trimmedInsert = markdown.trim();
              if (!trimmedInsert) return;
              const latestDoc = store.readDocument(noteId) ?? entry.note.document;
              const latestSplit = splitSourceCardNotesDoc(latestDoc);
              const existingMd = noteDocumentToMarkdown(latestSplit.notesDoc).trimEnd();
              const nextMd = existingMd ? `${existingMd}\n\n${trimmedInsert}` : trimmedInsert;
              const nextNotesDoc = markdownToNoteDocument(nextMd);
              store.queue(noteId, latestSplit.restore(nextNotesDoc));
              showToast({ kind: "success", message: "Highlights inserted into Notes." });
            };
            return (
              <NoteSourcePanel
                compact
                sourceNoteId={noteId}
                sourceTitle={pdfTitle}
                media={sourceMedia}
                initialPage={cardLocate?.page}
                initialHighlightId={cardLocate?.highlightId ?? null}
                initialTimestamp={cardLocate?.timestampSeconds}
                locateToken={cardLocate?.token}
                notesSlot={(
                  <div className="space-y-2">
                    <BlockNoteEditor
                      key={entry.note.id}
                      noteId={entry.note.id}
                      workspaceId={activeWorkspaceId ?? ""}
                      compactGutter
                      autoFocus={false}
                      document={sourceNotes.notesDoc}
                      highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                      placeholder="Write study notes for this PDF…"
                      transformExternalDocument={(doc) => splitSourceCardNotesDoc(doc).notesDoc}
                      readDocument={() => {
                        const latestDoc = store.readDocument(noteId);
                        return latestDoc ? splitSourceCardNotesDoc(latestDoc).notesDoc : sourceNotes.notesDoc;
                      }}
                      onDocumentChange={handlePdfNotesChange}
                      onResize={() => {}}
                      onError={(msg) => setSaveError(msg)}
                      onEscape={() => {}}
                      onNavigateNote={(targetId, opts) => {
                        if (onOpenNoteInSideCards) {
                          onOpenNoteInSideCards(targetId, opts?.blockId ? { blockId: opts.blockId } : undefined);
                        } else {
                          onOpenCardPage?.(targetId);
                        }
                      }}
                    />
                    {saveError && <p className="m-0 text-xs text-danger">{saveError}</p>}
                  </div>
                )}
                headerRightSlot={(
                  <>
                    {onOpenCardPage && (
                      <IconButton
                        type="button"
                        size="xs"
                        aria-label="Open full page"
                        title={`Open ${pdfTitle} full page`}
                        onClick={() => onOpenCardPage(noteId)}
                      >
                        <Maximize2 size={12} aria-hidden="true" />
                      </IconButton>
                    )}
                    {onFocusNote && (
                      <IconButton
                        type="button"
                        size="xs"
                        aria-label="Focus on Canvas"
                        title="Focus on Canvas"
                        onClick={() => onFocusNote(noteId)}
                      >
                        <MapPin size={12} aria-hidden="true" />
                      </IconButton>
                    )}
                    <SideCardActionsMenu
                      label={pdfTitle}
                      onDuplicate={() => handleDuplicateCard(noteId)}
                    />
                    <IconButton
                      type="button"
                      size="xs"
                      aria-label="Close"
                      title="Close"
                      onClick={() => onCloseCard(noteId)}
                    >
                      <X size={12} aria-hidden="true" />
                    </IconButton>
                  </>
                )}
                highlights={[]}
                onHighlightCreated={() => {}}
                onOpenCard={(id) => onOpenCardPage?.(id)}
                onOpenInSideCards={onOpenNoteInSideCards}
                onPlaceNote={onPlaceNote}
                onPlaceOnWorkspace={onPlaceNoteElsewhere}
                onInsertHighlightsToNotes={handleInsertPdfHighlightsToNotes}
                onCreateMindmapFromHighlights={onCreateMindmapFromHighlights}
              />
            );
          }

          if (isEditing || isInlineEditableCard(noteId)) {
            return (
              <div className="space-y-2">
                <BlockNoteEditor
                  noteId={entry.note.id}
                  workspaceId={activeWorkspaceId ?? ""}
                  compactGutter
                  firstLineTitle
                  autoFocus={isEditing}
                  document={entry.note.document}
                  highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                  readDocument={() => store.readDocument(noteId)}
                  onDocumentChange={(doc, meta) => handleDocumentChange(noteId, doc, meta)}
                  onResize={() => {}}
                  onError={(msg) => setSaveError(msg)}
                  onEscape={() => finishEditing(noteId)}
                  onNavigateNote={(targetId, opts) => {
                    if (onOpenNoteInSideCards) {
                      onOpenNoteInSideCards(targetId, opts?.blockId ? { blockId: opts.blockId } : undefined);
                    } else {
                      onOpenCardPage?.(targetId);
                    }
                  }}
                />
                {saveError && <p className="m-0 text-xs text-danger">{saveError}</p>}
              </div>
            );
          }

          if (sourceMedia) {
            const sourceNotes = splitSourceCardNotesDoc(entry.note.document);
            const strippedBareUrl = !sourceNotes.primaryMedia && sourceMedia.mediaType === "youtube"
              ? stripBareMediaUrlForDisplayDoc(entry.note.document, sourceMedia.src)
              : null;
            const nonPdfNotesDoc = sourceNotes?.primaryMedia
              ? sourceNotes.notesDoc
              : strippedBareUrl
                ? strippedBareUrl.notesDoc
                : (sourceNotes?.notesDoc ?? entry.note.document);
            const applyNonPdfNotesUpdate = (nextNotesDoc: NoteDocument) => {
              if (nextNotesDoc === nonPdfNotesDoc) return;
              if (sourceNotes?.primaryMedia) {
                store.queue(noteId, sourceNotes.restore(nextNotesDoc));
                return;
              }
              if (strippedBareUrl) {
                store.queue(noteId, strippedBareUrl.restore(nextNotesDoc));
                return;
              }
              store.queue(noteId, nextNotesDoc);
            };

            return (
              <div className="space-y-3">
                <NoteSourcePanel
                  compact
                  sourceNoteId={noteId}
                  sourceTitle={noteFirstLine(entry.note.document).trim() || "Untitled"}
                  media={sourceMedia}
                  initialPage={cardLocate?.page}
                  initialHighlightId={cardLocate?.highlightId ?? null}
                  initialTimestamp={cardLocate?.timestampSeconds}
                  locateToken={cardLocate?.token}
                  highlights={[]}
                  onHighlightCreated={() => {}}
                  onOpenCard={(id) => onOpenCardPage?.(id)}
                  onOpenInSideCards={onOpenNoteInSideCards}
                  onPlaceNote={onPlaceNote}
                  onPlaceOnWorkspace={onPlaceNoteElsewhere}
                  onCreateMindmapFromHighlights={onCreateMindmapFromHighlights}
                />
                {!isEmptyNoteDocument(nonPdfNotesDoc) && (
                  <div
                    className="notespace-note-prose cursor-text text-sm text-ink"
                    data-note-scroll=""
                    onDoubleClick={(event) => {
                      if ((event.target as HTMLElement | null)?.closest("a, button, input, label")) return;
                      setEditingNoteId(noteId);
                    }}
                  >
                    <NoteReadView
                      noteId={noteId}
                      document={nonPdfNotesDoc}
                      highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                      onToggleTask={(index, checked, blockId) => {
                        applyNonPdfNotesUpdate(
                          toggleTaskInDoc(nonPdfNotesDoc, blockId ? { blockId } : { taskIndex: index }, checked),
                        );
                      }}
                      onToggleDetails={(_index, open, blockId) => {
                        if (!blockId) return;
                        applyNonPdfNotesUpdate(toggleCollapseInDoc(nonPdfNotesDoc, blockId, open));
                      }}
                      onDocumentChange={applyNonPdfNotesUpdate}
                    />
                  </div>
                )}
              </div>
            );
          }

          const isHighlightCard = entry.note.kind === "highlight";
          const highlightView = isHighlightCard
            ? extractHighlightCardView(entry.note.document)
            : null;
          const displayDoc = highlightView ? highlightView.bodyDocument : entry.note.document;
          const highlightTone = isHighlightCard ? (getHighlightCardTone(noteId) ?? "yellow") : undefined;

          const commitReadViewDoc = (nextBody: NoteDocument) => {
            const nextDoc = highlightView
              ? restoreHighlightSourceBlock(nextBody, highlightView)
              : nextBody;
            if (nextDoc !== entry.note.document) {
              store.queue(noteId, nextDoc);
            }
          };

          return (
            <div
              data-highlight-card-tone={highlightTone}
              data-highlight-card-body={isHighlightCard ? "" : undefined}
              className={cn(
                "notespace-note-prose cursor-text text-sm text-ink",
                isHighlightCard && "rounded-lg",
              )}
              data-note-scroll=""
              onDoubleClick={(event) => {
                if ((event.target as HTMLElement | null)?.closest("a, button, input, label")) return;
                setEditingNoteId(noteId);
              }}
            >
              <NoteReadView
                noteId={noteId}
                document={displayDoc}
                highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                onCopyBlockLink={(blockIndex, existingBlockId) =>
                  handleCopyBlockLink(noteId, displayDoc, blockIndex, existingBlockId)}
                onToggleTask={(index, checked, blockId) => {
                  const nextBody = toggleTaskInDoc(
                    displayDoc,
                    blockId ? { blockId } : { taskIndex: index },
                    checked,
                  );
                  if (nextBody !== displayDoc) commitReadViewDoc(nextBody);
                }}
                onToggleDetails={(_index, open, blockId) => {
                  if (!blockId) return;
                  const nextBody = toggleCollapseInDoc(displayDoc, blockId, open);
                  if (nextBody !== displayDoc) commitReadViewDoc(nextBody);
                }}
                onDocumentChange={(nextBody) => {
                  if (nextBody !== displayDoc) commitReadViewDoc(nextBody);
                }}
              />
            </div>
          );
        })()}
      </AsyncStateView>
    );
  };

  const getHighlightLocateAction = (noteId: string): HighlightLocateAction | undefined => {
    const entry = snapshot.entries[noteId];
    if (entry?.status !== "ready" || entry.note.kind !== "highlight" || !onOpenNoteInSideCards) {
      return undefined;
    }
    const loc = extractSourceLocationFromMarkdown(noteDocumentToMarkdown(entry.note.document));
    if (!loc) return undefined;
    const label = loc.page
      ? `Show in PDF · p. ${loc.page}`
      : loc.timestampSeconds !== undefined
        ? `Show in source · ${formatTimestamp(loc.timestampSeconds)}`
        : "Show in source";
    const view = extractHighlightCardView(entry.note.document);
    return {
      label,
      title: view.sourceTitle,
      onLocate: () =>
        onOpenNoteInSideCards(loc.noteId, {
          page: loc.page,
          highlightId: loc.highlightId,
          timestampSeconds: loc.timestampSeconds,
        }),
    };
  };

  const renderCardInfoFooter = (noteId: string) => {
    const infoExpanded = Boolean(expandedInfoIds[noteId]);
    return (
      <div className="mt-4 border-t border-line/60 pt-2.5">
        <button
          type="button"
          data-side-card-info-toggle={noteId}
          aria-expanded={infoExpanded}
          className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          onClick={() => setExpandedInfoIds((prev) => ({ ...prev, [noteId]: !prev[noteId] }))}
        >
          <ChevronRight
            size={12}
            className={cn("shrink-0 transition-transform duration-150", infoExpanded && "rotate-90")}
            aria-hidden="true"
          />
          <Info size={12} className="shrink-0" aria-hidden="true" />
          <span>Info</span>
        </button>
        <Collapsible open={infoExpanded}>
          <div className="pt-3">
            <NoteInfoContent
              noteId={noteId}
              active={true}
              currentWorkspaceId={activeWorkspaceId}
              onFocusNote={onFocusNote}
              connectedObjects={connectedObjects ? connectedObjects.get(noteId) ?? [] : undefined}
              onFocusElement={onFocusElement}
              onOpenNoteInSideCards={onOpenNoteInSideCards}
              onPlaceNote={onPlaceNote ?? onPlaceNoteElsewhere}
              onFilterByTag={onFilterByTag ? (tag) => onFilterByTag(tag.id) : undefined}
            />
          </div>
        </Collapsible>
      </div>
    );
  };

  if (!currentActiveId) return null;

  const activeIsPdf = isPdfSideCard(currentActiveId);
  if (activeIsPdf) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-surface" data-side-card-pdf-reader="">
        {renderCardBody(currentActiveId)}
      </div>
    );
  }

  const activeEntry = snapshot.entries[currentActiveId];
  const activeTitle = activeEntry?.status === "ready" || activeEntry?.status === "trashed"
    ? (noteFirstLine(activeEntry.note.document).trim() || "Untitled card")
    : "Card";
  const activeHighlightTone = getHighlightCardTone(currentActiveId);
  const activeSwatch = activeHighlightTone ? PDF_HIGHLIGHT_SWATCHES[activeHighlightTone] : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-surface px-3">
        <div className="flex min-w-0 items-center gap-2">
          {activeSwatch && (
            <span
              className="size-2 shrink-0 rounded-full border"
              style={{ backgroundColor: activeSwatch.swatch, borderColor: activeSwatch.border }}
              aria-hidden="true"
            />
          )}
          <span className="truncate text-sm font-semibold text-ink" title={activeTitle}>
            {activeTitle}
          </span>
          {renderCardSaveIndicator(currentActiveId)}
          {copiedBlockNoteId === currentActiveId && (
            <span role="status" className="shrink-0 text-xs font-medium text-success">
              Link copied
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {onOpenCardPage && (
            <IconButton
              type="button"
              size="xs"
              aria-label="Open full card page"
              title="Open full page"
              onClick={() => onOpenCardPage(currentActiveId)}
            >
              <Maximize2 size={12} aria-hidden="true" />
            </IconButton>
          )}
          {activeEntry?.status === "ready" && (
            <SideCardActionsMenu
              label={activeTitle}
              locateSource={getHighlightLocateAction(currentActiveId)}
              onDuplicate={() => handleDuplicateCard(currentActiveId)}
              editing={editingNoteId === currentActiveId}
              onEdit={
                isInlineEditableCard(currentActiveId)
                  ? undefined
                  : () => {
                      if (editingNoteId === currentActiveId) finishEditing(currentActiveId);
                      else setEditingNoteId(currentActiveId);
                    }
              }
              onFocus={onFocusNote ? () => onFocusNote(currentActiveId) : undefined}
              onPlace={onPlaceNote && activeWorkspaceId ? () => onPlaceNote(currentActiveId) : undefined}
            />
          )}
          <IconButton
            type="button"
            size="xs"
            aria-label={`Close ${activeTitle}`}
            title="Close"
            onClick={() => onCloseCard(currentActiveId)}
          >
            <X size={12} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5 no-scrollbar">
        {renderCardBody(currentActiveId)}
        {renderCardInfoFooter(currentActiveId)}
      </div>
    </div>
  );
}
