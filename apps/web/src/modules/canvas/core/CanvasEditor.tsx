import {
  CaptureUpdateAction,
  Excalidraw,
  convertToExcalidrawElements,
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
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/element/transform";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import "@excalidraw/excalidraw/index.css";
import type { ConnectedObject } from "../../../entities/connected-object";
import type { Snapshot } from "../../../entities/workspace";
import {
  collectKnownNoteInstanceIds,
  emptyNoteDocument,
  noteFirstLine,
  readCanvasNoteReference,
  withCanvasNoteReference,
  type NoteDocument,
  type NoteHighlightTone,
  type PendingNoteCopy,
} from "../../../entities/note";
import { classifyWorkspaceTileKind, readCanvasWorkspaceShortcut } from "../../../entities/workspace-shortcut";
import { arrowKeyDirection, nextTileInDirection } from "../objects/shortcut/model/shortcut-navigation";
import {
  WorkspaceShortcutContextMenu,
  type WorkspaceShortcutTileDetail,
} from "../objects/shortcut/CanvasWorkspaceShortcutLayer";
import { CreateSubBoardDialog, WorkspaceShortcutPickerDialog } from "../objects/shortcut/WorkspaceShortcutDialogs";
import {
  JournalCalendarDialog,
  MAX_JOURNAL_CALENDAR_DAYS,
  UTC_DAY_MS,
  formatUtcIsoDate,
  parseIsoDateUtc,
  type JournalCalendarConfig,
} from "../objects/journal/JournalCalendarDialog";
import { ensureJournalNote, ensureJournalNotesBatch, getJournalOverview } from "../../../platform/api/journal-api";
import { createNote, createNoteInstance, deleteNote, getNote, updateNote, type CreateNoteInstanceRequest, type CreateNoteInstanceResult, type Note } from "../../../platform/api/note-api";
import { ALLOWED_MEDIA_ACCEPT, uploadNoteMediaAsset } from "../../../platform/api/media-asset-api";
import { fetchMediaMetadata } from "../../../platform/api/note-transcript-api";
import { createWorkspace, deleteWorkspace, updateWorkspaceCanvas } from "../../../platform/api/workspace-api";
import { uploadNoteImageAsset } from "../../../platform/assets/image-api";
import { loadImageAsset, storeImageAsset } from "../../../platform/assets/image-store";
import { notifyLibraryChanged, subscribeEntityEvents } from "../../../platform/api/library-invalidation";
import { useToast } from "../../../shared/ui/feedback/toast-provider";
import { hasActiveOverlay, isFocusedInCanvasSurface, isTextInputTarget } from "../../../shared/browser/keyboard-guards";
import { DEFAULT_THEME_PALETTE, paletteCanvasColor, type ThemePalette } from "../../../shared/ui/theme/theme-model";
import type { ExternalStore } from "../../../shared/lib/store";
import { useStore } from "../../../shared/lib/use-store";
import {
  createCompactResourceBlock,
  createExternalImageBlock,
  enqueuePdfBackgroundIndex,
  extractExternalResourcesFromDataTransfer,
  extractHighlightCardView,
  extractSourceLocationFromMarkdown,
  formatSourceMediaMarkdown,
  formatTimestamp,
  getSharedNoteStore,
  hasPotentialExternalResourceDrop,
  insertBlocksIntoNoteDocument,
  BlockNoteEditor,
  markdownToNoteDocument,
  NoteReadView,
  noteDocBodyExcerpt,
  noteDocumentToMarkdown,
  parseYouTubeVideoId,
  readCachedHighlightTone,
  restoreHighlightSourceBlock,
  subscribeHighlightSync,
  useNoteSurfaceActions,
  type CanvasNoteStore,
  type ExtractedExternalResource,
  type NoteDocumentBlockInsertionTarget,
  type SideCardOpenOptions,
} from "../../note-editor";
import {
  NATIVE_MINDMAP_STORAGE_KEY,
  attachCardToNode,
  canRedoHistory,
  canUndoHistory,
  computeNativeMindmapLayout,
  createMindmap,
  createMindmapFromPdfHighlights,
  createMindmapHistory,
  linkNodeToCard,
  migrateLegacyExcalidrawMindmaps,
  parseNativeMindmaps,
  pushHistory,
  redoHistory,
  undoHistory,
  type MindmapCardPreview,
  type MindmapCardRenderOptions,
  type MindmapHistory,
  type NativeMindmap,
  type NativeMindmapNode,
  type NativeMindmapSelection,
} from "../../mindmap";
import { readStoredLibraryItems, writeStoredLibraryItems } from "./assets/canvas-library";
import { useCanvasAssets } from "./assets/use-canvas-assets";
import { executeNativeAction } from "./excalidraw-bridge/CanvasNativeActions";
import { useCanvasPinch } from "./viewport/use-canvas-pinch";
import { mergeDiagramHistory, sameDiagramSelection, sameStructuredDiagrams } from "./model/canvas-state";
import {
  captureObjectGeometryMap,
  canvasBackgroundColor,
  codeOverlayElements,
  compactDeletedElements,
  sceneSignature,
} from "./state/canvas-scene-state";
import { createCanvasController, isOverlayBlockingCanvas, type CanvasController } from "./state/canvas-controller";
import { CanvasControllerProvider } from "./state/CanvasControllerContext";
import { CANVAS_RESIZE_ADAPTERS, decorateDirectionalSpawnWithPlugins } from "./state/canvas-object-registry";
import { createSpatialUndoTimeline } from "./model/spatial-undo-timeline";
import { stripMigratedMindmapElements, useCanvasExcalidrawBridge } from "./excalidraw-bridge/use-canvas-excalidraw-bridge";
import { useCanvasExportBridge } from "./use-canvas-export-bridge";
import { useCanvasSurfaceEvents } from "./use-canvas-surface-events";
import { CanvasOverlayLayers } from "./CanvasOverlayLayers";
import { CanvasBottomChrome } from "../chrome/CanvasBottomChrome";
import { CanvasToolRail } from "../chrome/CanvasToolRail";
import type { ToolbarTool } from "../chrome/canvas-tool-catalog";
import { CanvasViewControls } from "../chrome/CanvasViewControls";
import { CanvasViewportBar } from "../chrome/CanvasViewportBar";
import {
  computeSceneBounds,
  isViewportEmptyOfElements,
  loadCanvasDisplayPrefs,
  saveCanvasDisplayPrefs,
  type CanvasDisplayPrefs,
  type SubWhiteboardView,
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
import { type DirectionalSpawnDirection } from "../objects/flowchart/model/CanvasDirectionalSpawn";
import { CanvasFlowchartHandles } from "../objects/flowchart/CanvasFlowchartHandles";
import {
  activeDirectionFromFlowchartState,
  useCanvasFlowchart,
  type CanvasFlowchartOverlayState,
} from "../objects/flowchart/use-canvas-flowchart";
import {
  NoteCardContextMenu,
  NoteCardsBatchContextMenu,
  type CanvasContextMenuNoteProps,
} from "../objects/note-card/NoteCardContextMenu";
import { NOTE_CARD_MIN_HEIGHT } from "../objects/note-card/model/note-card-layout";
import { useCanvasNotes, type RemovedNoteBundle } from "../objects/note-card/use-canvas-notes";
import { useCanvasSections } from "../objects/frame/use-canvas-sections";
import {
  buildWorkspaceOutlineTree,
  computeAutoGrownSectionUpdates,
  type WorkspaceOutlineSection,
} from "../objects/frame/model/section-model";
import { listConnectedObjects } from "../objects/connection/model/connected-objects";
import { readConnectionLabel, withConnectionLabelData } from "../objects/connection/model/connection-model";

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
  type === "application/pdf" || type.startsWith("video/");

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
  kind: "note" | "frame" | "shortcut" | "mindmap" | "object";
};

export type CanvasMindmapFromHighlightsInput = {
  sourceNoteId: string;
  sourceTitle: string;
  highlights: Array<{
    highlightNoteId: string;
    quote: string;
    annotation?: string;
    page?: number;
    color?: NoteHighlightTone;
  }>;
  groupBy?: "page" | "color" | "flat";
};

export type CanvasOutlineSection = {
  elementId: string;
  label: string;
  children: CanvasOutlineItem[];
  childrenSections?: CanvasOutlineSection[];
};

export type CanvasOutlineTree = {
  sections: CanvasOutlineSection[];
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
  /** Map only: whiteboard-level commands for the selected Workspace tile (Heptabase Map keys). */
  onMapTileCommand?: (workspaceId: string, command: "delete" | "move") => void;
  canvasVersion: number;
  getCanvasVersion?: () => number;
  onFlushCanvas?: () => Promise<boolean>;
  noteStore?: CanvasNoteStore;
  fullMode?: boolean;
  onToggleFullMode?: () => void;
  rightPanelOpen?: boolean;
  onToggleRightPanel?: () => void;
  onRegisterNotePlacer?: (placer: (noteId: string, options?: { clientPoint?: { x: number; y: number }; allowDuplicate?: boolean }) => Promise<void> | void) => (() => void) | void;
  onRegisterMindmapFromHighlights?: (handler: (input: CanvasMindmapFromHighlightsInput) => void) => (() => void) | void;
  onRegisterFocusHandlers?: (handlers: { focusNote: (noteId: string) => void; focusElement: (elementId: string) => void }) => (() => void) | void;
  onSelectNoteId?: (noteId: string | null) => void;
  onOpenInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onOpenNoteInfo?: (noteId: string) => void;
  onOpenWorkspaceShortcut?: (workspaceId: string, options?: { background?: boolean }) => void;
  renderShortcutContextMenu?: (workspaceId: string, helpers: { onClose: () => void }) => ReactNode;
  onOutlineChange?: (items: CanvasOutlineItem[], tree?: CanvasOutlineTree, connected?: ReadonlyMap<string, readonly ConnectedObject[]>) => void;
  onCreateNote?: (request: CreateNoteInstanceRequest) => Promise<CreateNoteInstanceResult>;
  onUpdateNote?: (noteId: string, document: Note["document"], expectedRevision: number) => Promise<Note>;
  onDeleteNoteInstance?: (workspaceId: string, instanceId: string, canvas: Snapshot, expectedCanvasVersion: number) => Promise<{ canvas: Snapshot; version: number; updatedAt: string }>;
  onRegisterAuthoringFlush?: (flush: () => Promise<void>) => (() => void) | void;
  onRegisterCanvasExport?: (read: () => string) => (() => void) | void;
};

function flattenOutlineSection(section: WorkspaceOutlineSection): CanvasOutlineItem[] {
  const items: CanvasOutlineItem[] = [
    { elementId: section.elementId, label: section.label, kind: "frame" },
    ...section.children,
  ];
  if (section.childrenSections) {
    for (const child of section.childrenSections) {
      items.push(...flattenOutlineSection(child));
    }
  }
  return items;
}

function CanvasFlowchartHandlesOverlay({
  overlayStore,
  blocked,
  previewDirection,
  onPreviewStart,
  onPreviewCancel,
  onCommit,
}: {
  overlayStore: ExternalStore<CanvasFlowchartOverlayState>;
  blocked: boolean;
  previewDirection: DirectionalSpawnDirection | null;
  onPreviewStart: (direction: DirectionalSpawnDirection) => void;
  onPreviewCancel: () => void;
  onCommit: (direction: DirectionalSpawnDirection) => void;
}) {
  const state = useStore(overlayStore);
  const activeDirection = activeDirectionFromFlowchartState(state);
  return (
    <CanvasFlowchartHandles
      anchor={blocked ? null : state.anchor}
      activeDirection={blocked ? null : activeDirection}
      previewDirection={previewDirection}
      onPreviewStart={onPreviewStart}
      onPreviewCancel={onPreviewCancel}
      onCommit={onCommit}
    />
  );
}

function CanvasViewportChrome({
  controller,
  api,
  elements,
  mindmaps,
  surfaceSize,
  fullMode,
  onAction,
  onZoomToFit,
  onToggleFullMode,
}: {
  controller: CanvasController;
  api: ExcalidrawImperativeAPI | null;
  elements: readonly OrderedExcalidrawElement[];
  mindmaps: readonly NativeMindmap[];
  surfaceSize: { width: number; height: number };
  fullMode: boolean;
  onAction: (name: CanvasRuntimeActionName) => void;
  onZoomToFit: () => void;
  onToggleFullMode?: () => void;
}) {
  const viewport = useStore(controller.viewport);
  const mindmapBounds = useMemo(
    () =>
      mindmaps.map((mm) => {
        const layout = computeNativeMindmapLayout(mm);
        return {
          x: layout.bounds.minX,
          y: layout.bounds.minY,
          width: Math.max(1, layout.bounds.width),
          height: Math.max(1, layout.bounds.height),
        };
      }),
    [mindmaps],
  );
  const sceneBounds = useMemo(
    () => computeSceneBounds(elements, mindmapBounds),
    [elements, mindmapBounds],
  );
  const showBackToContent = (() => {
    if (!sceneBounds || viewport.zoom <= 0 || surfaceSize.width <= 0 || surfaceSize.height <= 0) {
      return false;
    }
    const margin = 24;
    const viewMinX = -viewport.scrollX - margin;
    const viewMinY = -viewport.scrollY - margin;
    const viewMaxX = surfaceSize.width / viewport.zoom - viewport.scrollX + margin;
    const viewMaxY = surfaceSize.height / viewport.zoom - viewport.scrollY + margin;
    if (
      sceneBounds.maxX < viewMinX
      || sceneBounds.minX > viewMaxX
      || sceneBounds.maxY < viewMinY
      || sceneBounds.minY > viewMaxY
    ) {
      return true;
    }
    return isViewportEmptyOfElements(elements, viewport, surfaceSize, mindmapBounds);
  })();
  const narrowCanvas = surfaceSize.width > 0 && surfaceSize.width <= 680;
  return (
    <CanvasViewportBar
      api={api}
      viewport={viewport}
      fullMode={fullMode}
      narrowCanvas={narrowCanvas}
      showBackToContent={showBackToContent}
      onAction={onAction}
      onZoomToFit={onZoomToFit}
      onToggleFullMode={onToggleFullMode}
    />
  );
}

export default function CanvasEditor({
  mode = "workspace", initial, onChange, focusNoteId, focusBlockId, focusSectionId, focusNonce, dark, palette = DEFAULT_THEME_PALETTE, workspaceId,
  workspaceTitles, workspaceParents, onWorkspaceCreated, workspaceTileDetails, onMapTileCommand, canvasVersion, getCanvasVersion, onFlushCanvas, noteStore, fullMode = false, onToggleFullMode, rightPanelOpen = false, onToggleRightPanel, onRegisterNotePlacer, onRegisterMindmapFromHighlights, onRegisterFocusHandlers,
  onSelectNoteId, onOpenInSideCards, onOpenNoteInfo, onOpenWorkspaceShortcut, renderShortcutContextMenu, onOutlineChange, onCreateNote, onUpdateNote, onDeleteNoteInstance, onRegisterAuthoringFlush, onRegisterCanvasExport,
}: CanvasEditorProps) {
  const router = useRouter({ warn: false });
  const { showToast, updateToast, dismissToast } = useToast();
  const altClickRef = useRef(false);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const defaultCanvasBg = paletteCanvasColor(palette, dark);
  useEffect(() => {
    if (typeof window !== "undefined") window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";
  }, []);

  const [initialScene] = useState(() => {
    const rawElements = Array.isArray(initial.data.elements)
      ? (initial.data.elements as OrderedExcalidrawElement[])
      : [];
    const parsedMindmaps = parseNativeMindmaps(initial.data[NATIVE_MINDMAP_STORAGE_KEY]);
    const migration = migrateLegacyExcalidrawMindmaps(
      rawElements as unknown as readonly Record<string, unknown>[],
      parsedMindmaps,
    );
    const didMigrate = migration.migratedCount > 0 || migration.migratedElementIds.size > 0;
    const migratedElements = didMigrate
      ? stripMigratedMindmapElements(rawElements, migration.migratedElementIds)
      : rawElements;
    const cleanElements = compactDeletedElements(migratedElements);
    const data: Record<string, unknown> = { ...initial.data, elements: cleanElements };
    delete data.files;
    delete data[DIAGRAM_DATA_KEY];
    delete data[NATIVE_MINDMAP_STORAGE_KEY];
    const savedAppState = initial.data.appState && typeof initial.data.appState === "object"
      ? (initial.data.appState as Record<string, unknown>)
      : {};
    // Grid and snapping are shared across every whiteboard and the Map; a board's own saved
    // value only applies until the shared preference has been set once.
    const sharedPrefs = loadCanvasDisplayPrefs();
    return {
      excalidrawInitialData: {
        ...data,
        appState: {
          viewBackgroundColor: defaultCanvasBg,
          ...savedAppState,
          gridModeEnabled: sharedPrefs.gridMode
            ?? (typeof savedAppState.gridModeEnabled === "boolean" ? savedAppState.gridModeEnabled : false),
          objectsSnapModeEnabled: sharedPrefs.objectsSnap
            ?? (typeof savedAppState.objectsSnapModeEnabled === "boolean" ? savedAppState.objectsSnapModeEnabled : true),
        },
        files: {},
      } as ExcalidrawInitialDataState,
      elements: cleanElements,
      mindmaps: migration.mindmaps,
      didMigrate,
    };
  });
  const initialData = initialScene.excalidrawInitialData;

  const [controller] = useState(() => {
    const created = createCanvasController({
      elements: initialScene.elements,
      overlayElements: codeOverlayElements(initialScene.elements, CANVAS_RESIZE_ADAPTERS),
      backgroundColor: canvasBackgroundColor(initial.data, defaultCanvasBg),
    });
    if (initialScene.mindmaps.length > 0) {
      created.setScene({ hasElements: true });
    }
    return created;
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
  const subWhiteboardView = displayPrefs.subWhiteboardView;
  const handleSubWhiteboardViewChange = useCallback((view: SubWhiteboardView) => {
    updateDisplayPrefs({ subWhiteboardView: view });
  }, [updateDisplayPrefs]);
  const [surfaceSize, setSurfaceSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [subBoardDialogOpen, setSubBoardDialogOpen] = useState(false);
  const [shortcutPickerOpen, setShortcutPickerOpen] = useState(false);
  const [calendarDialogOpen, setCalendarDialogOpen] = useState(false);
  const [highlightedBlock, setHighlightedBlock] = useState<{ noteId: string; blockId: string } | null>(null);
  const [diagrams, setDiagrams] = useState(() => readStructuredDiagrams(initial.data));
  const diagramsRef = useRef(diagrams);
  const diagramHistoryRef = useRef(diagrams);
  const [diagramSelection, setDiagramSelection] = useState<DiagramSelection>(() => emptyDiagramSelection());
  const diagramSelectionRef = useRef(diagramSelection);
  const [lastDiagramId, setLastDiagramId] = useState<string | null>(() => diagrams.at(-1)?.id ?? null);
  const [nativeMindmaps, setNativeMindmaps] = useState<NativeMindmap[]>(() => initialScene.mindmaps);
  const mindmapsRef = useRef<NativeMindmap[]>(nativeMindmaps);
  const pendingInitialMigrationRef = useRef<boolean>(initialScene.didMigrate);
  const mindmapHistoryRef = useRef<MindmapHistory<NativeMindmap[]>>(createMindmapHistory(nativeMindmaps, 50));
  const [selectedMindmap, setSelectedMindmap] = useState<NativeMindmapSelection | null>(null);
  const [selectedMindmapIds, setSelectedMindmapIds] = useState<ReadonlySet<string>>(() => new Set());
  const [editingMindmapNodeId, setEditingMindmapNodeId] = useState<string | null>(null);
  const [externalMindmapDropTarget, setExternalMindmapDropTarget] = useState<NativeMindmapSelection | null>(null);
  const [dropTargetNote, setDropTargetNote] = useState<{ elementId: string; indicatorTop: number | null } | null>(null);
  const [mindmapPreviewRevision, setMindmapPreviewRevision] = useState(0);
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
  const knownNoteInstanceIdsRef = useRef<Set<string>>(collectKnownNoteInstanceIds(initialScene.elements));
  const spatialUndoTimelineRef = useRef(createSpatialUndoTimeline<RemovedNoteBundle>(100));
  const isReplayingSpatialHistoryRef = useRef(false);
  const nativeNoteCopiesRef = useRef<((elements: readonly OrderedExcalidrawElement[], state: AppState, pendingCopies: readonly PendingNoteCopy[]) => void) | null>(null);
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
    controller.setScene({ hasElements: hasElements || mindmapsRef.current.length > 0 });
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
    overlayStore: flowchartOverlayStore,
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

  const updateMindmapState = useCallback((next: NativeMindmap[]) => {
    mindmapsRef.current = next;
    setNativeMindmaps(next);
    const liveExcalidraw = controller.scene.getSnapshot().elements.some((element) => !element.isDeleted);
    controller.setScene({ hasElements: liveExcalidraw || next.length > 0 });
  }, [controller]);

  const updateMindmapStateFromBridge = useCallback((next: NativeMindmap[]) => {
    mindmapHistoryRef.current = { ...mindmapHistoryRef.current, present: next };
    updateMindmapState(next);
  }, [updateMindmapState]);

  const persistLibraryItems = useCallback((items: LibraryItems) => {
    if (!writeStoredLibraryItems(items)) {
      showToast({ kind: "error", message: "Could not persist the Excalidraw library in this browser." });
    }
  }, [showToast]);

  const handleCanvasHistoryCommit = useCallback(() => {
    if (isReplayingSpatialHistoryRef.current) return;
    spatialUndoTimelineRef.current.push({ kind: "canvas", id: crypto.randomUUID() });
  }, []);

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
    knownNoteInstanceIdsRef,
    lastRef: last,
    lastExternalSceneRef: lastExternalScene,
    diagramsRef,
    diagramHistoryRef,
    mindmapsRef,
    pendingInitialMigrationRef,
    nativeNoteCopiesRef,
    updateDiagramState,
    updateDiagramSelection,
    updateMindmapState: updateMindmapStateFromBridge,
    setLastDiagramId,
    syncFlowchartSelection,
    restoreLocalFiles,
    persistCanvasFiles,
    reportCanvasAssetError,
    onCanvasHistoryCommit: handleCanvasHistoryCommit,
    onChange,
  });

  const emitSectionSnapshot = useCallback((elements: readonly OrderedExcalidrawElement[], state: AppState) => {
    emitSnapshot(elements, state, diagramsRef.current);
  }, [emitSnapshot]);

  const commitMindmaps = useCallback((next: NativeMindmap[], options?: { recordHistory?: boolean }) => {
    if (options?.recordHistory !== false) {
      mindmapHistoryRef.current = pushHistory(mindmapHistoryRef.current, next);
      if (!isReplayingSpatialHistoryRef.current) {
        spatialUndoTimelineRef.current.push({ kind: "mindmap", id: crypto.randomUUID() });
      }
    } else {
      mindmapHistoryRef.current = { ...mindmapHistoryRef.current, present: next };
    }
    updateMindmapState(next);
    const value = api.current;
    if (value) {
      emitSnapshot(value.getSceneElementsIncludingDeleted(), value.getAppState(), diagramsRef.current, next);
    }
  }, [emitSnapshot, updateMindmapState]);

  const handleMindmapUndo = useCallback(() => {
    if (!canUndoHistory(mindmapHistoryRef.current)) return;
    mindmapHistoryRef.current = undoHistory(mindmapHistoryRef.current);
    const restored = mindmapHistoryRef.current.present;
    updateMindmapState(restored);
    const value = api.current;
    if (value) {
      emitSnapshot(value.getSceneElementsIncludingDeleted(), value.getAppState(), diagramsRef.current, restored);
    }
  }, [emitSnapshot, updateMindmapState]);

  const handleMindmapRedo = useCallback(() => {
    if (!canRedoHistory(mindmapHistoryRef.current)) return;
    mindmapHistoryRef.current = redoHistory(mindmapHistoryRef.current);
    const restored = mindmapHistoryRef.current.present;
    updateMindmapState(restored);
    const value = api.current;
    if (value) {
      emitSnapshot(value.getSceneElementsIncludingDeleted(), value.getAppState(), diagramsRef.current, restored);
    }
  }, [emitSnapshot, updateMindmapState]);

  const mindmapNoteIds = useMemo(() => {
    const ids = new Set<string>();
    for (const mm of nativeMindmaps) {
      for (const node of mm.nodes) {
        if (node.noteId) ids.add(node.noteId);
      }
    }
    return Array.from(ids);
  }, [nativeMindmaps]);

  useEffect(() => {
    if (noteStore && mindmapNoteIds.length > 0) {
      noteStore.ensure(mindmapNoteIds);
    }
  }, [mindmapNoteIds, noteStore]);

  useEffect(() => {
    if (mindmapNoteIds.length === 0) return;
    const unsubs: Array<() => void> = [];
    const mindmapIdSet = new Set(mindmapNoteIds);
    if (noteStore) {
      const readTrackedEntries = () => {
        const entries = noteStore.getSnapshot().entries;
        const map = new Map<string, unknown>();
        for (const id of mindmapNoteIds) {
          map.set(id, entries[id]);
        }
        return map;
      };
      let prevEntries = readTrackedEntries();
      unsubs.push(noteStore.subscribe(() => {
        const entries = noteStore.getSnapshot().entries;
        let changed = false;
        for (const id of mindmapNoteIds) {
          if (entries[id] !== prevEntries.get(id)) {
            changed = true;
            break;
          }
        }
        if (!changed) return;
        prevEntries = readTrackedEntries();
        setMindmapPreviewRevision((prev) => prev + 1);
      }));
    }
    unsubs.push(subscribeHighlightSync((event) => {
      if (
        (event.highlightNoteId && mindmapIdSet.has(event.highlightNoteId))
        || (event.sourceNoteId && mindmapIdSet.has(event.sourceNoteId))
      ) {
        setMindmapPreviewRevision((prev) => prev + 1);
      }
    }));
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [mindmapNoteIds, noteStore]);

  const resolveMindmapCardPreview = useCallback((noteId: string): MindmapCardPreview | null => {
    // Depend on mindmapPreviewRevision so layout/previews refresh live when noteStore or highlight tone updates.
    void mindmapPreviewRevision;
    const entry = noteStore?.getSnapshot().entries[noteId];
    const readyNote = entry?.status === "ready" ? entry.note : null;
    const doc = readyNote?.document ?? noteStore?.readDocument(noteId);
    if (!doc && !readyNote) return null;
    const title = (doc ? noteFirstLine(doc) : "") || "Untitled Card";
    const excerpt = doc ? noteDocBodyExcerpt(doc, 140) : undefined;
    const kind = readyNote?.kind;
    const highlightColor = readCachedHighlightTone(noteId);
    const highlightView = doc && kind === "highlight" ? extractHighlightCardView(doc) : null;
    let sourceLocationLabel: string | undefined;
    if (doc && (kind === "highlight" || kind === "source")) {
      const loc = extractSourceLocationFromMarkdown(noteDocumentToMarkdown(doc));
      if (loc?.page !== undefined) {
        sourceLocationLabel = `p. ${loc.page}`;
      } else if (loc?.timestampSeconds !== undefined) {
        sourceLocationLabel = formatTimestamp(loc.timestampSeconds);
      }
    }
    return {
      noteId,
      title,
      ...(excerpt ? { excerpt } : {}),
      ...(kind ? { kind } : {}),
      ...(highlightColor ? { highlightColor } : {}),
      ...(highlightView?.sourceTitle ? { sourceTitle: highlightView.sourceTitle } : {}),
      ...(sourceLocationLabel ? { sourceLocationLabel } : {}),
    };
  }, [mindmapPreviewRevision, noteStore]);

  const renderMindmapCardBody = useCallback((noteId: string, options: MindmapCardRenderOptions) => {
    void mindmapPreviewRevision;
    const entry = noteStore?.getSnapshot().entries[noteId];
    const readyNote = entry?.status === "ready" ? entry.note : null;
    const doc = readyNote?.document ?? noteStore?.readDocument(noteId);
    if (!doc) return null;

    const highlightView = readyNote?.kind === "highlight" ? extractHighlightCardView(doc) : null;
    const displayDoc = highlightView ? highlightView.bodyDocument : doc;
    const commitDoc = (nextDoc: NoteDocument) => {
      noteStore?.queue(
        noteId,
        highlightView ? restoreHighlightSourceBlock(nextDoc, highlightView) : nextDoc,
      );
    };

    if (options.editing && !readyNote?.deletedAt) {
      return (
        <div
          data-highlight-card-body={highlightView ? "" : undefined}
          className="overflow-visible px-3.5 pt-2.5 pb-3 [&_[data-notespace-block-editor]]:overscroll-contain"
          onWheel={(event) => event.stopPropagation()}
        >
          <BlockNoteEditor
            noteId={noteId}
            workspaceId={workspaceId}
            compactGutter
            document={displayDoc}
            minHeight={highlightView ? 72 : NOTE_CARD_MIN_HEIGHT}
            activationPoint={options.activationPoint}
            onDocumentChange={commitDoc}
            readDocument={() => {
              const live = noteStore?.readDocument(noteId);
              return live && highlightView ? extractHighlightCardView(live).bodyDocument : live;
            }}
            onResize={() => undefined}
            onError={(msg) => showToast({ kind: "error", message: msg })}
            onEscape={options.onEscapeEdit}
          />
        </div>
      );
    }

    return (
      <div data-highlight-card-body={highlightView ? "" : undefined}>
        <NoteReadView
          noteId={noteId}
          document={displayDoc}
          onDocumentChange={commitDoc}
        />
      </div>
    );
  }, [mindmapPreviewRevision, noteStore, showToast, workspaceId]);

  const handleSelectMindmapNode = useCallback((next: NativeMindmapSelection | null) => {
    setSelectedMindmap(next);
    setSelectedMindmapIds((prev) => (prev.size === 0 ? prev : new Set()));
    if (next) {
      const value = api.current;
      if (value && Object.keys(value.getAppState().selectedElementIds).length > 0) {
        value.updateScene({
          appState: { selectedElementIds: {} },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
      controller.setSelection({ selectedElementCount: 0, selectedElementId: null });
    }
  }, [controller]);

  // Marquee box-selection over Mindmaps (Excalidraw selectionElement doesn't know about React mindmap overlays).
  const lastMarqueeRectRef = useRef<{ minX: number; minY: number; maxX: number; maxY: number } | null>(null);
  useEffect(() => {
    if (mode === "map") return;
    const surface = surfaceRef.current;
    if (!surface) return;

    const handleSurfacePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-mindmap-id]")) return;
      lastMarqueeRectRef.current = null;
      setSelectedMindmapIds((prev) => (prev.size === 0 ? prev : new Set()));
      setSelectedMindmap(null);
    };

    const handleWindowPointerMove = () => {
      const selEl = api.current?.getAppState().selectionElement;
      if (!selEl) return;
      const x1 = selEl.x;
      const y1 = selEl.y;
      const x2 = selEl.x + selEl.width;
      const y2 = selEl.y + selEl.height;
      lastMarqueeRectRef.current = {
        minX: Math.min(x1, x2),
        minY: Math.min(y1, y2),
        maxX: Math.max(x1, x2),
        maxY: Math.max(y1, y2),
      };
    };

    const handleWindowPointerUp = () => {
      const rect = lastMarqueeRectRef.current;
      lastMarqueeRectRef.current = null;
      if (!rect || mindmapsRef.current.length === 0) return;
      if (rect.maxX - rect.minX < 4 && rect.maxY - rect.minY < 4) return;

      const hitIds: string[] = [];
      for (const mm of mindmapsRef.current) {
        const layout = computeNativeMindmapLayout(mm, {
          resolveCardPreview: resolveMindmapCardPreview,
        });
        const b = layout.bounds;
        if (b.maxX >= rect.minX && b.minX <= rect.maxX && b.maxY >= rect.minY && b.minY <= rect.maxY) {
          hitIds.push(mm.id);
        }
      }
      if (hitIds.length === 0) return;
      setSelectedMindmapIds(new Set(hitIds));
      const excalSelectedCount = Object.values(api.current?.getAppState().selectedElementIds ?? {}).filter(Boolean).length;
      if (hitIds.length === 1 && excalSelectedCount === 0) {
        const hitMm = mindmapsRef.current.find((m) => m.id === hitIds[0]);
        if (hitMm) {
          setSelectedMindmap({ mindmapId: hitMm.id, nodeId: hitMm.rootId });
        }
      }
    };

    surface.addEventListener("pointerdown", handleSurfacePointerDown, true);
    window.addEventListener("pointermove", handleWindowPointerMove, true);
    window.addEventListener("pointerup", handleWindowPointerUp, true);
    return () => {
      surface.removeEventListener("pointerdown", handleSurfacePointerDown, true);
      window.removeEventListener("pointermove", handleWindowPointerMove, true);
      window.removeEventListener("pointerup", handleWindowPointerUp, true);
    };
  }, [mode, resolveMindmapCardPreview]);

  useEffect(() => {
    if (selectionState.selectedElementCount > 0) {
      setSelectedMindmap(null);
      setEditingMindmapNodeId(null);
    }
  }, [selectionState.selectedElementCount]);

  const panToMindmapNode = useCallback((mindmapId: string, nodeId?: string) => {
    const value = api.current;
    const targetMm = mindmapsRef.current.find((mm) => mm.id === mindmapId);
    if (!value || !targetMm) return;
    const layout = computeNativeMindmapLayout(targetMm, {
      resolveCardPreview: resolveMindmapCardPreview,
    });
    const state = value.getAppState();
    const rect = surfaceRef.current?.getBoundingClientRect();
    const viewW = rect?.width || state.width || 900;
    const viewH = rect?.height || state.height || 600;
    const targetNodeLayout = nodeId ? layout.nodeById.get(nodeId) : undefined;
    let nextZoom: number = state.zoom?.value ?? 1;
    let centerX: number;
    let centerY: number;
    if (targetNodeLayout) {
      nextZoom = Math.max(0.6, Math.min(2, nextZoom));
      centerX = targetNodeLayout.x + targetNodeLayout.width / 2;
      centerY = targetNodeLayout.y + targetNodeLayout.height / 2;
    } else {
      const contentW = Math.max(1, layout.bounds.width);
      const contentH = Math.max(1, layout.bounds.height);
      const fitZoom = Math.min(1, Math.max(64, viewW - 120) / contentW, Math.max(64, viewH - 120) / contentH);
      nextZoom = Math.max(0.25, Math.min(nextZoom, fitZoom));
      centerX = (layout.bounds.minX + layout.bounds.maxX) / 2;
      centerY = (layout.bounds.minY + layout.bounds.maxY) / 2;
    }
    controller.closeOverlays();
    controller.setSelection({ selectedElementCount: 0, selectedElementId: null });
    value.updateScene({
      appState: {
        zoom: { value: nextZoom as AppState["zoom"]["value"] },
        scrollX: viewW / (2 * nextZoom) - centerX,
        scrollY: viewH / (2 * nextZoom) - centerY,
        selectedElementIds: {},
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    setSelectedMindmap({ mindmapId: targetMm.id, nodeId: targetNodeLayout?.id ?? targetMm.rootId });
  }, [controller, resolveMindmapCardPreview]);

  const withCurrentMindmapsSnapshot = useCallback((snapshot: Snapshot): Snapshot => ({
    ...snapshot,
    data: {
      ...snapshot.data,
      [NATIVE_MINDMAP_STORAGE_KEY]: mindmapsRef.current,
    },
  }), []);

  const createNoteWithMindmaps = useMemo(() => (
    onCreateNote
      ? (request: CreateNoteInstanceRequest) => onCreateNote({
          ...request,
          canvas: withCurrentMindmapsSnapshot(request.canvas),
        })
      : undefined
  ), [onCreateNote, withCurrentMindmapsSnapshot]);

  const deleteNoteInstanceWithMindmaps = useMemo(() => (
    onDeleteNoteInstance
      ? (wsId: string, instanceId: string, canvas: Snapshot, expectedVersion: number) =>
          onDeleteNoteInstance(wsId, instanceId, withCurrentMindmapsSnapshot(canvas), expectedVersion)
      : undefined
  ), [onDeleteNoteInstance, withCurrentMindmapsSnapshot]);

  const publishPeerSnapshotWithMindmaps = useCallback((snapshot: Snapshot) => {
    publishPeerSnapshot(withCurrentMindmapsSnapshot(snapshot));
  }, [publishPeerSnapshot, withCurrentMindmapsSnapshot]);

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
    let createdChild: { id: string; version: number } | null = null;
    try {
      const child = await createWorkspace(sectionTitle, workspaceId);
      createdChild = { id: child.id, version: child.version };
      const minX = memberElements.length > 0 ? Math.min(...memberElements.map((el) => el.x)) : 120;
      const minY = memberElements.length > 0 ? Math.min(...memberElements.map((el) => el.y)) : 120;
      const dx = 120 - minX;
      const dy = 120 - minY;

      // Build deterministic ID and group remapping so arrow bindings, bound text, and groups stay intact.
      const idMap = new Map<string, string>();
      const groupIdMap = new Map<string, string>();
      for (const element of memberElements) {
        idMap.set(element.id, crypto.randomUUID());
        for (const gid of element.groupIds ?? []) {
          if (!groupIdMap.has(gid)) groupIdMap.set(gid, crypto.randomUUID());
        }
      }

      const remapMovedElement = (
        element: OrderedExcalidrawElement,
        customDataOverride?: Record<string, unknown>,
      ): OrderedExcalidrawElement => {
        const mappedId = idMap.get(element.id) ?? crypto.randomUUID();
        const updates: Record<string, unknown> = {
          id: mappedId,
          x: element.x + dx,
          y: element.y + dy,
          frameId: null,
          groupIds: (element.groupIds ?? []).map((gid) => groupIdMap.get(gid) ?? gid),
        };
        if ("containerId" in element && element.containerId) {
          updates.containerId = idMap.get(element.containerId) ?? null;
        }
        if (element.boundElements && element.boundElements.length > 0) {
          updates.boundElements = element.boundElements
            .filter((b) => idMap.has(b.id))
            .map((b) => ({ ...b, id: idMap.get(b.id)! }));
        }
        if ("startBinding" in element && element.startBinding?.elementId) {
          const nextTarget = idMap.get(element.startBinding.elementId);
          updates.startBinding = nextTarget
            ? { ...element.startBinding, elementId: nextTarget }
            : null;
        }
        if ("endBinding" in element && element.endBinding?.elementId) {
          const nextTarget = idMap.get(element.endBinding.elementId);
          updates.endBinding = nextTarget
            ? { ...element.endBinding, elementId: nextTarget }
            : null;
        }
        if (customDataOverride) {
          updates.customData = customDataOverride;
        }
        return newElementWith(element, updates as Partial<OrderedExcalidrawElement>);
      };

      // Copy Excalidraw image assets to the child workspace before saving its scene so moved images never 404.
      const imageFileIds = new Set<string>();
      for (const element of memberElements) {
        if (element.type === "image" && "fileId" in element && typeof element.fileId === "string" && element.fileId) {
          imageFileIds.add(element.fileId);
        }
      }
      for (const fileId of imageFileIds) {
        const loaded = await loadImageAsset(workspaceId, fileId);
        if (loaded?.blob) {
          await storeImageAsset(child.id, fileId, loaded.blob);
        }
      }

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
          nonNoteMembers.push(remapMovedElement(element));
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
        child.canvasVersion,
      );
      createdChild = { id: child.id, version: child.version + Math.max(0, childCanvasState.version - child.canvasVersion) };

      for (const { element, reference } of noteMembers) {
        const nextInstanceId = crypto.randomUUID();
        const nextCustomData = withCanvasNoteReference(element.customData, {
          ...reference,
          instanceId: nextInstanceId,
        });
        const normalizedElement = remapMovedElement(element, nextCustomData);
        const existingElements = (childCanvasState.canvas.data as { elements?: OrderedExcalidrawElement[] }).elements ?? [];
        const result = await createNoteInstance(child.id, {
          clientRequestId: crypto.randomUUID(),
          clientNoteId: reference.noteId,
          clientInstanceId: nextInstanceId,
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
        createdChild = { id: child.id, version: child.version + Math.max(0, childCanvasState.version - child.canvasVersion) };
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
                [DIAGRAM_DATA_KEY]: diagramsRef.current,
                [NATIVE_MINDMAP_STORAGE_KEY]: mindmapsRef.current,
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
      if (createdChild) {
        await deleteWorkspace(createdChild.id, createdChild.version).catch(() => undefined);
      }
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
    cascadeMovedSections,
    autoGrowSectionsForElements,
    syncElementFrameMembership,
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
    if (elementId.startsWith("mindmap:")) {
      panToMindmapNode(elementId.slice("mindmap:".length));
      return;
    }
    if (!canvasApi) return;
    const element = canvasApi.getSceneElements().find((candidate) => candidate.id === elementId && !candidate.isDeleted);
    if (!element) return;
    controller.closeOverlays();
    controller.setSelection({ selectedElementCount: 1, selectedElementId: element.id });
    canvasApi.updateScene({ appState: { selectedElementIds: { [element.id]: true } } });
    canvasApi.setViewport({ target: element, fit: "scale-down", animation: { duration: 250 } });
  }, [canvasApi, controller, panToMindmapNode]);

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

  const handleNoteRemovedForTimeline = useCallback((bundle: RemovedNoteBundle, entryId: string) => {
    if (isReplayingSpatialHistoryRef.current) return;
    spatialUndoTimelineRef.current.push({ kind: "note-remove", id: entryId, payload: bundle });
  }, []);

  const handleNoteRestoredFromToast = useCallback((entryId: string) => {
    spatialUndoTimelineRef.current.consumeUndoById(entryId);
  }, []);

  const handleNoteMovedFromStrip = useCallback((elementId: string) => {
    syncElementFrameMembership([elementId]);
  }, [syncElementFrameMembership]);

  const {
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
  } = useCanvasNotes({
    apiRef: api,
    surfaceRef,
    workspaceId,
    dark,
    canvasVersion,
    getCanvasVersion,
    onFlushCanvas,
    onPublishPeerSnapshot: publishPeerSnapshotWithMindmaps,
    diagramsRef,
    expectedAutoFitHeightRef,
    knownNoteInstanceIdsRef,
    lastRef: last,
    lastExternalSceneRef: lastExternalScene,
    sceneElements: sceneState.elements,
    selectedElementId: selectionState.selectedElementId,
    selectedElementCount: selectionState.selectedElementCount,
    editingNoteElementId,
    canvasOverlayInteractionActive,
    viewModeEnabled: sceneState.viewModeEnabled,
    onCreateNote: createNoteWithMindmaps,
    onSeedNote: noteStore?.seed,
    onDeleteNoteInstance: deleteNoteInstanceWithMindmaps,
    onFocusNote: focusNoteOnCanvas,
    onNoteRemoved: handleNoteRemovedForTimeline,
    onNoteRestoredFromToast: handleNoteRestoredFromToast,
    onNoteMoved: handleNoteMovedFromStrip,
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

  // Immediately strip any Note card from the Canvas when it is moved to Trash or deleted from any surface.
  useEffect(() => {
    if (sceneState.viewModeEnabled) return undefined;
    return subscribeEntityEvents((event) => {
      if (event.kind === "card-deleted") {
        removeNoteElementsByNoteIds([event.noteId]);
      }
    });
  }, [removeNoteElementsByNoteIds, sceneState.viewModeEnabled]);

  const handleSpatialUndo = useCallback((): boolean => {
    const timeline = spatialUndoTimelineRef.current;
    const top = timeline.peekUndo();
    if (!top) return false;
    timeline.undo();
    if (top.kind === "note-remove") {
      isReplayingSpatialHistoryRef.current = true;
      void restoreRemovedNotes(top.payload).finally(() => {
        isReplayingSpatialHistoryRef.current = false;
      });
      return true;
    }
    if (top.kind === "mindmap") {
      isReplayingSpatialHistoryRef.current = true;
      try {
        handleMindmapUndo();
      } finally {
        isReplayingSpatialHistoryRef.current = false;
      }
      return true;
    }
    const value = api.current;
    if (!value) return false;
    isReplayingSpatialHistoryRef.current = true;
    executeNativeAction(value, "undo");
    window.setTimeout(() => {
      isReplayingSpatialHistoryRef.current = false;
    }, 0);
    return true;
  }, [handleMindmapUndo, restoreRemovedNotes]);

  const handleSpatialRedo = useCallback((): boolean => {
    const timeline = spatialUndoTimelineRef.current;
    const top = timeline.peekRedo();
    if (!top) return false;
    timeline.redo();
    if (top.kind === "note-remove") {
      const targetIds = top.payload.restoredElementIds ?? [];
      if (targetIds.length > 0) {
        isReplayingSpatialHistoryRef.current = true;
        removeNotesByElementIds(targetIds, { pushHistory: false, showUndoToast: false });
        window.setTimeout(() => {
          isReplayingSpatialHistoryRef.current = false;
        }, 0);
      }
      return true;
    }
    if (top.kind === "mindmap") {
      isReplayingSpatialHistoryRef.current = true;
      try {
        handleMindmapRedo();
      } finally {
        isReplayingSpatialHistoryRef.current = false;
      }
      return true;
    }
    const value = api.current;
    if (!value) return false;
    isReplayingSpatialHistoryRef.current = true;
    executeNativeAction(value, "redo");
    window.setTimeout(() => {
      isReplayingSpatialHistoryRef.current = false;
    }, 0);
    return true;
  }, [handleMindmapRedo, removeNotesByElementIds]);

  const handleZoomToFitAll = useCallback(() => {
    const value = api.current;
    if (!value) return;
    const elements = value.getSceneElements();
    const mindmaps = mindmapsRef.current;
    if (mindmaps.length === 0) {
      const scrollApi = value as ExcalidrawImperativeAPI & {
        scrollToContent?: (target?: unknown, opts?: { fitToContent?: boolean; animate?: boolean }) => void;
      };
      if (scrollApi.scrollToContent) {
        scrollApi.scrollToContent(undefined, { fitToContent: true, animate: true });
        return;
      }
      executeNativeAction(value, "zoomToFit");
      return;
    }
    const mindmapBounds = mindmaps.map((mm) => {
      const layout = computeNativeMindmapLayout(mm, { resolveCardPreview: resolveMindmapCardPreview });
      return {
        x: layout.bounds.minX,
        y: layout.bounds.minY,
        width: Math.max(1, layout.bounds.width),
        height: Math.max(1, layout.bounds.height),
      };
    });
    const combined = computeSceneBounds(elements, mindmapBounds);
    if (!combined) return;
    const state = value.getAppState();
    const rect = surfaceRef.current?.getBoundingClientRect();
    const viewW = rect?.width || state.width || 900;
    const viewH = rect?.height || state.height || 600;
    const padding = 64;
    const availW = Math.max(64, viewW - padding * 2);
    const availH = Math.max(64, viewH - padding * 2);
    const fitZoom = Math.min(1, Math.max(0.1, Math.min(availW / Math.max(1, combined.width), availH / Math.max(1, combined.height))));
    const centerX = (combined.minX + combined.maxX) / 2;
    const centerY = (combined.minY + combined.maxY) / 2;
    value.updateScene({
      appState: {
        zoom: { value: fitZoom as AppState["zoom"]["value"] },
        scrollX: viewW / (2 * fitZoom) - centerX,
        scrollY: viewH / (2 * fitZoom) - centerY,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, [resolveMindmapCardPreview]);

  useEffect(() => onRegisterAuthoringFlush?.(async () => {
    await flushPendingAssets();
    await flushNotes();
  }), [flushNotes, flushPendingAssets, onRegisterAuthoringFlush]);

  const runImageExportActionRef = useRef<((name: "imageExport" | "copyAsPng" | "copyAsSvg") => boolean) | null>(null);

  const runCanvasAction = useCallback((name: CanvasRuntimeActionName) => {
    const value = api.current;
    if (!value) return;
    if (name === "deleteSelectedElements" && routeMapTileDeleteRef.current()) return;
    if (name === "deleteSelectedElements" && deleteSelectedNote()) return;
    if (name === "duplicateSelection" && duplicateSelectedNote()) return;
    if (name === "zoomToFit") {
      handleZoomToFitAll();
      return;
    }
    if (name === "copyAsPng" || name === "copyAsSvg") {
      if (runImageExportActionRef.current?.(name)) return;
    }
    if (name === "imageExport") {
      if (runImageExportActionRef.current?.("imageExport")) return;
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
  }, [deleteSelectedNote, duplicateSelectedNote, handleZoomToFitAll, showToast]);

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

  const { runImageExportAction } = useCanvasExportBridge({
    canvasApi,
    apiRef: api,
    dark,
    codeBlockViews,
    readNoteDocuments,
    workspaceTitles,
    mindmapsRef,
    resolveCardPreview: resolveMindmapCardPreview,
    showToast,
  });
  runImageExportActionRef.current = runImageExportAction;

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

  const [editingArrowId, setEditingArrowId] = useState<string | null>(null);

  const handleActivateNoteCard = useCallback(() => {
    return false;
  }, []);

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
    onStartEditArrow: setEditingArrowId,
    setEditingCodeBlockId,
    spawnDiagramBranch,
    beginNativeFlowchartPreview,
    commitNativeFlowchartPreview,
  });

  useCanvasPinch(surfaceRef, api);

  const currentCanvasNoteIds = useMemo(() => {
    const ids = new Set<string>();
    for (const element of sceneState.elements) {
      if (element.isDeleted) continue;
      const reference = readCanvasNoteReference(element);
      if (reference) ids.add(reference.noteId);
    }
    for (const mm of nativeMindmaps) {
      for (const node of mm.nodes) {
        if (node.noteId) ids.add(node.noteId);
      }
    }
    return ids;
  }, [nativeMindmaps, sceneState.elements]);

  const placeLinkedNoteOrAttach = useCallback(async (
    noteId: string,
    options?: { clientPoint?: { x: number; y: number }; allowDuplicate?: boolean },
  ) => {
    if (options?.clientPoint && typeof document !== "undefined") {
      const hitNodeEl = document
        .elementFromPoint(options.clientPoint.x, options.clientPoint.y)
        ?.closest<HTMLElement>("[data-mindmap-id][data-mindmap-node-id]");
      const targetMindmapId = hitNodeEl?.dataset.mindmapId;
      const targetNodeId = hitNodeEl?.dataset.mindmapNodeId;
      if (targetMindmapId && targetNodeId) {
        const targetMm = mindmapsRef.current.find((mm) => mm.id === targetMindmapId);
        if (targetMm) {
          const doc = noteStore?.readDocument(noteId);
          const label = (doc ? noteFirstLine(doc) : "") || "Card";
          const highlightColor = readCachedHighlightTone(noteId);
          const attached = attachCardToNode(targetMm, targetNodeId, {
            noteId,
            text: label,
            ...(highlightColor ? { highlightColor } : {}),
          });
          const next = mindmapsRef.current.map((mm) =>
            mm.id === targetMindmapId ? attached.mindmap : mm,
          );
          commitMindmaps(next, { recordHistory: true });
          handleSelectMindmapNode({ mindmapId: targetMindmapId, nodeId: attached.nodeId });
          showToast({ kind: "success", message: "Attached card to mindmap." });
          return;
        }
      }
    }
    await placeLinkedNote(noteId, options);
  }, [commitMindmaps, handleSelectMindmapNode, noteStore, placeLinkedNote, showToast]);

  useEffect(() => {
    if (sceneState.viewModeEnabled || !onCreateNote || !onRegisterNotePlacer) return;
    return onRegisterNotePlacer((noteId, options) => placeLinkedNoteOrAttach(noteId, options));
  }, [onCreateNote, onRegisterNotePlacer, placeLinkedNoteOrAttach, sceneState.viewModeEnabled]);

  useEffect(() => {
    if (mode === "map" || sceneState.viewModeEnabled || !onRegisterMindmapFromHighlights) return;
    return onRegisterMindmapFromHighlights((input) => {
      const value = api.current;
      const state = value?.getAppState();
      const bounds = surfaceRef.current?.getBoundingClientRect();
      const viewportWidth = bounds?.width || state?.width || 900;
      const viewportHeight = bounds?.height || state?.height || 600;
      const zoom = state?.zoom?.value || 1;
      const scrollX = state?.scrollX ?? 0;
      const scrollY = state?.scrollY ?? 0;
      const centerX = Math.round(viewportWidth / (2 * zoom) - scrollX - 90);
      const centerY = Math.round(viewportHeight / (2 * zoom) - scrollY - 24);
      const created = createMindmapFromPdfHighlights({
        x: centerX,
        y: centerY,
        sourceNoteId: input.sourceNoteId,
        sourceTitle: input.sourceTitle,
        highlights: input.highlights,
        groupBy: input.groupBy,
      });
      const next = [...mindmapsRef.current, created];
      commitMindmaps(next, { recordHistory: true });
      panToMindmapNode(created.id);
      showToast({ kind: "success", message: "Created mindmap from highlights." });
    });
  }, [commitMindmaps, mode, onRegisterMindmapFromHighlights, panToMindmapNode, sceneState.viewModeEnabled, showToast]);

  useEffect(() => {
    if (!onOutlineChange || selectionState.isManipulating) return;
    const readNoteTitle = (noteId: string) => {
      const doc = noteStore?.readDocument(noteId);
      return (doc ? noteFirstLine(doc) : "") || "Untitled Note";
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
        nativeMindmaps,
      );
      const items: CanvasOutlineItem[] = [
        ...tree.sections.flatMap((section) => flattenOutlineSection(section)),
        ...tree.ungrouped,
      ];
      const connected = listConnectedObjects(sceneState.elements, readNoteTitle, (wsId) => workspaceTitles?.get(wsId) ?? "Workspace");
      onOutlineChange(items, tree, connected);
    };

    let lastTitlesSignature = computeTitlesSignature();
    emitOutline();

    if (!noteStore || currentCanvasNoteIds.size === 0) return;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = noteStore.subscribe(() => {
      const nextTitlesSignature = computeTitlesSignature();
      if (nextTitlesSignature === lastTitlesSignature) return;
      lastTitlesSignature = nextTitlesSignature;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        emitOutline();
      }, 180);
    });
    return () => {
      unsubscribe();
      if (debounceTimer !== null) clearTimeout(debounceTimer);
    };
  }, [
    currentCanvasNoteIds,
    nativeMindmaps,
    noteStore,
    onOutlineChange,
    sceneState.elements,
    selectionState.isManipulating,
    workspaceTitles,
  ]);

  const selectedNoteElement = selectionState.selectedElementCount === 1
    ? sceneState.elements.find((element) => element.id === selectionState.selectedElementId && !element.isDeleted)
    : undefined;
  const selectedNoteReference = readCanvasNoteReference(selectedNoteElement);
  const selectedShortcutReference = readCanvasWorkspaceShortcut(selectedNoteElement);
  const selectedMindmapNoteId = useMemo(() => {
    if (!selectedMindmap) return null;
    const mm = nativeMindmaps.find((item) => item.id === selectedMindmap.mindmapId);
    return mm?.nodes.find((node) => node.id === selectedMindmap.nodeId)?.noteId ?? null;
  }, [nativeMindmaps, selectedMindmap]);

  useEffect(() => {
    const noteId = selectedNoteReference?.noteId ?? selectedMindmapNoteId ?? null;
    onSelectNoteId?.(noteId);
    if (selectedNoteReference?.noteId && altClickRef.current) {
      altClickRef.current = false;
      onOpenInSideCards?.(selectedNoteReference.noteId);
    }
  }, [onOpenInSideCards, onSelectNoteId, selectedMindmapNoteId, selectedNoteReference?.noteId]);

  useEffect(() => () => {
    onSelectNoteId?.(null);
  }, [onSelectNoteId]);

  const noteSurfaceActions = useNoteSurfaceActions();

  const handleUploadMediaFile = useCallback(async (file: File, clientPoint?: { x: number; y: number }) => {
    const mediaType = file.type === "application/pdf"
      ? "pdf"
      : file.type.startsWith("video/")
        ? "video"
        : null;
    if (!mediaType) {
      reportCanvasAssetError("Unsupported file type. Upload a PDF or video file.");
      return;
    }
    try {
      const title = file.name.replace(/\.[^.]+$/, "") || file.name;
      const created = await createNote(emptyNoteDocument(), { kind: "source" });
      const uploaded = await uploadNoteMediaAsset(created.id, file);
      const text = formatSourceMediaMarkdown({ title, mediaType, src: uploaded.src, includeHeading: false });
      const updated = await updateNote(created.id, markdownToNoteDocument(text), created.revision);
      noteStore?.seed(updated);
      if (mediaType === "pdf") {
        enqueuePdfBackgroundIndex({
          sourceNoteId: updated.id,
          assetId: uploaded.assetId,
          assetUrl: uploaded.src,
        });
      }
      await placeLinkedNoteOrAttach(updated.id, clientPoint ? { clientPoint } : undefined);
      notifyLibraryChanged();
      reportCanvasSuccess(`Uploaded ${file.name}`);
    } catch (error) {
      reportCanvasAssetError(error instanceof Error ? error.message : "Failed to upload media file.");
    }
  }, [noteStore, placeLinkedNoteOrAttach, reportCanvasAssetError, reportCanvasSuccess]);

  const resolveCardDropInsertion = useCallback((
    card: HTMLElement,
    cardRect: DOMRect,
    clientY: number,
  ): (NoteDocumentBlockInsertionTarget & { indicatorTop: number | null }) | undefined => {
    const contentRoot = card.querySelector<HTMLElement>(".notespace-note-content");
    if (!contentRoot) return undefined;

    const children = Array.from(contentRoot.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement,
    );
    if (children.length === 0) return undefined;

    let bestIndex = -1;
    let bestRect: DOMRect | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    let bestBlockId: string | null = null;

    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const rect = child.getBoundingClientRect();
      if (rect.height === 0 && rect.width === 0) continue;
      const directId = child.getAttribute("data-block-id") ?? child.getAttribute("data-note-block-id");
      const nestedId = directId
        ?? child.querySelector("[data-block-id], [data-note-block-id]")?.getAttribute("data-block-id")
        ?? child.querySelector("[data-note-block-id]")?.getAttribute("data-note-block-id")
        ?? null;

      if (clientY >= rect.top && clientY <= rect.bottom) {
        bestIndex = i;
        bestRect = rect;
        bestBlockId = nestedId;
        bestDist = 0;
        break;
      }
      const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
        bestRect = rect;
        bestBlockId = nestedId;
      }
    }

    if (bestIndex < 0 || !bestRect) return undefined;
    const midY = (bestRect.top + bestRect.bottom) / 2;
    const position: "before" | "after" = clientY < midY ? "before" : "after";
    const edgeScreenY = position === "before" ? bestRect.top : bestRect.bottom;
    const scaleY = card.offsetHeight > 0 && cardRect.height > 0 ? cardRect.height / card.offsetHeight : 1;
    const localTop = Math.round((edgeScreenY - cardRect.top) / (scaleY || 1));
    const maxTop = Math.max(8, (card.offsetHeight || Math.round(cardRect.height)) - 6);
    const indicatorTop = Math.max(6, Math.min(maxTop, localTop));

    return {
      targetBlockId: bestBlockId,
      position,
      fallbackIndex: position === "before" ? bestIndex : bestIndex + 1,
      indicatorTop,
    };
  }, []);

  const findNoteCardDropTargetAtPoint = useCallback((clientX: number, clientY: number): {
    kind: "canvas-note";
    elementId: string;
    insertion?: NoteDocumentBlockInsertionTarget & { indicatorTop: number | null };
  } | {
    kind: "mindmap-note";
    noteId: string;
    insertion?: NoteDocumentBlockInsertionTarget & { indicatorTop: number | null };
  } | null => {
    const surface = surfaceRef.current;
    if (!surface) return null;
    const cards = surface.querySelectorAll<HTMLElement>("[data-note-element], [data-mindmap-note-id]");
    for (let i = cards.length - 1; i >= 0; i -= 1) {
      const card = cards[i];
      if (card.dataset.noteElement && card.dataset.noteState !== "ready") continue;
      const rect = card.getBoundingClientRect();
      if (
        clientX >= rect.left
        && clientX <= rect.right
        && clientY >= rect.top
        && clientY <= rect.bottom
      ) {
        const insertion = resolveCardDropInsertion(card, rect, clientY);
        if (card.dataset.noteElement) {
          return { kind: "canvas-note", elementId: card.dataset.noteElement, insertion };
        }
        if (card.dataset.mindmapNoteId) {
          return { kind: "mindmap-note", noteId: card.dataset.mindmapNoteId, insertion };
        }
      }
    }
    return null;
  }, [resolveCardDropInsertion]);

  const handleDropExternalResourcesOnNoteCard = useCallback(
    async (
      target: {
        kind: "canvas-note";
        elementId: string;
        insertion?: NoteDocumentBlockInsertionTarget;
      } | {
        kind: "mindmap-note";
        noteId: string;
        insertion?: NoteDocumentBlockInsertionTarget;
      },
      extracted: readonly ExtractedExternalResource[],
    ) => {
      if (extracted.length === 0) return;
      const element = target.kind === "canvas-note"
        ? sceneState.elements.find((item) => item.id === target.elementId && !item.isDeleted)
        : undefined;
      const reference = element ? readCanvasNoteReference(element) : null;
      const noteId = target.kind === "canvas-note" ? reference?.noteId : target.noteId;
      if (!noteId) return;

      const store = noteStore ?? getSharedNoteStore();
      const entry = store.getSnapshot().entries[noteId];
      if (entry?.status === "ready" && entry.note.kind === "source") {
        reportCanvasAssetError("Cannot drop resources onto a source media card.");
        return;
      }

      try {
        const blocks = [];
        for (const item of extracted) {
          if (item.kind === "image-url") {
            blocks.push(createExternalImageBlock({ src: item.src, alt: item.label }));
            continue;
          }
          if (item.kind === "link") {
            const isPdfLink = /\.pdf(?:$|\?|#)/i.test(item.url);
            blocks.push(createCompactResourceBlock({
              mediaType: "file",
              src: item.url,
              title: item.label || item.url,
              mimeType: isPdfLink ? "application/pdf" : "text/uri-list",
            }));
            continue;
          }
          const { file, resourceType } = item;
          const title = file.name.replace(/\.[^.]+$/, "").trim() || file.name || "Attachment";
          if (resourceType === "image") {
            const assetId = crypto.randomUUID();
            let src: string;
            if (workspaceId.trim() !== "") {
              await storeImageAsset(workspaceId, assetId, file);
              src = `/api/workspaces/${encodeURIComponent(workspaceId)}/assets/${encodeURIComponent(assetId)}`;
            } else {
              const uploaded = await uploadNoteImageAsset(noteId, assetId, file);
              src = uploaded.src;
            }
            blocks.push(createExternalImageBlock({ src, alt: title, assetId }));
            continue;
          }
          if (resourceType === "pdf") {
            const created = await createNote(emptyNoteDocument(), { kind: "source" });
            let updated;
            let uploadedAsset: { assetId: string; src: string };
            try {
              const uploaded = await uploadNoteMediaAsset(created.id, file);
              uploadedAsset = uploaded;
              updated = await updateNote(
                created.id,
                markdownToNoteDocument(formatSourceMediaMarkdown({ title, mediaType: "pdf", src: uploaded.src })),
                created.revision,
              );
            } catch (uploadError) {
              await deleteNote(created.id).catch(() => undefined);
              throw uploadError;
            }
            store.seed(updated);
            enqueuePdfBackgroundIndex({
              sourceNoteId: updated.id,
              assetId: uploadedAsset.assetId,
              assetUrl: uploadedAsset.src,
            });
            notifyLibraryChanged();
            blocks.push(createCompactResourceBlock({
              mediaType: "pdf",
              src: `/cards/${encodeURIComponent(updated.id)}`,
              title: file.name || title,
              noteId: updated.id,
              mimeType: "application/pdf",
            }));
            continue;
          }
          const uploaded = await uploadNoteMediaAsset(noteId, file);
          blocks.push(createCompactResourceBlock({
            mediaType: "file",
            src: uploaded.src,
            title: file.name || title,
            assetId: uploaded.assetId,
            mimeType: uploaded.mimeType || file.type,
          }));
        }
        if (blocks.length === 0) return;

        let currentDoc = store.readDocument(noteId);
        if (!currentDoc) {
          const loaded = await getNote(noteId);
          store.seed(loaded);
          currentDoc = loaded.document;
        }
        const nextDoc = insertBlocksIntoNoteDocument(currentDoc, blocks, target.insertion);
        store.queue(noteId, nextDoc);
        if (element && reference?.compact === true) {
          toggleFoldNote(element.id, reference);
        }
        reportCanvasSuccess(blocks.length === 1 ? "Added resource to note card" : `Added ${blocks.length} resources to note card`);
      } catch (error) {
        reportCanvasAssetError(error instanceof Error ? error.message : "Could not add resource to note card.");
      }
    },
    [noteStore, reportCanvasAssetError, reportCanvasSuccess, sceneState.elements, toggleFoldNote, workspaceId],
  );

  const handleOpenNoteFullPage = useCallback((noteId: string) => {
    void router?.navigate({
      to: "/cards/$noteId",
      params: { noteId },
    });
  }, [router]);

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
  const handleInsertTodayJournal = useCallback(() => {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    void ensureJournalNote(today)
      .then((journal) => {
        noteStore?.seed(journal);
        return placeLinkedNote(journal.id);
      })
      .catch((error) => {
        reportCanvasAssetError(error instanceof Error ? error.message : "Could not place today's journal.");
      });
  }, [noteStore, placeLinkedNote, reportCanvasAssetError]);

  const handlePlaceJournalCalendar = useCallback((config: JournalCalendarConfig) => {
    const startUtc = parseIsoDateUtc(config.startDate);
    const endUtc = parseIsoDateUtc(config.endDate);
    if (startUtc === null || endUtc === null || endUtc < startUtc) {
      reportCanvasAssetError("Enter a valid journal date range.");
      return;
    }

    let cancelled = false;
    let toastId: string | null = null;

    void (async () => {
      const entryMap = config.onlyPopulated
        ? new Map((await getJournalOverview({ includeTodos: false })).entries.map((e) => [e.date, e]))
        : null;

      const dateEntries: Array<{ iso: string; utcMs: number }> = [];
      for (let dayOffset = 0; dayOffset < MAX_JOURNAL_CALENDAR_DAYS; dayOffset += 1) {
        const utcMs = startUtc + dayOffset * UTC_DAY_MS;
        if (utcMs > endUtc) break;
        const iso = formatUtcIsoDate(utcMs);
        if (entryMap) {
          const entry = entryMap.get(iso);
          if (!entry || entry.isEmpty) continue;
        }
        dateEntries.push({ iso, utcMs });
      }
      if (dateEntries.length === 0) {
        reportCanvasAssetError("No journal entries matched that range.");
        return;
      }

      toastId = showToast({
        kind: "loading",
        message: `Preparing ${dateEntries.length} journal card${dateEntries.length === 1 ? "" : "s"}…`,
        duration: Infinity,
        action: {
          label: "Cancel",
          onClick: () => {
            cancelled = true;
          },
        },
      });

      const journals = await ensureJournalNotesBatch(dateEntries.map((entry) => entry.iso));
      for (const journal of journals) {
        if (journal) noteStore?.seed(journal);
      }

      if (cancelled) {
        if (toastId) dismissToast(toastId);
        showToast({ kind: "info", message: "Journal calendar placement cancelled." });
        return;
      }

      const value = api.current;
      if (!value) {
        if (toastId) dismissToast(toastId);
        return;
      }

      const cols = config.layout === "calendar" ? 7 : config.columns;
      const appState = value.getAppState();
      const baseX = -appState.scrollX + 120;
      const baseY = -appState.scrollY + 120;
      const startDowRaw = new Date(startUtc).getUTCDay();
      const startDow = startDowRaw === 0 ? 6 : startDowRaw - 1;

      const skeletons: ExcalidrawElementSkeleton[] = [];
      const journalIds: string[] = [];

      for (let idx = 0; idx < dateEntries.length; idx += 1) {
        const journal = journals[idx];
        const entry = dateEntries[idx]!;
        if (!journal) continue;
        let col = idx % cols;
        let row = Math.floor(idx / cols);
        if (config.layout === "calendar") {
          const dow = new Date(entry.utcMs).getUTCDay();
          col = dow === 0 ? 6 : dow - 1;
          const daysSinceStart = Math.round((entry.utcMs - startUtc) / UTC_DAY_MS);
          row = Math.floor((daysSinceStart + startDow) / 7);
        }
        skeletons.push({
          type: "rectangle",
          x: baseX + col * 350,
          y: baseY + row * 240,
          width: 320,
          height: NOTE_CARD_MIN_HEIGHT,
          strokeColor: dark ? "#68707a" : "#b8bec7",
          backgroundColor: dark ? "#25282d" : "#ffffff",
          fillStyle: "solid",
          strokeWidth: 1,
          roughness: 0,
          roundness: { type: 3 },
          opacity: 0,
        });
        journalIds.push(journal.id);
      }

      const converted = convertToExcalidrawElements(skeletons) as OrderedExcalidrawElement[];
      const placedElements = converted.map((el, idx) => {
        const instanceId = crypto.randomUUID();
        knownNoteInstanceIdsRef.current.add(instanceId);
        return newElementWith(el, {
          customData: withCanvasNoteReference(el.customData, {
            noteId: journalIds[idx]!,
            instanceId,
            workspaceId,
          }),
        });
      });

      const nextElements = [
        ...value.getSceneElementsIncludingDeleted(),
        ...placedElements,
      ] as OrderedExcalidrawElement[];
      value.updateScene({
        elements: nextElements,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      setSceneElements(nextElements);
      setHasElements(true);
      emitSectionSnapshot(nextElements, value.getAppState());

      if (toastId) {
        updateToast(toastId, {
          kind: "success",
          message: `Placed ${placedElements.length} journal card${placedElements.length === 1 ? "" : "s"}.`,
          action: undefined,
        });
      }
    })().catch((error) => {
      if (toastId) dismissToast(toastId);
      reportCanvasAssetError(error instanceof Error ? error.message : "Could not place journal calendar.");
    });
  }, [
    dark,
    dismissToast,
    emitSectionSnapshot,
    noteStore,
    reportCanvasAssetError,
    setHasElements,
    setSceneElements,
    showToast,
    updateToast,
    workspaceId,
  ]);

  const commitArrowLabel = useCallback((arrowId: string, label: string) => {
    setEditingArrowId(null);
    const value = api.current;
    if (!value) return;
    const all = value.getSceneElementsIncludingDeleted();
    const target = all.find((el) => el.id === arrowId);
    // Confirming an unchanged label must not become an undo step.
    if (!target || readConnectionLabel(target) === label.trim()) return;
    const next = all.map((el) =>
      el.id === arrowId && el.type === "arrow"
        ? newElementWith(el, { customData: withConnectionLabelData(el.customData, label) })
        : el,
    ) as OrderedExcalidrawElement[];
    value.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(next);
    emitSectionSnapshot(next, value.getAppState());
  }, [emitSectionSnapshot, setSceneElements]);

  const openInSideCardsTarget = noteSurfaceActions.openInSideCards ?? onOpenInSideCards;

  const insertNativeMindmap = useCallback(() => {
    const value = api.current;
    if (!value) return;
    const state = value.getAppState();
    const bounds = surfaceRef.current?.getBoundingClientRect();
    const viewportWidth = bounds?.width || state.width || 900;
    const viewportHeight = bounds?.height || state.height || 600;
    const zoom = state.zoom.value || 1;
    const centerX = Math.round(viewportWidth / (2 * zoom) - state.scrollX - 90);
    const centerY = Math.round(viewportHeight / (2 * zoom) - state.scrollY - 24);
    const created = createMindmap({ x: centerX, y: centerY });
    const next = [...mindmapsRef.current, created];
    commitMindmaps(next, { recordHistory: true });
    handleSelectMindmapNode({ mindmapId: created.id, nodeId: created.rootId });
    setEditingMindmapNodeId(created.rootId);
  }, [commitMindmaps, handleSelectMindmapNode]);

  const handleCreateMindmapFromCard = useCallback((
    element: OrderedExcalidrawElement,
    noteRef: NonNullable<ReturnType<typeof readCanvasNoteReference>>,
  ) => {
    const doc = noteStore?.readDocument(noteRef.noteId);
    const rootText = (doc ? noteFirstLine(doc) : "") || "Central Topic";
    const highlightColor = readCachedHighlightTone(noteRef.noteId);
    const created = createMindmap({
      x: Math.round(element.x),
      y: Math.round(element.y),
      rootText,
      noteId: noteRef.noteId,
    });
    const withHighlight = highlightColor
      ? {
          ...created,
          nodes: created.nodes.map((node) =>
            node.id === created.rootId ? { ...node, highlightColor } : node,
          ),
        }
      : created;
    const next = [...mindmapsRef.current, withHighlight];
    commitMindmaps(next, { recordHistory: true });
    removeMissingNote(element.id);
    handleSelectMindmapNode({ mindmapId: withHighlight.id, nodeId: withHighlight.rootId });
    reportCanvasSuccess("Converted card into Mindmap");
  }, [commitMindmaps, handleSelectMindmapNode, noteStore, removeMissingNote, reportCanvasSuccess]);

  const handleLocateMindmapCardInPdf = useCallback((noteId: string) => {
    if (!openInSideCardsTarget) return;
    const doc = noteStore?.readDocument(noteId);
    const loc = doc ? extractSourceLocationFromMarkdown(noteDocumentToMarkdown(doc)) : null;
    if (loc) {
      openInSideCardsTarget(loc.noteId, {
        page: loc.page,
        highlightId: loc.highlightId,
        timestampSeconds: loc.timestampSeconds,
      });
      return;
    }
    openInSideCardsTarget(noteId);
  }, [noteStore, openInSideCardsTarget]);

  const handleTurnMindmapNodeIntoCard = useCallback((mindmapId: string, nodeId: string, text: string) => {
    void (async () => {
      try {
        const label = text.trim() || "Mindmap topic";
        const created = await createNote(markdownToNoteDocument(`# ${label}\n`), { kind: "note" });
        noteStore?.seed(created);
        const next = mindmapsRef.current.map((mm) =>
          mm.id === mindmapId
            ? linkNodeToCard(mm, nodeId, { noteId: created.id, text: label })
            : mm,
        );
        commitMindmaps(next, { recordHistory: true });
        notifyLibraryChanged();
        reportCanvasSuccess("Converted node into Card");
      } catch (error) {
        reportCanvasAssetError(error instanceof Error ? error.message : "Could not turn node into card.");
      }
    })();
  }, [commitMindmaps, noteStore, reportCanvasAssetError, reportCanvasSuccess]);

  const handleDetachMindmapNodeToWhiteboard = useCallback((params: {
    mindmapId: string;
    nodeId: string;
    node: NativeMindmapNode;
    worldPoint: { x: number; y: number };
  }) => {
    void (async () => {
      try {
        if (params.node.noteId) {
          await insertNote(params.node.noteId, { position: params.worldPoint, autoEdit: false });
        } else {
          const label = params.node.text.trim() || "Topic";
          await insertNote(undefined, {
            position: params.worldPoint,
            document: markdownToNoteDocument(`# ${label}\n`),
            autoEdit: false,
          });
        }
        reportCanvasSuccess("Detached to Whiteboard");
      } catch (error) {
        reportCanvasAssetError(error instanceof Error ? error.message : "Could not detach node to Whiteboard.");
      }
    })();
  }, [insertNote, reportCanvasAssetError, reportCanvasSuccess]);

  const handleCopyMindmapMarkdown = useCallback((_mindmapId: string, markdown: string) => {
    void navigator.clipboard?.writeText(markdown).then(() => {
      showToast({ kind: "success", message: "Mindmap copied as Markdown." });
    }).catch(() => {
      showToast({ kind: "error", message: "Could not copy Markdown." });
    });
  }, [showToast]);

  const handleExportMindmapSvg = useCallback((mindmapId: string, svg: string) => {
    if (typeof document === "undefined" || typeof Blob === "undefined") return;
    const mm = mindmapsRef.current.find((item) => item.id === mindmapId);
    const rootNode = mm?.nodes.find((node) => node.id === mm.rootId);
    const title = rootNode?.text.trim() || "mindmap";
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "mindmap";
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slug}.svg`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    showToast({ kind: "success", message: "Mindmap SVG exported." });
  }, [showToast]);

  const findMindmapNodeAtScenePoint = useCallback((sceneX: number, sceneY: number): NativeMindmapSelection | null => {
    const margin = 16;
    for (const mm of mindmapsRef.current) {
      const layout = computeNativeMindmapLayout(mm, {
        resolveCardPreview: resolveMindmapCardPreview,
      });
      if (
        sceneX < layout.bounds.minX - margin
        || sceneX > layout.bounds.maxX + margin
        || sceneY < layout.bounds.minY - margin
        || sceneY > layout.bounds.maxY + margin
      ) {
        continue;
      }
      for (const nodeLayout of layout.nodes) {
        if (
          sceneX >= nodeLayout.x - margin
          && sceneX <= nodeLayout.x + nodeLayout.width + margin
          && sceneY >= nodeLayout.y - margin
          && sceneY <= nodeLayout.y + nodeLayout.height + margin
        ) {
          return { mindmapId: mm.id, nodeId: nodeLayout.id };
        }
      }
    }
    return null;
  }, [resolveMindmapCardPreview]);

  const prevManipulatingRef = useRef(false);
  const preDragPositionsRef = useRef<Map<string, { x: number; y: number; width: number; height: number }>>(new Map());

  useEffect(() => {
    if (mode === "map") return;
    const wasManipulating = prevManipulatingRef.current;
    const isManipulating = selectionState.isManipulating;
    prevManipulatingRef.current = isManipulating;

    if (!wasManipulating && isManipulating) {
      const map = new Map<string, { x: number; y: number; width: number; height: number }>();
      for (const el of sceneState.elements) {
        if (!el.isDeleted) map.set(el.id, { x: el.x, y: el.y, width: el.width, height: el.height });
      }
      preDragPositionsRef.current = map;
      return;
    }

    if (isManipulating && mindmapsRef.current.length > 0 && selectionState.selectedElementCount === 1 && selectionState.selectedElementId) {
      const draggedEl = sceneState.elements.find((el) => el.id === selectionState.selectedElementId && !el.isDeleted);
      if (draggedEl && readCanvasNoteReference(draggedEl)) {
        const hit = findMindmapNodeAtScenePoint(
          draggedEl.x + draggedEl.width / 2,
          draggedEl.y + draggedEl.height / 2,
        );
        setExternalMindmapDropTarget((prev) => (
          prev?.mindmapId === hit?.mindmapId && prev?.nodeId === hit?.nodeId ? prev : hit
        ));
      } else {
        setExternalMindmapDropTarget((prev) => (prev ? null : prev));
      }
      return;
    }

    if (wasManipulating && !isManipulating) {
      setExternalMindmapDropTarget(null);
      // First cascade any moved parent sections to their nested child sections and child members.
      cascadeMovedSections(preDragPositionsRef.current);

      const movedIds: string[] = [];
      const resizedIds: string[] = [];
      for (const el of sceneState.elements) {
        if (el.isDeleted) continue;
        const prev = preDragPositionsRef.current.get(el.id);
        if (!prev) continue;
        const moved = Math.abs(prev.x - el.x) > 1 || Math.abs(prev.y - el.y) > 1;
        const resized = Math.abs(prev.width - el.width) > 1 || Math.abs(prev.height - el.height) > 1;
        if (moved) movedIds.push(el.id);
        else if (resized) resizedIds.push(el.id);
      }
      if (movedIds.length === 1 && mindmapsRef.current.length > 0) {
        const movedEl = sceneState.elements.find((el) => el.id === movedIds[0] && !el.isDeleted);
        const noteRef = movedEl ? readCanvasNoteReference(movedEl) : null;
        if (movedEl && noteRef) {
          const hit = findMindmapNodeAtScenePoint(
            movedEl.x + movedEl.width / 2,
            movedEl.y + movedEl.height / 2,
          );
          if (hit) {
            const targetMm = mindmapsRef.current.find((mm) => mm.id === hit.mindmapId);
            if (targetMm) {
              const doc = noteStore?.readDocument(noteRef.noteId);
              const label = (doc ? noteFirstLine(doc) : "") || "Card";
              const highlightColor = readCachedHighlightTone(noteRef.noteId);
              const attached = attachCardToNode(targetMm, hit.nodeId, {
                noteId: noteRef.noteId,
                text: label,
                ...(highlightColor ? { highlightColor } : {}),
              });
              const next = mindmapsRef.current.map((mm) =>
                mm.id === hit.mindmapId ? attached.mindmap : mm,
              );
              commitMindmaps(next, { recordHistory: true });
              handleSelectMindmapNode({ mindmapId: hit.mindmapId, nodeId: attached.nodeId });
              removeMissingNote(movedEl.id);
              showToast({ kind: "success", message: "Attached card to mindmap." });
              return;
            }
          }
        }
      }
      if (movedIds.length > 0) {
        syncElementFrameMembership(movedIds);
      }
      if (resizedIds.length > 0) {
        autoGrowSectionsForElements(resizedIds);
      }
    }
  }, [
    autoGrowSectionsForElements,
    cascadeMovedSections,
    commitMindmaps,
    findMindmapNodeAtScenePoint,
    handleSelectMindmapNode,
    mode,
    noteStore,
    removeMissingNote,
    sceneState.elements,
    selectionState.isManipulating,
    selectionState.selectedElementCount,
    selectionState.selectedElementId,
    showToast,
    syncElementFrameMembership,
  ]);

  const resizeNoteElement = useCallback((elementId: string, width: number, heightMode: "auto" | "fixed", height?: number) => {
    const value = api.current;
    if (!value) return;
    const all = value.getSceneElementsIncludingDeleted();
    let next = all.map((el) => {
      if (el.id !== elementId) return el;
      const ref = readCanvasNoteReference(el);
      if (!ref) return el;
      return newElementWith(el, {
        width,
        ...(height !== undefined ? { height } : {}),
        customData: withCanvasNoteReference(el.customData, {
          ...ref,
          heightMode,
          ...(height !== undefined ? { expandedHeight: height } : {}),
        }),
      });
    }) as OrderedExcalidrawElement[];
    const growthUpdates = computeAutoGrownSectionUpdates(next, [elementId], 28);
    if (growthUpdates.size > 0) {
      next = next.map((el) => {
        const nextBounds = growthUpdates.get(el.id);
        return nextBounds ? newElementWith(el, nextBounds) : el;
      }) as OrderedExcalidrawElement[];
    }
    value.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    setSceneElements(next);
    emitSectionSnapshot(next, value.getAppState());
  }, [emitSectionSnapshot, setSceneElements]);

  const copyCardLink = useCallback((noteId: string) => {
    const url = typeof window !== "undefined"
      ? `${window.location.origin}/workspaces/${workspaceId}?noteId=${encodeURIComponent(noteId)}`
      : `/workspaces/${workspaceId}?noteId=${encodeURIComponent(noteId)}`;
    void navigator.clipboard?.writeText(url).then(() => {
      showToast({ kind: "success", message: "Card link copied." });
    }).catch(() => {
      showToast({ kind: "error", message: "Could not copy link." });
    });
  }, [showToast, workspaceId]);

  // Grid and object snapping are shared preferences: whatever this board now shows becomes the
  // setting every whiteboard and the Map open with (Heptabase v1.117.0).
  useEffect(() => {
    const appState = canvasApi?.getAppState();
    if (!appState) return;
    const patch: Partial<CanvasDisplayPrefs> = {};
    if (displayPrefs.gridMode !== appState.gridModeEnabled) patch.gridMode = appState.gridModeEnabled;
    if (displayPrefs.objectsSnap !== appState.objectsSnapModeEnabled) patch.objectsSnap = appState.objectsSnapModeEnabled;
    if (Object.keys(patch).length > 0) updateDisplayPrefs(patch);
  }, [
    canvasApi,
    displayPrefs.gridMode,
    displayPrefs.objectsSnap,
    sceneState.gridModeEnabled,
    sceneState.objectsSnapModeEnabled,
    updateDisplayPrefs,
  ]);

  const selectedMapTiles = useCallback(() => {
    const selectedIds = canvasApi?.getAppState().selectedElementIds ?? {};
    const selected = sceneState.elements.filter((element) => selectedIds[element.id] && !element.isDeleted);
    const tiles = selected.flatMap((element) => {
      const reference = readCanvasWorkspaceShortcut(element);
      return reference ? [{ element, workspaceId: reference.targetWorkspaceId }] : [];
    });
    return { selectedCount: selected.length, tiles };
  }, [canvasApi, sceneState.elements]);

  // Map Delete removes the whiteboard itself (after confirmation), never just its tile; a tile
  // removed alone would come back on the next load. Returns true when the Map handled it.
  const routeMapTileDelete = useCallback((): boolean => {
    if (mode !== "map") return false;
    const { selectedCount, tiles } = selectedMapTiles();
    if (tiles.length === 0) return false;
    if (selectedCount === 1 && onMapTileCommand) {
      onMapTileCommand(tiles[0].workspaceId, "delete");
    } else {
      showToast({ kind: "info", message: "Select one whiteboard to delete it." });
    }
    return true;
  }, [mode, onMapTileCommand, selectedMapTiles, showToast]);
  const routeMapTileDeleteRef = useRef(routeMapTileDelete);
  routeMapTileDeleteRef.current = routeMapTileDelete;

  // Heptabase whiteboard map keys: arrows change the selected whiteboard, Ctrl/Cmd+M moves it,
  // Delete/Backspace deletes it. Shapes keep Excalidraw's own arrow nudging.
  useEffect(() => {
    if (mode !== "map" || !canvasApi) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || hasActiveOverlay()) return;
      if (isTextInputTarget(event.target) || !isFocusedInCanvasSurface(event.target)) return;
      const appState = canvasApi.getAppState() as AppState & { editingLinearElement?: unknown };
      if (appState.editingTextElement || appState.editingLinearElement || appState.openDialog || appState.viewModeEnabled) return;
      const mod = event.ctrlKey || event.metaKey;
      const { selectedCount, tiles } = selectedMapTiles();
      const consume = () => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };

      const direction = !mod && !event.altKey && !event.shiftKey ? arrowKeyDirection(event.key) : null;
      if (direction && (selectedCount === 0 || (selectedCount === 1 && tiles.length === 1))) {
        const boxes = sceneState.elements
          .filter((element) => !element.isDeleted && readCanvasWorkspaceShortcut(element))
          .map((element) => ({ id: element.id, x: element.x, y: element.y, width: element.width, height: element.height }));
        const nextId = nextTileInDirection(boxes, tiles[0]?.element.id ?? null, direction);
        consume();
        if (!nextId) return;
        const next = sceneState.elements.find((element) => element.id === nextId);
        controller.setSelection({ selectedElementCount: 1, selectedElementId: nextId });
        canvasApi.updateScene({ appState: { selectedElementIds: { [nextId]: true } } });
        if (next && isViewportEmptyOfElements(
          [next],
          { zoom: appState.zoom.value, scrollX: appState.scrollX, scrollY: appState.scrollY },
          surfaceSize,
        )) {
          canvasApi.setViewport({ target: next, fit: "scale-down", animation: { duration: 250 } });
        }
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "m") {
        if (selectedCount === 1 && tiles.length === 1 && onMapTileCommand) {
          consume();
          onMapTileCommand(tiles[0].workspaceId, "move");
        }
        return;
      }
      if (!mod && !event.altKey && (event.key === "Delete" || event.key === "Backspace") && tiles.length > 0) {
        consume();
        routeMapTileDeleteRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [canvasApi, controller, mode, onMapTileCommand, sceneState.elements, selectedMapTiles, surfaceSize]);

  useEffect(() => {
    if (mode === "map") return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || hasActiveOverlay()) return;
      if (isTextInputTarget(event.target) || editingNoteElementId || editingCodeBlockId || editingMindmapNodeId || editingArrowId) {
        return;
      }
      if (!isFocusedInCanvasSurface(event.target)) return;

      const appState = canvasApi?.getAppState() as (AppState & { editingLinearElement?: unknown }) | undefined;
      if (appState?.editingTextElement || appState?.editingLinearElement || appState?.openDialog) return;
      const isViewMode = Boolean(appState?.viewModeEnabled);
      const lowerKey = event.key.toLowerCase();
      const mod = event.ctrlKey || event.metaKey;

      // Unified chronological Spatial Undo/Redo across Canvas + Mindmap + Note removal.
      if (!isViewMode && mod && !event.altKey && lowerKey === "z") {
        if (event.shiftKey) {
          if (handleSpatialRedo()) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        } else if (handleSpatialUndo()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      if (!isViewMode && mod && !event.altKey && !event.shiftKey && lowerKey === "y") {
        if (handleSpatialRedo()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }

      // Select All (Ctrl/Cmd+A): include all Mindmaps alongside Excalidraw elements.
      if (mod && !event.altKey && !event.shiftKey && lowerKey === "a") {
        if (mindmapsRef.current.length > 0) {
          setSelectedMindmapIds(new Set(mindmapsRef.current.map((m) => m.id)));
          if (mindmapsRef.current.length === 1 && sceneState.elements.every((el) => el.isDeleted)) {
            const only = mindmapsRef.current[0]!;
            setSelectedMindmap({ mindmapId: only.id, nodeId: only.rootId });
          }
        }
        return;
      }

      // Delete / Backspace on marquee- or Select-All-selected Mindmaps.
      if (!isViewMode && !mod && !event.altKey && (event.key === "Delete" || event.key === "Backspace")) {
        if (selectedMindmapIds.size > 0) {
          const remaining = mindmapsRef.current.filter((m) => !selectedMindmapIds.has(m.id));
          commitMindmaps(remaining, { recordHistory: true });
          setSelectedMindmapIds(new Set());
          setSelectedMindmap(null);
          if (selectionState.selectedElementCount === 0) {
            event.preventDefault();
            event.stopPropagation();
          }
          return;
        }
      }

      if (event.key === "Escape" && selectedMindmapIds.size > 0) {
        setSelectedMindmapIds(new Set());
        setSelectedMindmap(null);
      }

      if (!isViewMode && mod && event.shiftKey && !event.altKey && lowerKey === "g") {
        if (selectionState.selectedElementCount >= 1) {
          event.preventDefault();
          event.stopPropagation();
          createSectionAroundSelection();
          return;
        }
      }
      const mindmapNodeHasFocus = Boolean(
        selectedMindmap
        && document.activeElement instanceof Element
        && document.activeElement.closest("[data-mindmap-canvas-mode]"),
      );
      if (!isViewMode && !mindmapNodeHasFocus && !mod && !event.altKey && !event.shiftKey) {
        if (lowerKey === "c") {
          canvasApi?.setActiveTool({ type: "arrow" });
          return;
        }
        if (lowerKey === "g" || lowerKey === "f") {
          canvasApi?.setActiveTool({ type: "frame" });
          return;
        }
        if (lowerKey === "m") {
          event.preventDefault();
          insertNativeMindmap();
          return;
        }
      }

      const selectedId = selectionState.selectedElementId;
      if (!selectedId || selectionState.selectedElementCount !== 1) return;
      const selectedEl = sceneState.elements.find((el) => el.id === selectedId && !el.isDeleted);
      if (!selectedEl) return;

      const noteRef = readCanvasNoteReference(selectedEl);
      if (noteRef) {
        if (event.key === "Enter" && event.altKey && !mod && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          onOpenInSideCards?.(noteRef.noteId);
          return;
        }
        if (event.key === "Enter" && mod && event.shiftKey && !event.altKey) {
          event.preventDefault();
          event.stopPropagation();
          handleOpenNoteFullPage(noteRef.noteId);
          return;
        }
        if (event.key === "Enter" && mod && !event.altKey && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          onOpenInSideCards?.(noteRef.noteId);
          return;
        }
        if (!isViewMode && mod && !event.altKey && !event.shiftKey && (event.key === "Delete" || event.key === "Backspace")) {
          event.preventDefault();
          event.stopPropagation();
          setTrashNoteId(noteRef.noteId);
          return;
        }
        if (mod && !event.altKey && !event.shiftKey && lowerKey === "l") {
          event.preventDefault();
          event.stopPropagation();
          copyCardLink(noteRef.noteId);
          return;
        }
        // Keep Alt+Shift+I unhijacked for RightDockPanel; only bind Ctrl/Cmd+Shift+I here.
        if (mod && !event.altKey && event.shiftKey && lowerKey === "i") {
          event.preventDefault();
          event.stopPropagation();
          onOpenNoteInfo?.(noteRef.noteId);
          return;
        }
      }

      if (!isViewMode && selectedEl.type === "arrow" && event.key === "Enter" && !mod && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        setEditingArrowId(selectedEl.id);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [
    canvasApi,
    commitMindmaps,
    copyCardLink,
    createSectionAroundSelection,
    editingArrowId,
    editingCodeBlockId,
    editingMindmapNodeId,
    editingNoteElementId,
    handleOpenNoteFullPage,
    handleSpatialRedo,
    handleSpatialUndo,
    insertNativeMindmap,
    mode,
    onOpenInSideCards,
    onOpenNoteInfo,
    sceneState.elements,
    selectedMindmap,
    selectedMindmapIds,
    selectionState.selectedElementCount,
    selectionState.selectedElementId,
    setTrashNoteId,
  ]);

  const selectedNoteElements = (() => {
    if (!objectContextMenu || selectionState.selectedElementCount <= 1 || !canvasApi) return [];
    const selectedIds = canvasApi.getAppState().selectedElementIds;
    const selected = sceneState.elements.filter((element) => selectedIds[element.id] && !element.isDeleted);
    if (selected.length < 2) return [];
    if (!selected.every((element) => Boolean(readCanvasNoteReference(element)))) return [];
    return selected;
  })();

  const selectedNoteEntry = selectedNoteReference ? noteStore?.getSnapshot().entries[selectedNoteReference.noteId] : undefined;
  const selectedNoteKind = selectedNoteEntry?.status === "ready" ? selectedNoteEntry.note.kind : undefined;
  const selectedNoteMarkdown = selectedNoteKind === "highlight" && selectedNoteEntry?.status === "ready"
    ? noteDocumentToMarkdown(selectedNoteEntry.note.document)
    : "";
  const selectedHighlightLoc = selectedNoteMarkdown
    ? extractSourceLocationFromMarkdown(selectedNoteMarkdown)
    : null;
  const selectedHighlightSourceTitle = selectedHighlightLoc
    ? (() => {
        const sourceEntry = noteStore?.getSnapshot().entries[selectedHighlightLoc.noteId];
        const fromStore = sourceEntry?.status === "ready" ? noteFirstLine(sourceEntry.note.document).trim() : "";
        if (fromStore) return fromStore;
        const match = /Source:\s*\[([^\]]+)\]/i.exec(selectedNoteMarkdown);
        return match ? match[1].replace(/\s*·\s*(?:p\.\s*\d+|\d+:\d+(?::\d+)?)\s*$/i, "").trim() : "";
      })()
    : "";
  const selectedHighlightLocateLabel = selectedHighlightLoc
    ? selectedHighlightLoc.page
      ? `Show in PDF · p. ${selectedHighlightLoc.page}`
      : selectedHighlightLoc.timestampSeconds !== undefined
        ? `Show in source · ${formatTimestamp(selectedHighlightLoc.timestampSeconds)}`
        : "Show in source"
    : undefined;
  const selectedHighlightLocateTitle = selectedHighlightLoc && selectedHighlightSourceTitle
    ? selectedHighlightLoc.page
      ? `${selectedHighlightSourceTitle} · p. ${selectedHighlightLoc.page}`
      : selectedHighlightSourceTitle
    : undefined;

  const selectedNoteMenuProps: CanvasContextMenuNoteProps | null = selectedNoteElement && selectedNoteReference
    ? {
        noteKind: selectedNoteKind,
        folded: selectedNoteReference.compact === true,
        fixedHeight: selectedNoteReference.heightMode === "fixed",
        color: selectedNoteReference.color ?? "default",
        shape: selectedNoteReference.shape ?? "rounded",
        width: selectedNoteElement.width,
        height: selectedNoteElement.height,
        onCreateMindmapFromCard: mode === "map"
          ? undefined
          : () => handleCreateMindmapFromCard(selectedNoteElement, selectedNoteReference),
        onDrawConnection: () => canvasApi?.setActiveTool({ type: "arrow" }),
        onResetDefaultSize: () => resizeNoteElement(selectedNoteElement.id, 320, "auto"),
        onCustomResize: (width, height) => resizeNoteElement(selectedNoteElement.id, width, "fixed", height),
        onCopyLink: () => copyCardLink(selectedNoteReference.noteId),
        onManageTags: onOpenNoteInfo ? () => onOpenNoteInfo(selectedNoteReference.noteId) : undefined,
        onEdit: () => startNoteEditing(selectedNoteElement.id, null),
        onLocateHighlight: selectedHighlightLoc && openInSideCardsTarget
          ? () => openInSideCardsTarget(selectedHighlightLoc.noteId, {
              page: selectedHighlightLoc.page,
              highlightId: selectedHighlightLoc.highlightId,
              timestampSeconds: selectedHighlightLoc.timestampSeconds,
            })
          : undefined,
        locateHighlightLabel: selectedHighlightLocateLabel,
        locateHighlightSourceTitle: selectedHighlightSourceTitle || undefined,
        locateHighlightTitle: selectedHighlightLocateTitle,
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
              await navigator.clipboard?.writeText(noteDocumentToMarkdown(doc));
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


  const handleOpenShortcutMenu = useCallback((elementId: string, point: { x: number; y: number }) => {
    controller.setSelection({ selectedElementCount: 1, selectedElementId: elementId });
    canvasApi?.updateScene({
      appState: { selectedElementIds: { [elementId]: true }, contextMenu: null },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    controller.openContextMenu(point);
  }, [canvasApi, controller]);

  const commitOverlaySceneSnapshot = useCallback((elements: readonly OrderedExcalidrawElement[], state: AppState) => {
    const selectedIds = Object.entries(state.selectedElementIds)
      .filter(([, selected]) => selected)
      .map(([id]) => id);
    setSceneElements(elements);
    setHasElements(elements.some((el) => !el.isDeleted));
    setSelectedElementCount(selectedIds.length);
    setSelectedElementId(selectedIds.length === 1 ? selectedIds[0]! : null);
    emitSectionSnapshot(elements, state);
  }, [emitSectionSnapshot, setHasElements, setSceneElements, setSelectedElementCount, setSelectedElementId]);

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
          const target = event.target;
          if (
            target instanceof Element
            && target.closest(".excalidraw__canvas")
            && !target.closest("[data-mindmap-node-id]")
          ) {
            setSelectedMindmap(null);
            setEditingMindmapNodeId(null);
          }
          surfaceHandlers.onPointerDownCapture?.(event);
        }}
        onPasteCapture={(event) => {
          if (mode === "map" || sceneState.viewModeEnabled) return;
          if (isTextInputTarget(event.target)) return;
          const raw = event.clipboardData?.getData("text/plain")?.trim() ?? "";
          if (!raw || /\s/.test(raw)) return;
          const ytId = parseYouTubeVideoId(raw);
          const lower = raw.toLowerCase();
          const mediaType = ytId
            ? "video"
            : /\.(pdf)(?:$|\?|#)/i.test(lower)
              ? "pdf"
              : /\.(mp4|webm|ogg|mov)(?:$|\?|#)/i.test(lower)
                ? "video"
                : /\.(mp3|wav|m4a|ogg|flac|aac)(?:$|\?|#)/i.test(lower)
                  ? "audio"
                  : null;
          if (!mediaType) return;
          event.preventDefault();
          event.stopPropagation();
          void (async () => {
            try {
              let title = ytId ? "YouTube Video" : "Media Source";
              if (ytId) {
                try {
                  const meta = await fetchMediaMetadata(raw);
                  if (meta.title) title = meta.title;
                } catch {
                  // fallback
                }
              }
              const md = formatSourceMediaMarkdown({ title, mediaType, src: raw });
              const created = await createNote(markdownToNoteDocument(md), { kind: "source" });
              noteStore?.seed(created);
              await placeLinkedNote(created.id);
              notifyLibraryChanged();
              reportCanvasSuccess(`Created ${title}`);
            } catch (error) {
              reportCanvasAssetError(error instanceof Error ? error.message : "Could not create media card.");
            }
          })();
        }}
        onDragOverCapture={(event) => {
          if (mode === "map" || sceneState.viewModeEnabled) return;
          const insideEditableNote = event.target instanceof Element
            && Boolean(event.target.closest("[data-note-editing='true'], [data-notespace-block-editor]"));
          if (insideEditableNote) {
            if (dropTargetNote !== null) setDropTargetNote(null);
            return;
          }
          if (hasPotentialExternalResourceDrop(event.dataTransfer)) {
            const target = findNoteCardDropTargetAtPoint(event.clientX, event.clientY);
            if (target) {
              event.preventDefault();
              event.stopPropagation();
              if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
              const nextHighlight = target.kind === "canvas-note"
                ? { elementId: target.elementId, indicatorTop: target.insertion?.indicatorTop ?? null }
                : null;
              if (
                dropTargetNote?.elementId !== nextHighlight?.elementId
                || dropTargetNote?.indicatorTop !== nextHighlight?.indicatorTop
              ) {
                setDropTargetNote(nextHighlight);
              }
              return;
            }
          }
          if (dropTargetNote !== null) setDropTargetNote(null);
          const hasMedia = Array.from(event.dataTransfer?.files ?? []).some((file) => isMediaMimeType(file.type))
            || Array.from(event.dataTransfer?.items ?? []).some((item) => item.kind === "file" && isMediaMimeType(item.type));
          if (!hasMedia) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onDragLeave={(event) => {
          if (dropTargetNote === null) return;
          const nextTarget = event.relatedTarget as Node | null;
          if (!nextTarget || !surfaceRef.current?.contains(nextTarget)) {
            setDropTargetNote(null);
          }
        }}
        onDropCapture={(event) => {
          if (dropTargetNote !== null) setDropTargetNote(null);
          if (mode === "map" || sceneState.viewModeEnabled) return;
          const insideEditableNote = event.target instanceof Element
            && Boolean(event.target.closest("[data-note-editing='true'], [data-notespace-block-editor]"));
          if (insideEditableNote) return;

          const target = findNoteCardDropTargetAtPoint(event.clientX, event.clientY);
          if (target) {
            const extracted = extractExternalResourcesFromDataTransfer(event.dataTransfer);
            if (extracted.length > 0) {
              event.preventDefault();
              event.stopPropagation();
              void handleDropExternalResourcesOnNoteCard(target, extracted);
              return;
            }
          }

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
          api={canvasApi}
          mode={mode}
          workspaceId={workspaceId}
          noteStore={noteStore}
          dark={dark}
          trashNoteId={trashNoteId}
          fullFoldedTitles={displayPrefs.fullFoldedTitles}
          historyNoteId={historyNoteId}
          noteActivationPoint={noteActivationPoint}
          highlightedBlock={highlightedBlock}
          editingArrowId={editingArrowId}
          onStartEditArrow={setEditingArrowId}
          onCommitArrowLabel={commitArrowLabel}
          onCancelEditArrow={() => setEditingArrowId(null)}
          mindmaps={nativeMindmaps}
          selectedMindmap={selectedMindmap}
          selectedMindmapIds={selectedMindmapIds}
          editingMindmapNodeId={editingMindmapNodeId}
          externalMindmapDropTarget={externalMindmapDropTarget}
          dropTargetNoteElementId={dropTargetNote?.elementId ?? null}
          dropTargetNoteIndicatorTop={dropTargetNote?.indicatorTop ?? null}
          resolveMindmapCardPreview={resolveMindmapCardPreview}
          renderMindmapCardBody={renderMindmapCardBody}
          onChangeMindmaps={(next, meta) => commitMindmaps(next, { recordHistory: meta?.recordHistory })}
          onSelectMindmapNode={handleSelectMindmapNode}
          onEditingMindmapNodeChange={setEditingMindmapNodeId}
          onOpenMindmapCard={openInSideCardsTarget ? (noteId) => openInSideCardsTarget(noteId) : undefined}
          onLocateMindmapCardInPdf={openInSideCardsTarget ? handleLocateMindmapCardInPdf : undefined}
          onTurnMindmapNodeIntoCard={handleTurnMindmapNodeIntoCard}
          onDetachMindmapNodeToWhiteboard={handleDetachMindmapNodeToWhiteboard}
          onCopyMindmapMarkdown={handleCopyMindmapMarkdown}
          onExportMindmapSvg={handleExportMindmapSvg}
          onMindmapUndo={() => {
            if (!handleSpatialUndo()) handleMindmapUndo();
          }}
          onMindmapRedo={() => {
            if (!handleSpatialRedo()) handleMindmapRedo();
          }}
          codeRuns={codeRuns}
          codeBlockViews={codeBlockViews}
          onUpdateCodeBlock={updateCodeBlock}
          onRunCodeBlock={runCodeBlock}
          onAutoFitCodeBlock={autoFitCodeBlock}
          onEditingNoteChange={finishNoteEditing}
          onTrashNoteChange={setTrashNoteId}
          onHistoryNoteChange={setHistoryNoteId}
          workspaceTitles={workspaceTitles}
          workspaceParents={workspaceParents}
          currentWorkspaceId={mode === "map" ? undefined : workspaceId}
          workspaceTileDetails={workspaceTileDetails}
          subWhiteboardView={subWhiteboardView}
          largeTextAtSmallZoom={displayPrefs.largeTextAtSmallZoom}
          onOpenWorkspaceShortcut={onOpenWorkspaceShortcut}
          onOpenShortcutMenu={mode === "map" ? undefined : handleOpenShortcutMenu}
          onRemoveMissingShortcut={removeMissingNote}
          onCommitSnapshot={commitOverlaySceneSnapshot}
          onRegisterNoteFlush={registerNoteFlush}
          onRegisterNoteDocuments={registerNoteDocuments}
          onUpdateNote={onUpdateNote ?? (async () => { throw new Error("Note editing is unavailable."); })}
          onAutoResizeNote={resizeNote}
          onMoveNote={moveNote}
          onRemoveMissingNote={removeMissingNote}
          onRemoveNotesByIds={sceneState.viewModeEnabled ? undefined : removeNoteElementsByNoteIds}
          onSuccess={reportCanvasSuccess}
          onError={reportCanvasAssetError}
        />
        <CanvasViewControls
          api={canvasApi}
          gridModeEnabled={sceneState.gridModeEnabled}
          objectsSnapModeEnabled={sceneState.objectsSnapModeEnabled}
          prefs={displayPrefs}
          onUpdatePrefs={updateDisplayPrefs}
          subWhiteboardView={subWhiteboardView}
          onSubWhiteboardViewChange={handleSubWhiteboardViewChange}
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
              onInsertJournal={mode === "map" ? undefined : handleInsertTodayJournal}
              onInsertCalendar={mode === "map" ? undefined : () => setCalendarDialogOpen(true)}
              onInsertMindmap={mode === "map" ? undefined : insertNativeMindmap}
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
            <CanvasFlowchartHandlesOverlay
              overlayStore={flowchartOverlayStore}
              blocked={canvasOverlayInteractionActive}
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
          <div className="pointer-events-none absolute top-1/2 left-1/2 z-[var(--z-canvas-overlay)] flex -translate-x-1/2 -translate-y-[40%] flex-col items-center gap-[7px] text-center text-muted">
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
              : selectedShortcutReference
                ? ({ onClose }) => (
                    <WorkspaceShortcutContextMenu
                      title={workspaceTitles?.get(selectedShortcutReference.targetWorkspaceId)}
                      isSubBoard={
                        classifyWorkspaceTileKind(
                          selectedShortcutReference.targetWorkspaceId,
                          mode === "map" ? undefined : workspaceId,
                          workspaceParents,
                        ) === "subboard"
                      }
                      available={Boolean(workspaceTitles?.has(selectedShortcutReference.targetWorkspaceId))}
                      onOpen={() => onOpenWorkspaceShortcut?.(selectedShortcutReference.targetWorkspaceId, { background: false })}
                      onOpenInBackground={() => onOpenWorkspaceShortcut?.(selectedShortcutReference.targetWorkspaceId, { background: true })}
                      onRemove={() => runCanvasAction("deleteSelectedElements")}
                      onClose={onClose}
                    />
                  )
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
        <CanvasViewportChrome
          controller={controller}
          api={canvasApi}
          elements={sceneState.elements}
          mindmaps={nativeMindmaps}
          surfaceSize={surfaceSize}
          fullMode={fullMode}
          onAction={runCanvasAction}
          onZoomToFit={handleZoomToFitAll}
          onToggleFullMode={toggleFullMode}
        />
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
            <JournalCalendarDialog
              open={calendarDialogOpen}
              onOpenChange={setCalendarDialogOpen}
              onConfirm={handlePlaceJournalCalendar}
            />
          </>
        )}
      </div>
    </CanvasControllerProvider>
  );
}
