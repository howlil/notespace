import { useCallback } from "react";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { Note } from "../../../platform/api/note-api";
import type { CanvasNoteReference, NoteDocument } from "../../../entities/note";
import { useStore } from "../../../shared/lib/use-store";
import type { CanvasNoteStore, NoteActivationPoint } from "../../note-editor";
import {
  NativeMindmapCanvas,
  type MindmapCardPreview,
  type NativeMindmap,
  type NativeMindmapNode,
  type NativeMindmapSelection,
} from "../../mindmap";
import { CanvasConnectionLabelLayer } from "../objects/connection/CanvasConnectionLabelLayer";
import { ConnectionFloatingToolbar } from "../objects/connection/ConnectionFloatingToolbar";
import { CanvasFrameStyleLayer } from "../objects/frame/CanvasFrameStyleLayer";
import {
  CanvasWorkspaceShortcutLayer,
  type WorkspaceShortcutTileDetail,
} from "../objects/shortcut/CanvasWorkspaceShortcutLayer";
import { CanvasCodeBlockLayer, type CodeBlockViewOptions } from "../objects/code-block/CanvasCodeBlockLayer";
import type { CanvasCodeBlockData } from "../objects/code-block/model/canvas-code-block";
import type { CodeRunView } from "../objects/code-block/execution/use-code-runner";
import { CanvasNoteCardLayer } from "../objects/note-card/CanvasNoteCardLayer";
import type { CanvasNoteCardFloatingActions } from "../objects/note-card/CanvasNoteCard";
import { useCanvasController } from "./CanvasControllerContext";

/**
 * Isolated viewport-subscribed overlay leaf.
 * Subscribes to `controller.viewport` locally so high-frequency camera pan/zoom
 * updates ONLY re-render positioned canvas overlays, never the parent CanvasEditor chrome/menus.
 */
export function CanvasOverlayLayers({
  api = null,
  mode = "workspace",
  workspaceId,
  noteStore,
  dark,
  trashNoteId,
  fullFoldedTitles = false,
  showTagsAndProperties = true,
  historyNoteId = null,
  noteActivationPoint,
  highlightedBlock,
  editingArrowId = null,
  onStartEditArrow,
  onCommitArrowLabel,
  onCancelEditArrow,
  mindmaps,
  selectedMindmap = null,
  editingMindmapNodeId = null,
  externalMindmapDropTarget = null,
  resolveMindmapCardPreview,
  onChangeMindmaps,
  onSelectMindmapNode,
  onEditingMindmapNodeChange,
  onOpenMindmapCard,
  onLocateMindmapCardInPdf,
  onTurnMindmapNodeIntoCard,
  onDetachMindmapNodeToWhiteboard,
  onFocusMindmap,
  onCopyMindmapMarkdown,
  onExportMindmapSvg,
  onMindmapUndo,
  onMindmapRedo,
  codeRuns,
  codeBlockViews,
  onUpdateCodeBlock,
  onRunCodeBlock,
  onAutoFitCodeBlock,
  onEditingNoteChange,
  onTrashNoteChange,
  onHistoryNoteChange,
  onOpenFrameMenu,
  workspaceTitles,
  workspaceParents,
  currentWorkspaceId,
  workspaceTileDetails,
  subWhiteboardView = "list",
  largeTextAtSmallZoom = false,
  onOpenWorkspaceShortcut,
  onOpenShortcutMenu,
  onRemoveMissingShortcut,
  onCommitSnapshot,
  onRegisterNoteFlush,
  onRegisterNoteDocuments,
  getCardActions,
  onUpdateNote,
  onAutoResizeNote,
  onMoveNote,
  onRemoveMissingNote,
  onSuccess,
  onError,
}: {
  api?: ExcalidrawImperativeAPI | null;
  mode?: "workspace" | "map";
  workspaceId: string;
  noteStore?: CanvasNoteStore;
  dark: boolean;
  trashNoteId: string | null;
  fullFoldedTitles?: boolean;
  showTagsAndProperties?: boolean;
  historyNoteId?: string | null;
  noteActivationPoint: NoteActivationPoint | null;
  highlightedBlock: { noteId: string; blockId: string } | null;
  editingArrowId?: string | null;
  onStartEditArrow?: (arrowId: string) => void;
  onCommitArrowLabel?: (arrowId: string, label: string) => void;
  onCancelEditArrow?: () => void;
  mindmaps?: readonly NativeMindmap[];
  selectedMindmap?: NativeMindmapSelection | null;
  editingMindmapNodeId?: string | null;
  externalMindmapDropTarget?: NativeMindmapSelection | null;
  resolveMindmapCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
  onChangeMindmaps?: (next: NativeMindmap[], meta?: { recordHistory?: boolean }) => void;
  onSelectMindmapNode?: (selection: NativeMindmapSelection | null) => void;
  onEditingMindmapNodeChange?: (nodeId: string | null) => void;
  onOpenMindmapCard?: (noteId: string) => void;
  onLocateMindmapCardInPdf?: (noteId: string) => void;
  onTurnMindmapNodeIntoCard?: (mindmapId: string, nodeId: string, text: string) => void;
  onDetachMindmapNodeToWhiteboard?: (params: {
    mindmapId: string;
    nodeId: string;
    node: NativeMindmapNode;
    worldPoint: { x: number; y: number };
  }) => void;
  onFocusMindmap?: (mindmapId: string) => void;
  onCopyMindmapMarkdown?: (mindmapId: string, markdown: string) => void;
  onExportMindmapSvg?: (mindmapId: string, svg: string) => void;
  onMindmapUndo?: () => void;
  onMindmapRedo?: () => void;
  codeRuns: Record<string, CodeRunView>;
  codeBlockViews: Record<string, CodeBlockViewOptions>;
  onUpdateCodeBlock: (elementId: string, block: CanvasCodeBlockData) => void;
  onRunCodeBlock: (id: string, block: CanvasCodeBlockData) => void;
  onAutoFitCodeBlock: (elementId: string, height: number) => void;
  onEditingNoteChange: (elementId: string | null) => void;
  onTrashNoteChange: (noteId: string | null) => void;
  onHistoryNoteChange?: (noteId: string | null) => void;
  onOpenFrameMenu?: (frameId: string, point: { x: number; y: number }) => void;
  workspaceTitles?: ReadonlyMap<string, string>;
  workspaceParents?: ReadonlyMap<string, string | null>;
  currentWorkspaceId?: string;
  workspaceTileDetails?: ReadonlyMap<string, WorkspaceShortcutTileDetail>;
  subWhiteboardView?: "list" | "preview";
  largeTextAtSmallZoom?: boolean;
  onOpenWorkspaceShortcut?: (workspaceId: string, options?: { background?: boolean }) => void;
  onOpenShortcutMenu?: (elementId: string, point: { x: number; y: number }) => void;
  onRemoveMissingShortcut?: (elementId: string) => void;
  onCommitSnapshot?: (elements: readonly OrderedExcalidrawElement[], state: AppState) => void;
  onRegisterNoteFlush: (flush: () => Promise<void>) => (() => void) | void;
  onRegisterNoteDocuments: (read: () => Record<string, NoteDocument>) => (() => void) | void;
  getCardActions?: (element: OrderedExcalidrawElement, reference: CanvasNoteReference) => CanvasNoteCardFloatingActions | undefined;
  onUpdateNote: (noteId: string, document: NoteDocument, expectedRevision: number) => Promise<Note>;
  onAutoResizeNote: (elementId: string, height: number) => void;
  onMoveNote?: (elementId: string, x: number, y: number, commit: boolean) => void;
  onRemoveMissingNote: (elementId: string) => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}) {
  const controller = useCanvasController();
  const viewport = useStore(controller.viewport);
  const scene = useStore(controller.scene);
  const selection = useStore(controller.selection);
  const overlay = useStore(controller.overlay);

  const editingCodeBlockId = overlay.kind === "editing-code" ? overlay.elementId : null;
  const editingNoteElementId = overlay.kind === "editing-note" ? overlay.elementId : null;

  const handleEditingCodeChange = useCallback((id: string | null) => {
    controller.setOverlay(id ? { kind: "editing-code", elementId: id } : { kind: "none" });
  }, [controller]);

  const selectedArrow = (() => {
    if (
      mode === "map" ||
      !api ||
      scene.viewModeEnabled ||
      selection.isManipulating ||
      selection.selectedElementCount !== 1 ||
      !selection.selectedElementId
    ) {
      return null;
    }
    const el = scene.elements.find(
      (item) => item.id === selection.selectedElementId && !item.isDeleted && item.type === "arrow",
    );
    if (!el) return null;
    return el;
  })();

  return (
    <>
      <CanvasFrameStyleLayer
        elements={scene.elements}
        viewport={viewport}
        appDark={dark}
        onOpenFrameMenu={onOpenFrameMenu}
      />
      {onStartEditArrow && onCommitArrowLabel && onCancelEditArrow && (
        <CanvasConnectionLabelLayer
          elements={scene.elements}
          viewport={viewport}
          editingArrowId={editingArrowId}
          onStartEdit={onStartEditArrow}
          onCommitLabel={onCommitArrowLabel}
          onCancelEdit={onCancelEditArrow}
        />
      )}
      {api && selectedArrow && onStartEditArrow && (
        <ConnectionFloatingToolbar
          api={api}
          arrow={selectedArrow}
          viewport={viewport}
          onEditLabel={onStartEditArrow}
          onCommitSnapshot={onCommitSnapshot}
        />
      )}
      {mode !== "map" && mindmaps && mindmaps.length > 0 && onChangeMindmaps && (
        <NativeMindmapCanvas
          mode="embedded"
          mindmaps={mindmaps}
          onChangeMindmaps={onChangeMindmaps}
          viewport={viewport}
          selection={selectedMindmap}
          onSelectNode={onSelectMindmapNode}
          editingNodeId={editingMindmapNodeId}
          onEditingNodeChange={onEditingMindmapNodeChange}
          resolveCardPreview={resolveMindmapCardPreview}
          onOpenCard={onOpenMindmapCard}
          onLocateCardInPdf={onLocateMindmapCardInPdf}
          onTurnNodeIntoCard={onTurnMindmapNodeIntoCard}
          onDetachNodeToWhiteboard={onDetachMindmapNodeToWhiteboard}
          onFocusMindmap={onFocusMindmap}
          onCopyMarkdown={onCopyMindmapMarkdown}
          onExportSvg={onExportMindmapSvg}
          onUndo={onMindmapUndo}
          onRedo={onMindmapRedo}
          externalDropTarget={externalMindmapDropTarget}
          readOnly={scene.viewModeEnabled}
        />
      )}
      {workspaceTitles && onOpenWorkspaceShortcut && (
        <CanvasWorkspaceShortcutLayer
          elements={scene.elements}
          viewport={viewport}
          workspaceTitles={workspaceTitles}
          workspaceParents={workspaceParents}
          currentWorkspaceId={currentWorkspaceId}
          workspaceTileDetails={workspaceTileDetails}
          subWhiteboardView={subWhiteboardView}
          largeTextAtSmallZoom={largeTextAtSmallZoom}
          selectedElementId={selection.selectedElementId}
          onOpenWorkspace={onOpenWorkspaceShortcut}
          onOpenShortcutMenu={onOpenShortcutMenu}
          onRemoveMissing={onRemoveMissingShortcut}
        />
      )}
      <CanvasCodeBlockLayer
        elements={scene.overlayElements}
        viewport={viewport}
        appDark={dark}
        selectedElementId={selection.selectedElementId}
        editingElementId={editingCodeBlockId}
        runs={codeRuns}
        views={codeBlockViews}
        onUpdate={onUpdateCodeBlock}
        onEditingChange={handleEditingCodeChange}
        onRun={onRunCodeBlock}
        onAutoFit={onAutoFitCodeBlock}
      />
      <CanvasNoteCardLayer
        workspaceId={workspaceId}
        noteStore={noteStore}
        elements={scene.elements}
        viewport={viewport}
        selectedElementId={selection.selectedElementId}
        editingElementId={editingNoteElementId}
        fullFoldedTitles={fullFoldedTitles}
        showTagsAndProperties={showTagsAndProperties}
        historyNoteId={historyNoteId}
        trashNoteId={trashNoteId}
        activationPoint={noteActivationPoint}
        highlightNoteId={highlightedBlock?.noteId ?? null}
        highlightBlockId={highlightedBlock?.blockId ?? null}
        getCardActions={
          mode !== "map" && !scene.viewModeEnabled && !selection.isManipulating && selection.selectedElementCount === 1
            ? getCardActions
            : undefined
        }
        onEditingChange={onEditingNoteChange}
        onHistoryNoteChange={onHistoryNoteChange}
        onTrashNoteChange={onTrashNoteChange}
        onRegisterFlush={onRegisterNoteFlush}
        onRegisterDocuments={onRegisterNoteDocuments}
        onUpdateNote={onUpdateNote}
        onAutoResize={onAutoResizeNote}
        onMoveNote={onMoveNote}
        onRemoveMissing={onRemoveMissingNote}
        onSuccess={onSuccess}
        onError={onError}
      />
    </>
  );
}
