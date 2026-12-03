import { useCallback, useEffect, useMemo } from "react";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Note } from "../../../../platform/api/note-api";
import { noteFirstLine, readCanvasNoteReference, type NoteDocument } from "../../../../entities/note";
import {
  CanvasNoteStoreProvider,
  NoteVersionHistoryDialog,
  useCanvasNoteSnapshot,
  useCanvasNoteStore,
  type CanvasNoteStore,
  type NoteActivationPoint,
  type NoteSaveStatus,
} from "../../../note-editor";
import { CanvasNoteCard, type CanvasNoteCardFloatingActions, type CanvasViewport } from "./CanvasNoteCard";
import { useCanvasNoteProperties, useCanvasNoteTags } from "./use-canvas-note-tags";

export type { NoteActivationPoint };

const ignoreAutoResize = () => {};

type CanvasNoteCardLayerProps = {
  elements: readonly OrderedExcalidrawElement[];
  workspaceId: string;
  noteStore?: CanvasNoteStore;
  viewport: CanvasViewport;
  selectedElementId: string | null;
  editingElementId: string | null;
  fullFoldedTitles?: boolean;
  showTagsAndProperties?: boolean;
  historyNoteId?: string | null;
  trashNoteId?: string | null;
  activationPoint?: NoteActivationPoint | null;
  highlightNoteId?: string | null;
  highlightBlockId?: string | null;
  getCardActions?: (element: OrderedExcalidrawElement, reference: ReturnType<typeof readCanvasNoteReference> & object) => CanvasNoteCardFloatingActions | undefined;
  onEditingChange: (elementId: string | null) => void;
  onHistoryNoteChange?: (noteId: string | null) => void;
  onTrashNoteChange?: (noteId: string | null) => void;
  onRegisterFlush?: (flush: () => Promise<void>) => (() => void) | void;
  onRegisterDocuments?: (read: () => Record<string, NoteDocument>) => (() => void) | void;
  onUpdateNote: (noteId: string, document: NoteDocument, expectedRevision: number) => Promise<Note>;
  onSaveState?: (status: NoteSaveStatus) => void;
  onAutoResize?: (elementId: string, height: number) => void;
  onMoveNote?: (elementId: string, x: number, y: number, commit: boolean) => void;
  onRemoveMissing?: (elementId: string) => void;
  onSuccess?: (message: string) => void;
  onError: (message: string) => void;
};

export function CanvasNoteCardLayer({ noteStore, onUpdateNote, ...rest }: CanvasNoteCardLayerProps) {
  if (noteStore) {
    return <CanvasNoteCardLayerInner {...rest} store={noteStore} />;
  }
  return <CanvasNoteCardLayerWithFallbackStore {...rest} onUpdateNote={onUpdateNote} />;
}

function CanvasNoteCardLayerWithFallbackStore({
  onUpdateNote,
  ...rest
}: Omit<CanvasNoteCardLayerProps, "noteStore">) {
  const fallbackStore = useCanvasNoteStore({ updateNote: onUpdateNote });
  return <CanvasNoteCardLayerInner {...rest} store={fallbackStore} />;
}

function CanvasNoteCardLayerInner({
  elements,
  workspaceId,
  store,
  viewport,
  selectedElementId,
  editingElementId,
  fullFoldedTitles = false,
  showTagsAndProperties = true,
  historyNoteId = null,
  trashNoteId = null,
  activationPoint,
  highlightNoteId = null,
  highlightBlockId = null,
  getCardActions,
  onEditingChange,
  onHistoryNoteChange,
  onTrashNoteChange,
  onRegisterFlush,
  onRegisterDocuments,
  onSaveState,
  onAutoResize,
  onMoveNote,
  onRemoveMissing,
  onSuccess,
  onError,
}: Omit<CanvasNoteCardLayerProps, "noteStore" | "onUpdateNote"> & { store: CanvasNoteStore }) {
  const snapshot = useCanvasNoteSnapshot(store);
  const tagsByNoteId = useCanvasNoteTags(workspaceId);
  const propertiesByNoteId = useCanvasNoteProperties(workspaceId);
  const noteElements = useMemo(() => elements.flatMap((element) => {
    const reference = readCanvasNoteReference(element);
    return reference ? [{ element, reference }] : [];
  }), [elements]);

  useEffect(() => {
    store.ensure(noteElements.map(({ reference }) => reference.noteId));
  }, [noteElements, store]);
  useEffect(() => { onSaveState?.(snapshot.save); }, [onSaveState, snapshot.save]);

  const restoreNote = useCallback((noteId: string) => {
    store.restore(noteId).then(
      () => onSuccess?.("Note restored."),
      (error: unknown) => onError(error instanceof Error && error.message ? error.message : "Could not restore this Note."),
    );
  }, [store, onSuccess, onError]);
  useEffect(() => {
    if (!trashNoteId) return;
    let active = true;
    store.trash(trashNoteId).then(
      () => { if (active) onSuccess?.("Note moved to Trash. Restore it from the card or Settings."); },
      (error: unknown) => { if (active) onError(error instanceof Error && error.message ? error.message : "Could not move this Note to Trash."); },
    ).finally(() => { if (active) onTrashNoteChange?.(null); });
    return () => { active = false; };
  }, [trashNoteId, store, onSuccess, onError, onTrashNoteChange]);
  useEffect(() => onRegisterFlush?.(() => store.flushAll()), [onRegisterFlush, store]);
  useEffect(() => onRegisterDocuments?.(() => store.getDocuments()), [onRegisterDocuments, store]);

  const historyEntry = historyNoteId ? snapshot.entries[historyNoteId] : undefined;
  const historyNoteLabel = historyEntry?.status === "ready" ? noteFirstLine(historyEntry.note.document) : undefined;

  return (
    <CanvasNoteStoreProvider value={store}>
      <div className="pointer-events-none absolute inset-0 z-[var(--z-canvas-overlay)] overflow-visible" aria-label="Canvas notes">
        {noteElements.map(({ element, reference }) => (
          <CanvasNoteCard
            key={element.id}
            element={element}
            reference={reference}
            entry={snapshot.entries[reference.noteId] ?? { status: "loading" }}
            saveState={snapshot.saves[reference.noteId]}
            workspaceId={workspaceId}
            viewport={viewport}
            selected={selectedElementId === element.id}
            editing={editingElementId === element.id}
            fullFoldedTitle={fullFoldedTitles}
            activationPoint={editingElementId === element.id ? activationPoint : null}
            highlightBlockId={highlightNoteId === reference.noteId ? highlightBlockId : null}
            tags={showTagsAndProperties ? tagsByNoteId.get(reference.noteId) : undefined}
            properties={showTagsAndProperties ? propertiesByNoteId.get(reference.noteId) : undefined}
            cardActions={selectedElementId === element.id ? getCardActions?.(element, reference) : undefined}
            onEditingChange={onEditingChange}
            onDocumentChange={store.queue}
            readDocument={store.readDocument}
            onRetry={store.retry}
            onRestore={restoreNote}
            onRemoveMissing={onRemoveMissing}
            onAutoResize={onAutoResize ?? ignoreAutoResize}
            onMoveNote={onMoveNote}
            onNotifySuccess={onSuccess}
            onError={onError}
          />
        ))}
      </div>
      <NoteVersionHistoryDialog
        open={Boolean(historyNoteId)}
        onOpenChange={(open) => {
          if (!open) onHistoryNoteChange?.(null);
        }}
        noteId={historyNoteId}
        noteLabel={historyNoteLabel}
        onRestored={(restored) => {
          store.seed(restored);
          onSuccess?.("Card version restored.");
        }}
      />
    </CanvasNoteStoreProvider>
  );
}
