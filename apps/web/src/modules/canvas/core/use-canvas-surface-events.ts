import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useCallback, useEffect, type MouseEvent, type MutableRefObject, type PointerEvent, type RefObject } from "react";
import { readCanvasNoteReference } from "../../../entities/note";
import { readCanvasWorkspaceShortcut } from "../../../entities/workspace-shortcut";
import { hasActiveOverlay, isFocusedInCanvasSurface, isTextInputTarget } from "../../../shared/browser/keyboard-guards";
import type { CanvasNavMode } from "../chrome/canvas-viewport-prefs";
import { readCanvasCodeBlock } from "../objects/code-block/model/canvas-code-block";
import { codeElementContainsClientPoint } from "../objects/code-block/model/canvas-code-block-layout";
import { computeArrowMidpoint, readConnectionLabel } from "../objects/connection/model/connection-model";
import { directionFromKey, type DirectionalSpawnDirection } from "../objects/flowchart/CanvasDirectionalSpawn";
import type { CanvasController, CanvasOverlayMode } from "./canvas-controller";
import { findNonFrameElementAtScenePoint } from "./canvas-shortcuts";

const MOUSE_WHEEL_EXCLUSION_SELECTOR =
  '[data-note-scroll], [data-note-editing="true"], [data-mindmap-canvas-mode="standalone"], .ProseMirror, [data-notespace-block-editor], [role="dialog"], [role="menu"], [data-object-context-menu]';

export function useCanvasSurfaceEvents({
  controller,
  apiRef,
  surfaceRef,
  lastContextPointRef,
  overlayKind,
  viewModeEnabled,
  editingCodeBlockId,
  editingNoteElementId,
  canvasOverlayInteractionActive,
  flowchartPreviewDirection,
  canCreateNote,
  navMode,
  toggleFullMode,
  trackFlowchartPointer,
  clearFlowchartHover,
  focusCanvasEditor,
  insertNoteAt,
  startNoteEditing,
  onActivateNoteCard,
  onOpenWorkspaceShortcut,
  onStartEditArrow,
  setEditingCodeBlockId,
  spawnDiagramBranch,
  beginNativeFlowchartPreview,
  commitNativeFlowchartPreview,
}: {
  controller: CanvasController;
  apiRef: MutableRefObject<ExcalidrawImperativeAPI | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
  lastContextPointRef: MutableRefObject<{ x: number; y: number } | null>;
  overlayKind: CanvasOverlayMode["kind"];
  viewModeEnabled: boolean;
  editingCodeBlockId: string | null;
  editingNoteElementId: string | null;
  canvasOverlayInteractionActive: boolean;
  flowchartPreviewDirection: DirectionalSpawnDirection | null;
  canCreateNote: boolean;
  navMode?: CanvasNavMode;
  toggleFullMode: () => void;
  trackFlowchartPointer: (clientX: number, clientY: number, pointerType: "mouse" | "pen" | "touch") => void;
  clearFlowchartHover: () => void;
  focusCanvasEditor: () => void;
  insertNoteAt: (sceneX: number, sceneY: number) => Promise<void> | void;
  startNoteEditing: (elementId: string, point: { clientX: number; clientY: number } | null) => void;
  onActivateNoteCard?: (elementId: string, noteId: string, point: { clientX: number; clientY: number }) => boolean;
  onOpenWorkspaceShortcut?: (workspaceId: string, options?: { background?: boolean }) => void;
  onStartEditArrow?: (arrowId: string) => void;
  setEditingCodeBlockId: (id: string | null) => void;
  spawnDiagramBranch: (direction: DirectionalSpawnDirection) => boolean;
  beginNativeFlowchartPreview: (direction: DirectionalSpawnDirection) => boolean;
  commitNativeFlowchartPreview: (direction?: DirectionalSpawnDirection) => void;
}) {
  useEffect(() => {
    if (navMode !== "mouse") return;
    const surface = surfaceRef.current;
    if (!surface) return;

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest(MOUSE_WHEEL_EXCLUSION_SELECTOR)) return;

      const api = apiRef.current;
      const rect = surface.getBoundingClientRect();
      if (!api || rect.width <= 0 || rect.height <= 0) return;
      if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;

      event.preventDefault();
      event.stopPropagation();

      const appState = api.getAppState();
      const currentZoom = appState.zoom.value || 1;
      const nextZoom = Math.min(4, Math.max(0.1, currentZoom * Math.exp(-event.deltaY * 0.0015)));
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const sceneX = cursorX / currentZoom - appState.scrollX;
      const sceneY = cursorY / currentZoom - appState.scrollY;
      const scrollX = cursorX / nextZoom - sceneX;
      const scrollY = cursorY / nextZoom - sceneY;

      api.updateScene({
        appState: {
          zoom: { value: nextZoom as AppState["zoom"]["value"] },
          scrollX,
          scrollY,
        },
      });
    };

    surface.addEventListener("wheel", handleWheel, { passive: false, capture: true });
    return () => surface.removeEventListener("wheel", handleWheel, { capture: true });
  }, [apiRef, navMode, surfaceRef]);
  useEffect(() => {
    const onFullModeKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.key.toLowerCase() !== "z") return;
      if (event.isComposing || hasActiveOverlay() || isTextInputTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      toggleFullMode();
    };
    window.addEventListener("keydown", onFullModeKey, true);
    return () => window.removeEventListener("keydown", onFullModeKey, true);
  }, [toggleFullMode]);

  const handleDirectionalSpawnKeyDown = useCallback((event: KeyboardEvent) => {
    const direction = directionFromKey(event.key);
    // Require Alt+Shift+Arrow so Alt+ArrowLeft/Right stays unambiguous for global Back/Forward history.
    if (!direction || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (event.isComposing || hasActiveOverlay() || !isFocusedInCanvasSurface(event.target)) return;
    if (canvasOverlayInteractionActive) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const target = event.target;
    const canvasPanelOpen = target instanceof Element
      ? Boolean(target.closest('.notespace-selection-actions, [role="dialog"]'))
      : Boolean(document.querySelector('.notespace-selection-actions [role="dialog"]'));
    if (canvasPanelOpen) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (event.isComposing) return;
    const value = apiRef.current;
    if (!value) return;
    const state = value.getAppState() as AppState & { editingLinearElement?: unknown };
    if (state.editingTextElement || state.editingLinearElement || state.openDialog) return;

    if (spawnDiagramBranch(direction)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    const selectedIds = Object.entries(state.selectedElementIds).filter(([, selected]) => selected).map(([id]) => id);
    if (selectedIds.length !== 1) return;

    if (!beginNativeFlowchartPreview(direction)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, [apiRef, beginNativeFlowchartPreview, canvasOverlayInteractionActive, spawnDiagramBranch]);

  const handleDirectionalSpawnKeyUp = useCallback((event: KeyboardEvent) => {
    if (!flowchartPreviewDirection) return;
    const direction = directionFromKey(event.key);
    if (!direction && event.key !== "Alt") return;
    if (canvasOverlayInteractionActive) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    commitNativeFlowchartPreview();
  }, [canvasOverlayInteractionActive, commitNativeFlowchartPreview, flowchartPreviewDirection]);

  useEffect(() => {
    window.addEventListener("keydown", handleDirectionalSpawnKeyDown, true);
    window.addEventListener("keyup", handleDirectionalSpawnKeyUp, true);
    return () => {
      window.removeEventListener("keydown", handleDirectionalSpawnKeyDown, true);
      window.removeEventListener("keyup", handleDirectionalSpawnKeyUp, true);
    };
  }, [handleDirectionalSpawnKeyDown, handleDirectionalSpawnKeyUp]);

  const onPointerMoveCapture = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    const target = event.target;
    if (target instanceof Element && target.closest(".excalidraw__canvas, [data-flowchart-handle]")) {
      trackFlowchartPointer(event.clientX, event.clientY, event.pointerType);
    } else {
      clearFlowchartHover();
    }
  }, [clearFlowchartHover, trackFlowchartPointer]);

  const onPointerLeave = useCallback(() => {
    clearFlowchartHover();
  }, [clearFlowchartHover]);

  const onPointerDownCapture = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") trackFlowchartPointer(event.clientX, event.clientY, "touch");
    const target = event.target;
    if (!(target instanceof Element) || !target.closest(".excalidraw__canvas")) return;
    if (overlayKind === "tool-settings") controller.closeOverlays();
    focusCanvasEditor();
  }, [controller, focusCanvasEditor, overlayKind, trackFlowchartPointer]);

  const onContextMenuCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    lastContextPointRef.current = { x: event.clientX, y: event.clientY };
    if (viewModeEnabled) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (isTextInputTarget(target) || target.closest("[contenteditable='']")) return;
    const codeHost = target.closest<HTMLElement>("[data-canvas-code-block]");
    if (codeHost && !editingCodeBlockId) {
      const codeId = codeHost.dataset.canvasCodeBlock;
      if (codeId) {
        event.preventDefault();
        event.stopPropagation();
        controller.setSelection({ selectedElementCount: 1, selectedElementId: codeId });
        apiRef.current?.updateScene({
          appState: { selectedElementIds: { [codeId]: true }, contextMenu: null },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        controller.openContextMenu({ x: event.clientX, y: event.clientY });
      }
    }
  }, [apiRef, controller, editingCodeBlockId, lastContextPointRef, viewModeEnabled]);

  const onDoubleClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
    if (editingCodeBlockId || editingNoteElementId) return;
    const target = event.target;
    if (target instanceof Element && target.closest(".notespace-selection-actions, .notespace-note-ui, [data-mindmap-node-id], [data-mindmap-canvas-mode='standalone'], [role='toolbar'], [role='dialog'], [data-flowchart-handle]")) return;
    const value = apiRef.current;
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!value || !rect) return;
    const viewport = controller.viewport.getSnapshot();
    const appState = value.getAppState() as AppState & { editingLinearElement?: unknown };
    const zoom = appState.zoom.value || 1;
    const sceneX = (event.clientX - rect.left) / zoom - appState.scrollX;
    const sceneY = (event.clientY - rect.top) / zoom - appState.scrollY;
    const allElements = value.getSceneElementsIncludingDeleted();

    if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (viewModeEnabled || !canCreateNote) return;
      if (!(target instanceof Element) || !target.closest(".excalidraw__canvas")) return;
      if (appState.openDialog) return;
      const hitsCustomCard = allElements.some((candidate) => (
        !candidate.isDeleted
        && (Boolean(readCanvasNoteReference(candidate)) || Boolean(readCanvasCodeBlock(candidate)))
        && codeElementContainsClientPoint(candidate, viewport, rect, event.clientX, event.clientY)
      ));
      if (hitsCustomCard) return;
      event.preventDefault();
      event.stopPropagation();
      void insertNoteAt(sceneX, sceneY);
      return;
    }
    if (!viewModeEnabled && onStartEditArrow) {
      const labeledArrow = allElements.find((candidate) => {
        if (candidate.isDeleted || candidate.type !== "arrow") return false;
        if (!readConnectionLabel(candidate)) return false;
        const mid = computeArrowMidpoint(candidate);
        return Math.abs(sceneX - mid.x) <= 92 / zoom && Math.abs(sceneY - mid.y) <= 18 / zoom;
      });
      if (labeledArrow) {
        event.preventDefault();
        event.stopPropagation();
        controller.setSelection({ selectedElementId: labeledArrow.id });
        onStartEditArrow(labeledArrow.id);
        return;
      }
    }
    const selectedIds = Object.entries(appState.selectedElementIds)
      .filter(([, selected]) => selected)
      .map(([id]) => id);
    if (selectedIds.length === 1) {
      const element = allElements.find((candidate) => candidate.id === selectedIds[0] && !candidate.isDeleted);
      if (element) {
        if (!viewModeEnabled && onStartEditArrow && element.type === "arrow" && readConnectionLabel(element)) {
          event.preventDefault();
          event.stopPropagation();
          onStartEditArrow(element.id);
          return;
        }
        const noteRef = readCanvasNoteReference(element);
        if (noteRef) {
          if (codeElementContainsClientPoint(element, viewport, rect, event.clientX, event.clientY)) {
            event.preventDefault();
            event.stopPropagation();
            controller.setSelection({ selectedElementId: element.id });
            if (onActivateNoteCard?.(element.id, noteRef.noteId, { clientX: event.clientX, clientY: event.clientY })) {
              return;
            }
            startNoteEditing(element.id, { clientX: event.clientX, clientY: event.clientY });
            return;
          }
        }
        const workspaceShortcut = readCanvasWorkspaceShortcut(element);
        if (workspaceShortcut && onOpenWorkspaceShortcut) {
          if (codeElementContainsClientPoint(element, viewport, rect, event.clientX, event.clientY)) {
            event.preventDefault();
            event.stopPropagation();
            onOpenWorkspaceShortcut(workspaceShortcut.targetWorkspaceId, {
              background: event.ctrlKey || event.metaKey || event.altKey,
            });
            return;
          }
        }
        if (readCanvasCodeBlock(element) && codeElementContainsClientPoint(element, viewport, rect, event.clientX, event.clientY)) {
          event.preventDefault();
          event.stopPropagation();
          controller.setSelection({ selectedElementId: element.id });
          setEditingCodeBlockId(element.id);
          return;
        }
      }
    }

    // Heptabase interaction: plain double-click on empty canvas (or empty space inside a Section)
    // creates a new Note Card at those world coordinates instead of raw Excalidraw Text.
    // Text tool (`T`) still creates raw Text elements normally.
    if (
      !event.altKey
      && !event.ctrlKey
      && !event.metaKey
      && !event.shiftKey
      && !viewModeEnabled
      && canCreateNote
      && appState.activeTool.type === "selection"
      && !appState.openDialog
      && !appState.editingTextElement
      && !appState.editingLinearElement
      && target instanceof Element
      && target.closest(".excalidraw__canvas")
    ) {
      const hitElement = findNonFrameElementAtScenePoint(allElements, sceneX, sceneY, zoom);
      if (!hitElement) {
        event.preventDefault();
        event.stopPropagation();
        void insertNoteAt(sceneX, sceneY);
      }
    }
  }, [
    apiRef,
    canCreateNote,
    controller,
    editingCodeBlockId,
    editingNoteElementId,
    insertNoteAt,
    onActivateNoteCard,
    onOpenWorkspaceShortcut,
    onStartEditArrow,
    setEditingCodeBlockId,
    startNoteEditing,
    surfaceRef,
    viewModeEnabled,
  ]);

  return {
    onPointerMoveCapture,
    onPointerLeave,
    onPointerDownCapture,
    onContextMenuCapture,
    onDoubleClickCapture,
  };
}
