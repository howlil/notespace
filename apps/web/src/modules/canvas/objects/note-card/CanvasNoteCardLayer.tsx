import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Note } from "../../../../platform/api/note-api";
import { noteFirstLine, readCanvasNoteReference, type CanvasNoteReference, type NoteDocument } from "../../../../entities/note";
import type { ExternalStore } from "../../../../shared/lib/store";
import {
  CanvasNoteStoreProvider,
  NoteVersionHistoryDialog,
  useCanvasNoteStore,
  type CanvasNoteEntry,
  type CanvasNoteStore,
  type NoteActivationPoint,
  type NoteSaveState,
  type NoteSaveStatus,
} from "../../../note-editor";
import { buildSpatialGrid } from "../../core/model/spatial-grid";
import { CanvasNoteCard, type CanvasViewport } from "./CanvasNoteCard";
import {
  NOTE_CARD_DENSE_VISIBLE_THRESHOLD,
  NOTE_CARD_FOLDED_HEIGHT,
  NOTE_CARD_SUMMARY_ZOOM,
  NOTE_CARD_VIEWPORT_OVERSCAN,
  elementIntersectsViewport,
  shouldRecomputeViewportCull,
  worldLayerTransform,
} from "./model/note-card-layout";

export type { NoteActivationPoint };

const ignoreAutoResize = () => {};
const DEFAULT_VIEWPORT: CanvasViewport = { zoom: 1, scrollX: 0, scrollY: 0 };
const LOADING_ENTRY: CanvasNoteEntry = { status: "loading" };

function useCanvasNoteCardState(store: CanvasNoteStore, noteId: string) {
  const cacheRef = useRef<{ entry: CanvasNoteEntry; saveState: NoteSaveState | undefined }>({
    entry: store.getSnapshot().entries[noteId] ?? LOADING_ENTRY,
    saveState: store.getSnapshot().saves[noteId],
  });
  return useSyncExternalStore(
    store.subscribe,
    () => {
      const snapshot = store.getSnapshot();
      const nextEntry = snapshot.entries[noteId] ?? LOADING_ENTRY;
      const nextSave = snapshot.saves[noteId];
      const cached = cacheRef.current;
      if (cached.entry === nextEntry && cached.saveState === nextSave) {
        return cached;
      }
      const next = { entry: nextEntry, saveState: nextSave };
      cacheRef.current = next;
      return next;
    },
    () => cacheRef.current,
  );
}

function useCanvasNoteAggregateSave(store: CanvasNoteStore): NoteSaveStatus {
  const cacheRef = useRef<NoteSaveStatus>(store.getSnapshot().save);
  return useSyncExternalStore(
    store.subscribe,
    () => {
      const next = store.getSnapshot().save;
      const prev = cacheRef.current;
      if (prev.state === next.state && prev.message === next.message && prev.recover === next.recover) {
        return prev;
      }
      cacheRef.current = next;
      return next;
    },
    () => cacheRef.current,
  );
}

function useCanvasNoteEntry(store: CanvasNoteStore, noteId: string | null): CanvasNoteEntry | undefined {
  return useSyncExternalStore(
    store.subscribe,
    () => (noteId ? store.getSnapshot().entries[noteId] : undefined),
    () => (noteId ? store.getSnapshot().entries[noteId] : undefined),
  );
}

const CanvasNoteCardSlot = memo(function CanvasNoteCardSlot({
  store,
  element,
  reference,
  workspaceId,
  zoom,
  dense,
  selected,
  editing,
  dropTarget,
  dropIndicatorTop,
  fullFoldedTitle,
  activationPoint,
  highlightBlockId,
  onEditingChange,
  onRemoveMissing,
  onAutoResize,
  onMoveNote,
  onNotifySuccess,
  onError,
}: {
  store: CanvasNoteStore;
  element: OrderedExcalidrawElement;
  reference: CanvasNoteReference;
  workspaceId: string;
  zoom: number;
  dense: boolean;
  selected: boolean;
  editing: boolean;
  dropTarget: boolean;
  dropIndicatorTop: number | null;
  fullFoldedTitle: boolean;
  activationPoint: NoteActivationPoint | null;
  highlightBlockId: string | null;
  onEditingChange: (elementId: string | null) => void;
  onRemoveMissing?: (elementId: string) => void;
  onAutoResize: (elementId: string, height: number) => void;
  onMoveNote?: (elementId: string, x: number, y: number, commit: boolean) => void;
  onNotifySuccess?: (message: string) => void;
  onError: (message: string) => void;
}) {
  const { entry, saveState } = useCanvasNoteCardState(store, reference.noteId);
  if (entry.status === "trashed") return null;
  return (
    <CanvasNoteCard
      element={element}
      reference={reference}
      entry={entry}
      saveState={saveState}
      workspaceId={workspaceId}
      worldPositioned
      zoom={zoom}
      dense={dense}
      selected={selected}
      editing={editing}
      dropTarget={dropTarget}
      dropIndicatorTop={dropIndicatorTop}
      fullFoldedTitle={fullFoldedTitle}
      activationPoint={activationPoint}
      highlightBlockId={highlightBlockId}
      onEditingChange={onEditingChange}
      onDocumentChange={store.queue}
      readDocument={store.readDocument}
      onRetry={store.retry}
      onRemoveMissing={onRemoveMissing}
      onAutoResize={onAutoResize}
      onMoveNote={onMoveNote}
      onNotifySuccess={onNotifySuccess}
      onError={onError}
    />
  );
});

type CanvasNoteCardLayerProps = {
  elements: readonly OrderedExcalidrawElement[];
  workspaceId: string;
  noteStore?: CanvasNoteStore;
  viewport?: CanvasViewport;
  /** Direct subscription to camera store so pan/zoom updates GPU transform with zero React re-renders. */
  viewportStore?: ExternalStore<CanvasViewport>;
  selectedElementId: string | null;
  editingElementId: string | null;
  dropTargetElementId?: string | null;
  dropTargetIndicatorTop?: number | null;
  fullFoldedTitles?: boolean;
  historyNoteId?: string | null;
  trashNoteId?: string | null;
  activationPoint?: NoteActivationPoint | null;
  highlightNoteId?: string | null;
  highlightBlockId?: string | null;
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
  onRemoveNotesByIds?: (noteIds: readonly string[]) => void;
  onSuccess?: (message: string) => void;
  onError: (message: string) => void;
};

export const CanvasNoteCardLayer = memo(function CanvasNoteCardLayer({ noteStore, onUpdateNote, ...rest }: CanvasNoteCardLayerProps) {
  if (noteStore) {
    return <CanvasNoteCardLayerInner {...rest} store={noteStore} />;
  }
  return <CanvasNoteCardLayerWithFallbackStore {...rest} onUpdateNote={onUpdateNote} />;
});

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
  viewportStore,
  selectedElementId,
  editingElementId,
  dropTargetElementId = null,
  dropTargetIndicatorTop = null,
  fullFoldedTitles = false,
  historyNoteId = null,
  trashNoteId = null,
  activationPoint,
  highlightNoteId = null,
  highlightBlockId = null,
  onEditingChange,
  onHistoryNoteChange,
  onTrashNoteChange,
  onRegisterFlush,
  onRegisterDocuments,
  onSaveState,
  onAutoResize,
  onMoveNote,
  onRemoveMissing,
  onRemoveNotesByIds,
  onSuccess,
  onError,
}: Omit<CanvasNoteCardLayerProps, "noteStore" | "onUpdateNote"> & { store: CanvasNoteStore }) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const [layerSize, setLayerSize] = useState({ width: 0, height: 0 });
  const liveViewport = viewportStore ? viewportStore.getSnapshot() : (viewport ?? DEFAULT_VIEWPORT);
  const [cullViewport, setCullViewport] = useState<CanvasViewport>(liveViewport);
  const cullViewportRef = useRef<CanvasViewport>(cullViewport);
  cullViewportRef.current = cullViewport;

  const aggregateSave = useCanvasNoteAggregateSave(store);
  const historyEntry = useCanvasNoteEntry(store, historyNoteId);

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const nextWidth = layer.clientWidth;
      const nextHeight = layer.clientHeight;
      setLayerSize((prev) => (prev.width === nextWidth && prev.height === nextHeight ? prev : { width: nextWidth, height: nextHeight }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!viewportStore) return undefined;
    const syncViewport = () => {
      const next = viewportStore.getSnapshot();
      if (worldRef.current) {
        worldRef.current.style.transform = worldLayerTransform(next);
      }
      if (shouldRecomputeViewportCull(cullViewportRef.current, next)) {
        cullViewportRef.current = next;
        setCullViewport(next);
      }
    };
    syncViewport();
    return viewportStore.subscribe(syncViewport);
  }, [viewportStore]);

  useEffect(() => {
    if (viewportStore || !viewport) return;
    if (worldRef.current) {
      worldRef.current.style.transform = worldLayerTransform(viewport);
    }
    if (shouldRecomputeViewportCull(cullViewportRef.current, viewport)) {
      cullViewportRef.current = viewport;
      setCullViewport(viewport);
    }
  }, [viewport, viewportStore]);

  const noteElements = useMemo(() => elements.flatMap((element) => {
    const reference = readCanvasNoteReference(element);
    return reference ? [{ element, reference }] : [];
  }), [elements]);

  const noteSpatialGrid = useMemo(() => {
    if (noteElements.length < 200) return null;
    return buildSpatialGrid(noteElements, ({ element, reference }) => ({
      x: element.x,
      y: element.y,
      width: element.width,
      height: reference.compact ? NOTE_CARD_FOLDED_HEIGHT : element.height,
      angle: element.angle,
    }));
  }, [noteElements]);

  const visibleNoteElements = useMemo(() => {
    if (layerSize.width <= 0 || layerSize.height <= 0) return noteElements;
    if (noteSpatialGrid) {
      const safeZoom = cullViewport.zoom > 0 && Number.isFinite(cullViewport.zoom) ? cullViewport.zoom : 1;
      const sceneOverscan = NOTE_CARD_VIEWPORT_OVERSCAN / safeZoom;
      const minX = -cullViewport.scrollX - sceneOverscan;
      const minY = -cullViewport.scrollY - sceneOverscan;
      const maxX = layerSize.width / safeZoom - cullViewport.scrollX + sceneOverscan;
      const maxY = layerSize.height / safeZoom - cullViewport.scrollY + sceneOverscan;
      const inView = noteSpatialGrid.query(minX, minY, maxX, maxY);
      if (!selectedElementId && !editingElementId && !dropTargetElementId && !highlightNoteId) {
        return inView;
      }
      const inViewIds = new Set(inView.map(({ element }) => element.id));
      const extras = noteElements.filter(({ element, reference }) => (
        !inViewIds.has(element.id)
        && (
          element.id === selectedElementId
          || element.id === editingElementId
          || element.id === dropTargetElementId
          || Boolean(highlightNoteId && reference.noteId === highlightNoteId)
        )
      ));
      return extras.length > 0 ? [...inView, ...extras] : inView;
    }
    return noteElements.filter(({ element, reference }) => {
      if (
        element.id === selectedElementId
        || element.id === editingElementId
        || element.id === dropTargetElementId
        || (highlightNoteId && reference.noteId === highlightNoteId)
      ) {
        return true;
      }
      return elementIntersectsViewport({
        x: element.x,
        y: element.y,
        width: element.width,
        height: reference.compact ? NOTE_CARD_FOLDED_HEIGHT : element.height,
        angle: element.angle,
        zoom: cullViewport.zoom,
        scrollX: cullViewport.scrollX,
        scrollY: cullViewport.scrollY,
        viewportWidth: layerSize.width,
        viewportHeight: layerSize.height,
      });
    });
  }, [
    cullViewport.scrollX,
    cullViewport.scrollY,
    cullViewport.zoom,
    dropTargetElementId,
    editingElementId,
    highlightNoteId,
    layerSize.height,
    layerSize.width,
    noteElements,
    noteSpatialGrid,
    selectedElementId,
  ]);

  useEffect(() => {
    const ids = visibleNoteElements.map(({ reference }) => reference.noteId);
    if (historyNoteId) ids.push(historyNoteId);
    if (ids.length > 0) store.ensure(ids);
  }, [historyNoteId, store, visibleNoteElements]);

  useEffect(() => { onSaveState?.(aggregateSave); }, [onSaveState, aggregateSave]);

  // Auto-remove any canvas placement whose Note is already in Trash so no 2-step placeholder remains.
  useEffect(() => {
    if (!onRemoveNotesByIds || noteElements.length === 0) return undefined;
    const sweepTrashed = () => {
      const entries = store.getSnapshot().entries;
      const trashedIds = new Set<string>();
      for (const { reference } of noteElements) {
        if (entries[reference.noteId]?.status === "trashed") {
          trashedIds.add(reference.noteId);
        }
      }
      if (trashedIds.size > 0) {
        onRemoveNotesByIds([...trashedIds]);
      }
    };
    sweepTrashed();
    return store.subscribe(sweepTrashed);
  }, [noteElements, onRemoveNotesByIds, store]);

  useEffect(() => {
    if (!trashNoteId) return;
    let active = true;
    store.trash(trashNoteId).then(
      () => {
        if (!active) return;
        onRemoveNotesByIds?.([trashNoteId]);
        onSuccess?.("Note moved to Trash.");
      },
      (error: unknown) => { if (active) onError(error instanceof Error && error.message ? error.message : "Could not move this Note to Trash."); },
    ).finally(() => { if (active) onTrashNoteChange?.(null); });
    return () => { active = false; };
  }, [trashNoteId, store, onRemoveNotesByIds, onSuccess, onError, onTrashNoteChange]);
  useEffect(() => onRegisterFlush?.(() => store.flushAll()), [onRegisterFlush, store]);
  useEffect(() => onRegisterDocuments?.(() => store.getDocuments()), [onRegisterDocuments, store]);

  const historyNoteLabel = historyEntry?.status === "ready" ? noteFirstLine(historyEntry.note.document) : undefined;
  const resolvedAutoResize = onAutoResize ?? ignoreAutoResize;
  const reducedDetailZoom = cullViewport.zoom < NOTE_CARD_SUMMARY_ZOOM;
  const denseViewport = visibleNoteElements.length > NOTE_CARD_DENSE_VISIBLE_THRESHOLD;

  return (
    <CanvasNoteStoreProvider value={store}>
      <div ref={layerRef} className="pointer-events-none absolute inset-0 z-[var(--z-canvas-overlay)] overflow-visible" aria-label="Canvas notes">
        <div
          ref={worldRef}
          className="pointer-events-none absolute inset-0 origin-top-left will-change-transform"
          style={{ transform: worldLayerTransform(liveViewport) }}
        >
          {visibleNoteElements.map(({ element, reference }) => {
            const lodZoom = reducedDetailZoom || reference.compact ? cullViewport.zoom : 1;
            return (
              <CanvasNoteCardSlot
                key={element.id}
                store={store}
                element={element}
                reference={reference}
                workspaceId={workspaceId}
                zoom={lodZoom}
                dense={denseViewport}
                selected={selectedElementId === element.id}
                editing={editingElementId === element.id}
                dropTarget={dropTargetElementId === element.id}
                dropIndicatorTop={dropTargetElementId === element.id ? dropTargetIndicatorTop : null}
                fullFoldedTitle={fullFoldedTitles}
                activationPoint={editingElementId === element.id ? (activationPoint ?? null) : null}
                highlightBlockId={highlightNoteId === reference.noteId ? highlightBlockId : null}
                onEditingChange={onEditingChange}
                onRemoveMissing={onRemoveMissing}
                onAutoResize={resolvedAutoResize}
                onMoveNote={onMoveNote}
                onNotifySuccess={onSuccess}
                onError={onError}
              />
            );
          })}
        </div>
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
