import {
  CaptureUpdateAction,
  Excalidraw,
  newElementWith,
  sceneCoordsToViewportCoords,
  serializeAsJSON,
  useHandleLibrary,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  LibraryItems,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import "@excalidraw/excalidraw/index.css";
import type { Snapshot } from "../../../entities/workspace";
import { readCanvasNoteReference, type NoteDocument } from "../../../entities/note";
import { readCanvasWorkspaceShortcut } from "../../../entities/workspace-shortcut";
import type { WorkspaceShortcutTileDetail } from "../objects/shortcut/CanvasWorkspaceShortcutLayer";
import { CreateSubBoardDialog, WorkspaceShortcutPickerDialog } from "../objects/shortcut/WorkspaceShortcutDialogs";
import { createNote, createNoteInstance, getNote, updateNote, type CreateNoteInstanceRequest, type CreateNoteInstanceResult, type Note } from "../../../platform/api/note-api";
import { ALLOWED_MEDIA_ACCEPT, uploadNoteMediaAsset } from "../../../platform/api/media-asset-api";
import { createWorkspace, updateWorkspaceCanvas } from "../../../platform/api/workspace-api";
import { notifyLibraryChanged } from "../../../platform/api/library-invalidation";
import { useToast } from "../../../shared/ui/feedback/toast-provider";
import { isTextInputTarget } from "../../../shared/browser/keyboard-guards";
import { DEFAULT_THEME_PALETTE, paletteCanvasColor, type ThemePalette } from "../../../shared/ui/theme/theme-model";
import { useStore } from "../../../shared/lib/use-store";
import {
  extractPrimaryMediaFromMarkdown,
  formatSourceMediaMarkdown,
  getSharedNoteStore,
  type CanvasNoteStore,
} from "../../note-editor";
import { readStoredLibraryItems, writeStoredLibraryItems } from "./assets/canvas-library";
import { useCanvasAssets } from "./assets/use-canvas-assets";
import { executeNativeAction } from "./excalidraw-bridge/CanvasNativeActions";
import { useCanvasPinch } from "./viewport/use-canvas-pinch";
import { mergeDiagramHistory, sameDiagramSelection, sameStructuredDiagrams } from "./canvas-state";
import {
  captureObjectGeometryMap,
  canvasBackgroundColor,
  codeOverlayElements,
  sceneSignature,
} from "./canvas-scene-state";
import { createCanvasController, isOverlayBlockingCanvas, type CanvasController } from "./canvas-controller";
import { CanvasControllerProvider } from "./CanvasControllerContext";
import { CANVAS_RESIZE_ADAPTERS, decorateDirectionalSpawnWithPlugins } from "./canvas-object-registry";
import { useCanvasExcalidrawBridge } from "./use-canvas-excalidraw-bridge";
import { useCanvasExportBridge } from "./use-canvas-export-bridge";
import { useCanvasSurfaceEvents } from "./use-canvas-surface-events";
import { CanvasOverlayLayers } from "./CanvasOverlayLayers";
import { CanvasBottomChrome } from "../chrome/CanvasBottomChrome";
import { CanvasMinimap } from "../chrome/CanvasMinimap";
import { CanvasToolRail } from "../chrome/CanvasToolRail";
import type { ToolbarTool } from "../chrome/canvas-tool-catalog";
import { CanvasViewControls } from "../chrome/CanvasViewControls";
import { CanvasViewportBar } from "../chrome/CanvasViewportBar";
import {
  isViewportEmptyOfElements,
  loadCanvasDisplayPrefs,
  saveCanvasDisplayPrefs,
  type CanvasDisplayPrefs,
} from "../chrome/canvas-viewport-prefs";
import { CanvasObjectContextMenu } from "../selection/CanvasObjectContextMenu";
import { CanvasSelectionActions, type CanvasRuntimeActionName } from "../selection/CanvasSelectionActions";
import { CodeBlockContextMenu } from "../objects/code-block/CodeBlockContextMenu";
import { useCanvasCodeBlocks } from "../objects/code-block/use-canvas-code-blocks";
import { DiagramPalette } from "../objects/diagram/palette/DiagramPalette";
import { DiagramNodeQuickPicker } from "../objects/diagram/palette/DiagramNodeQuickPicker";
import {
  DIAGRAM_DATA_KEY,
  emptyDiagramSelection,
  readStructuredDiagrams,
  type DiagramSelection,
  type StructuredDiagram,
} from "../objects/diagram/model/diagram";
import { useCanvasDiagramCommands } from "../objects/diagram/use-canvas-diagram-commands";
import { type DirectionalSpawnDirection } from "../objects/flowchart/CanvasDirectionalSpawn";
import { CanvasFlowchartHandles } from "../objects/flowchart/CanvasFlowchartHandles";
import { useCanvasFlowchart } from "../objects/flowchart/use-canvas-flowchart";
import {
  NoteCardContextMenu,
  NoteCardsBatchContextMenu,
  type CanvasContextMenuNoteProps,
} from "../objects/note-card/NoteCardContextMenu";
import { useCanvasNotes } from "../objects/note-card/use-canvas-notes";
import { useCanvasSections } from "../objects/frame/use-canvas-sections";
import { buildWorkspaceOutlineTree } from "../objects/frame/section-model";

const canvasUIOptions = {
  canvasActions: {
    loadScene: true,
    saveToActiveFile: false,
    export: { saveFileToDisk: true },
    toggleTheme: false,
    saveAsImage: true,
  },
  tools: { image: true },
};

const isMediaMimeType = (type: string) =>
  type === "application/pdf" || type.startsWith("audio/") || type.startsWith("video/");

const mapCanvasUIOptions = {
  ...canvasUIOptions,
  tools: { image: false },
};

const MAP_ALLOWED_TOOLS: ReadonlySet<ToolbarTool> = new Set<ToolbarTool>([
  "selection",
  "hand",
  "rectangle",
  "diamond",
  "ellipse",
  "arrow",
  "line",
  "text",
  "frame",
]);

declare global {
  interface Window { EXCALIDRAW_ASSET_PATH: string; }
}

export type CanvasOutlineItem = {
  elementId: string;
  noteId?: string;
  label: string;
  kind: "note" | "frame" | "shortcut" | "object";
};

export type CanvasOutlineTree = {
  sections: Array<{
    elementId: string;
    label: string;
    children: CanvasOutlineItem[];
  }>;
  ungrouped: CanvasOutlineItem[];
};

type CanvasEditorProps = {
  mode?: "workspace" | "map";
  initial: Snapshot;
  onChange: (snapshot: Snapshot) => void;
  focusNoteId?: string;
  focusBlockId?: string;
  focusSectionId?: string;
  focusNonce?: string;
  dark: boolean;
  palette?: ThemePalette;
  workspaceId: string;
  workspaceTitles?: ReadonlyMap<string, string>;
  workspaceParents?: ReadonlyMap<string, string | null>;
  onWorkspaceCreated?: (workspace: { id: string; title: string; parentId: string | null }) => void;
  workspaceTileDetails?: ReadonlyMap<string, WorkspaceShortcutTileDetail>;
  canvasVersion: number;
  getCanvasVersion?: () => number;
  onFlushCanvas?: () => Promise<boolean>;
  noteStore?: CanvasNoteStore;
  fullMode?: boolean;
  onToggleFullMode?: () => void;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  onRegisterNotePlacer?: (placer: (noteId: string, options?: { clientPoint?: { x: number; y: number }; allowDuplicate?: boolean }) => Promise<void> | void) => (() => void) | void;
  onRegisterFocusHandlers?: (handlers: { focusNote: (noteId: string) => void; focusElement: (elementId: string) => void }) => (() => void) | void;
  onSelectNoteId?: (noteId: string | null) => void;
  onOpenInSideCards?: (noteId: string) => void;
  onOpenNoteInfo?: (noteId: string) => void;
  onOpenWorkspaceShortcut?: (workspaceId: string, options?: { background?: boolean }) => void;
  renderShortcutContextMenu?: (workspaceId: string, helpers: { onClose: () => void }) => ReactNode;
  onOutlineChange?: (items: CanvasOutlineItem[], tree?: CanvasOutlineTree) => void;
  onCreateNote?: (request: CreateNoteInstanceRequest) => Promise<CreateNoteInstanceResult>;
  onUpdateNote?: (noteId: string, document: Note["document"], expectedRevision: number) => Promise<Note>;
  onDeleteNoteInstance?: (workspaceId: string, instanceId: string, canvas: Snapshot, expectedCanvasVersion: number) => Promise<{ canvas: Snapshot; version: number; updatedAt: string }>;
  onRegisterAuthoringFlush?: (flush: () => Promise<void>) => (() => void) | void;
  onRegisterCanvasExport?: (read: () => string) => (() => void) | void;
};

function CanvasViewportChrome({
  controller,
  api,
  elements,
  surfaceSize,
  minimapOpen,
  fullMode,
  onAction,
  onToggleFullMode,
}: {
  controller: CanvasController;
  api: ExcalidrawImperativeAPI | null;
  elements: readonly OrderedExcalidrawElement[];
  surfaceSize: { width: number; height: number };
  minimapOpen: boolean;
  fullMode: boolean;
  onAction: (name: CanvasRuntimeActionName) => void;
  onToggleFullMode?: () => void;
}) {
  const viewport = useStore(controller.viewport);
  const showBackToContent = isViewportEmptyOfElements(elements, viewport, surfaceSize);
  const narrowCanvas = surfaceSize.width > 0 && surfaceSize.width <= 680;
  return (
    <>
      <CanvasMinimap
        open={minimapOpen}
        api={api}
        elements={elements}
        viewport={viewport}
        surfaceSize={surfaceSize}
        narrowCanvas={narrowCanvas}
      />
      <CanvasViewportBar
        api={api}
        viewport={viewport}
        fullMode={fullMode}
        narrowCanvas={narrowCanvas}
        showBackToContent={showBackToContent}
        onAction={onAction}
        onToggleFullMode={onToggleFullMode}
      />
    </>
  );
}

export default function CanvasEditor({
  mode = "workspace", initial, onChange, focusNoteId, focusBlockId, focusSectionId, focusNonce, dark, palette = DEFAULT_THEME_PALETTE, workspaceId,
  workspaceTitles, workspaceParents, onWorkspaceCreated, workspaceTileDetails, canvasVersion, getCanvasVersion, onFlushCanvas, noteStore, fullMode = false, onToggleFullMode, rightPanelOpen = false, onToggleRightPanel, onRegisterNotePlacer, onRegisterFocusHandlers,
  onSelectNoteId, onOpenInSideCards, onOpenNoteInfo, onOpenWorkspaceShortcut, renderShortcutContextMenu, onOutlineChange, onCreateNote, onUpdateNote, onDeleteNoteInstance, onRegisterAuthoringFlush, onRegisterCanvasExport,
}: CanvasEditorProps) {
  const router = useRouter({ warn: false });
  const { showToast } = useToast();
  const altClickRef = useRef(false);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const defaultCanvasBg = paletteCanvasColor(palette, dark);
  useEffect(() => {
    if (typeof window !== "undefined") window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";
  }, []);

  const [initialData] = useState(() => {
    const data = { ...initial.data };
    delete data.files;
    delete data[DIAGRAM_DATA_KEY];
    return {
      ...data,
      appState: { viewBackgroundColor: defaultCanvasBg, ...(initial.data.appState as object) },
      files: {},
    } as ExcalidrawInitialDataState;
  });

  const [controller] = useState(() => {
    const initialElements = Array.isArray(initial.data.elements) ? initial.data.elements as OrderedExcalidrawElement[] : [];
    return createCanvasController({
      elements: initialElements,
      overlayElements: codeOverlayElements(initialElements, CANVAS_RESIZE_ADAPTERS),
      backgroundColor: canvasBackgroundColor(initial.data, defaultCanvasBg),
    });
  });

  // Subscribe to coarse scene/selection/overlay slices — camera viewport pan/zoom stays isolated inside CanvasOverlayLayers!
  const sceneState = useStore(controller.scene);
  const selectionState = useStore(controller.selection);
  const overlay = useStore(controller.overlay);

  const [trashNoteId, setTrashNoteId] = useState<string | null>(null);
  const [historyNoteId, setHistoryNoteId] = useState<string | null>(null);
  const [displayPrefs, setDisplayPrefs] = useState<CanvasDisplayPrefs>(() => loadCanvasDisplayPrefs());
  const updateDisplayPrefs = useCallback((patch: Partial<CanvasDisplayPrefs>) => {
    setDisplayPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveCanvasDisplayPrefs(next);
      return next;
    });
  }, []);
  const [surfaceSize, setSurfaceSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [subBoardDialogOpen, setSubBoardDialogOpen] = useState(false);
  const [shortcutPickerOpen, setShortcutPickerOpen] = useState(false);
  const [highlightedBlock, setHighlightedBlock] = useState<{ noteId: string; blockId: string } | null>(null);
  const [diagrams, setDiagrams] = useState(() => readStructuredDiagrams(initial.data));
  const diagramsRef = useRef(diagrams);
  const diagramHistoryRef = useRef(diagrams);
  const [diagramSelection, setDiagramSelection] = useState<DiagramSelection>(() => emptyDiagramSelection());
  const diagramSelectionRef = useRef(diagramSelection);
  const [lastDiagramId, setLastDiagramId] = useState<string | null>(() => diagrams.at(-1)?.id ?? null);
  const [canvasApi, setCanvasApi] = useState<ExcalidrawImperativeAPI | null>(null);

  const noteDocumentsGetterRef = useRef<() => Record<string, NoteDocument>>(() => ({}));
  const registerNoteDocuments = useCallback((read: () => Record<string, NoteDocument>) => {
    noteDocumentsGetterRef.current = read;
    return () => {
      if (noteDocumentsGetterRef.current === read) noteDocumentsGetterRef.current = () => ({});
    };
  }, []);
  const readNoteDocuments = useCallback(() => noteDocumentsGetterRef.current(), []);

  const codeGeometryRef = useRef(captureObjectGeometryMap(sceneState.elements, CANVAS_RESIZE_ADAPTERS));
  const expectedAutoFitHeightRef = useRef(new Map<string, number>());
  const nativeNoteCopiesRef = useRef<((elements: readonly OrderedExcalidrawElement[], state: AppState, copyIds: string[]) => void) | null>(null);
  const lastContextPointRef = useRef<{ x: number; y: number } | null>(null);
  const diagramAnchorRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const last = useRef("");
  const lastExternalScene = useRef(sceneSignature(initial.data));

  useHandleLibrary({ excalidrawAPI: canvasApi, getInitialLibraryItems: readStoredLibraryItems });

  const diagramOpen = overlay.kind === "tool-popover" && overlay.panel === "diagram";
  const toolSettingsOpen = overlay.kind === "tool-settings";
  const editingCodeBlockId = overlay.kind === "editing-code" ? overlay.elementId : null;
  const editingNoteElementId = overlay.kind === "editing-note" ? overlay.elementId : null;
  const objectContextMenu = overlay.kind === "context-menu" ? overlay.point : null;
  const quickPickerTarget = overlay.kind === "diagram-quick-picker" ? overlay.target : null;

  const setEditingCodeBlockId = useCallback((id: string | null) => {
    controller.setOverlay(id ? { kind: "editing-code", elementId: id } : { kind: "none" });
  }, [controller]);
  const setEditingNoteElementId = useCallback((id: string | null) => {
    controller.setOverlay(id ? { kind: "editing-note", elementId: id } : { kind: "none" });
  }, [controller]);

  const setSceneElements = useCallback((elements: readonly OrderedExcalidrawElement[]) => {
    controller.setScene({ elements });
  }, [controller]);
  const setOverlayElements = useCallback((overlayElements: readonly OrderedExcalidrawElement[]) => {
    controller.setScene({ overlayElements });
  }, [controller]);
  const setHasElements = useCallback((hasElements: boolean) => {
    controller.setScene({ hasElements });
  }, [controller]);
  const setSelectedElementCount = useCallback((selectedElementCount: number) => {
    controller.setSelection({ selectedElementCount });
  }, [controller]);
  const setSelectedElementId = useCallback((selectedElementId: string | null) => {
    controller.setSelection({ selectedElementId });
  }, [controller]);

  const toggleFullMode = useCallback(() => { onToggleFullMode?.(); }, [onToggleFullMode]);
  const closeCanvasPopovers = useCallback(() => { controller.closeOverlays(); }, [controller]);
  const closeSelectionOverlay = useCallback(() => {
    if (controller.overlay.getSnapshot().kind === "selection-panel") controller.closeOverlays();
  }, [controller]);

  const reportCanvasAssetError = useCallback((message: string) => {
    showToast({ kind: "error", message });
  }, [showToast]);
  const reportCanvasSuccess = useCallback((message: string) => {
    showToast({ kind: "success", message });
  }, [showToast]);

  const {
    restoreFiles: restoreLocalFiles,
    persistFiles: persistCanvasFiles,
    flushPendingAssets,
  } = useCanvasAssets({ initial, workspaceId, onError: reportCanvasAssetError });

  useEffect(() => {
    if (!canvasApi) return;
    return onRegisterCanvasExport?.(() => serializeAsJSON(
      canvasApi.getSceneElementsIncludingDeleted(), canvasApi.getAppState(), canvasApi.getFiles(), "local",
    ));
  }, [canvasApi, onRegisterCanvasExport]);

  const spawnedNoteRef = useRef<((source: OrderedExcalidrawElement, target: OrderedExcalidrawElement) => Promise<void>) | null>(null);
  const handleSpawnedShape = useCallback((source: OrderedExcalidrawElement, target: OrderedExcalidrawElement) => {
    if (readCanvasNoteReference(source)) void spawnedNoteRef.current?.(source, target);
  }, []);

  const {
    anchor: flowchartAnchor,
    activeDirection: flowchartActiveDirection,
    previewDirection: flowchartPreviewDirection,
    trackPointer: trackFlowchartPointer,
    clearHover: clearFlowchartHover,
    beginPreview: beginNativeFlowchartPreview,
    cancelPreview: cancelNativeFlowchartPreview,
    commitPreview: commitNativeFlowchartPreview,
    syncSelection: syncFlowchartSelection,
    focusEditor: focusCanvasEditor,
  } = useCanvasFlowchart({
    apiRef: api,
    surfaceRef,
    decorateTarget: decorateDirectionalSpawnWithPlugins,
    onSpawned: handleSpawnedShape,
  });

  const canvasOverlayInteractionActive = isOverlayBlockingCanvas(overlay, {
    contextualInteractionActive: false,
    nativeContextMenuOpen: sceneState.nativeContextMenuOpen,
    viewModeEnabled: sceneState.viewModeEnabled,
  });

  useEffect(() => {
    if (selectionState.isManipulating && (overlay.kind === "context-menu" || overlay.kind === "tool-settings")) {
      controller.closeOverlays();
    }
  }, [controller, overlay.kind, selectionState.isManipulating]);

  useEffect(() => {
    if (sceneState.viewModeEnabled && overlay.kind === "tool-settings") {
      controller.closeOverlays();
    }
  }, [controller, overlay.kind, sceneState.viewModeEnabled]);

  useEffect(() => {
    if (canvasOverlayInteractionActive) cancelNativeFlowchartPreview();
  }, [cancelNativeFlowchartPreview, canvasOverlayInteractionActive]);

  const updateDiagramState = useCallback((next: StructuredDiagram[]) => {
    diagramHistoryRef.current = mergeDiagramHistory(diagramHistoryRef.current, next);
    if (sameStructuredDiagrams(diagramsRef.current, next)) return;
    diagramsRef.current = next;
    setDiagrams(next);
  }, []);

  const updateDiagramSelection = useCallback((next: DiagramSelection) => {
    if (sameDiagramSelection(diagramSelectionRef.current, next)) return;
    diagramSelectionRef.current = next;
    setDiagramSelection(next);
  }, []);

  const persistLibraryItems = useCallback((items: LibraryItems) => {
    if (!writeStoredLibraryItems(items)) {
      showToast({ kind: "error", message: "Could not persist the Excalidraw library in this browser." });
    }
  }, [showToast]);

  const { onInitialize, changed, emitSnapshot, publishPeerSnapshot } = useCanvasExcalidrawBridge({
    controller,
    initial,
    workspaceId,
    canvasApi,
    setCanvasApi,
    apiRef: api,
    surfaceRef,
    lastContextPointRef,
    codeGeometryRef,
    expectedAutoFitHeightRef,
    lastRef: last,
    lastExternalSceneRef: lastExternalScene,
    diagramsRef,
    diagramHistoryRef,
    nativeNoteCopiesRef,
    updateDiagramState,
    updateDiagramSelection,
    setLastDiagramId,
    syncFlowchartSelection,
    restoreLocalFiles,
    persistCanvasFiles,
    reportCanvasAssetError,
    onChange,
  });

  const emitSectionSnapshot = useCallback((elements: readonly OrderedExcalidrawElement[], state: AppState) => {
    emitSnapshot(elements, state, diagramsRef.current);
  }, [emitSnapshot]);

  useEffect(() => {
    const node = surfaceRef.current;
    if (!node) return;
    const updateSize = () => {
      setSurfaceSize((prev) => (
        prev.width === node.clientWidth && prev.height === node.clientHeight
          ? prev
          : { width: node.clientWidth, height: node.clientHeight }
      ));
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const handleTurnSectionIntoSubWorkspace = useCallback(async (
    _frameId: string,
    sectionTitle: string,
    memberElements: readonly OrderedExcalidrawElement[],
  ): Promise<string | null> => {
    try {
      const child = await createWorkspace(sectionTitle, workspaceId);
      const minX = memberElements.length > 0 ? Math.min(...memberElements.map((el) => el.x)) : 120;
      const minY = memberElements.length > 0 ? Math.min(...memberElements.map((el) => el.y)) : 120;
      const dx = 120 - minX;
      const dy = 120 - minY;

      const noteMembers: Array<{
        element: OrderedExcalidrawElement;
        reference: NonNullable<ReturnType<typeof readCanvasNoteReference>>;
      }> = [];
      const nonNoteMembers: OrderedExcalidrawElement[] = [];
      for (const element of memberElements) {
        const reference = readCanvasNoteReference(element);
        if (reference) {
          noteMembers.push({ element, reference });
        } else {
          nonNoteMembers.push(newElementWith(element, { x: element.x + dx, y: element.y + dy, frameId: null }));
        }
      }

      let childCanvasState = await updateWorkspaceCanvas(
        child.id,
        {
          format: "excalidraw",
          version: 1,
          data: {
            elements: nonNoteMembers,
            appState: { viewBackgroundColor: defaultCanvasBg },
            files: {},
          },
        },
        0,
      );

      for (const { element, reference } of noteMembers) {
        const normalizedElement = newElementWith(element, {
          id: crypto.randomUUID(),
          x: element.x + dx,
          y: element.y + dy,
          frameId: null,
        });
        const existingElements = (childCanvasState.canvas.data as { elements?: OrderedExcalidrawElement[] }).elements ?? [];
        const result = await createNoteInstance(child.id, {
          clientRequestId: crypto.randomUUID(),
          clientNoteId: reference.noteId,
          clientInstanceId: crypto.randomUUID(),
          existingNoteId: reference.noteId,
          elementId: normalizedElement.id,
          expectedCanvasVersion: childCanvasState.version,
          canvas: {
            format: "excalidraw",
            version: 1,
            data: {
              elements: [...existingElements, normalizedElement],
              appState: { viewBackgroundColor: defaultCanvasBg },
              files: {},
            },
          },
          x: normalizedElement.x,
          y: normalizedElement.y,
          width: normalizedElement.width,
          height: normalizedElement.height,
          compact: reference.compact === true,
        });
        childCanvasState = result.canvas;
      }

      if (onDeleteNoteInstance && noteMembers.length > 0 && api.current) {
        if (onFlushCanvas) {
          const flushed = await onFlushCanvas();
          if (!flushed) {
            throw new Error("Could not save pending Canvas changes before moving section notes.");
          }
        }
        let currentElements = api.current.getSceneElementsIncludingDeleted();
        let version = Math.max(canvasVersion, getCanvasVersion?.() ?? 0);
        const appState = api.current.getAppState();
        for (const { element, reference } of noteMembers) {
          currentElements = currentElements.map((candidate) => (
            candidate.id === element.id ? newElementWith(candidate, { isDeleted: true }) : candidate
          )) as OrderedExcalidrawElement[];
          const deleteResult = await onDeleteNoteInstance(
            workspaceId,
            reference.instanceId,
            {
              format: "excalidraw",
              version: 1,
              data: {
                elements: currentElements,
                appState: { viewBackgroundColor: appState.viewBackgroundColor },
                files: {},
              },
            },
            version,
          );
          version = Math.max(version, deleteResult.version, getCanvasVersion?.() ?? 0);
        }
      }

      onWorkspaceCreated?.(child);
      notifyLibraryChanged();
      showToast({ kind: "success", message: "Section turned into sub-workspace." });
      return child.id;
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error && error.message ? error.message : "Could not turn section into sub-workspace.",
      });
      return null;
    }
  }, [canvasVersion, defaultCanvasBg, getCanvasVersion, onDeleteNoteInstance, onFlushCanvas, onWorkspaceCreated, showToast, workspaceId]);

  const {
    createSectionAroundSelection,
    fitSectionToContent,
    tidySection,
    ungroupSection,
    insertWorkspaceShortcut,
    turnSectionIntoSubWorkspace,
  } = useCanvasSections({
    apiRef: api,
    surfaceRef,
    dark,
    setSceneElements,
    setOverlayElements,
    setHasElements,
    setSelectedElementCount,
    setSelectedElementId,
    emitSnapshot: emitSectionSnapshot,
    onTurnSectionIntoSubWorkspace: handleTurnSectionIntoSubWorkspace,
  });

  const focusNoteOnCanvas = useCallback((noteId: string, blockId?: string) => {
    if (!canvasApi) return;
    const element = canvasApi.getSceneElements().find((candidate) => readCanvasNoteReference(candidate)?.noteId === noteId && !candidate.isDeleted);
    if (!element) return;
    controller.closeOverlays();
    controller.setSelection({ selectedElementCount: 1, selectedElementId: element.id });
    canvasApi.updateScene({ appState: { selectedElementIds: { [element.id]: true } } });
    canvasApi.setViewport({ target: element, fit: "scale-down", animation: { duration: 250 } });
    setHighlightedBlock(blockId ? { noteId, blockId } : null);
  }, [canvasApi, controller]);

  const focusElementOnCanvas = useCallback((elementId: string) => {
    if (!canvasApi) return;
    const element = canvasApi.getSceneElements().find((candidate) => candidate.id === elementId && !candidate.isDeleted);
    if (!element) return;
    controller.closeOverlays();
    controller.setSelection({ selectedElementCount: 1, selectedElementId: element.id });
    canvasApi.updateScene({ appState: { selectedElementIds: { [element.id]: true } } });
    canvasApi.setViewport({ target: element, fit: "scale-down", animation: { duration: 250 } });
  }, [canvasApi, controller]);

  useEffect(() => {
    if (!onRegisterFocusHandlers) return;
    return onRegisterFocusHandlers({
      focusNote: (noteId) => focusNoteOnCanvas(noteId),
      focusElement: (elementId) => focusElementOnCanvas(elementId),
    });
  }, [focusElementOnCanvas, focusNoteOnCanvas, onRegisterFocusHandlers]);

  useEffect(() => {
    if (!focusNoteId || !canvasApi) return;
    focusNoteOnCanvas(focusNoteId, focusBlockId);
  }, [canvasApi, focusBlockId, focusNonce, focusNoteId, focusNoteOnCanvas]);

  useEffect(() => {
    if (!focusSectionId || !canvasApi) return;
    focusElementOnCanvas(focusSectionId);
  }, [canvasApi, focusElementOnCanvas, focusNonce, focusSectionId]);

  useEffect(() => {
    if (!highlightedBlock) return;
    const timer = window.setTimeout(() => setHighlightedBlock(null), 2400);
    return () => window.clearTimeout(timer);
  }, [highlightedBlock]);

  const {
    noteActivationPoint,
    startNoteEditing,
    finishNoteEditing,
    insertNote,
    insertNoteAt,
    spawnConnectedNote,
    placeLinkedNote,
    deleteSelectedNote,
    removeMissingNote,
    duplicateSelectedNote,
    toggleFoldNote,
    setNotesFolded,
    setNoteColor,
    setNotesColor,
    setNoteShape,
    fitNoteContent,
    resizeNote,
    resolveNativeNoteCopies,
    registerNoteFlush,
    flushNotes,
  } = useCanvasNotes({
    apiRef: api,
    surfaceRef,
    workspaceId,
    dark,
    canvasVersion,
    getCanvasVersion,
    onFlushCanvas,
    onPublishPeerSnapshot: publishPeerSnapshot,
    diagramsRef,
    expectedAutoFitHeightRef,
    lastRef: last,
    lastExternalSceneRef: lastExternalScene,
    sceneElements: sceneState.elements,
    selectedElementId: selectionState.selectedElementId,
    selectedElementCount: selectionState.selectedElementCount,
    editingNoteElementId,
    canvasOverlayInteractionActive,
    viewModeEnabled: sceneState.viewModeEnabled,
    onCreateNote,
    onDeleteNoteInstance,
    onFocusNote: focusNoteOnCanvas,
    setSceneElements,
    setOverlayElements,
    setHasElements,
    setSelectedElementCount,
    setSelectedElementId,
    setEditingNoteElementId,
    focusCanvasEditor,
    emitSnapshot,
    showToast,
  });
  nativeNoteCopiesRef.current = resolveNativeNoteCopies;
  spawnedNoteRef.current = spawnConnectedNote;

  useEffect(() => onRegisterAuthoringFlush?.(async () => {
    await flushPendingAssets();
    await flushNotes();
  }), [flushNotes, flushPendingAssets, onRegisterAuthoringFlush]);

  const runCanvasAction = useCallback((name: CanvasRuntimeActionName) => {
    const value = api.current;
    if (!value) return;
    if (name === "deleteSelectedElements" && deleteSelectedNote()) return;
    if (name === "duplicateSelection" && duplicateSelectedNote()) return;
    if (name === "imageExport") {
      value.app.setOpenDialog({ name: "imageExport" });
      return;
    }
    if (name === "commandPalette") {
      value.updateScene({ appState: { openSidebar: null, openDialog: { name: "commandPalette" } }, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      return;
    }
    if (name === "searchMenu") {
      const openSidebar = value.getAppState().openSidebar;
      const isSearchOpen = openSidebar?.name === "default" && openSidebar.tab === "search";
      value.toggleSidebar({ name: "default", tab: "search", force: !isSearchOpen });
      return;
    }
    if (executeNativeAction(value, name)) return;
    showToast({ kind: "error", message: `Canvas action “${name}” is not available in this Excalidraw build.` });
  }, [deleteSelectedNote, duplicateSelectedNote, showToast]);

  const {
    codeBlockViews,
    codeRuns,
    runCodeBlock,
    updateCodeBlock,
    autoFitCodeBlock,
    insertCodeBlock,
    selectedCodeMenuProps,
  } = useCanvasCodeBlocks({
    apiRef: api,
    surfaceRef,
    expectedAutoFitHeightRef,
    overlayElements: sceneState.overlayElements,
    selectedElementId: selectionState.selectedElementId,
    selectedElementCount: selectionState.selectedElementCount,
    editingCodeBlockId,
    dark,
    onEditingChange: setEditingCodeBlockId,
    onSelectElement: setSelectedElementId,
    onOverlayElementsChange: setOverlayElements,
    onHasElementsChange: setHasElements,
    onRunCanvasAction: runCanvasAction,
  });

  useCanvasExportBridge({
    canvasApi,
    apiRef: api,
    dark,
    codeBlockViews,
    readNoteDocuments,
    showToast,
  });

  const {
    activeDiagram,
    selectedNodeLabel,
    selectedEdgeLabel,
    selectedGroupLabel,
    insertNode,
    connectSelected,
    groupSelected,
    renameSelectedNode,
    replaceNodeSpec,
    renameSelectedEdge,
    deleteSelectedEdge,
    renameSelectedGroup,
    ungroupSelected,
    autoLayout,
    detachDiagram,
    spawnSelected: spawnSelectedDiagramNode,
  } = useCanvasDiagramCommands({
    apiRef: api,
    surfaceRef,
    workspaceId,
    dark,
    diagrams,
    diagramsRef,
    diagramHistoryRef,
    diagramSelection,
    lastDiagramId,
    setLastDiagramId,
    updateDiagramState,
    updateDiagramSelection,
    emitSnapshot,
    onError: reportCanvasAssetError,
    onSuccess: reportCanvasSuccess,
  });

  const spawnDiagramBranch = useCallback((direction: DirectionalSpawnDirection) => {
    const spawned = spawnSelectedDiagramNode(direction);
    if (!spawned) return false;
    const value = api.current;
    if (value) {
      const state = value.getAppState();
      const topLeft = sceneCoordsToViewportCoords({ sceneX: spawned.node.x, sceneY: spawned.node.y }, state);
      const bottomRight = sceneCoordsToViewportCoords({ sceneX: spawned.node.x + spawned.node.width, sceneY: spawned.node.y + spawned.node.height + 24 }, state);
      controller.setOverlay({
        kind: "diagram-quick-picker",
        target: {
          nodeId: spawned.nodeId,
          rect: {
            left: Math.min(topLeft.x, bottomRight.x),
            top: Math.min(topLeft.y, bottomRight.y),
            right: Math.max(topLeft.x, bottomRight.x),
            bottom: Math.max(topLeft.y, bottomRight.y),
          },
        },
      });
    }
    return true;
  }, [controller, spawnSelectedDiagramNode]);

  const handleActivateNoteCard = useCallback((_elementId: string, noteId: string) => {
    if (!onOpenInSideCards) return false;
    const doc = noteStore?.readDocument(noteId)
      ?? readNoteDocuments()[noteId]
      ?? getSharedNoteStore().readDocument(noteId);
    if (doc && extractPrimaryMediaFromMarkdown(doc.text)?.mediaType === "pdf") {
      onOpenInSideCards(noteId);
      return true;
    }
    return false;
  }, [noteStore, onOpenInSideCards, readNoteDocuments]);

  const surfaceHandlers = useCanvasSurfaceEvents({
    controller,
    apiRef: api,
    surfaceRef,
    lastContextPointRef,
    overlayKind: overlay.kind,
    viewModeEnabled: sceneState.viewModeEnabled,
    editingCodeBlockId,
    editingNoteElementId,
    canvasOverlayInteractionActive,
    flowchartPreviewDirection,
    canCreateNote: mode !== "map" && Boolean(onCreateNote),
    navMode: displayPrefs.navMode,
    toggleFullMode,
    trackFlowchartPointer,
    clearFlowchartHover,
    focusCanvasEditor,
    insertNoteAt,
    startNoteEditing,
    onActivateNoteCard: handleActivateNoteCard,
    onOpenWorkspaceShortcut,
    setEditingCodeBlockId,
    spawnDiagramBranch,
    beginNativeFlowchartPreview,
    commitNativeFlowchartPreview,
  });

  useCanvasPinch(surfaceRef, api);

  const currentCanvasNoteIds = useMemo(() => new Set(
    sceneState.elements.flatMap((element) => {
      if (element.isDeleted) return [];
      const reference = readCanvasNoteReference(element);
      return reference ? [reference.noteId] : [];
    }),
  ), [sceneState.elements]);

  useEffect(() => {
    if (sceneState.viewModeEnabled || !onCreateNote || !onRegisterNotePlacer) return;
    return onRegisterNotePlacer((noteId, options) => placeLinkedNote(noteId, options));
  }, [onCreateNote, onRegisterNotePlacer, placeLinkedNote, sceneState.viewModeEnabled]);

  useEffect(() => {
    if (!onOutlineChange) return;
    const readNoteTitle = (noteId: string) => {
      const doc = noteStore?.readDocument(noteId);
      const firstLine = doc?.type === "markdown" ? doc.text.split(/\r?\n/, 1)[0]?.replace(/^#+\s*/, "").trim() : "";
      return firstLine || "Untitled Note";
    };
    const computeTitlesSignature = () => {
      let signature = "";
      for (const noteId of currentCanvasNoteIds) {
        signature += `${noteId}:${readNoteTitle(noteId)}\0`;
      }
      return signature;
    };
    const emitOutline = () => {
      const tree = buildWorkspaceOutlineTree(
        sceneState.elements,
        readNoteTitle,
        (wsId) => workspaceTitles?.get(wsId) ?? "Workspace",
      );
      const items: CanvasOutlineItem[] = [
        ...tree.sections.flatMap((section) => [
          { elementId: section.elementId, label: section.label, kind: "frame" as const },
          ...section.children,
        ]),
        ...tree.ungrouped,
      ];
      onOutlineChange(items, tree);
    };

    let lastTitlesSignature = computeTitlesSignature();
    emitOutline();

    if (!noteStore || currentCanvasNoteIds.size === 0) return;
    return noteStore.subscribe(() => {
      const nextTitlesSignature = computeTitlesSignature();
      if (nextTitlesSignature === lastTitlesSignature) return;
      lastTitlesSignature = nextTitlesSignature;
      emitOutline();
    });
  }, [currentCanvasNoteIds, noteStore, onOutlineChange, sceneState.elements, workspaceTitles]);

  const selectedNoteElement = selectionState.selectedElementCount === 1
    ? sceneState.elements.find((element) => element.id === selectionState.selectedElementId && !element.isDeleted)
    : undefined;
  const selectedNoteReference = readCanvasNoteReference(selectedNoteElement);
  const selectedShortcutReference = readCanvasWorkspaceShortcut(selectedNoteElement);

  useEffect(() => {
    const noteId = selectedNoteReference?.noteId ?? null;
    onSelectNoteId?.(noteId);
    if (noteId && altClickRef.current) {
      altClickRef.current = false;
      onOpenInSideCards?.(noteId);
    }
  }, [onOpenInSideCards, onSelectNoteId, selectedNoteReference?.noteId]);

  useEffect(() => {
    const noteId = selectedNoteReference?.noteId;
    if (!noteId || !onOpenInSideCards) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.key !== "Enter") return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) {
        return;
      }
      event.preventDefault();
      onOpenInSideCards(noteId);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onOpenInSideCards, selectedNoteReference?.noteId]);

  const handleUploadMediaFile = useCallback(async (file: File, clientPoint?: { x: number; y: number }) => {
    const mediaType = file.type === "application/pdf"
      ? "pdf"
      : file.type.startsWith("video/")
        ? "video"
        : file.type.startsWith("audio/")
          ? "audio"
          : null;
    if (!mediaType) {
      reportCanvasAssetError("Unsupported file type. Upload a PDF, audio, or video file.");
      return;
    }
    try {
      const created = await createNote({ type: "markdown", text: "" }, { kind: "source" });
      const uploaded = await uploadNoteMediaAsset(created.id, file);
      const title = file.name.replace(/\.[^.]+$/, "") || file.name;
      const text = formatSourceMediaMarkdown({ title, mediaType, src: uploaded.src });
      const updated = await updateNote(created.id, { type: "markdown", text }, created.revision);
      noteStore?.seed(updated);
      await placeLinkedNote(updated.id, clientPoint ? { clientPoint } : undefined);
      onOpenInSideCards?.(updated.id);
      notifyLibraryChanged();
      reportCanvasSuccess(`Uploaded ${file.name}`);
    } catch (error) {
      reportCanvasAssetError(error instanceof Error ? error.message : "Failed to upload media file.");
    }
  }, [noteStore, onOpenInSideCards, placeLinkedNote, reportCanvasAssetError, reportCanvasSuccess]);

  useEffect(() => {
    if (mode === "map") return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "u") return;
      if (isTextInputTarget(event.target)) return;
      event.preventDefault();
      mediaInputRef.current?.click();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mode]);
  const handleOpenNoteFullPage = useCallback((noteId: string) => {
    void router?.navigate({
      to: "/cards/$noteId",
      params: { noteId },
    });
  }, [router]);

  const selectedNoteElements = (() => {
    if (!objectContextMenu || selectionState.selectedElementCount <= 1 || !canvasApi) return [];
    const selectedIds = canvasApi.getAppState().selectedElementIds;
    const selected = sceneState.elements.filter((element) => selectedIds[element.id] && !element.isDeleted);
    if (selected.length < 2) return [];
    if (!selected.every((element) => Boolean(readCanvasNoteReference(element)))) return [];
    return selected;
  })();

  const selectedNoteMenuProps: CanvasContextMenuNoteProps | null = selectedNoteElement && selectedNoteReference
    ? {
        folded: selectedNoteReference.compact === true,
        fixedHeight: selectedNoteReference.heightMode === "fixed",
        color: selectedNoteReference.color ?? "default",
        shape: selectedNoteReference.shape ?? "rounded",
        onEdit: () => startNoteEditing(selectedNoteElement.id, null),
        onToggleFold: () => toggleFoldNote(selectedNoteElement.id, selectedNoteReference),
        onColorChange: (color) => setNoteColor(selectedNoteElement.id, color),
        onShapeChange: (shape) => setNoteShape(selectedNoteElement.id, shape),
        onOpenInfo: onOpenNoteInfo ? () => onOpenNoteInfo(selectedNoteReference.noteId) : undefined,
        onOpenHistory: () => setHistoryNoteId(selectedNoteReference.noteId),
        onOpenSidePanel: onOpenInSideCards ? () => onOpenInSideCards(selectedNoteReference.noteId) : undefined,
        onOpenFullPage: () => handleOpenNoteFullPage(selectedNoteReference.noteId),
        onCopyMarkdown: () => {
          const targetId = selectedNoteReference.noteId;
          void (async () => {
            try {
              const doc = noteStore?.readDocument(targetId) ?? (await getNote(targetId)).document;
              await navigator.clipboard?.writeText(doc.text);
              showToast({ kind: "success", message: "Markdown copied." });
            } catch {
              showToast({ kind: "error", message: "Could not copy Markdown." });
            }
          })();
        },
        onFitContent: () => fitNoteContent(selectedNoteElement.id),
        onPlaceLinked: () => { void placeLinkedNote(selectedNoteReference.noteId, { allowDuplicate: true }); },
        onDuplicate: () => runCanvasAction("duplicateSelection"),
        onTrash: () => setTrashNoteId(selectedNoteReference.noteId),
        onDelete: () => runCanvasAction("deleteSelectedElements"),
      }
    : null;

  const handleOpenFrameMenu = useCallback((frameId: string, point: { x: number; y: number }) => {
    controller.setSelection({ selectedElementCount: 1, selectedElementId: frameId });
    canvasApi?.updateScene({
      appState: { selectedElementIds: { [frameId]: true }, contextMenu: null },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    controller.openContextMenu(point);
  }, [canvasApi, controller]);

  return (
    <CanvasControllerProvider controller={controller}>
      <div
        ref={surfaceRef}
        className="notespace-canvas-surface relative h-full min-h-0 w-full"
        data-notespace-canvas-surface=""
        data-canvas-dotted-grid={displayPrefs.dottedGrid ? "true" : undefined}
        data-hide-selection-box={editingNoteElementId !== null || editingCodeBlockId !== null ? "true" : undefined}
        aria-label={mode === "map" ? "Workspace map canvas" : "Workspace canvas"}
        {...surfaceHandlers}
        onPointerDownCapture={(event) => {
          altClickRef.current = event.altKey;
          surfaceHandlers.onPointerDownCapture?.(event);
        }}
        onDragOverCapture={(event) => {
          if (mode === "map") return;
          const hasMedia = Array.from(event.dataTransfer?.files ?? []).some((file) => isMediaMimeType(file.type))
            || Array.from(event.dataTransfer?.items ?? []).some((item) => item.kind === "file" && isMediaMimeType(item.type));
          if (!hasMedia) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onDropCapture={(event) => {
          if (mode === "map") return;
          const mediaFile = Array.from(event.dataTransfer?.files ?? []).find((file) => isMediaMimeType(file.type));
          if (!mediaFile) return;
          event.preventDefault();
          event.stopPropagation();
          void handleUploadMediaFile(mediaFile, { x: event.clientX, y: event.clientY });
        }}
      >
        <input
          ref={mediaInputRef}
          type="file"
          accept={ALLOWED_MEDIA_ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void handleUploadMediaFile(file);
          }}
        />
        <CanvasOverlayLayers
          workspaceId={workspaceId}
          noteStore={noteStore}
          dark={dark}
          trashNoteId={trashNoteId}
          fullFoldedTitles={displayPrefs.fullFoldedTitles}
          historyNoteId={historyNoteId}
          noteActivationPoint={noteActivationPoint}
          highlightedBlock={highlightedBlock}
          codeRuns={codeRuns}
          codeBlockViews={codeBlockViews}
          onUpdateCodeBlock={updateCodeBlock}
          onRunCodeBlock={runCodeBlock}
          onAutoFitCodeBlock={autoFitCodeBlock}
          onEditingNoteChange={finishNoteEditing}
          onTrashNoteChange={setTrashNoteId}
          onHistoryNoteChange={setHistoryNoteId}
          onOpenFrameMenu={handleOpenFrameMenu}
          workspaceTitles={workspaceTitles}
          workspaceParents={workspaceParents}
          currentWorkspaceId={mode === "map" ? undefined : workspaceId}
          workspaceTileDetails={workspaceTileDetails}
          onOpenWorkspaceShortcut={onOpenWorkspaceShortcut}
          onRemoveMissingShortcut={removeMissingNote}
          onRegisterNoteFlush={registerNoteFlush}
          onRegisterNoteDocuments={registerNoteDocuments}
          onUpdateNote={onUpdateNote ?? (async () => { throw new Error("Note editing is unavailable."); })}
          onAutoResizeNote={resizeNote}
          onRemoveMissingNote={removeMissingNote}
          onSuccess={reportCanvasSuccess}
          onError={reportCanvasAssetError}
        />
        {mode !== "map" && (
          <CanvasViewControls
            api={canvasApi}
            gridModeEnabled={sceneState.gridModeEnabled}
            objectsSnapModeEnabled={sceneState.objectsSnapModeEnabled}
            prefs={displayPrefs}
            onUpdatePrefs={updateDisplayPrefs}
            fullMode={fullMode}
            onToggleFullMode={toggleFullMode}
            onAction={runCanvasAction}
            onToolOverlayOpen={closeCanvasPopovers}
            onOverlayOpen={() => controller.setOverlay({ kind: "view-menu" })}
            overlayActive={overlay.kind === "none" || overlay.kind === "view-menu"}
            toolOverlayOpen={diagramOpen}
            rightPanelOpen={rightPanelOpen}
            onToggleRightPanel={onToggleRightPanel}
          />
        )}
        <CanvasBottomChrome
          activeTool={sceneState.activeTool}
          contextualVisible={toolSettingsOpen && !selectionState.isManipulating && !selectionState.isMarqueeSelecting && !sceneState.nativeContextMenuOpen && !objectContextMenu && !sceneState.viewModeEnabled}
          contextual={(
            <CanvasSelectionActions
              api={canvasApi}
              activeTool={sceneState.activeTool}
              isManipulating={selectionState.isManipulating}
              contextMenuOpen={sceneState.nativeContextMenuOpen || objectContextMenu !== null}
              viewModeEnabled={sceneState.viewModeEnabled}
              onOverlayOpen={() => controller.setOverlay({ kind: "selection-panel" })}
              onOverlayClose={closeSelectionOverlay}
              overlayActive={overlay.kind === "none" || overlay.kind === "selection-panel"}
            />
          )}
          tools={(
            <CanvasToolRail
              api={canvasApi}
              diagramAnchorRef={diagramAnchorRef}
              activeTool={sceneState.activeTool}
              allowedTools={mode === "map" ? MAP_ALLOWED_TOOLS : undefined}
              diagramOpen={diagramOpen}
              onOverlayOpen={() => controller.setOverlay({ kind: "none" })}
              onDiagramToggle={() => controller.toggleToolPopover("diagram")}
              onCoreToolSelect={closeCanvasPopovers}
              onOpenToolSettings={(type) => {
                const isSameTool = sceneState.activeTool === type;
                if (canvasApi && !isSameTool) {
                  canvasApi.setActiveTool({ type }, { keepSelection: false });
                }
                controller.setOverlay(isSameTool && toolSettingsOpen ? { kind: "none" } : { kind: "tool-settings" });
              }}
              onInsertCodeBlock={mode === "map" ? undefined : insertCodeBlock}
              onInsertNote={mode === "map" ? undefined : () => { void insertNote(); }}
              onUploadMedia={mode === "map" ? undefined : () => mediaInputRef.current?.click()}
              onCreateSubBoard={mode === "map" ? undefined : () => setSubBoardDialogOpen(true)}
              onInsertShortcut={mode === "map" ? undefined : () => setShortcutPickerOpen(true)}
              diagramPanel={mode === "map" ? undefined : (
                <DiagramPalette
                  open={diagramOpen}
                  anchorRef={diagramAnchorRef}
                  activeDiagram={Boolean(activeDiagram)}
                  selectedNodeCount={diagramSelection.nodeIds.length}
                  selectedNodeLabel={selectedNodeLabel}
                  selectedEdgeLabel={selectedEdgeLabel}
                  selectedGroupLabel={selectedGroupLabel}
                  onInsertNode={insertNode}
                  onConnect={connectSelected}
                  onGroup={groupSelected}
                  onRenameNode={renameSelectedNode}
                  onRenameEdge={renameSelectedEdge}
                  onDeleteEdge={deleteSelectedEdge}
                  onRenameGroup={renameSelectedGroup}
                  onUngroup={ungroupSelected}
                  onAutoLayout={autoLayout}
                  onDetach={detachDiagram}
                  onClose={closeCanvasPopovers}
                />
              )}
            />
          )}
        />
        {mode !== "map" && (
          <>
            <CanvasFlowchartHandles
              anchor={canvasOverlayInteractionActive ? null : flowchartAnchor}
              activeDirection={canvasOverlayInteractionActive ? null : flowchartActiveDirection}
              previewDirection={flowchartPreviewDirection}
              onPreviewStart={(direction) => {
                if (diagramSelection.nodeIds.length === 1) return;
                beginNativeFlowchartPreview(direction);
              }}
              onPreviewCancel={cancelNativeFlowchartPreview}
              onCommit={(direction) => {
                if (spawnDiagramBranch(direction)) return;
                commitNativeFlowchartPreview(direction);
              }}
            />
            <DiagramNodeQuickPicker
              target={quickPickerTarget}
              onSelect={(nodeId, item) => {
                replaceNodeSpec(nodeId, item);
                focusCanvasEditor();
              }}
              onClose={() => {
                controller.closeOverlays();
                focusCanvasEditor();
              }}
            />
          </>
        )}

        <Excalidraw
          initialData={initialData}
          onInitialize={onInitialize}
          onChange={changed}
          onLibraryChange={persistLibraryItems}
          theme={dark ? "dark" : "light"}
          autoFocus={false}
          handleKeyboardGlobally={false}
          validateEmbeddable={true}
          UIOptions={mode === "map" ? mapCanvasUIOptions : canvasUIOptions}
        />
        {!sceneState.hasElements && mode !== "map" && (
          <div className="pointer-events-none absolute top-1/2 left-1/2 z-[5] flex -translate-x-1/2 -translate-y-[40%] flex-col items-center gap-[7px] text-center text-muted">
            <span className="grid size-8 place-items-center rounded-lg border border-dashed border-accent text-title text-accent">+</span>
            <strong className="text-sm font-medium text-ink">Start mapping</strong>
            <span className="whitespace-nowrap text-xs max-[700px]:w-[180px] max-[700px]:whitespace-normal">Add a shape, code block, image, connection, or structured diagram.</span>
          </div>
        )}
        <CanvasObjectContextMenu
          point={objectContextMenu}
          api={canvasApi}
          activeTool={sceneState.activeTool}
          selectedElementCount={selectionState.selectedElementCount}
          fullMode={fullMode}
          gridModeEnabled={sceneState.gridModeEnabled}
          objectsSnapModeEnabled={sceneState.objectsSnapModeEnabled}
          viewModeEnabled={sceneState.viewModeEnabled}
          renderCustomBody={
            selectedShortcutReference && renderShortcutContextMenu
              ? ({ onClose }) => renderShortcutContextMenu(selectedShortcutReference.targetWorkspaceId, { onClose })
              : selectedCodeMenuProps
                ? ({ openSub, setOpenSub, onClose }) => (
                    <CodeBlockContextMenu code={selectedCodeMenuProps} openSub={openSub} setOpenSub={setOpenSub} onClose={onClose} />
                  )
                : selectedNoteMenuProps
                  ? ({ onClose }) => (
                      <NoteCardContextMenu note={selectedNoteMenuProps} onClose={onClose} />
                    )
                  : selectedNoteElements.length >= 2
                    ? ({ onClose }) => (
                        <NoteCardsBatchContextMenu
                          count={selectedNoteElements.length}
                          onColorChange={(color) => setNotesColor(selectedNoteElements.map((element) => element.id), color)}
                          onFoldAll={() => setNotesFolded(selectedNoteElements.map((element) => element.id), true)}
                          onUnfoldAll={() => setNotesFolded(selectedNoteElements.map((element) => element.id), false)}
                          onDuplicate={() => runCanvasAction("duplicateSelection")}
                          onDelete={() => runCanvasAction("deleteSelectedElements")}
                          onClose={onClose}
                        />
                      )
                    : undefined
          }
          onToggleFullMode={toggleFullMode}
          sectionActions={{
            onCreateSection: () => createSectionAroundSelection(),
            onFitSection: (frameId) => fitSectionToContent(frameId),
            onTidySection: (frameId) => tidySection(frameId),
            onUngroupSection: (frameId) => ungroupSection(frameId),
            onTurnIntoSubWorkspace: (frameId) => { void turnSectionIntoSubWorkspace(frameId); },
          }}
          onAction={runCanvasAction}
          onClose={closeCanvasPopovers}
        />
        {mode !== "map" && (
          <CanvasViewportChrome
            controller={controller}
            api={canvasApi}
            elements={sceneState.elements}
            surfaceSize={surfaceSize}
            minimapOpen={displayPrefs.minimapOpen}
            fullMode={fullMode}
            onAction={runCanvasAction}
            onToggleFullMode={toggleFullMode}
          />
        )}
        {mode !== "map" && (
          <>
            <CreateSubBoardDialog
              open={subBoardDialogOpen}
              parentWorkspaceId={workspaceId}
              onOpenChange={setSubBoardDialogOpen}
              onCreated={(created) => {
                onWorkspaceCreated?.(created);
                insertWorkspaceShortcut(created.id);
              }}
            />
            <WorkspaceShortcutPickerDialog
              open={shortcutPickerOpen}
              currentWorkspaceId={workspaceId}
              onOpenChange={setShortcutPickerOpen}
              onSelectWorkspace={(target) => {
                insertWorkspaceShortcut(target.id);
              }}
            />
          </>
        )}
      </div>
    </CanvasControllerProvider>
  );
}
