import { CaptureUpdateAction, convertToExcalidrawElements, newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/element/transform";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { getNote, type CreateNoteInstanceRequest, type CreateNoteInstanceResult, type Note } from "../../../../platform/api/note-api";
import { DIAGRAM_DATA_KEY, type StructuredDiagram } from "../diagram/model/diagram";
import {
  collectKnownNoteInstanceIds,
  emptyNoteDocument,
  notePlacement,
  readCanvasNoteReference,
  withCanvasNoteReference,
  withoutCanvasNoteReference,
  type CanvasNoteReference,
  type NoteCardColor,
  type NoteCardShape,
  type NoteDocument,
  type PendingNoteCopy,
} from "../../../../entities/note";
import type { Snapshot } from "../../../../entities/workspace";
import { isFocusedInCanvasSurface } from "../../../../shared/browser/keyboard-guards";
import type { ToastInput } from "../../../../shared/ui/feedback/toast-provider";
import { codeOverlayElements, persistedAppState, sceneSignature } from "../../core/state/canvas-scene-state";
import { isFrameElement } from "../frame/canvas-frame-style";
import { computeAutoGrownSectionUpdates, findDeepestContainingFrame } from "../frame/model/section-model";
import type { NoteActivationPoint } from "./CanvasNoteCardLayer";
import { clampNoteAutoHeight, NOTE_CARD_FOLDED_HEIGHT, NOTE_CARD_MIN_HEIGHT, noteHeightChanged } from "./model/note-card-layout";
import { collectBoundArrowsToRemove, pruneBoundElements, releaseArrowBindings } from "./model/note-connectors";

export type RemovedNoteBundle = {
  notes: ReadonlyArray<{ element: OrderedExcalidrawElement; reference: CanvasNoteReference }>;
  arrows: readonly OrderedExcalidrawElement[];
  boundTexts: readonly OrderedExcalidrawElement[];
  restoredElementIds?: string[];
};

type UseCanvasNotesParams = {
  apiRef: RefObject<ExcalidrawImperativeAPI | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
  workspaceId: string;
  dark: boolean;
  canvasVersion: number;
  getCanvasVersion?: () => number;
  onFlushCanvas?: () => Promise<boolean>;
  onPublishPeerSnapshot?: (snapshot: Snapshot) => void;
  diagramsRef: MutableRefObject<readonly StructuredDiagram[]>;
  expectedAutoFitHeightRef: MutableRefObject<Map<string, number>>;
  knownNoteInstanceIdsRef: MutableRefObject<Set<string>>;
  lastRef: MutableRefObject<string>;
  lastExternalSceneRef: MutableRefObject<string>;
  sceneElements: readonly OrderedExcalidrawElement[];
  selectedElementId: string | null;
  selectedElementCount: number;
  editingNoteElementId: string | null;
  canvasOverlayInteractionActive: boolean;
  viewModeEnabled: boolean;
  onCreateNote?: (request: CreateNoteInstanceRequest) => Promise<CreateNoteInstanceResult>;
  onSeedNote?: (note: Note) => void;
  onDeleteNoteInstance?: (
    workspaceId: string,
    instanceId: string,
    canvas: Snapshot,
    expectedCanvasVersion: number,
  ) => Promise<{ canvas: Snapshot; version: number; updatedAt: string }>;
  onFocusNote?: (noteId: string) => void;
  onNoteRemoved?: (bundle: RemovedNoteBundle, entryId: string) => void;
  onNoteRestoredFromToast?: (entryId: string) => void;
  onNoteMoved?: (elementId: string) => void;
  setSceneElements: (elements: readonly OrderedExcalidrawElement[]) => void;
  setOverlayElements: (elements: readonly OrderedExcalidrawElement[]) => void;
  setHasElements: (has: boolean) => void;
  setSelectedElementCount: (count: number) => void;
  setSelectedElementId: (id: string | null) => void;
  setEditingNoteElementId: (id: string | null) => void;
  focusCanvasEditor: () => void;
  emitSnapshot: (
    elements: readonly OrderedExcalidrawElement[],
    state: AppState,
    nextDiagrams: readonly StructuredDiagram[],
  ) => void;
  showToast: (input: ToastInput) => string;
};

function foldedTargetPatch(
  element: OrderedExcalidrawElement,
  reference: CanvasNoteReference,
  nextCompact: boolean,
): { height: number; reference: CanvasNoteReference } {
  if (nextCompact) {
    const expandedHeight = element.height > NOTE_CARD_FOLDED_HEIGHT
      ? element.height
      : (reference.expandedHeight ?? NOTE_CARD_MIN_HEIGHT);
    return {
      height: NOTE_CARD_FOLDED_HEIGHT,
      reference: { ...reference, compact: true, expandedHeight },
    };
  }
  const restoredHeight = reference.heightMode === "fixed"
    ? Math.max(80, reference.expandedHeight ?? NOTE_CARD_MIN_HEIGHT)
    : Math.max(NOTE_CARD_MIN_HEIGHT, reference.expandedHeight ?? NOTE_CARD_MIN_HEIGHT);
  const rest = { ...reference };
  delete rest.expandedHeight;
  return {
    height: restoredHeight,
    reference: { ...rest, compact: false },
  };
}

function isNoteRemovalFallbackError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const status = (error as { status?: unknown }).status;
  const code = (error as { code?: unknown }).code;
  return status === 404 || status === 409 || code === "not_found" || code === "note_instance_not_found" || code === "conflict";
}

function applyElementRemovals(
  elements: readonly OrderedExcalidrawElement[],
  idsToRemove: ReadonlySet<string>,
): {
  elements: OrderedExcalidrawElement[];
  removedArrows: OrderedExcalidrawElement[];
  removedBoundTexts: OrderedExcalidrawElement[];
} {
  const { arrowIds, boundTextIds, arrows } = collectBoundArrowsToRemove(elements, idsToRemove);
  const allRemovedIds = new Set<string>(idsToRemove);
  for (const id of arrowIds) allRemovedIds.add(id);
  for (const id of boundTextIds) allRemovedIds.add(id);

  const removedBoundTexts = elements.filter((element) => boundTextIds.has(element.id) && !element.isDeleted);

  let next = elements.map((element) => (
    allRemovedIds.has(element.id) ? newElementWith(element, { isDeleted: true, boundElements: null }) : element
  )) as OrderedExcalidrawElement[];
  for (const removedId of allRemovedIds) {
    next = releaseArrowBindings(
      next,
      removedId,
      (element, patch) => ("startBinding" in element ? newElementWith(element, patch) : element),
    ) as OrderedExcalidrawElement[];
  }
  const pruned = pruneBoundElements(
    next,
    allRemovedIds,
    (element, patch) => newElementWith(element, patch),
  ) as OrderedExcalidrawElement[];

  return {
    elements: pruned,
    removedArrows: arrows,
    removedBoundTexts,
  };
}

export function useCanvasNotes({
  apiRef,
  surfaceRef,
  workspaceId,
  dark,
  canvasVersion,
  getCanvasVersion,
  onFlushCanvas,
  onPublishPeerSnapshot,
  diagramsRef,
  expectedAutoFitHeightRef,
  knownNoteInstanceIdsRef,
  lastRef,
  lastExternalSceneRef,
  sceneElements,
  selectedElementId,
  selectedElementCount,
  editingNoteElementId,
  canvasOverlayInteractionActive,
  viewModeEnabled,
  onCreateNote,
  onSeedNote,
  onDeleteNoteInstance,
  onFocusNote,
  onNoteRemoved,
  onNoteRestoredFromToast,
  onNoteMoved,
  setSceneElements,
  setOverlayElements,
  setHasElements,
  setSelectedElementCount,
  setSelectedElementId,
  setEditingNoteElementId,
  focusCanvasEditor,
  emitSnapshot,
  showToast,
}: UseCanvasNotesParams) {
  const [noteActivationPoint, setNoteActivationPoint] = useState<NoteActivationPoint | null>(null);
  const noteFlushRef = useRef<() => Promise<void>>(async () => {});
  const pendingNoteCopies = useRef(false);
  const pendingNoteDelete = useRef(false);
  const prevWorkspaceIdRef = useRef(workspaceId);
  const canvasVersionRef = useRef(Math.max(canvasVersion, getCanvasVersion?.() ?? 0));
  if (prevWorkspaceIdRef.current !== workspaceId) {
    prevWorkspaceIdRef.current = workspaceId;
    canvasVersionRef.current = Math.max(canvasVersion, getCanvasVersion?.() ?? 0);
  } else {
    canvasVersionRef.current = Math.max(canvasVersionRef.current, canvasVersion, getCanvasVersion?.() ?? 0);
  }
  const getCanvasVersionRef = useRef(getCanvasVersion);
  getCanvasVersionRef.current = getCanvasVersion;
  const onFlushCanvasRef = useRef(onFlushCanvas);
  onFlushCanvasRef.current = onFlushCanvas;
  const onPublishPeerSnapshotRef = useRef(onPublishPeerSnapshot);
  onPublishPeerSnapshotRef.current = onPublishPeerSnapshot;
  const onCreateNoteRef = useRef(onCreateNote);
  onCreateNoteRef.current = onCreateNote;
  const onSeedNoteRef = useRef(onSeedNote);
  onSeedNoteRef.current = onSeedNote;
  const onDeleteNoteInstanceRef = useRef(onDeleteNoteInstance);
  onDeleteNoteInstanceRef.current = onDeleteNoteInstance;

  const readFreshCanvasVersion = useCallback(() => {
    const next = Math.max(canvasVersionRef.current, getCanvasVersionRef.current?.() ?? 0);
    canvasVersionRef.current = next;
    return next;
  }, []);

  const startNoteEditing = useCallback((elementId: string, point: NoteActivationPoint | null = null) => {
    const value = apiRef.current;
    if (value) {
      const target = value.getSceneElementsIncludingDeleted().find((element) => element.id === elementId && !element.isDeleted);
      const reference = readCanvasNoteReference(target);
      if (target && reference?.compact) {
        const next = foldedTargetPatch(target, reference, false);
        expectedAutoFitHeightRef.current.set(elementId, next.height);
        const elements = value.getSceneElementsIncludingDeleted().map((element) => (
          element.id === elementId
            ? newElementWith(element, {
              height: next.height,
              customData: withCanvasNoteReference(element.customData, next.reference),
            })
            : element
        )) as OrderedExcalidrawElement[];
        value.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
        setSceneElements(elements);
        setOverlayElements(codeOverlayElements(elements));
      }
    }
    setSelectedElementCount(1);
    setSelectedElementId(elementId);
    setNoteActivationPoint(point);
    setEditingNoteElementId(elementId);
  }, [apiRef, expectedAutoFitHeightRef, setEditingNoteElementId, setOverlayElements, setSceneElements, setSelectedElementCount, setSelectedElementId]);

  const finishNoteEditing = useCallback((elementId: string | null) => {
    if (elementId === null) setNoteActivationPoint(null);
    setEditingNoteElementId(elementId);
    if (elementId === null) focusCanvasEditor();
  }, [focusCanvasEditor, setEditingNoteElementId]);

  useEffect(() => {
    if (!editingNoteElementId) return;
    const stillLive = sceneElements.some(
      (element) => element.id === editingNoteElementId && !element.isDeleted && Boolean(readCanvasNoteReference(element)),
    );
    if (!stillLive || selectedElementCount !== 1 || selectedElementId !== editingNoteElementId) {
      setNoteActivationPoint(null);
      setEditingNoteElementId(null);
    }
  }, [editingNoteElementId, sceneElements, selectedElementCount, selectedElementId, setEditingNoteElementId]);

  const syncNoteCanvas = useCallback((
    canvas: Snapshot,
    fallbackElements: readonly OrderedExcalidrawElement[],
    selectElementId?: string | null,
    options?: { captureUpdate?: CaptureUpdateAction; broadcast?: boolean },
  ) => {
    const value = apiRef.current;
    if (!value) return;
    const data = canvas.data as { elements?: OrderedExcalidrawElement[] };
    const elements = Array.isArray(data.elements) ? data.elements : fallbackElements;
    for (const id of collectKnownNoteInstanceIds(elements)) {
      knownNoteInstanceIdsRef.current.add(id);
    }
    value.updateScene({
      elements,
      ...(selectElementId !== undefined
        ? { appState: { selectedElementIds: selectElementId ? { [selectElementId]: true } : {} } }
        : {}),
      captureUpdate: options?.captureUpdate ?? CaptureUpdateAction.NEVER,
    });
    const syncedElements = value.getSceneElementsIncludingDeleted();
    const syncedData = {
      elements: syncedElements,
      appState: persistedAppState(value.getAppState()),
      files: {},
      [DIAGRAM_DATA_KEY]: diagramsRef.current,
    };
    const nextSignature = sceneSignature(syncedData);
    lastExternalSceneRef.current = nextSignature;
    lastRef.current = nextSignature;
    setSceneElements(syncedElements);
    setOverlayElements(codeOverlayElements(syncedElements));
    setHasElements(syncedElements.some((element) => !element.isDeleted));
    if (selectElementId !== undefined) {
      setSelectedElementCount(selectElementId ? 1 : 0);
      setSelectedElementId(selectElementId);
    }
    if (options?.broadcast !== false) {
      onPublishPeerSnapshotRef.current?.({
        format: "excalidraw",
        version: 1,
        data: syncedData,
      });
    }
  }, [apiRef, diagramsRef, knownNoteInstanceIdsRef, lastExternalSceneRef, lastRef, setHasElements, setOverlayElements, setSceneElements, setSelectedElementCount, setSelectedElementId]);

  const restoreRemovedNotes = useCallback(async (bundle: RemovedNoteBundle) => {
    const value = apiRef.current;
    const createNote = onCreateNoteRef.current;
    const removed = bundle.notes;
    if (!value || !createNote || removed.length === 0) return;
    let base: readonly OrderedExcalidrawElement[] = value.getSceneElementsIncludingDeleted();
    let latestCanvas: Snapshot | null = null;
    let lastRestoredId: string | null = null;
    const restoredIdMap = new Map<string, string>();
    const restoredElementIds: string[] = [];
    try {
      if (onFlushCanvasRef.current) {
        const flushed = await onFlushCanvasRef.current();
        if (!flushed) {
          showToast({ kind: "error", message: "Could not save pending Canvas changes before restoring this Note." });
          return;
        }
      }
      base = value.getSceneElementsIncludingDeleted();
      let version = readFreshCanvasVersion();
      for (const { element: removedElement, reference } of removed) {
        const instanceId = crypto.randomUUID();
        const provisional = convertToExcalidrawElements([{
          type: "rectangle",
          x: removedElement.x,
          y: removedElement.y,
          width: removedElement.width,
          height: removedElement.height,
          strokeColor: removedElement.strokeColor,
          backgroundColor: removedElement.backgroundColor,
          fillStyle: "solid",
          strokeWidth: removedElement.strokeWidth,
          roughness: 0,
          roundness: removedElement.roundness,
          opacity: removedElement.opacity,
        } as ExcalidrawElementSkeleton])[0] as OrderedExcalidrawElement | undefined;
        if (!provisional) continue;
        const liveFrameExists = removedElement.frameId
          ? base.some((el) => el.id === removedElement.frameId && !el.isDeleted && isFrameElement(el))
          : false;
        const restoredElement = newElementWith(provisional, {
          ...(liveFrameExists ? { frameId: removedElement.frameId } : {}),
          customData: withCanvasNoteReference(provisional.customData, {
            ...reference,
            instanceId,
            workspaceId,
          }),
        });
        knownNoteInstanceIdsRef.current.add(instanceId);
        const elements = [...base, restoredElement] as OrderedExcalidrawElement[];
        const state = value.getAppState();
        const data = { elements, appState: persistedAppState(state), files: {}, [DIAGRAM_DATA_KEY]: diagramsRef.current };
        const created = await createNote({
          clientRequestId: crypto.randomUUID(),
          clientNoteId: reference.noteId,
          clientInstanceId: instanceId,
          existingNoteId: reference.noteId,
          elementId: restoredElement.id,
          expectedCanvasVersion: version,
          canvas: { format: "excalidraw", version: 1, data },
          x: restoredElement.x,
          y: restoredElement.y,
          width: restoredElement.width,
          height: restoredElement.height,
          compact: reference.compact === true,
        });
        version = Math.max(version, created.canvas.version, getCanvasVersionRef.current?.() ?? 0);
        canvasVersionRef.current = version;
        latestCanvas = created.canvas.canvas;
        const saved = (created.canvas.canvas.data as { elements?: OrderedExcalidrawElement[] }).elements;
        base = Array.isArray(saved) ? saved : elements;
        restoredIdMap.set(removedElement.id, restoredElement.id);
        restoredElementIds.push(restoredElement.id);
        lastRestoredId = restoredElement.id;
      }
      bundle.restoredElementIds = restoredElementIds;

      // Restore connected arrows & bound labels that were removed atomically with these notes.
      if (bundle.arrows.length > 0 && restoredIdMap.size > 0) {
        const liveIds = new Set(base.filter((el) => !el.isDeleted).map((el) => el.id));
        const restoredArrows: OrderedExcalidrawElement[] = [];
        const restoredBoundTexts: OrderedExcalidrawElement[] = [];
        const endpointAdditions = new Map<string, Array<{ id: string; type: "arrow" }>>();
        const boundTextsByArrow = new Map<string, OrderedExcalidrawElement[]>();
        for (const textEl of bundle.boundTexts) {
          if ("containerId" in textEl && typeof textEl.containerId === "string") {
            const list = boundTextsByArrow.get(textEl.containerId);
            if (list) list.push(textEl);
            else boundTextsByArrow.set(textEl.containerId, [textEl]);
          }
        }

        for (const arrow of bundle.arrows) {
          const rawStart = "startBinding" in arrow ? arrow.startBinding : null;
          const rawEnd = "endBinding" in arrow ? arrow.endBinding : null;
          const nextStartId = rawStart?.elementId ? (restoredIdMap.get(rawStart.elementId) ?? rawStart.elementId) : null;
          const nextEndId = rawEnd?.elementId ? (restoredIdMap.get(rawEnd.elementId) ?? rawEnd.elementId) : null;
          if (nextStartId && !liveIds.has(nextStartId)) continue;
          if (nextEndId && !liveIds.has(nextEndId)) continue;

          const nextArrowId = crypto.randomUUID();
          const childTexts = boundTextsByArrow.get(arrow.id) ?? [];
          const nextChildTextRefs: Array<{ id: string; type: "text" }> = [];
          for (const textEl of childTexts) {
            const nextTextId = crypto.randomUUID();
            nextChildTextRefs.push({ id: nextTextId, type: "text" });
            restoredBoundTexts.push(newElementWith(textEl, {
              id: nextTextId,
              isDeleted: false,
              containerId: nextArrowId,
            } as Partial<OrderedExcalidrawElement>));
          }
          const restoredArrow = newElementWith(arrow, {
            id: nextArrowId,
            isDeleted: false,
            startBinding: rawStart && nextStartId ? { ...rawStart, elementId: nextStartId } : null,
            endBinding: rawEnd && nextEndId ? { ...rawEnd, elementId: nextEndId } : null,
            boundElements: nextChildTextRefs.length > 0 ? nextChildTextRefs : null,
          } as Partial<OrderedExcalidrawElement>);
          restoredArrows.push(restoredArrow);

          if (nextStartId) {
            const list = endpointAdditions.get(nextStartId) ?? [];
            list.push({ id: nextArrowId, type: "arrow" });
            endpointAdditions.set(nextStartId, list);
          }
          if (nextEndId && nextEndId !== nextStartId) {
            const list = endpointAdditions.get(nextEndId) ?? [];
            list.push({ id: nextArrowId, type: "arrow" });
            endpointAdditions.set(nextEndId, list);
          }
        }

        if (restoredArrows.length > 0) {
          const withBindings = base.map((el) => {
            const additions = endpointAdditions.get(el.id);
            if (!additions || el.isDeleted) return el;
            const existing = el.boundElements ?? [];
            return newElementWith(el, { boundElements: [...existing, ...additions] });
          }) as OrderedExcalidrawElement[];
          const finalElements = [...withBindings, ...restoredArrows, ...restoredBoundTexts] as OrderedExcalidrawElement[];
          const state = value.getAppState();
          syncNoteCanvas(
            {
              format: "excalidraw",
              version: 1,
              data: { elements: finalElements, appState: persistedAppState(state), files: {}, [DIAGRAM_DATA_KEY]: diagramsRef.current },
            },
            finalElements,
            lastRestoredId,
          );
          emitSnapshot(finalElements, state, diagramsRef.current);
          return;
        }
      }

      if (latestCanvas) syncNoteCanvas(latestCanvas, base, lastRestoredId);
    } catch (error) {
      if (latestCanvas) syncNoteCanvas(latestCanvas, base, lastRestoredId);
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not restore this Note." });
    }
  }, [apiRef, diagramsRef, emitSnapshot, knownNoteInstanceIdsRef, readFreshCanvasVersion, showToast, syncNoteCanvas, workspaceId]);

  const removeNotesByElementIds = useCallback((
    targetIds: readonly string[],
    options?: { pushHistory?: boolean; showUndoToast?: boolean },
  ): boolean => {
    const value = apiRef.current;
    const deleteInstance = onDeleteNoteInstanceRef.current;
    if (!value || !deleteInstance || pendingNoteDelete.current || targetIds.length === 0) return false;

    const targetIdSet = new Set(targetIds);
    const liveElements = value.getSceneElementsIncludingDeleted();
    const selectedElements = liveElements.filter((element) => targetIdSet.has(element.id) && !element.isDeleted);
    const selectedNotes = selectedElements.flatMap((element) => {
      const reference = readCanvasNoteReference(element);
      return reference ? [{ element, reference }] : [];
    });
    if (selectedNotes.length === 0) return false;

    const nonNoteIds = new Set(
      selectedElements
        .filter((element) => !readCanvasNoteReference(element))
        .map((element) => element.id),
    );

    const allTargetIds = new Set<string>([
      ...selectedNotes.map((item) => item.element.id),
      ...nonNoteIds,
    ]);
    const previewRemoval = applyElementRemovals(liveElements, allTargetIds);

    pendingNoteDelete.current = true;
    const removedBundle: RemovedNoteBundle = {
      notes: selectedNotes.map(({ element, reference }) => ({
        element: newElementWith(element, { isDeleted: true, boundElements: null }),
        reference,
      })),
      arrows: previewRemoval.removedArrows,
      boundTexts: previewRemoval.removedBoundTexts,
    };

    void (async () => {
      let currentElements = liveElements;
      let latestCanvas: Snapshot | null = null;
      try {
        if (onFlushCanvasRef.current) {
          const flushed = await onFlushCanvasRef.current();
          if (!flushed) {
            showToast({ kind: "error", message: "Could not save pending Canvas changes before removing this Note." });
            return;
          }
        }
        currentElements = value.getSceneElementsIncludingDeleted();
        const currentState = value.getAppState();
        let version = readFreshCanvasVersion();
        for (let index = 0; index < selectedNotes.length; index += 1) {
          const item = selectedNotes[index]!;
          const batchIds = new Set<string>([item.element.id]);
          if (index === selectedNotes.length - 1) {
            for (const otherId of nonNoteIds) batchIds.add(otherId);
          }
          const { elements: nextElements } = applyElementRemovals(currentElements, batchIds);
          const data = { elements: nextElements, appState: persistedAppState(currentState), files: {}, [DIAGRAM_DATA_KEY]: diagramsRef.current };
          const result = await deleteInstance(
            workspaceId,
            item.reference.instanceId,
            { format: "excalidraw", version: 1, data },
            version,
          );
          knownNoteInstanceIdsRef.current.delete(item.reference.instanceId);
          version = Math.max(version, result.version, getCanvasVersionRef.current?.() ?? 0);
          canvasVersionRef.current = version;
          latestCanvas = result.canvas;
          const saved = (result.canvas.data as { elements?: OrderedExcalidrawElement[] }).elements;
          currentElements = Array.isArray(saved) ? saved : nextElements;
        }
        if (latestCanvas) {
          syncNoteCanvas(latestCanvas, currentElements, null);
          finishNoteEditing(null);
          const entryId = crypto.randomUUID();
          if (options?.pushHistory !== false) {
            onNoteRemoved?.(removedBundle, entryId);
          }
          if (options?.showUndoToast !== false) {
            showToast({
              kind: "info",
              message: selectedNotes.length === 1
                ? "Note removed from Canvas. The Note itself remains."
                : `${selectedNotes.length} Notes removed from Canvas. The Notes themselves remain.`,
              action: {
                label: "Undo",
                onClick: () => {
                  onNoteRestoredFromToast?.(entryId);
                  void restoreRemovedNotes(removedBundle);
                },
              },
            });
          }
        }
      } catch (error) {
        if (latestCanvas) syncNoteCanvas(latestCanvas, currentElements, null);
        showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not remove this Note." });
      } finally {
        pendingNoteDelete.current = false;
      }
    })();
    return true;
  }, [
    apiRef,
    diagramsRef,
    finishNoteEditing,
    knownNoteInstanceIdsRef,
    onNoteRemoved,
    onNoteRestoredFromToast,
    readFreshCanvasVersion,
    restoreRemovedNotes,
    showToast,
    syncNoteCanvas,
    workspaceId,
  ]);

  const deleteSelectedNote = useCallback(() => {
    const value = apiRef.current;
    if (!value) return false;
    const state = value.getAppState();
    const rawSelectedIds = Object.entries(state.selectedElementIds).filter(([, selected]) => selected).map(([id]) => id);
    const selectedIds = rawSelectedIds.length > 0
      ? rawSelectedIds
      : (selectedElementCount === 1 && selectedElementId ? [selectedElementId] : []);
    return removeNotesByElementIds(selectedIds, { pushHistory: true, showUndoToast: true });
  }, [apiRef, removeNotesByElementIds, selectedElementCount, selectedElementId]);

  const removeElementsLocally = useCallback((idsToRemove: ReadonlySet<string>): boolean => {
    const value = apiRef.current;
    if (!value || idsToRemove.size === 0) return false;
    const elementsSource = value.getSceneElementsIncludingDeleted();
    const liveMatches = elementsSource.filter((element) => idsToRemove.has(element.id) && !element.isDeleted);
    if (liveMatches.length === 0) return false;

    const { elements } = applyElementRemovals(elementsSource, idsToRemove);
    const deletedIds = new Set(elements.filter((element) => element.isDeleted).map((element) => element.id));
    for (const element of liveMatches) {
      const reference = readCanvasNoteReference(element);
      if (reference) knownNoteInstanceIdsRef.current.delete(reference.instanceId);
    }

    const currentState = value.getAppState();
    const nextSelectedElementIds: Record<string, true> = {};
    let selectionChanged = false;
    for (const [id, selected] of Object.entries(currentState.selectedElementIds)) {
      if (!selected) continue;
      if (deletedIds.has(id)) {
        selectionChanged = true;
      } else {
        nextSelectedElementIds[id] = true;
      }
    }
    const remainingSelectedIds = Object.keys(nextSelectedElementIds);
    const nextAppState = selectionChanged
      ? { ...currentState, selectedElementIds: nextSelectedElementIds }
      : currentState;

    value.updateScene({
      elements,
      ...(selectionChanged ? { appState: { selectedElementIds: nextSelectedElementIds } } : {}),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    setSceneElements(elements);
    setOverlayElements(codeOverlayElements(elements));
    setHasElements(elements.some((element) => !element.isDeleted));
    if (selectionChanged) {
      setSelectedElementCount(remainingSelectedIds.length);
      setSelectedElementId(remainingSelectedIds.length === 1 ? remainingSelectedIds[0]! : null);
    }
    if (editingNoteElementId && deletedIds.has(editingNoteElementId)) {
      finishNoteEditing(null);
    }
    emitSnapshot(elements, nextAppState, diagramsRef.current);
    return true;
  }, [
    apiRef,
    diagramsRef,
    editingNoteElementId,
    emitSnapshot,
    finishNoteEditing,
    knownNoteInstanceIdsRef,
    setHasElements,
    setOverlayElements,
    setSceneElements,
    setSelectedElementCount,
    setSelectedElementId,
  ]);

  const removeNoteElementsByNoteIds = useCallback((noteIds: readonly string[]): boolean => {
    const value = apiRef.current;
    if (!value || noteIds.length === 0) return false;
    const noteIdSet = new Set(noteIds);
    const elementIds = new Set<string>();
    for (const element of value.getSceneElementsIncludingDeleted()) {
      if (element.isDeleted) continue;
      const reference = readCanvasNoteReference(element);
      if (reference && noteIdSet.has(reference.noteId)) {
        elementIds.add(element.id);
      }
    }
    return removeElementsLocally(elementIds);
  }, [apiRef, removeElementsLocally]);

  const removeMissingNote = useCallback((elementId: string) => {
    const value = apiRef.current;
    if (!value) return;

    const allElements = value.getSceneElementsIncludingDeleted();
    const target = allElements.find((element) => element.id === elementId && !element.isDeleted);
    const reference = readCanvasNoteReference(target);
    const deleteInstance = onDeleteNoteInstanceRef.current;
    if (!reference || !deleteInstance || pendingNoteDelete.current) {
      removeElementsLocally(new Set([elementId]));
      return;
    }
    pendingNoteDelete.current = true;
    void (async () => {
      try {
        if (onFlushCanvasRef.current) {
          const flushed = await onFlushCanvasRef.current();
          if (!flushed) {
            removeElementsLocally(new Set([elementId]));
            return;
          }
        }
        const currentElements = value.getSceneElementsIncludingDeleted();
        const { elements: nextElements } = applyElementRemovals(currentElements, new Set([elementId]));
        const data = {
          elements: nextElements,
          appState: persistedAppState(value.getAppState()),
          files: {},
          [DIAGRAM_DATA_KEY]: diagramsRef.current,
        };
        const version = readFreshCanvasVersion();
        const result = await deleteInstance(
          workspaceId,
          reference.instanceId,
          { format: "excalidraw", version: 1, data },
          version,
        );
        knownNoteInstanceIdsRef.current.delete(reference.instanceId);
        canvasVersionRef.current = Math.max(version, result.version, getCanvasVersionRef.current?.() ?? 0);
        syncNoteCanvas(result.canvas, nextElements, null);
        finishNoteEditing(null);
      } catch (error) {
        if (isNoteRemovalFallbackError(error)) {
          removeElementsLocally(new Set([elementId]));
          return;
        }
        showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not remove this Note." });
      } finally {
        pendingNoteDelete.current = false;
      }
    })();
  }, [
    apiRef,
    diagramsRef,
    finishNoteEditing,
    knownNoteInstanceIdsRef,
    readFreshCanvasVersion,
    removeElementsLocally,
    showToast,
    syncNoteCanvas,
    workspaceId,
  ]);

  const duplicateSelectedNote = useCallback(() => {
    const value = apiRef.current;
    if (!value || !onCreateNote) return false;
    const selectedIds = Object.entries(value.getAppState().selectedElementIds).filter(([, selected]) => selected).map(([id]) => id);
    const targetId = selectedIds.length === 1 ? selectedIds[0] : (selectedElementCount === 1 ? selectedElementId : null);
    if (!targetId) return false;
    const selected = value.getSceneElementsIncludingDeleted().find((element) => element.id === targetId && !element.isDeleted);
    const reference = readCanvasNoteReference(selected);
    if (!selected || !reference) return false;
    const duplicate = convertToExcalidrawElements([{
      type: "rectangle",
      x: selected.x + 32,
      y: selected.y + 32,
      width: selected.width,
      height: selected.height,
      strokeColor: selected.strokeColor,
      backgroundColor: selected.backgroundColor,
      fillStyle: "solid",
      strokeWidth: selected.strokeWidth,
      roughness: 0,
      roundness: selected.roundness,
      opacity: selected.opacity,
    } as ExcalidrawElementSkeleton])[0] as OrderedExcalidrawElement | undefined;
    if (!duplicate) return false;
    const newNoteId = crypto.randomUUID();
    const instanceId = crypto.randomUUID();
    const duplicateWithReference = newElementWith(duplicate, {
      customData: withCanvasNoteReference(duplicate.customData, {
        noteId: newNoteId,
        instanceId,
        workspaceId,
        ...(reference.heightMode ? { heightMode: reference.heightMode } : {}),
        ...(reference.compact ? { compact: true } : {}),
        ...(reference.expandedHeight ? { expandedHeight: reference.expandedHeight } : {}),
        ...(reference.color ? { color: reference.color } : {}),
      }),
    });
    void (async () => {
      const source = await getNote(reference.noteId);
      if (onFlushCanvasRef.current) {
        const flushed = await onFlushCanvasRef.current();
        if (!flushed) throw new Error("Could not save pending Canvas changes before duplicating this Note.");
      }
      const createNote = onCreateNoteRef.current;
      if (!createNote) throw new Error("Could not duplicate this Note.");
      knownNoteInstanceIdsRef.current.add(instanceId);
      const nextElements = [...value.getSceneElementsIncludingDeleted(), duplicateWithReference] as OrderedExcalidrawElement[];
      const nextData = {
        elements: nextElements,
        appState: persistedAppState(value.getAppState()),
        files: {},
        [DIAGRAM_DATA_KEY]: diagramsRef.current,
      };
      const result = await createNote({
        clientRequestId: crypto.randomUUID(),
        clientNoteId: newNoteId,
        clientInstanceId: instanceId,
        document: source.document,
        elementId: duplicateWithReference.id,
        expectedCanvasVersion: readFreshCanvasVersion(),
        canvas: { format: "excalidraw", version: 1, data: nextData },
        x: duplicateWithReference.x,
        y: duplicateWithReference.y,
        width: duplicateWithReference.width,
        height: duplicateWithReference.height,
        compact: reference.compact === true,
      });
      onSeedNoteRef.current?.(result.note);
      canvasVersionRef.current = Math.max(canvasVersionRef.current, result.canvas.version, getCanvasVersionRef.current?.() ?? 0);
      syncNoteCanvas(result.canvas.canvas, nextElements, duplicateWithReference.id);
    })().catch((error: unknown) => showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not duplicate this Note." }));
    return true;
  }, [apiRef, diagramsRef, knownNoteInstanceIdsRef, onCreateNote, readFreshCanvasVersion, selectedElementCount, selectedElementId, showToast, syncNoteCanvas, workspaceId]);

  const spawnConnectedNote = useCallback(async (source: OrderedExcalidrawElement, target: OrderedExcalidrawElement) => {
    const value = apiRef.current;
    const createNote = onCreateNoteRef.current;
    if (!value || !createNote || !readCanvasNoteReference(source)) return;
    const noteId = crypto.randomUUID();
    const instanceId = crypto.randomUUID();
    // The native connector already created the shape and its bound arrow; the shape becomes a blank Note.
    const noteElement = newElementWith(target, {
      strokeColor: source.strokeColor,
      backgroundColor: source.backgroundColor,
      fillStyle: "solid",
      strokeWidth: source.strokeWidth,
      roughness: 0,
      roundness: source.roundness,
      opacity: source.opacity,
      customData: withCanvasNoteReference(withoutCanvasNoteReference(target.customData), { noteId, instanceId, workspaceId }),
    });
    knownNoteInstanceIdsRef.current.add(instanceId);
    const elements = value.getSceneElementsIncludingDeleted()
      .map((element) => (element.id === target.id ? noteElement : element)) as OrderedExcalidrawElement[];
    const data = { elements, appState: persistedAppState(value.getAppState()), files: {}, [DIAGRAM_DATA_KEY]: diagramsRef.current };
    try {
      const created = await createNote({
        clientRequestId: crypto.randomUUID(),
        clientNoteId: noteId,
        clientInstanceId: instanceId,
        elementId: noteElement.id,
        expectedCanvasVersion: readFreshCanvasVersion(),
        document: emptyNoteDocument(),
        canvas: { format: "excalidraw", version: 1, data },
        x: noteElement.x,
        y: noteElement.y,
        width: noteElement.width,
        height: noteElement.height,
      });
      onSeedNoteRef.current?.(created.note);
      canvasVersionRef.current = Math.max(canvasVersionRef.current, created.canvas.version, getCanvasVersionRef.current?.() ?? 0);
      syncNoteCanvas(created.canvas.canvas, elements, noteElement.id);
      startNoteEditing(noteElement.id, null);
    } catch (error) {
      knownNoteInstanceIdsRef.current.delete(instanceId);
      // Failed create+place leaves neither an orphan Note nor a dangling shape or connector (X3).
      const removedIds = new Set<string>();
      const markedDeleted = value.getSceneElementsIncludingDeleted().map((element) => {
        const bound = element.id === target.id
          || ("startBinding" in element && element.startBinding?.elementId === target.id)
          || ("endBinding" in element && element.endBinding?.elementId === target.id);
        if (!bound) return element;
        removedIds.add(element.id);
        return newElementWith(element, { isDeleted: true, boundElements: null });
      }) as OrderedExcalidrawElement[];
      const cleaned = pruneBoundElements(
        markedDeleted,
        removedIds,
        (element, patch) => newElementWith(element, patch),
      ) as OrderedExcalidrawElement[];
      syncNoteCanvas({ format: "excalidraw", version: 1, data: { elements: cleaned } }, cleaned, source.id, { broadcast: false });
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not create the connected Note." });
    }
  }, [apiRef, diagramsRef, knownNoteInstanceIdsRef, readFreshCanvasVersion, showToast, startNoteEditing, syncNoteCanvas, workspaceId]);

  const insertNote = useCallback(async (
    linkedNoteId?: string,
    options?: { position?: { x: number; y: number }; document?: NoteDocument; autoEdit?: boolean },
  ) => {
    const value = apiRef.current;
    if (!value || !onCreateNote) return;
    if (onFlushCanvasRef.current) {
      const flushed = await onFlushCanvasRef.current();
      if (!flushed) {
        showToast({ kind: "error", message: "Could not save pending Canvas changes before creating this Note." });
        return;
      }
    }
    const state = value.getAppState();
    const bounds = surfaceRef.current?.getBoundingClientRect();
    const width = 320;
    const height = NOTE_CARD_MIN_HEIGHT;
    const existingElements = value.getSceneElementsIncludingDeleted();
    const placement = options?.position
      ? { x: options.position.x - width / 2, y: options.position.y - 36 }
      : notePlacement({
        viewportWidth: bounds?.width ?? 900,
        viewportHeight: bounds?.height ?? 600,
        zoom: state.zoom.value,
        scrollX: state.scrollX,
        scrollY: state.scrollY,
        width,
        height,
        occupied: existingElements,
      });
    const noteId = linkedNoteId ?? crypto.randomUUID();
    const instanceId = crypto.randomUUID();
    const skeleton: ExcalidrawElementSkeleton = {
      type: "rectangle",
      x: placement.x,
      y: placement.y,
      width,
      height,
      strokeColor: dark ? "#68707a" : "#b8bec7",
      backgroundColor: dark ? "#25282d" : "#ffffff",
      fillStyle: "solid",
      strokeWidth: 1,
      roughness: 0,
      roundness: { type: 3 },
      opacity: 0,
    };
    const converted = convertToExcalidrawElements([skeleton]) as OrderedExcalidrawElement[];
    const provisional = converted[0];
    if (!provisional) return;
    const liveFrames = existingElements.filter((el) => !el.isDeleted && isFrameElement(el));
    const containingFrame = options?.position ? findDeepestContainingFrame(provisional, liveFrames) : null;
    const noteElement = newElementWith(provisional, {
      ...(containingFrame ? { frameId: containingFrame.id } : {}),
      customData: withCanvasNoteReference(provisional.customData, { noteId, instanceId, workspaceId }),
    });
    knownNoteInstanceIdsRef.current.add(instanceId);
    let elements = [...existingElements, noteElement] as OrderedExcalidrawElement[];
    if (containingFrame) {
      const growthUpdates = computeAutoGrownSectionUpdates(elements, [noteElement.id], 28);
      if (growthUpdates.size > 0) {
        elements = elements.map((el) => {
          const nextBounds = growthUpdates.get(el.id);
          return nextBounds ? newElementWith(el, nextBounds) : el;
        }) as OrderedExcalidrawElement[];
      }
    }
    const data = {
      elements,
      appState: persistedAppState(state),
      files: {},
      [DIAGRAM_DATA_KEY]: diagramsRef.current,
    };
    try {
      const created = await onCreateNote({
        clientRequestId: crypto.randomUUID(),
        clientNoteId: noteId,
        clientInstanceId: instanceId,
        elementId: noteElement.id,
        expectedCanvasVersion: readFreshCanvasVersion(),
        ...(linkedNoteId ? { existingNoteId: linkedNoteId } : { document: options?.document ?? emptyNoteDocument() }),
        canvas: { format: "excalidraw", version: 1, data },
        x: placement.x,
        y: placement.y,
        width,
        height,
      });
      onSeedNoteRef.current?.(created.note);
      canvasVersionRef.current = Math.max(canvasVersionRef.current, created.canvas.version, getCanvasVersionRef.current?.() ?? 0);
      syncNoteCanvas(created.canvas.canvas, elements, noteElement.id, {
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      const shouldEdit = options?.autoEdit ?? !linkedNoteId;
      if (shouldEdit) startNoteEditing(noteElement.id, null);
    } catch (error) {
      knownNoteInstanceIdsRef.current.delete(instanceId);
      showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not create this Note." });
    }
  }, [apiRef, dark, diagramsRef, knownNoteInstanceIdsRef, onCreateNote, readFreshCanvasVersion, showToast, startNoteEditing, surfaceRef, syncNoteCanvas, workspaceId]);

  const insertNoteAt = useCallback(async (sceneX: number, sceneY: number) => {
    await insertNote(undefined, { position: { x: sceneX, y: sceneY } });
  }, [insertNote]);

  const placeLinkedNote = useCallback(async (
    noteId: string,
    options?: { clientPoint?: { x: number; y: number }; allowDuplicate?: boolean },
  ) => {
    if (!options?.allowDuplicate && apiRef.current) {
      const existing = apiRef.current.getSceneElements().find(
        (candidate) => !candidate.isDeleted && readCanvasNoteReference(candidate)?.noteId === noteId,
      );
      if (existing) {
        onFocusNote?.(noteId);
        return;
      }
    }
    if (options?.clientPoint && apiRef.current && surfaceRef.current) {
      const rect = surfaceRef.current.getBoundingClientRect();
      const appState = apiRef.current.getAppState();
      const sceneX = (options.clientPoint.x - rect.left) / appState.zoom.value - appState.scrollX;
      const sceneY = (options.clientPoint.y - rect.top) / appState.zoom.value - appState.scrollY;
      await insertNote(noteId, { position: { x: sceneX, y: sceneY } });
      return;
    }
    await insertNote(noteId);
  }, [apiRef, insertNote, onFocusNote, surfaceRef]);

  const pendingAutoResizesRef = useRef(new Map<string, number>());
  const autoResizeRafRef = useRef<number | null>(null);

  const flushPendingAutoResizes = useCallback(() => {
    autoResizeRafRef.current = null;
    const pending = pendingAutoResizesRef.current;
    if (pending.size === 0) return;
    const updates = new Map(pending);
    pending.clear();

    const value = apiRef.current;
    if (!value) return;
    const allElements = value.getSceneElementsIncludingDeleted();
    const resizedIds: string[] = [];
    const targetHeights = new Map<string, number>();

    for (const element of allElements) {
      if (element.isDeleted) continue;
      const requestedHeight = updates.get(element.id);
      if (requestedHeight === undefined || !Number.isFinite(requestedHeight)) continue;
      const reference = readCanvasNoteReference(element);
      if (!reference || reference.compact || reference.heightMode === "fixed") continue;
      const nextHeight = clampNoteAutoHeight(requestedHeight);
      if (!noteHeightChanged(element.height, nextHeight)) continue;
      expectedAutoFitHeightRef.current.set(element.id, nextHeight);
      targetHeights.set(element.id, nextHeight);
      resizedIds.push(element.id);
    }

    if (resizedIds.length === 0) return;

    let elements = allElements.map((element) => {
      const nextHeight = targetHeights.get(element.id);
      return nextHeight !== undefined ? newElementWith(element, { height: nextHeight }) : element;
    }) as OrderedExcalidrawElement[];
    const growthUpdates = computeAutoGrownSectionUpdates(elements, resizedIds, 28);
    if (growthUpdates.size > 0) {
      elements = elements.map((element) => {
        const nextBounds = growthUpdates.get(element.id);
        return nextBounds ? newElementWith(element, nextBounds) : element;
      }) as OrderedExcalidrawElement[];
    }
    // Automatic height fitting (and section auto-grow) never adds an Undo step (B9b).
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    setSceneElements(elements);
  }, [apiRef, expectedAutoFitHeightRef, setSceneElements]);

  useEffect(() => () => {
    if (autoResizeRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(autoResizeRafRef.current);
      autoResizeRafRef.current = null;
    }
    pendingAutoResizesRef.current.clear();
  }, []);

  const applyNoteHeight = useCallback((elementId: string, height: number, forceAuto: boolean) => {
    const value = apiRef.current;
    if (!value || !Number.isFinite(height)) return;
    pendingAutoResizesRef.current.delete(elementId);
    const current = value.getSceneElementsIncludingDeleted().find((element) => element.id === elementId && !element.isDeleted);
    const reference = readCanvasNoteReference(current);
    if (!current || !reference || reference.compact) return;
    if (!forceAuto && reference.heightMode === "fixed") return;
    const nextHeight = clampNoteAutoHeight(height);
    const nextReference: CanvasNoteReference = forceAuto && reference.heightMode === "fixed"
      ? { ...reference, heightMode: "auto" }
      : reference;
    if (!noteHeightChanged(current.height, nextHeight) && nextReference === reference) return;
    expectedAutoFitHeightRef.current.set(elementId, nextHeight);
    let elements = value.getSceneElementsIncludingDeleted().map((element) => (
      element.id === elementId
        ? newElementWith(element, {
          height: nextHeight,
          ...(nextReference !== reference ? { customData: withCanvasNoteReference(element.customData, nextReference) } : {}),
        })
        : element
    )) as OrderedExcalidrawElement[];
    const growthUpdates = computeAutoGrownSectionUpdates(elements, [elementId], 28);
    if (growthUpdates.size > 0) {
      elements = elements.map((element) => {
        const nextBounds = growthUpdates.get(element.id);
        return nextBounds ? newElementWith(element, nextBounds) : element;
      }) as OrderedExcalidrawElement[];
    }
    // Automatic height fitting (and section auto-grow) never adds an Undo step (B9b).
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    setSceneElements(elements);
    if (forceAuto) {
      emitSnapshot(elements, value.getAppState(), diagramsRef.current);
    }
  }, [apiRef, diagramsRef, emitSnapshot, expectedAutoFitHeightRef, setSceneElements]);

  const moveNote = useCallback((elementId: string, x: number, y: number, commit: boolean) => {
    const value = apiRef.current;
    if (!value || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const elements = value.getSceneElementsIncludingDeleted().map((element) => (
      element.id === elementId && !element.isDeleted
        ? newElementWith(element, { x, y })
        : element
    )) as OrderedExcalidrawElement[];
    value.updateScene({
      elements,
      captureUpdate: commit ? CaptureUpdateAction.IMMEDIATELY : CaptureUpdateAction.NEVER,
    });
    setSceneElements(elements);
    if (commit) {
      emitSnapshot(elements, value.getAppState(), diagramsRef.current);
      onNoteMoved?.(elementId);
    }
  }, [apiRef, diagramsRef, emitSnapshot, onNoteMoved, setSceneElements]);

  const resizeNote = useCallback((elementId: string, height: number) => {
    if (!Number.isFinite(height)) return;
    if (typeof requestAnimationFrame !== "function") {
      applyNoteHeight(elementId, height, false);
      return;
    }
    pendingAutoResizesRef.current.set(elementId, height);
    if (autoResizeRafRef.current === null) {
      autoResizeRafRef.current = requestAnimationFrame(flushPendingAutoResizes);
    }
  }, [applyNoteHeight, flushPendingAutoResizes]);

  const fitNoteContent = useCallback((elementId: string) => {
    const contentNode = surfaceRef.current?.querySelector<HTMLElement>(
      `[data-note-element="${CSS.escape(elementId)}"] .notespace-note-content`,
    );
    const measured = contentNode ? Math.max(NOTE_CARD_MIN_HEIGHT, Math.ceil(contentNode.scrollHeight + 6)) : NOTE_CARD_MIN_HEIGHT;
    applyNoteHeight(elementId, measured, true);
  }, [applyNoteHeight, surfaceRef]);

  const toggleFoldNote = useCallback((elementId: string, reference: CanvasNoteReference) => {
    if (editingNoteElementId === elementId) finishNoteEditing(null);
    const value = apiRef.current;
    if (!value) return;
    const nextCompact = reference.compact !== true;
    const elements = value.getSceneElementsIncludingDeleted().map((element) => {
      if (element.id !== elementId || element.isDeleted) return element;
      const next = foldedTargetPatch(element, reference, nextCompact);
      expectedAutoFitHeightRef.current.set(elementId, next.height);
      return newElementWith(element, {
        height: next.height,
        customData: withCanvasNoteReference(element.customData, next.reference),
      });
    }) as OrderedExcalidrawElement[];
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(elements);
    setOverlayElements(codeOverlayElements(elements));
  }, [apiRef, editingNoteElementId, expectedAutoFitHeightRef, finishNoteEditing, setOverlayElements, setSceneElements]);

  const toggleFoldSelectedNotes = useCallback(() => {
    const value = apiRef.current;
    if (!value) return false;
    const selectedIds = Object.entries(value.getAppState().selectedElementIds).filter(([, selected]) => selected).map(([id]) => id);
    const targetIds = selectedIds.length > 0 ? selectedIds : (selectedElementCount === 1 && selectedElementId ? [selectedElementId] : []);
    if (targetIds.length === 0) return false;
    const targetIdSet = new Set(targetIds);
    const allElements = value.getSceneElementsIncludingDeleted();
    const selectedNotes = allElements.flatMap((element) => {
      if (!targetIdSet.has(element.id) || element.isDeleted) return [];
      const reference = readCanvasNoteReference(element);
      return reference ? [{ element, reference }] : [];
    });
    if (selectedNotes.length === 0) return false;
    const nextCompact = selectedNotes.some(({ reference }) => reference.compact !== true);
    if (editingNoteElementId && targetIdSet.has(editingNoteElementId)) finishNoteEditing(null);
    const elements = allElements.map((element) => {
      if (!targetIdSet.has(element.id) || element.isDeleted) return element;
      const reference = readCanvasNoteReference(element);
      if (!reference) return element;
      const next = foldedTargetPatch(element, reference, nextCompact);
      expectedAutoFitHeightRef.current.set(element.id, next.height);
      return newElementWith(element, {
        height: next.height,
        customData: withCanvasNoteReference(element.customData, next.reference),
      });
    }) as OrderedExcalidrawElement[];
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(elements);
    setOverlayElements(codeOverlayElements(elements));
    return true;
  }, [apiRef, editingNoteElementId, expectedAutoFitHeightRef, finishNoteEditing, selectedElementCount, selectedElementId, setOverlayElements, setSceneElements]);

  const setNotesFolded = useCallback((elementIds: readonly string[], compact: boolean) => {
    if (elementIds.length === 0) return;
    const value = apiRef.current;
    if (!value) return;
    const idSet = new Set(elementIds);
    if (editingNoteElementId && idSet.has(editingNoteElementId)) finishNoteEditing(null);
    const elements = value.getSceneElementsIncludingDeleted().map((element) => {
      if (!idSet.has(element.id) || element.isDeleted) return element;
      const reference = readCanvasNoteReference(element);
      if (!reference) return element;
      const next = foldedTargetPatch(element, reference, compact);
      expectedAutoFitHeightRef.current.set(element.id, next.height);
      return newElementWith(element, {
        height: next.height,
        customData: withCanvasNoteReference(element.customData, next.reference),
      });
    }) as OrderedExcalidrawElement[];
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(elements);
    setOverlayElements(codeOverlayElements(elements));
    emitSnapshot(elements, value.getAppState(), diagramsRef.current);
  }, [apiRef, diagramsRef, editingNoteElementId, emitSnapshot, expectedAutoFitHeightRef, finishNoteEditing, setOverlayElements, setSceneElements]);

  const setNoteColor = useCallback((elementId: string, color: NoteCardColor) => {
    const value = apiRef.current;
    if (!value) return;
    const elements = value.getSceneElementsIncludingDeleted().map((element) => {
      if (element.id !== elementId || element.isDeleted) return element;
      const reference = readCanvasNoteReference(element);
      if (!reference) return element;
      const rest = { ...reference };
      delete rest.color;
      const nextReference: CanvasNoteReference = color === "default" ? rest : { ...rest, color };
      return newElementWith(element, {
        customData: withCanvasNoteReference(element.customData, nextReference),
      });
    }) as OrderedExcalidrawElement[];
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(elements);
  }, [apiRef, setSceneElements]);

  const setNotesColor = useCallback((elementIds: readonly string[], color: NoteCardColor) => {
    if (elementIds.length === 0) return;
    const value = apiRef.current;
    if (!value) return;
    const idSet = new Set(elementIds);
    const elements = value.getSceneElementsIncludingDeleted().map((element) => {
      if (!idSet.has(element.id) || element.isDeleted) return element;
      const reference = readCanvasNoteReference(element);
      if (!reference) return element;
      const rest = { ...reference };
      delete rest.color;
      const nextReference: CanvasNoteReference = color === "default" ? rest : { ...rest, color };
      return newElementWith(element, {
        customData: withCanvasNoteReference(element.customData, nextReference),
      });
    }) as OrderedExcalidrawElement[];
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(elements);
    emitSnapshot(elements, value.getAppState(), diagramsRef.current);
  }, [apiRef, diagramsRef, emitSnapshot, setSceneElements]);

  const setNoteShape = useCallback((elementId: string, shape: NoteCardShape) => {
    const value = apiRef.current;
    if (!value) return;
    const elements = value.getSceneElementsIncludingDeleted().map((element) => {
      if (element.id !== elementId || element.isDeleted) return element;
      const reference = readCanvasNoteReference(element);
      if (!reference) return element;
      const rest = { ...reference };
      delete rest.shape;
      // Rounded is the default, so it is stored as the absence of a shape.
      const nextReference: CanvasNoteReference = shape === "rounded" ? rest : { ...rest, shape };
      return newElementWith(element, {
        customData: withCanvasNoteReference(element.customData, nextReference),
      });
    }) as OrderedExcalidrawElement[];
    value.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(elements);
  }, [apiRef, setSceneElements]);

  const resolveNativeNoteCopies = useCallback((
    elements: readonly OrderedExcalidrawElement[],
    state: AppState,
    pendingCopies: readonly PendingNoteCopy[],
  ) => {
    const value = apiRef.current;
    if (!value || !onCreateNote || pendingNoteCopies.current) return;
    const plans = pendingCopies.flatMap(({ elementId, mode }) => {
      const reference = readCanvasNoteReference(elements.find((element) => element.id === elementId));
      if (!reference) return [];
      const noteId = mode === "link" ? reference.noteId : crypto.randomUUID();
      return [{
        elementId,
        mode,
        sourceNoteId: reference.noteId,
        reference,
        noteId,
        instanceId: crypto.randomUUID(),
      }];
    });
    if (!plans.length) return;
    pendingNoteCopies.current = true;
    void (async () => {
      let base: readonly OrderedExcalidrawElement[] = elements;
      let latest: Snapshot | null = null;
      let remaining = plans;
      try {
        await noteFlushRef.current();
        if (onFlushCanvasRef.current) {
          const flushed = await onFlushCanvasRef.current();
          if (!flushed) throw new Error("Could not save pending Canvas changes before pasting this Note.");
        }
        let version = readFreshCanvasVersion();
        for (const plan of plans) {
          const sourceDocument = plan.mode === "duplicate" ? (await getNote(plan.sourceNoteId)).document : undefined;
          const rewritten = base.map((element) => element.id === plan.elementId
            ? newElementWith(element, {
              customData: withCanvasNoteReference(element.customData, {
                ...plan.reference,
                noteId: plan.noteId,
                instanceId: plan.instanceId,
                workspaceId,
              }),
            })
            : element) as OrderedExcalidrawElement[];
          const copy = rewritten.find((element) => element.id === plan.elementId);
          if (!copy) throw new Error("Could not place this pasted Note.");
          knownNoteInstanceIdsRef.current.add(plan.instanceId);
          const created = await onCreateNote({
            clientRequestId: crypto.randomUUID(),
            clientNoteId: plan.noteId,
            clientInstanceId: plan.instanceId,
            elementId: copy.id,
            expectedCanvasVersion: version,
            ...(plan.mode === "link"
              ? { existingNoteId: plan.sourceNoteId }
              : { document: sourceDocument ?? emptyNoteDocument() }),
            canvas: { format: "excalidraw", version: 1, data: { elements: rewritten, appState: persistedAppState(state), files: {}, [DIAGRAM_DATA_KEY]: diagramsRef.current } },
            x: copy.x,
            y: copy.y,
            width: copy.width,
            height: copy.height,
            compact: plan.reference.compact === true,
          });
          version = Math.max(version, created.canvas.version, getCanvasVersionRef.current?.() ?? 0);
          canvasVersionRef.current = version;
          latest = created.canvas.canvas;
          const saved = (created.canvas.canvas.data as { elements?: OrderedExcalidrawElement[] }).elements;
          base = Array.isArray(saved) ? saved : rewritten;
          remaining = remaining.slice(1);
        }
        if (latest) syncNoteCanvas(latest, base);
      } catch (error) {
        const failed = new Set(remaining.map((plan) => plan.elementId));
        for (const plan of remaining) {
          knownNoteInstanceIdsRef.current.delete(plan.instanceId);
        }
        const cleaned = base.map((element) => failed.has(element.id) ? newElementWith(element, { isDeleted: true }) : element) as OrderedExcalidrawElement[];
        syncNoteCanvas({ format: "excalidraw", version: 1, data: { elements: cleaned } }, cleaned, undefined, { broadcast: false });
        showToast({ kind: "error", message: error instanceof Error ? error.message : "Could not paste this Note." });
      } finally {
        pendingNoteCopies.current = false;
      }
    })();
  }, [apiRef, diagramsRef, knownNoteInstanceIdsRef, onCreateNote, readFreshCanvasVersion, showToast, syncNoteCanvas, workspaceId]);

  const registerNoteFlush = useCallback((flush: () => Promise<void>) => {
    noteFlushRef.current = flush;
    return () => {
      if (noteFlushRef.current === flush) noteFlushRef.current = async () => {};
    };
  }, []);

  const flushNotes = useCallback(async () => {
    await noteFlushRef.current();
  }, []);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const handleNoteWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".notespace-note-ui, [role='dialog'], [role='menu'], [role='listbox'], [data-canvas-code-block], [data-note-editing='true']")) return;
      const cards = surface.querySelectorAll<HTMLElement>("[data-note-element]");
      for (let index = cards.length - 1; index >= 0; index -= 1) {
        const card = cards[index];
        if (!card) continue;
        const rect = card.getBoundingClientRect();
        if (
          event.clientX < rect.left
          || event.clientX > rect.right
          || event.clientY < rect.top
          || event.clientY > rect.bottom
        ) {
          continue;
        }
        const scroller = card.querySelector<HTMLElement>("[data-note-scroll]");
        if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) {
          const lineScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
          const zoomScale = rect.height > 0 && card.offsetHeight > 0
            ? Math.max(0.25, Math.min(4, rect.height / card.offsetHeight))
            : 1;
          scroller.scrollTop += (event.deltaY * lineScale) / zoomScale;
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
        }
        break;
      }
    };
    surface.addEventListener("wheel", handleNoteWheel, { capture: true, passive: false });
    return () => surface.removeEventListener("wheel", handleNoteWheel, true);
  }, [surfaceRef]);

  useEffect(() => {
    const onNoteShortcut = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      if (!isFocusedInCanvasSurface(event.target)) return;
      const target = event.target;
      if (
        (target instanceof Element && target.closest("input, textarea, select, button, a, [contenteditable=\"true\"], [role=\"dialog\"], [role=\"toolbar\"], [role=\"menu\"], [role=\"listbox\"]"))
        || canvasOverlayInteractionActive
        || viewModeEnabled
      ) return;
      const state = apiRef.current?.getAppState() as (AppState & { editingLinearElement?: unknown }) | undefined;
      if (state?.editingTextElement || state?.editingLinearElement || state?.openDialog) return;

      // Ctrl/Cmd + Alt + Enter: fold/unfold selected Note card(s) (canonical listener)
      if ((event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey && event.key === "Enter") {
        if (toggleFoldSelectedNotes()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;

      // Delete / Backspace: remove selected Note instance(s) cleanly with Undo toast
      if ((event.key === "Delete" || event.key === "Backspace") && !editingNoteElementId) {
        if (deleteSelectedNote()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      if (event.key === "Enter" && selectedElementCount === 1 && selectedElementId && !editingNoteElementId) {
        const selected = apiRef.current?.getSceneElementsIncludingDeleted().find(
          (element) => element.id === selectedElementId && !element.isDeleted,
        );
        if (readCanvasNoteReference(selected)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          startNoteEditing(selectedElementId, null);
          return;
        }
      }

      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        event.stopImmediatePropagation();
        void insertNote();
      }
    };
    window.addEventListener("keydown", onNoteShortcut, true);
    return () => window.removeEventListener("keydown", onNoteShortcut, true);
  }, [
    apiRef,
    canvasOverlayInteractionActive,
    deleteSelectedNote,
    editingNoteElementId,
    insertNote,
    selectedElementCount,
    selectedElementId,
    startNoteEditing,
    toggleFoldSelectedNotes,
    viewModeEnabled,
  ]);

  return {
    noteActivationPoint,
    startNoteEditing,
    finishNoteEditing,
    insertNote,
    insertNoteAt,
    spawnConnectedNote,
    placeLinkedNote,
    deleteSelectedNote,
    removeNotesByElementIds,
    removeNoteElementsByNoteIds,
    restoreRemovedNotes,
    removeMissingNote,
    duplicateSelectedNote,
    toggleFoldNote,
    toggleFoldSelectedNotes,
    setNotesFolded,
    setNoteColor,
    setNotesColor,
    setNoteShape,
    fitNoteContent,
    resizeNote,
    moveNote,
    resolveNativeNoteCopies,
    registerNoteFlush,
    flushNotes,
  };
}
