import {
  CaptureUpdateAction,
  getCommonBounds,
  newElementWith,
  reconcileElements,
  sceneCoordsToViewportCoords,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import type { Snapshot } from "../../../../entities/workspace";
import {
  collectKnownNoteInstanceIds,
  detectUnregisteredNoteCopies,
  type PendingNoteCopy,
} from "../../../../entities/note";
import {
  NATIVE_MINDMAP_STORAGE_KEY,
  migrateLegacyExcalidrawMindmaps,
  parseNativeMindmaps,
  type NativeMindmap,
} from "../../../mindmap";
import type { CanvasContextualAnchor } from "../../chrome/CanvasBottomChrome";
import {
  DIAGRAM_DATA_KEY,
  emptyDiagramSelection,
  readStructuredDiagrams,
  selectionForElements,
  syncDiagramsFromElements,
  type DiagramSelection,
  type StructuredDiagram,
} from "../../objects/diagram/model/diagram";
import { captureConnectionSnapshot, syncConnections, type ConnectionSnapshot } from "../../objects/connection/model/connection-sync";
import { isDiagramNodeRenderGroupId } from "../../objects/diagram/palette/eraser-icons";
import { pruneBoundElements, releaseArrowBindings } from "../../objects/note-card/model/note-connectors";
import type { CanvasController } from "../state/canvas-controller";
import { CANVAS_RESIZE_ADAPTERS } from "../state/canvas-object-registry";
import {
  captureObjectGeometryMap,
  codeOverlayElements,
  deriveCanvasElementState,
  elementsVersionKey,
  persistedAppState,
  sameElementVersions,
  sceneSignature,
} from "../state/canvas-scene-state";
import { excalidrawConnectionRouter } from "./connection-router";
import { mergeDiagramHistory, mergeDiagramSets } from "../model/canvas-state";
import { useCanvasPeerChannel } from "../sync/use-canvas-peer-channel";

export function stripMigratedMindmapElements(
  elements: readonly OrderedExcalidrawElement[],
  migratedElementIds: ReadonlySet<string>,
): OrderedExcalidrawElement[] {
  if (migratedElementIds.size === 0) return [...elements];
  let surviving = elements.filter((element) => !migratedElementIds.has(element.id));
  for (const removedId of migratedElementIds) {
    surviving = releaseArrowBindings(
      surviving,
      removedId,
      (element, patch) => ("startBinding" in element ? newElementWith(element, patch) : element),
    ) as OrderedExcalidrawElement[];
  }
  return pruneBoundElements(
    surviving,
    migratedElementIds,
    (element, patch) => newElementWith(element, patch),
  ) as OrderedExcalidrawElement[];
}

function mergeNativeMindmaps(
  local: readonly NativeMindmap[],
  remote: readonly NativeMindmap[],
): NativeMindmap[] {
  const merged = new Map<string, NativeMindmap>();
  for (const mindmap of local) {
    merged.set(mindmap.id, mindmap);
  }
  for (const mindmap of remote) {
    const existing = merged.get(mindmap.id);
    if (!existing) {
      merged.set(mindmap.id, mindmap);
      continue;
    }
    const existingUpdatedAt = existing.updatedAt ?? 0;
    const remoteUpdatedAt = mindmap.updatedAt ?? 0;
    if (remoteUpdatedAt >= existingUpdatedAt) {
      merged.set(mindmap.id, mindmap);
    }
  }
  return Array.from(merged.values());
}

type CanvasInteractionState = AppState & {
  selectedElementsAreBeingDragged?: boolean;
  draggingElement?: unknown;
  newElement?: unknown;
  isResizing?: boolean;
  isRotating?: boolean;
  resizingElement?: unknown;
  selectedLinearElement?: { isEditing?: boolean } | null;
};

function isCanvasDragOrResizeGesture(state: AppState) {
  const interaction = state as CanvasInteractionState;
  return Boolean(
    interaction.selectedElementsAreBeingDragged
    || interaction.draggingElement
    || interaction.newElement
    || interaction.isResizing
    || interaction.isRotating
    || interaction.resizingElement,
  );
}

function isCanvasObjectManipulating(state: AppState) {
  const interaction = state as CanvasInteractionState;
  return Boolean(
    isCanvasDragOrResizeGesture(state)
    || interaction.selectedLinearElement?.isEditing
    || state.editingTextElement,
  );
}

type SceneSelectionBounds = readonly [number, number, number, number];

function projectSelectionBoundsToAnchor(
  bounds: SceneSelectionBounds | null,
  state: AppState,
): CanvasContextualAnchor | null {
  if (!bounds) return null;
  const [minX, minY, maxX, maxY] = bounds;
  const topLeft = sceneCoordsToViewportCoords({ sceneX: minX, sceneY: minY }, state);
  const bottomRight = sceneCoordsToViewportCoords({ sceneX: maxX, sceneY: maxY }, state);
  return {
    left: Math.min(topLeft.x, bottomRight.x),
    top: Math.min(topLeft.y, bottomRight.y),
    right: Math.max(topLeft.x, bottomRight.x),
    bottom: Math.max(topLeft.y, bottomRight.y),
  };
}

function computeSelectedElementsMetrics(
  elements: readonly OrderedExcalidrawElement[],
  selectedElementIds: AppState["selectedElementIds"],
): { bounds: SceneSelectionBounds | null; versionsKey: string } {
  const selected: OrderedExcalidrawElement[] = [];
  const versionParts: string[] = [];
  for (let i = 0; i < elements.length; i += 1) {
    const element = elements[i]!;
    if (!selectedElementIds[element.id]) continue;
    versionParts.push(`${element.id}:${element.version}`);
    if (!element.isDeleted) selected.push(element);
  }
  return {
    bounds: selected.length > 0 ? getCommonBounds(selected) : null,
    versionsKey: versionParts.join("|"),
  };
}

export function useCanvasExcalidrawBridge({
  controller,
  initial,
  workspaceId,
  canvasApi,
  setCanvasApi,
  apiRef,
  surfaceRef,
  lastContextPointRef,
  codeGeometryRef,
  expectedAutoFitHeightRef,
  knownNoteInstanceIdsRef,
  lastRef,
  lastExternalSceneRef,
  diagramsRef,
  diagramHistoryRef,
  mindmapsRef,
  pendingInitialMigrationRef,
  nativeNoteCopiesRef,
  updateDiagramState,
  updateDiagramSelection,
  updateMindmapState,
  setLastDiagramId,
  syncFlowchartSelection,
  restoreLocalFiles,
  persistCanvasFiles,
  reportCanvasAssetError,
  onCanvasHistoryCommit,
  onChange,
}: {
  controller: CanvasController;
  initial: Snapshot;
  workspaceId: string;
  canvasApi: ExcalidrawImperativeAPI | null;
  setCanvasApi: (api: ExcalidrawImperativeAPI | null) => void;
  apiRef: MutableRefObject<ExcalidrawImperativeAPI | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
  lastContextPointRef: MutableRefObject<{ x: number; y: number } | null>;
  codeGeometryRef: MutableRefObject<ReturnType<typeof captureObjectGeometryMap>>;
  expectedAutoFitHeightRef: MutableRefObject<Map<string, number>>;
  knownNoteInstanceIdsRef: MutableRefObject<Set<string>>;
  lastRef: MutableRefObject<string>;
  lastExternalSceneRef: MutableRefObject<string>;
  diagramsRef: MutableRefObject<StructuredDiagram[]>;
  diagramHistoryRef: MutableRefObject<StructuredDiagram[]>;
  mindmapsRef: MutableRefObject<NativeMindmap[]>;
  pendingInitialMigrationRef?: MutableRefObject<boolean>;
  nativeNoteCopiesRef: MutableRefObject<((elements: readonly OrderedExcalidrawElement[], state: AppState, pendingCopies: readonly PendingNoteCopy[]) => void) | null>;
  updateDiagramState: (next: StructuredDiagram[]) => void;
  updateDiagramSelection: (next: DiagramSelection) => void;
  updateMindmapState: (next: NativeMindmap[]) => void;
  setLastDiagramId: (id: string | null) => void;
  syncFlowchartSelection: (elements: readonly OrderedExcalidrawElement[], state: AppState, selectedIds: readonly string[], singleNodeId: string | null) => void;
  restoreLocalFiles: (api: ExcalidrawImperativeAPI) => Promise<void>;
  persistCanvasFiles: (files: BinaryFiles, referencedFileIds: string[]) => void;
  reportCanvasAssetError: (message: string) => void;
  onCanvasHistoryCommit?: () => void;
  onChange: (snapshot: Snapshot) => void;
}) {
  const wasManipulatingRef = useRef(false);
  const pendingDirtyAfterManipulationRef = useRef(false);
  const lastStableElementsRef = useRef<readonly OrderedExcalidrawElement[]>([]);
  const preManipulationElementsRef = useRef<readonly OrderedExcalidrawElement[] | null>(null);
  const cancelledManipulationSnapshotRef = useRef<readonly OrderedExcalidrawElement[] | null>(null);
  const connectionSnapshotRef = useRef<ConnectionSnapshot | null>(null);
  const lastCheckedElementsKeyRef = useRef<string>("");
  const lastSceneElementsKeyRef = useRef<string>("");
  const lastOverlayElementsKeyRef = useRef<string>("");
  const lastPersistedAppStateKeyRef = useRef<string>("");
  const lastSerializedDiagramsRef = useRef<StructuredDiagram[] | null>(null);
  const lastSerializedMindmapsRef = useRef<NativeMindmap[] | null>(null);
  const lastFilesRef = useRef<BinaryFiles | null>(null);
  const lastSelectionKeyRef = useRef<string>("");
  const selectionMetricsCacheRef = useRef<{
    elementsKey: string;
    selectionKey: string;
    bounds: SceneSelectionBounds | null;
    versionsKey: string;
  }>({
    elementsKey: "",
    selectionKey: "",
    bounds: null,
    versionsKey: "",
  });
  const onCanvasHistoryCommitRef = useRef(onCanvasHistoryCommit);
  onCanvasHistoryCommitRef.current = onCanvasHistoryCommit;

  useEffect(() => {
    if (!canvasApi) return;
    controller.setScene({
      nativeContextMenuOpen: Boolean(canvasApi.getAppState().contextMenu),
      viewModeEnabled: canvasApi.getAppState().viewModeEnabled,
    });
    const unsubscribeMenu = canvasApi.onStateChange("contextMenu", (menu) => {
      if (menu) {
        const selectedIds = Object.entries(canvasApi.getAppState().selectedElementIds)
          .filter(([, selected]) => selected)
          .map(([id]) => id);
        const rect = surfaceRef.current?.getBoundingClientRect();
        const point = lastContextPointRef.current ?? {
          x: (rect?.left ?? 0) + menu.left,
          y: (rect?.top ?? 0) + menu.top,
        };
        canvasApi.updateScene({ appState: { contextMenu: null }, captureUpdate: CaptureUpdateAction.NEVER });
        controller.setScene({ nativeContextMenuOpen: false });
        controller.setSelection({
          selectedElementCount: selectedIds.length,
          selectedElementId: selectedIds.length === 1 ? selectedIds[0]! : null,
        });
        controller.openContextMenu(point);
        return;
      }
      controller.setScene({ nativeContextMenuOpen: false });
    });
    const unsubscribeView = canvasApi.onStateChange("viewModeEnabled", (viewModeEnabled) => {
      controller.setScene({ viewModeEnabled });
    });
    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const appState = canvasApi.getAppState();
      if (appState.contextMenu) {
        event.preventDefault();
        event.stopImmediatePropagation();
        canvasApi.updateScene({ appState: { contextMenu: null }, captureUpdate: CaptureUpdateAction.NEVER });
        surfaceRef.current?.querySelector<HTMLElement>(".excalidraw")?.focus({ preventScroll: true });
        return;
      }
      // Escape during an active drag/resize/draw gesture cancels it and restores pre-manipulation elements without a DB write.
      if (
        wasManipulatingRef.current
        && preManipulationElementsRef.current
        && isCanvasDragOrResizeGesture(appState)
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const restored = preManipulationElementsRef.current;
        cancelledManipulationSnapshotRef.current = restored;
        pendingDirtyAfterManipulationRef.current = false;
        wasManipulatingRef.current = false;
        preManipulationElementsRef.current = null;
        codeGeometryRef.current = captureObjectGeometryMap(restored, CANVAS_RESIZE_ADAPTERS);
        canvasApi.updateScene({
          elements: restored,
          appState: {
            draggingElement: null,
            resizingElement: null,
            newElement: null,
            selectedElementsAreBeingDragged: false,
          } as unknown as Parameters<ExcalidrawImperativeAPI["updateScene"]>[0]["appState"],
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        controller.setScene({
          elements: restored,
          overlayElements: codeOverlayElements(restored, CANVAS_RESIZE_ADAPTERS),
          hasElements: restored.some((el) => !el.isDeleted) || mindmapsRef.current.length > 0,
        });
        controller.setSelection({ isManipulating: false });
        // Release any active browser pointer capture on Excalidraw canvas so subsequent pointermoves don't re-drag.
        window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
      }
    };
    const clearCancelledSnapshot = () => {
      cancelledManipulationSnapshotRef.current = null;
    };
    window.addEventListener("keydown", handleEscapeKey, true);
    window.addEventListener("pointerdown", clearCancelledSnapshot, true);
    return () => {
      unsubscribeMenu();
      unsubscribeView();
      window.removeEventListener("keydown", handleEscapeKey, true);
      window.removeEventListener("pointerdown", clearCancelledSnapshot, true);
    };
  }, [canvasApi, codeGeometryRef, controller, lastContextPointRef, mindmapsRef, surfaceRef]);

  const handlePeerSnapshot = useCallback((snapshot: Snapshot) => {
    const value = apiRef.current;
    if (!value) return;
    const remoteElements = Array.isArray(snapshot.data.elements)
      ? snapshot.data.elements as OrderedExcalidrawElement[]
      : [];
    const localElements = value.getSceneElementsIncludingDeleted();
    const reconciledElements = reconcileElements(
      localElements,
      remoteElements as Parameters<typeof reconcileElements>[1],
      value.getAppState(),
    );

    const remoteMindmaps = parseNativeMindmaps(snapshot.data[NATIVE_MINDMAP_STORAGE_KEY]);
    const mergedMindmaps = mergeNativeMindmaps(mindmapsRef.current, remoteMindmaps);
    const migration = migrateLegacyExcalidrawMindmaps(
      reconciledElements as unknown as readonly Record<string, unknown>[],
      mergedMindmaps,
    );
    const mergedElements = migration.migratedElementIds.size > 0
      ? stripMigratedMindmapElements(reconciledElements, migration.migratedElementIds)
      : reconciledElements;
    const nextMindmaps = migration.mindmaps;

    const localAppState = persistedAppState(value.getAppState());
    const seedDiagrams = mergeDiagramSets(diagramsRef.current, readStructuredDiagrams(snapshot.data));
    diagramHistoryRef.current = mergeDiagramHistory(diagramHistoryRef.current, seedDiagrams);
    const nextDiagrams = syncDiagramsFromElements(diagramHistoryRef.current, mergedElements);
    const data = {
      elements: mergedElements,
      appState: localAppState,
      files: {},
      [DIAGRAM_DATA_KEY]: nextDiagrams,
      [NATIVE_MINDMAP_STORAGE_KEY]: nextMindmaps,
    };
    const serialized = sceneSignature(data);
    if (serialized === lastRef.current) return;

    lastRef.current = serialized;
    lastExternalSceneRef.current = serialized;
    for (const id of collectKnownNoteInstanceIds(mergedElements)) {
      knownNoteInstanceIdsRef.current.add(id);
    }
    lastStableElementsRef.current = mergedElements;
    connectionSnapshotRef.current = captureConnectionSnapshot(mergedElements);
    updateDiagramState(nextDiagrams);
    mindmapsRef.current = nextMindmaps;
    updateMindmapState(nextMindmaps);
    setLastDiagramId(nextDiagrams.at(-1)?.id ?? null);
    codeGeometryRef.current = captureObjectGeometryMap(mergedElements, CANVAS_RESIZE_ADAPTERS);
    expectedAutoFitHeightRef.current.clear();
    controller.setScene({
      hasElements: mergedElements.some((element) => !element.isDeleted) || nextMindmaps.length > 0,
      overlayElements: codeOverlayElements(mergedElements, CANVAS_RESIZE_ADAPTERS),
    });

    value.updateScene({ elements: mergedElements, captureUpdate: CaptureUpdateAction.NEVER });
    onChange({ format: "excalidraw", version: 1, data });
  }, [
    apiRef,
    codeGeometryRef,
    controller,
    diagramHistoryRef,
    diagramsRef,
    expectedAutoFitHeightRef,
    knownNoteInstanceIdsRef,
    lastExternalSceneRef,
    lastRef,
    mindmapsRef,
    onChange,
    setLastDiagramId,
    updateDiagramState,
    updateMindmapState,
  ]);

  const publishPeerSnapshot = useCanvasPeerChannel(workspaceId, handlePeerSnapshot);

  const emitSnapshot = useCallback((
    elements: readonly OrderedExcalidrawElement[],
    state: AppState,
    nextDiagrams: readonly StructuredDiagram[],
    nextMindmaps?: readonly NativeMindmap[],
  ) => {
    const effectiveMindmaps = nextMindmaps ?? mindmapsRef.current;
    const data = {
      elements,
      appState: persistedAppState(state),
      files: {},
      [DIAGRAM_DATA_KEY]: nextDiagrams,
      [NATIVE_MINDMAP_STORAGE_KEY]: effectiveMindmaps,
    };
    const snapshot: Snapshot = { format: "excalidraw", version: 1, data };
    const serialized = sceneSignature(data);
    lastRef.current = serialized;
    lastExternalSceneRef.current = serialized;
    onChange(snapshot);
    publishPeerSnapshot(snapshot);
  }, [lastExternalSceneRef, lastRef, mindmapsRef, onChange, publishPeerSnapshot]);

  useEffect(() => {
    if (!apiRef.current) return;
    const signature = sceneSignature(initial.data);
    if (signature === lastExternalSceneRef.current) return;
    const rawElements = Array.isArray(initial.data.elements)
      ? initial.data.elements as OrderedExcalidrawElement[]
      : [];
    const parsedMindmaps = parseNativeMindmaps(initial.data[NATIVE_MINDMAP_STORAGE_KEY]);
    const migration = migrateLegacyExcalidrawMindmaps(
      rawElements as unknown as readonly Record<string, unknown>[],
      parsedMindmaps,
    );
    const didMigrate = migration.migratedCount > 0 || migration.migratedElementIds.size > 0;
    const elements = didMigrate
      ? stripMigratedMindmapElements(rawElements, migration.migratedElementIds)
      : rawElements;
    const nextMindmaps = migration.mindmaps;
    const nextDiagrams = readStructuredDiagrams(initial.data);

    diagramHistoryRef.current = nextDiagrams;
    updateDiagramState(nextDiagrams);
    mindmapsRef.current = nextMindmaps;
    updateMindmapState(nextMindmaps);
    setLastDiagramId(nextDiagrams.at(-1)?.id ?? null);
    codeGeometryRef.current = captureObjectGeometryMap(elements, CANVAS_RESIZE_ADAPTERS);
    expectedAutoFitHeightRef.current.clear();
    knownNoteInstanceIdsRef.current = collectKnownNoteInstanceIds(elements);
    lastStableElementsRef.current = elements;
    lastCheckedElementsKeyRef.current = "";
    lastSceneElementsKeyRef.current = elementsVersionKey(elements);
    const nextOverlay = codeOverlayElements(elements, CANVAS_RESIZE_ADAPTERS);
    lastOverlayElementsKeyRef.current = elementsVersionKey(nextOverlay);
    connectionSnapshotRef.current = captureConnectionSnapshot(elements);
    controller.setScene({
      elements,
      overlayElements: nextOverlay,
      hasElements: elements.some((element) => !element.isDeleted) || nextMindmaps.length > 0,
    });
    apiRef.current.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER });
    if (didMigrate) {
      emitSnapshot(elements, apiRef.current.getAppState(), nextDiagrams, nextMindmaps);
    } else {
      lastExternalSceneRef.current = signature;
    }
    void restoreLocalFiles(apiRef.current).catch((error: unknown) => {
      reportCanvasAssetError(error instanceof Error ? error.message : "Could not load Canvas images.");
    });
  }, [
    apiRef,
    codeGeometryRef,
    controller,
    diagramHistoryRef,
    emitSnapshot,
    expectedAutoFitHeightRef,
    initial,
    knownNoteInstanceIdsRef,
    lastExternalSceneRef,
    mindmapsRef,
    reportCanvasAssetError,
    restoreLocalFiles,
    setLastDiagramId,
    updateDiagramState,
    updateMindmapState,
  ]);

  const changed = useCallback((elements: readonly OrderedExcalidrawElement[], state: AppState, files: BinaryFiles) => {
    if (state.editingGroupId && isDiagramNodeRenderGroupId(state.editingGroupId)) {
      const groupId = state.editingGroupId;
      const groupMembers = elements.filter((element) => !element.isDeleted && element.groupIds.includes(groupId));
      const nextSelectedIds = Object.fromEntries(groupMembers.map((element) => [element.id, true as const]));
      apiRef.current?.updateScene({
        appState: {
          editingGroupId: null,
          editingTextElement: null,
          selectedElementIds: nextSelectedIds,
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      return;
    }

    const manipulating = isCanvasObjectManipulating(state);
    // If Escape just cancelled a drag/resize, suppress any trailing Excalidraw pointerup mutation and restore cleanly.
    if (cancelledManipulationSnapshotRef.current) {
      const restored = cancelledManipulationSnapshotRef.current;
      if (!manipulating) {
        cancelledManipulationSnapshotRef.current = null;
      }
      if (!sameElementVersions(elements, restored)) {
        apiRef.current?.updateScene({ elements: restored, captureUpdate: CaptureUpdateAction.NEVER });
      }
      return;
    }

    const selectedIds: string[] = [];
    for (const id in state.selectedElementIds) {
      if (state.selectedElementIds[id]) selectedIds.push(id);
    }
    const selected = selectedIds[0] ?? null;
    const selectionKey = selectedIds.length <= 1 ? (selected ?? "") : [...selectedIds].sort().join(",");
    const currentScene = controller.scene.getSnapshot();
    const currentElementsKey = elementsVersionKey(elements);
    const elementsUnchanged = lastCheckedElementsKeyRef.current !== ""
      && currentElementsKey === lastCheckedElementsKeyRef.current;
    let selectionBounds: SceneSelectionBounds | null = null;
    let selectedElementVersions = "";
    if (selectedIds.length > 0) {
      const cache = selectionMetricsCacheRef.current;
      if (cache.selectionKey === selectionKey && cache.elementsKey === currentElementsKey) {
        selectionBounds = cache.bounds;
        selectedElementVersions = cache.versionsKey;
      } else {
        const metrics = computeSelectedElementsMetrics(elements, state.selectedElementIds);
        selectionBounds = metrics.bounds;
        selectedElementVersions = metrics.versionsKey;
        selectionMetricsCacheRef.current = {
          elementsKey: currentElementsKey,
          selectionKey,
          bounds: selectionBounds,
          versionsKey: selectedElementVersions,
        };
      }
    } else if (selectionMetricsCacheRef.current.selectionKey !== "") {
      selectionMetricsCacheRef.current = {
        elementsKey: "",
        selectionKey: "",
        bounds: null,
        versionsKey: "",
      };
    }
    const selectionStyleKey = selectedElementVersions + [
      state.currentItemStrokeColor, state.currentItemBackgroundColor, state.currentItemStrokeWidthKey,
      state.currentItemFillStyle, state.currentItemOpacity, state.currentItemStrokeVariability,
      state.currentItemStrokeStyle, state.currentItemRoughness, state.currentItemRoundness,
      state.currentItemStartArrowhead, state.currentItemEndArrowhead,
      state.currentItemFontFamily, state.currentItemFontSize, state.currentItemTextAlign,
    ].join("|");

    controller.setViewport({ zoom: state.zoom.value, scrollX: state.scrollX, scrollY: state.scrollY });
    controller.setSelectionAnchor(projectSelectionBoundsToAnchor(selectionBounds, state));
    controller.setSelection({
      selectedElementId: selected,
      selectedElementCount: selectedIds.length,
      selectionKey,
      selectionStyleKey,
      isManipulating: manipulating,
      isMarqueeSelecting: Boolean(state.selectionElement),
    });

    const persistedAppStateKey = `${state.viewBackgroundColor}|${state.gridModeEnabled ? 1 : 0}|${state.objectsSnapModeEnabled ? 1 : 0}`;

    // Fast-path for camera pan/zoom, tool switching, or pure selection changes:
    // skip element reconciliation, arrow routing, copy detection, and snapshot persistence.
    if (
      !manipulating
      && !wasManipulatingRef.current
      && elementsUnchanged
      && expectedAutoFitHeightRef.current.size === 0
      && lastRef.current !== ""
      && persistedAppStateKey === lastPersistedAppStateKeyRef.current
      && files === lastFilesRef.current
      && diagramHistoryRef.current === lastSerializedDiagramsRef.current
      && mindmapsRef.current === lastSerializedMindmapsRef.current
    ) {
      if (currentScene.activeTool !== state.activeTool.type) {
        controller.setScene({ activeTool: state.activeTool.type });
      }
      if (selectionKey !== lastSelectionKeyRef.current || selectedIds.length > 0) {
        lastSelectionKeyRef.current = selectionKey;
        const hasStructuredDiagrams = diagramHistoryRef.current.length > 0;
        const nextDiagramSelection = hasStructuredDiagrams
          ? selectionForElements(diagramHistoryRef.current, selectedIds, currentScene.elements)
          : emptyDiagramSelection();
        if (hasStructuredDiagrams) updateDiagramSelection(nextDiagramSelection);
        syncFlowchartSelection(
          currentScene.elements,
          state,
          selectedIds,
          nextDiagramSelection.nodeIds.length === 1 ? nextDiagramSelection.nodeIds[0] : null,
        );
      }
      return;
    }
    lastSelectionKeyRef.current = selectionKey;

    const {
      authoredElements,
      codeElements: nextCodeElements,
      codeGeometry,
      acknowledgedAutoFitIds,
      normalizedManualResize,
      hasLiveElements,
    } = deriveCanvasElementState(
      elements,
      codeGeometryRef.current,
      expectedAutoFitHeightRef.current,
      CANVAS_RESIZE_ADAPTERS,
      manipulating,
    );
    for (const elementId of acknowledgedAutoFitIds) expectedAutoFitHeightRef.current.delete(elementId);
    codeGeometryRef.current = codeGeometry;

    const authoredElementsKey = normalizedManualResize ? elementsVersionKey(authoredElements) : currentElementsKey;
    const elementsChanged = authoredElementsKey !== lastSceneElementsKeyRef.current;
    const nextOverlayKey = elementsVersionKey(nextCodeElements);
    const overlayChanged = nextOverlayKey !== lastOverlayElementsKeyRef.current;
    if (elementsChanged) lastSceneElementsKeyRef.current = authoredElementsKey;
    if (overlayChanged) lastOverlayElementsKeyRef.current = nextOverlayKey;
    controller.setScene({
      elements: elementsChanged
        ? (authoredElements === currentScene.elements ? [...authoredElements] : authoredElements)
        : currentScene.elements,
      overlayElements: overlayChanged
        ? (nextCodeElements === currentScene.overlayElements ? [...nextCodeElements] : nextCodeElements)
        : currentScene.overlayElements,
      hasElements: hasLiveElements || mindmapsRef.current.length > 0,
      activeTool: state.activeTool.type,
      gridModeEnabled: state.gridModeEnabled,
      objectsSnapModeEnabled: state.objectsSnapModeEnabled,
      backgroundColor: state.viewBackgroundColor,
    });

    if (normalizedManualResize) {
      apiRef.current?.updateScene({ elements: authoredElements, captureUpdate: CaptureUpdateAction.NEVER });
    }

    // Gestures route their own connections; code that moves or resizes objects (fold, auto-fit,
    // tidy, section growth, replayed history) does not. Derived routes add no history entry:
    // the follow-up change persists them.
    let routedConnections = false;
    if (!manipulating && !state.viewModeEnabled) {
      const synced = syncConnections(connectionSnapshotRef.current, authoredElements, excalidrawConnectionRouter);
      connectionSnapshotRef.current = synced.snapshot;
      if (synced.elements !== authoredElements) {
        routedConnections = true;
        const routed = synced.elements as OrderedExcalidrawElement[];
        lastSceneElementsKeyRef.current = elementsVersionKey(routed);
        controller.setScene({ elements: routed });
        apiRef.current?.updateScene({ elements: routed, captureUpdate: CaptureUpdateAction.NEVER });
      }
    }

    const hasStructuredDiagrams = diagramHistoryRef.current.length > 0;
    const nextDiagrams = hasStructuredDiagrams
      ? syncDiagramsFromElements(diagramHistoryRef.current, authoredElements)
      : [];
    const nextDiagramSelection = hasStructuredDiagrams
      ? selectionForElements(nextDiagrams, selectedIds, authoredElements)
      : emptyDiagramSelection();
    if (hasStructuredDiagrams) updateDiagramState(nextDiagrams);
    updateDiagramSelection(nextDiagramSelection);

    syncFlowchartSelection(
      authoredElements,
      state,
      selectedIds,
      nextDiagramSelection.nodeIds.length === 1 ? nextDiagramSelection.nodeIds[0] : null,
    );

    // Defer synchronous scene digest, DB writes, and peer broadcasts during active manipulation.
    if (manipulating) {
      if (!wasManipulatingRef.current) {
        wasManipulatingRef.current = true;
        preManipulationElementsRef.current = lastStableElementsRef.current.length > 0
          ? lastStableElementsRef.current
          : authoredElements;
      }
      pendingDirtyAfterManipulationRef.current = true;
      return;
    }

    const finishedManipulation = wasManipulatingRef.current;
    wasManipulatingRef.current = false;
    preManipulationElementsRef.current = null;
    if (finishedManipulation) {
      pendingDirtyAfterManipulationRef.current = false;
    }
    lastStableElementsRef.current = authoredElements;

    const pendingNoteCopies = detectUnregisteredNoteCopies(authoredElements, {
      currentWorkspaceId: workspaceId,
      knownInstanceIds: knownNoteInstanceIdsRef.current,
    });
    if (pendingNoteCopies.length) {
      nativeNoteCopiesRef.current?.(authoredElements, state, pendingNoteCopies);
      return;
    }
    const data = {
      elements: authoredElements,
      appState: persistedAppState(state),
      files: {},
      [DIAGRAM_DATA_KEY]: nextDiagrams,
      [NATIVE_MINDMAP_STORAGE_KEY]: mindmapsRef.current,
    };
    const referencedFileIds = authoredElements.flatMap((element) =>
      !element.isDeleted && "fileId" in element && element.fileId ? [String(element.fileId)] : []);
    persistCanvasFiles(files, referencedFileIds);
    lastCheckedElementsKeyRef.current = normalizedManualResize || routedConnections ? "" : currentElementsKey;
    lastPersistedAppStateKeyRef.current = persistedAppStateKey;
    lastSerializedDiagramsRef.current = diagramHistoryRef.current;
    lastSerializedMindmapsRef.current = mindmapsRef.current;
    lastFilesRef.current = files;
    const serialized = sceneSignature(data);
    if (serialized === lastRef.current) return;
    const first = lastRef.current === "";
    lastRef.current = serialized;
    lastExternalSceneRef.current = serialized;
    if (!first) {
      const snapshot: Snapshot = { format: "excalidraw", version: 1, data };
      onChange(snapshot);
      publishPeerSnapshot(snapshot);
      if (elementsChanged || finishedManipulation) {
        onCanvasHistoryCommitRef.current?.();
      }
    }
  }, [
    apiRef,
    codeGeometryRef,
    controller,
    diagramHistoryRef,
    expectedAutoFitHeightRef,
    knownNoteInstanceIdsRef,
    lastExternalSceneRef,
    lastRef,
    mindmapsRef,
    nativeNoteCopiesRef,
    onChange,
    persistCanvasFiles,
    publishPeerSnapshot,
    syncFlowchartSelection,
    updateDiagramSelection,
    updateDiagramState,
    workspaceId,
  ]);

  const onInitialize = useCallback((value: ExcalidrawImperativeAPI) => {
    apiRef.current = value;
    controller.attachApi(value);
    setCanvasApi(value);
    const state = value.getAppState();
    controller.setViewport({ zoom: state.zoom.value, scrollX: state.scrollX, scrollY: state.scrollY });
    const rawElements = value.getSceneElementsIncludingDeleted();
    const migration = migrateLegacyExcalidrawMindmaps(
      rawElements as unknown as readonly Record<string, unknown>[],
      mindmapsRef.current,
    );
    const didMigrateOnInit = migration.migratedCount > 0 || migration.migratedElementIds.size > 0;
    const initializedElements = didMigrateOnInit
      ? stripMigratedMindmapElements(rawElements, migration.migratedElementIds)
      : rawElements;
    if (didMigrateOnInit) {
      mindmapsRef.current = migration.mindmaps;
      updateMindmapState(migration.mindmaps);
      value.updateScene({ elements: initializedElements, captureUpdate: CaptureUpdateAction.NEVER });
    }
    knownNoteInstanceIdsRef.current = collectKnownNoteInstanceIds(initializedElements);
    lastStableElementsRef.current = initializedElements;
    lastCheckedElementsKeyRef.current = "";
    lastSceneElementsKeyRef.current = elementsVersionKey(initializedElements);
    const initialOverlay = codeOverlayElements(initializedElements, CANVAS_RESIZE_ADAPTERS);
    lastOverlayElementsKeyRef.current = elementsVersionKey(initialOverlay);
    connectionSnapshotRef.current = captureConnectionSnapshot(initializedElements);
    codeGeometryRef.current = captureObjectGeometryMap(initializedElements, CANVAS_RESIZE_ADAPTERS);
    controller.setScene({
      elements: initializedElements,
      overlayElements: initialOverlay,
      hasElements: initializedElements.some((element) => !element.isDeleted) || mindmapsRef.current.length > 0,
      gridModeEnabled: state.gridModeEnabled,
      objectsSnapModeEnabled: state.objectsSnapModeEnabled,
    });
    const hadPendingInitialMigration = Boolean(pendingInitialMigrationRef?.current);
    if (pendingInitialMigrationRef) pendingInitialMigrationRef.current = false;
    if (didMigrateOnInit || hadPendingInitialMigration) {
      emitSnapshot(initializedElements, state, diagramsRef.current, mindmapsRef.current);
    }
    void restoreLocalFiles(value);
  }, [
    apiRef,
    codeGeometryRef,
    controller,
    diagramsRef,
    emitSnapshot,
    knownNoteInstanceIdsRef,
    mindmapsRef,
    pendingInitialMigrationRef,
    restoreLocalFiles,
    setCanvasApi,
    updateMindmapState,
  ]);

  return { onInitialize, changed, emitSnapshot, publishPeerSnapshot };
}
