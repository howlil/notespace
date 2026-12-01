import { useCallback, useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronRight, FileText, GripVertical, Info, MapPin, Maximize2, Pencil, Plus, X } from "lucide-react";
import { noteFirstLine, type NoteDocument } from "../../entities/note";
import {
  AsyncStateView,
  Button,
  Collapsible,
  EmptyState,
  IconButton,
  SaveStatusBadge,
  SegmentedControl,
  Skeleton,
  cn,
} from "../../shared/ui";
import { MarkdownNoteEditor } from "./MarkdownNoteEditor";
import { NoteInfoContent } from "./NoteInfoContent";
import { NoteReadView } from "./NoteReadView";
import { NoteSourcePanel } from "./NoteSourcePanel";
import { joinCardDocument, splitCardDocument } from "./model/card-document-sections";
import { ensureBlockIdInMarkdown, toggleNoteDetails, toggleNoteTask } from "./model/note-markdown";
import {
  extractPrimaryMediaFromMarkdown,
  extractSourceLocationFromMarkdown,
  formatTimestamp,
  restorePrimaryMediaDirectiveInMarkdown,
  stripPrimaryMediaDirectiveFromMarkdown,
} from "./model/note-media";
import type { SideCardOpenOptions } from "./note-surface-actions";
import { useCanvasNoteSnapshot, useSharedNoteStore } from "./use-note-store";

export type SideCardsLayout = "tabs" | "stack";

export type DockedSideCardsViewProps = {
  sideCardIds: string[];
  activeSideCardId: string | null;
  layout: SideCardsLayout;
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
  onLayoutChange: (layout: SideCardsLayout) => void;
  onSelectCard: (noteId: string) => void;
  onCloseCard: (noteId: string) => void;
  onPlaceNote?: (noteId: string, options?: { clientPoint?: { x: number; y: number } }) => void;
  onPlaceNoteElsewhere?: (noteId: string) => void;
  onFocusNote?: (noteId: string) => void;
  onOpenCardPage?: (noteId: string) => void;
  onOpenNoteInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onFilterByTag?: (tagId: string) => void;
};

function splitSourceCardNotes(text: string): {
  directiveLine: string | null;
  notesText: string;
  restore: (editedNotesText: string) => string;
} {
  const split = splitCardDocument(text);
  const strippedBody = stripPrimaryMediaDirectiveFromMarkdown(split.body);
  if (strippedBody.directiveLine) {
    return {
      directiveLine: strippedBody.directiveLine,
      notesText: strippedBody.notesText,
      restore: (editedNotesText) =>
        joinCardDocument(
          split.headline,
          restorePrimaryMediaDirectiveInMarkdown(strippedBody.directiveLine, editedNotesText),
          split.prefix,
        ),
    };
  }
  const strippedFull = stripPrimaryMediaDirectiveFromMarkdown(text);
  return {
    directiveLine: strippedFull.directiveLine,
    notesText: strippedFull.notesText,
    restore: (editedNotesText) =>
      restorePrimaryMediaDirectiveInMarkdown(strippedFull.directiveLine, editedNotesText),
  };
}

function stripBareMediaUrlForDisplay(text: string, mediaSrc: string): string {
  const trimmedSrc = mediaSrc.trim();
  const split = splitCardDocument(text);
  const bodyLines = split.body.split(/\r?\n/);
  const bodyIndex = bodyLines.findIndex((line) => line.trim() === trimmedSrc);
  if (bodyIndex !== -1) {
    bodyLines.splice(bodyIndex, 1);
    return bodyLines.join("\n").trim();
  }
  const allLines = text.split(/\r?\n/);
  const fullIndex = allLines.findIndex((line) => line.trim() === trimmedSrc);
  if (fullIndex !== -1) {
    allLines.splice(fullIndex, 1);
    return allLines.join("\n").trim();
  }
  return text;
}

const LAYOUT_OPTIONS = [
  { value: "stack" as const, label: "Stack" },
  { value: "tabs" as const, label: "Tabs" },
];

export function DockedSideCardsView({
  sideCardIds,
  activeSideCardId,
  layout,
  highlightBlockId = null,
  locateTarget = null,
  activeWorkspaceId,
  expandedInfoNoteId = null,
  onLayoutChange,
  onSelectCard,
  onCloseCard,
  onPlaceNote,
  onPlaceNoteElsewhere,
  onFocusNote,
  onOpenCardPage,
  onOpenNoteInSideCards,
  onFilterByTag,
}: DockedSideCardsViewProps) {
  const store = useSharedNoteStore();
  const snapshot = useCanvasNoteSnapshot(store);
  const [foldedIds, setFoldedIds] = useState<Record<string, boolean>>({});
  const [expandedInfoIds, setExpandedInfoIds] = useState<Record<string, boolean>>({});
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedBlockNoteId, setCopiedBlockNoteId] = useState<string | null>(null);
  const [dragGhost, setDragGhost] = useState<{ noteId: string; label: string; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!expandedInfoNoteId) return;
    setExpandedInfoIds((prev) => (prev[expandedInfoNoteId] ? prev : { ...prev, [expandedInfoNoteId]: true }));
    setFoldedIds((prev) => (prev[expandedInfoNoteId] ? { ...prev, [expandedInfoNoteId]: false } : prev));
  }, [expandedInfoNoteId]);

  useEffect(() => {
    if (!locateTarget) return;
    setFoldedIds((prev) => (prev[locateTarget.noteId] ? { ...prev, [locateTarget.noteId]: false } : prev));
  }, [locateTarget]);

  useEffect(() => {
    store.ensure(sideCardIds);
  }, [sideCardIds, store]);

  const handleDocumentChange = useCallback((noteId: string, document: NoteDocument) => {
    setSaveError(null);
    store.queue(noteId, document);
  }, [store]);

  const finishEditing = useCallback((noteId: string) => {
    setEditingNoteId((curr) => (curr === noteId ? null : curr));
    void store.flush(noteId).catch(() => undefined);
  }, [store]);

  const handleCopyBlockLink = useCallback((noteId: string, text: string, blockIndex: number) => {
    const result = ensureBlockIdInMarkdown(text, blockIndex);
    if (!result) return;
    if (result.text !== text) {
      store.queue(noteId, { type: "markdown", text: result.text });
    }
    const label = (result.excerpt || "Block").replace(/[[\]\r\n]+/g, " ").trim() || "Block";
    const link = `[${label}](/cards/${encodeURIComponent(noteId)}?blockId=${encodeURIComponent(result.blockId)})`;
    void navigator.clipboard?.writeText(link).then(() => {
      setCopiedBlockNoteId(noteId);
      window.setTimeout(() => {
        setCopiedBlockNoteId((curr) => (curr === noteId ? null : curr));
      }, 1500);
    }).catch(() => undefined);
  }, [store]);

  const handleCardPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>, noteId: string, label: string) => {
    if (event.button !== 0 || !activeWorkspaceId || !onPlaceNote) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    const onMove = (moveEvent: PointerEvent) => {
      const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
      if (!dragging && distance > 6) {
        dragging = true;
      }
      if (dragging) {
        setDragGhost({ noteId, label, x: moveEvent.clientX, y: moveEvent.clientY });
      }
    };

    const onUp = (upEvent: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragGhost(null);
      if (!dragging) return;
      const target = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
      if (target instanceof Element && target.closest("[data-notespace-canvas-surface]")) {
        onPlaceNote(noteId, { clientPoint: { x: upEvent.clientX, y: upEvent.clientY } });
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [activeWorkspaceId, onPlaceNote]);

  const currentActiveId = activeSideCardId && sideCardIds.includes(activeSideCardId)
    ? activeSideCardId
    : (sideCardIds[0] ?? null);

  if (sideCardIds.length === 0) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-line bg-surface px-3">
          <h2 className="m-0 text-nav font-semibold text-ink">Side Cards</h2>
        </div>
        <div className="flex flex-1 items-start p-3">
          <EmptyState
            compact
            className="w-full"
            message="Alt+Click any Canvas Note or select a card from Card Library to read it here."
          />
        </div>
      </div>
    );
  }

  const isPdfSideCard = (noteId: string): boolean => {
    const entry = snapshot.entries[noteId];
    return entry?.status === "ready"
      && extractPrimaryMediaFromMarkdown(entry.note.document.text)?.mediaType === "pdf";
  };

  const renderCardSaveIndicator = (noteId: string) => {
    const noteSaveState = snapshot.saves[noteId];
    if (!noteSaveState) return null;
    return (
      <SaveStatusBadge
        state={noteSaveState}
        hideWhenSaved
        onRecover={snapshot.save.recover ? () => void snapshot.save.recover?.() : undefined}
        className="text-xs font-medium"
      />
    );
  };

  const renderCardBody = (noteId: string, options?: { flush?: boolean }) => {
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
                onCopyBlockLink={(blockIndex) => handleCopyBlockLink(noteId, entry.note.document.text, blockIndex)}
              />
            </div>
          </div>
        )}
        {entry.status === "ready" && (() => {
          const sourceMedia = extractPrimaryMediaFromMarkdown(entry.note.document.text);
          const sourceNotes = sourceMedia ? splitSourceCardNotes(entry.note.document.text) : null;
          const isPdfSource = sourceMedia?.mediaType === "pdf";
          const stripMediaInEditor = Boolean(isPdfSource && sourceNotes?.directiveLine);
          const cardLocate = locateTarget?.noteId === noteId ? locateTarget : null;

          if (isPdfSource && sourceMedia) {
            const pdfNotesText = sourceNotes?.notesText ?? "";
            const notesPaddingClass = options?.flush ? "p-2.5" : "";
            const pdfEditorDoc: NoteDocument = stripMediaInEditor && sourceNotes
              ? { type: "markdown", text: sourceNotes.notesText }
              : entry.note.document;

            const notesSlot = isEditing ? (
              <div className={cn("space-y-2", notesPaddingClass)}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-muted">Notes</span>
                    {renderCardSaveIndicator(noteId)}
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => finishEditing(noteId)}
                  >
                    <span>{snapshot.saves[noteId] === "saving" ? "Saving…" : "Done"}</span>
                  </Button>
                </div>
                <MarkdownNoteEditor
                  noteId={entry.note.id}
                  workspaceId={activeWorkspaceId ?? ""}
                  document={pdfEditorDoc}
                  placeholder="Write notes about this PDF…"
                  readDocument={() => {
                    const current = store.readDocument(noteId);
                    if (!current) return undefined;
                    if (stripMediaInEditor) {
                      return { type: "markdown", text: splitSourceCardNotes(current.text).notesText };
                    }
                    return current;
                  }}
                  onDocumentChange={(doc) => {
                    if (stripMediaInEditor && sourceNotes) {
                      handleDocumentChange(noteId, {
                        type: "markdown",
                        text: sourceNotes.restore(doc.text),
                      });
                      return;
                    }
                    handleDocumentChange(noteId, doc);
                  }}
                  onResize={() => {}}
                  onError={(msg) => setSaveError(msg)}
                  onEscape={() => finishEditing(noteId)}
                />
                {saveError && <p className="m-0 text-xs text-danger">{saveError}</p>}
              </div>
            ) : pdfNotesText.trim().length > 0 ? (
              <div className={cn("space-y-2", notesPaddingClass)}>
                <div className="flex items-center justify-end gap-1.5">
                  {renderCardSaveIndicator(noteId)}
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setEditingNoteId(noteId)}
                  >
                    <Pencil size={11} aria-hidden="true" />
                    <span>Edit notes</span>
                  </Button>
                </div>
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
                    document={{ type: "markdown", text: pdfNotesText }}
                    highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                    onToggleTask={(index, checked) => {
                      const nextNotes = toggleNoteTask(pdfNotesText, index, checked);
                      if (nextNotes !== pdfNotesText && sourceNotes) {
                        store.queue(noteId, { type: "markdown", text: sourceNotes.restore(nextNotes) });
                      }
                    }}
                    onToggleDetails={(index, open) => {
                      const nextNotes = toggleNoteDetails(pdfNotesText, index, open);
                      if (nextNotes !== pdfNotesText && sourceNotes) {
                        store.queue(noteId, { type: "markdown", text: sourceNotes.restore(nextNotes) });
                      }
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className={notesPaddingClass || undefined}>
                <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line px-3 py-5 text-center">
                  <p className="m-0 text-xs text-muted">No notes for this PDF yet.</p>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => setEditingNoteId(noteId)}
                  >
                    <Pencil size={11} aria-hidden="true" />
                    <span>Add notes</span>
                  </Button>
                </div>
              </div>
            );

            return (
              <NoteSourcePanel
                compact
                sourceNoteId={noteId}
                sourceTitle={noteFirstLine(entry.note.document).trim() || "Untitled"}
                media={sourceMedia}
                initialPage={cardLocate?.page}
                initialHighlightId={cardLocate?.highlightId ?? null}
                initialTimestamp={cardLocate?.timestampSeconds}
                locateToken={cardLocate?.token}
                notesSlot={notesSlot}
                highlights={[]}
                onHighlightCreated={() => {}}
                onOpenCard={(id) => onOpenCardPage?.(id)}
                onOpenInSideCards={onOpenNoteInSideCards}
                onPlaceNote={onPlaceNote}
                onPlaceOnWorkspace={onPlaceNoteElsewhere}
              />
            );
          }

          if (isEditing) {
            return (
              <div className="space-y-2">
                <MarkdownNoteEditor
                  noteId={entry.note.id}
                  workspaceId={activeWorkspaceId ?? ""}
                  document={entry.note.document}
                  readDocument={() => store.readDocument(noteId)}
                  onDocumentChange={(doc) => handleDocumentChange(noteId, doc)}
                  onResize={() => {}}
                  onError={(msg) => setSaveError(msg)}
                  onEscape={() => finishEditing(noteId)}
                />
                {saveError && <p className="m-0 text-xs text-danger">{saveError}</p>}
              </div>
            );
          }

          if (sourceMedia) {
            const nonPdfNotesText = sourceNotes?.directiveLine
              ? sourceNotes.notesText
              : sourceMedia.mediaType === "youtube"
                ? stripBareMediaUrlForDisplay(entry.note.document.text, sourceMedia.src)
                : (sourceNotes?.notesText ?? entry.note.document.text);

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
                />
                {nonPdfNotesText.trim().length > 0 && (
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
                      document={{ type: "markdown", text: nonPdfNotesText }}
                      highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                      onToggleTask={(index, checked) => {
                        if (sourceNotes?.directiveLine) {
                          const nextNotes = toggleNoteTask(nonPdfNotesText, index, checked);
                          if (nextNotes !== nonPdfNotesText) {
                            store.queue(noteId, { type: "markdown", text: sourceNotes.restore(nextNotes) });
                          }
                          return;
                        }
                        const nextText = toggleNoteTask(entry.note.document.text, index, checked);
                        if (nextText !== entry.note.document.text) {
                          store.queue(noteId, { type: "markdown", text: nextText });
                        }
                      }}
                      onToggleDetails={(index, open) => {
                        if (sourceNotes?.directiveLine) {
                          const nextNotes = toggleNoteDetails(nonPdfNotesText, index, open);
                          if (nextNotes !== nonPdfNotesText) {
                            store.queue(noteId, { type: "markdown", text: sourceNotes.restore(nextNotes) });
                          }
                          return;
                        }
                        const nextText = toggleNoteDetails(entry.note.document.text, index, open);
                        if (nextText !== entry.note.document.text) {
                          store.queue(noteId, { type: "markdown", text: nextText });
                        }
                      }}
                    />
                  </div>
                )}
              </div>
            );
          }

          const highlightSourceLoc = entry.note.kind === "highlight"
            ? extractSourceLocationFromMarkdown(entry.note.document.text)
            : null;
          const locateLabel = highlightSourceLoc
            ? highlightSourceLoc.page
              ? `Locate in PDF · p. ${highlightSourceLoc.page}`
              : highlightSourceLoc.timestampSeconds !== undefined
                ? `Locate · ${formatTimestamp(highlightSourceLoc.timestampSeconds)}`
                : "Locate in source"
            : null;

          return (
            <div className="space-y-2.5">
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
                  document={entry.note.document}
                  highlightBlockId={currentActiveId === noteId ? highlightBlockId : null}
                  onCopyBlockLink={(blockIndex) => handleCopyBlockLink(noteId, entry.note.document.text, blockIndex)}
                  onToggleTask={(index, checked) => {
                    const nextText = toggleNoteTask(entry.note.document.text, index, checked);
                    if (nextText !== entry.note.document.text) {
                      store.queue(noteId, { type: "markdown", text: nextText });
                    }
                  }}
                  onToggleDetails={(index, open) => {
                    const nextText = toggleNoteDetails(entry.note.document.text, index, open);
                    if (nextText !== entry.note.document.text) {
                      store.queue(noteId, { type: "markdown", text: nextText });
                    }
                  }}
                />
              </div>
              {highlightSourceLoc && locateLabel && onOpenNoteInSideCards && (
                <div className="flex items-center">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() =>
                      onOpenNoteInSideCards(highlightSourceLoc.noteId, {
                        page: highlightSourceLoc.page,
                        highlightId: highlightSourceLoc.highlightId,
                        timestampSeconds: highlightSourceLoc.timestampSeconds,
                      })
                    }
                  >
                    <MapPin size={12} aria-hidden="true" />
                    <span>{locateLabel}</span>
                  </Button>
                </div>
              )}
            </div>
          );
        })()}
      </AsyncStateView>
    );
  };

  const renderCardInfoFooter = (noteId: string) => {
    const infoExpanded = Boolean(expandedInfoIds[noteId]);
    return (
      <div className="border-t border-line/70 pt-2">
        <button
          type="button"
          data-side-card-info-toggle={noteId}
          aria-expanded={infoExpanded}
          className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-xs font-medium text-muted transition-colors hover:bg-tint/60 hover:text-ink"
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
          <div className="mt-2 border-t border-line/50 pt-2.5">
            <NoteInfoContent
              noteId={noteId}
              active={true}
              currentWorkspaceId={activeWorkspaceId}
              onFocusNote={onFocusNote}
              onOpenNoteInSideCards={onOpenNoteInSideCards}
              onPlaceNote={onPlaceNote ?? onPlaceNoteElsewhere}
              onFilterByTag={onFilterByTag ? (tag) => onFilterByTag(tag.id) : undefined}
            />
          </div>
        </Collapsible>
      </div>
    );
  };

  const singlePdfId = sideCardIds.length === 1 && isPdfSideCard(sideCardIds[0])
    ? sideCardIds[0]
    : null;

  if (singlePdfId) {
    const singlePdfEntry = snapshot.entries[singlePdfId];
    const singlePdfTitle = singlePdfEntry?.status === "ready"
      ? (noteFirstLine(singlePdfEntry.note.document).trim() || "Untitled PDF")
      : "Untitled PDF";

    return (
      <div className="flex h-full min-h-0 flex-col" data-side-card-pdf-reader="">
        <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-line bg-surface px-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileText size={13} className="shrink-0 text-muted" aria-hidden="true" />
            <span className="truncate text-sm font-semibold text-ink" title={singlePdfTitle}>
              {singlePdfTitle}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {onOpenCardPage && (
              <IconButton
                type="button"
                size="xs"
                aria-label="Open full page"
                title="Open full page"
                onClick={() => onOpenCardPage(singlePdfId)}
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
                onClick={() => onFocusNote(singlePdfId)}
              >
                <MapPin size={12} aria-hidden="true" />
              </IconButton>
            )}
            <IconButton
              type="button"
              size="xs"
              aria-label="Close"
              title="Close"
              onClick={() => onCloseCard(singlePdfId)}
            >
              <X size={12} aria-hidden="true" />
            </IconButton>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto no-scrollbar">
          {renderCardBody(singlePdfId, { flush: true })}
        </div>
      </div>
    );
  }

  const activeIsPdf = currentActiveId ? isPdfSideCard(currentActiveId) : false;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-surface px-3">
        <div className="flex items-center gap-1.5">
          <h2 className="m-0 text-nav font-semibold text-ink">Side Cards</h2>
          <span className="text-xs tabular-nums text-muted">({sideCardIds.length})</span>
        </div>
        <SegmentedControl
          aria-label="Side Cards layout"
          options={LAYOUT_OPTIONS}
          value={layout}
          onChange={onLayoutChange}
        />
      </div>

      {layout === "tabs" && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-line bg-canvas px-2 py-1.5 no-scrollbar">
          {sideCardIds.map((noteId) => {
            const entry = snapshot.entries[noteId];
            const label = entry?.status === "ready" || entry?.status === "trashed"
              ? (noteFirstLine(entry.note.document) || "Untitled")
              : "Card";
            const active = currentActiveId === noteId;
            return (
              <div
                key={noteId}
                className={cn(
                  "flex max-w-[150px] shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs",
                  active ? "border-accent bg-surface font-medium text-ink" : "border-line bg-transparent text-muted hover:bg-tint/40",
                )}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left"
                  onClick={() => onSelectCard(noteId)}
                >
                  {label}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${label}`}
                  className="shrink-0 rounded p-0.5 text-muted hover:text-danger"
                  onClick={() => onCloseCard(noteId)}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5 no-scrollbar">
        {layout === "tabs" && currentActiveId ? (
          <div className="space-y-2 rounded-lg border border-line/85 bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                {activeWorkspaceId && onPlaceNote && (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Drag card to canvas"
                    title="Drag to canvas"
                    className="inline-flex shrink-0 cursor-grab items-center rounded p-0.5 text-muted hover:bg-tint hover:text-ink active:cursor-grabbing"
                    onPointerDown={(event) => {
                      const entry = snapshot.entries[currentActiveId];
                      const label = entry?.status === "ready" || entry?.status === "trashed"
                        ? (noteFirstLine(entry.note.document) || "Untitled card")
                        : "Card";
                      handleCardPointerDown(event, currentActiveId, label);
                    }}
                  >
                    <GripVertical size={13} aria-hidden="true" />
                  </span>
                )}
                {renderCardSaveIndicator(currentActiveId)}
                {copiedBlockNoteId === currentActiveId && (
                  <span role="status" className="text-xs font-medium text-success">
                    Link copied
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                {snapshot.entries[currentActiveId]?.status === "ready" && !activeIsPdf && (
                  <Button
                    type="button"
                    size="xs"
                    variant={editingNoteId === currentActiveId ? "secondary" : "ghost"}
                    onClick={() => {
                      if (editingNoteId === currentActiveId) finishEditing(currentActiveId);
                      else setEditingNoteId(currentActiveId);
                    }}
                  >
                    <Pencil size={11} aria-hidden="true" />
                    <span>{editingNoteId === currentActiveId ? (snapshot.saves[currentActiveId] === "saving" ? "Saving…" : "Done") : "Edit"}</span>
                  </Button>
                )}
              {onOpenCardPage && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label="Open full card page"
                  onClick={() => onOpenCardPage(currentActiveId)}
                >
                  <Maximize2 size={11} aria-hidden="true" />
                  <span>Open</span>
                </Button>
              )}
              {onFocusNote && (
                <Button type="button" size="xs" variant="ghost" onClick={() => onFocusNote(currentActiveId)}>
                  <MapPin size={11} aria-hidden="true" />
                  <span>Focus</span>
                </Button>
              )}
              {onPlaceNote && activeWorkspaceId && (
                <Button type="button" size="xs" variant="ghost" onClick={() => onPlaceNote(currentActiveId)}>
                  <Plus size={11} aria-hidden="true" />
                  <span>Place</span>
                </Button>
              )}
              </div>
            </div>
            {renderCardBody(currentActiveId)}
            {!activeIsPdf && renderCardInfoFooter(currentActiveId)}
          </div>
        ) : (
          <div className="space-y-2">
            {sideCardIds.map((noteId) => {
              const entry = snapshot.entries[noteId];
              const label = entry?.status === "ready" || entry?.status === "trashed"
                ? (noteFirstLine(entry.note.document) || "Untitled card")
                : entry?.status === "missing"
                  ? "Missing card"
                  : "Loading card…";
              const folded = Boolean(foldedIds[noteId]);
              const isEditing = editingNoteId === noteId;
              const isReady = entry?.status === "ready";
              const isPdf = isPdfSideCard(noteId);
              return (
                <div
                  key={noteId}
                  className={cn(
                    "overflow-hidden rounded-lg border bg-surface",
                    currentActiveId === noteId ? "border-accent/60" : "border-line/85",
                  )}
                >
                  <div className="flex items-center justify-between gap-1.5 border-b border-line/70 px-2.5 py-1.5">
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      {activeWorkspaceId && onPlaceNote && (
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={`Drag ${label} to canvas`}
                          title="Drag to canvas"
                          className="inline-flex shrink-0 cursor-grab items-center rounded p-0.5 text-muted hover:bg-tint hover:text-ink active:cursor-grabbing"
                          onPointerDown={(event) => handleCardPointerDown(event, noteId, label)}
                        >
                          <GripVertical size={12} aria-hidden="true" />
                        </span>
                      )}
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        onClick={() => {
                          onSelectCard(noteId);
                          setFoldedIds((prev) => ({ ...prev, [noteId]: !prev[noteId] }));
                        }}
                      >
                        <ChevronRight
                          size={13}
                          className={cn("shrink-0 text-muted transition-transform duration-150", !folded && "rotate-90")}
                          aria-hidden="true"
                        />
                        <span className="truncate text-sm font-semibold text-ink">{label}</span>
                      </button>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {copiedBlockNoteId === noteId && (
                        <span role="status" className="px-1 text-xs font-medium text-success">
                          Link copied
                        </span>
                      )}
                      {renderCardSaveIndicator(noteId)}
                      {onOpenCardPage && (
                        <IconButton
                          type="button"
                          size="xs"
                          aria-label={`Open ${label} full page`}
                          title="Open card page"
                          onClick={() => onOpenCardPage(noteId)}
                        >
                          <Maximize2 size={12} aria-hidden="true" />
                        </IconButton>
                      )}
                      {isReady && !isPdf && (
                        <IconButton
                          type="button"
                          size="xs"
                          aria-label={isEditing ? "Finish editing" : "Edit card"}
                          title={isEditing ? "Done" : "Edit"}
                          onClick={() => {
                            setFoldedIds((prev) => ({ ...prev, [noteId]: false }));
                            if (isEditing) finishEditing(noteId);
                            else setEditingNoteId(noteId);
                          }}
                        >
                          <Pencil size={12} aria-hidden="true" />
                        </IconButton>
                      )}
                      {onFocusNote && (
                        <IconButton
                          type="button"
                          size="xs"
                          aria-label={`Focus ${label}`}
                          title="Focus on Canvas"
                          onClick={() => onFocusNote(noteId)}
                        >
                          <MapPin size={12} aria-hidden="true" />
                        </IconButton>
                      )}
                      {onPlaceNote && activeWorkspaceId && (
                        <IconButton
                          type="button"
                          size="xs"
                          aria-label={`Place ${label}`}
                          title="Place on Canvas"
                          onClick={() => onPlaceNote(noteId)}
                        >
                          <Plus size={12} aria-hidden="true" />
                        </IconButton>
                      )}
                      <IconButton
                        type="button"
                        size="xs"
                        aria-label={`Close ${label}`}
                        title="Close"
                        onClick={() => onCloseCard(noteId)}
                      >
                        <X size={12} aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                  <Collapsible open={!folded}>
                    <div className="space-y-2 p-3">
                      {renderCardBody(noteId)}
                      {!isPdf && renderCardInfoFooter(noteId)}
                    </div>
                  </Collapsible>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {dragGhost && (
        <div
          className="pointer-events-none fixed z-[var(--z-popover)] w-52 rounded-lg border border-accent bg-surface p-2.5"
          style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}
        >
          <div className="truncate text-xs font-semibold text-ink">
            {dragGhost.label}
          </div>
          <div className="text-xs text-muted">Drop on Canvas to place linked</div>
        </div>
      )}
    </div>
  );
}
