import { useCallback, type ReactNode } from "react";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { Note } from "../../../platform/api/note-api";
import type { NoteDocument } from "../../../entities/note";
import { useStore } from "../../../shared/lib/use-store";
import type { CanvasNoteStore, NoteActivationPoint } from "../../note-editor";
import {
  NativeMindmapCanvas,
  type MindmapCardPreview,
  type MindmapCardRenderOptions,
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
import { useCanvasController } from "./state/CanvasControllerContext";

function CanvasSelectedArrowToolbar({
  api,
  arrow,
  onEditLabel,
  onCommitSnapshot,
}: {
  api: ExcalidrawImperativeAPI;
  arrow: OrderedExcalidrawElement;
  onEditLabel: (arrowId: string) => void;
  onCommitSnapshot?: (elements: readonly OrderedExcalidrawElement[], state: AppState) => void;
}) {
  const controller = useCanvasController();
  const viewport = useStore(controller.viewport);
  return (
    <ConnectionFloatingToolbar
      api={api}
      arrow={arrow}
      viewport={viewport}
      onEditLabel={onEditLabel}
      onCommitSnapshot={onCommitSnapshot}
    />
  );
}

/**
 * Isolated overlay coordinator.
 * Keeps all GPU-transformed world layers (`CanvasFrameStyleLayer`, `CanvasConnectionLabelLayer`,
 * `NativeMindmapCanvas`, `CanvasCodeBlockLayer`, `CanvasNoteCardLayer`, `CanvasWorkspaceShortcutLayer`)
 * decoupled from React viewport state ticks so pan/zoom runs at 60–120fps on the GPU.
 */
export function CanvasOverlayLayers({
  api = null,
  mode = "workspace",
  workspaceId,
  noteStore,
  dark,
  trashNoteId,
  fullFoldedTitles = false,
  historyNoteId = null,
  noteActivationPoint,
  highlightedBlock,
  editingArrowId = null,
  onStartEditArrow,
  onCommitArrowLabel,
  onCancelEditArrow,
  mindmaps,
  selectedMindmap = null,
  selectedMindmapIds,
  editingMindmapNodeId = null,
  externalMindmapDropTarget = null,
  dropTargetNoteElementId = null,
  dropTargetNoteIndicatorTop = null,
  resolveMindmapCardPreview,
  renderMindmapCardBody,
  onChangeMindmaps,
  onSelectMindmapNode,
  onEditingMindmapNodeChange,
  onOpenMindmapCard,
  onLocateMindmapCardInPdf,
  onTurnMindmapNodeIntoCard,
  onDetachMindmapNodeToWhiteboard,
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
  onUpdateNote,
  onAutoResizeNote,
  onMoveNote,
  onRemoveMissingNote,
  onRemoveNotesByIds,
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
  historyNoteId?: string | null;
  noteActivationPoint: NoteActivationPoint | null;
  highlightedBlock: { noteId: string; blockId: string } | null;
  editingArrowId?: string | null;
  onStartEditArrow?: (arrowId: string) => void;
  onCommitArrowLabel?: (arrowId: string, label: string) => void;
  onCancelEditArrow?: () => void;
  mindmaps?: readonly NativeMindmap[];
  selectedMindmap?: NativeMindmapSelection | null;
  selectedMindmapIds?: ReadonlySet<string>;
  editingMindmapNodeId?: string | null;
  externalMindmapDropTarget?: NativeMindmapSelection | null;
  dropTargetNoteElementId?: string | null;
  dropTargetNoteIndicatorTop?: number | null;
  resolveMindmapCardPreview?: (noteId: string) => MindmapCardPreview | null | undefined;
  renderMindmapCardBody?: (noteId: string, options: MindmapCardRenderOptions) => ReactNode;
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
  onUpdateNote: (noteId: string, document: NoteDocument, expectedRevision: number) => Promise<Note>;
  onAutoResizeNote: (elementId: string, height: number) => void;
  onMoveNote?: (elementId: string, x: number, y: number, commit: boolean) => void;
  onRemoveMissingNote: (elementId: string) => void;
  onRemoveNotesByIds?: (noteIds: readonly string[]) => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}) {
  const controller = useCanvasController();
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
      mode === "map"
      || !api
      || scene.viewModeEnabled
      || selection.isManipulating
      || selection.selectedElementCount !== 1
      || !selection.selectedElementId
    ) {
      return null;
    }
    return scene.elements.find(
      (item) => item.id === selection.selectedElementId && !item.isDeleted && item.type === "arrow",
    ) ?? null;
  })();

  return (
    <>
      <CanvasFrameStyleLayer
        elements={scene.elements}
        viewportStore={controller.viewport}
        appDark={dark}
      />
      {onStartEditArrow && onCommitArrowLabel && onCancelEditArrow && (
        <CanvasConnectionLabelLayer
          elements={scene.elements}
          viewportStore={controller.viewport}
          editingArrowId={editingArrowId}
          onStartEdit={onStartEditArrow}
          onCommitLabel={onCommitArrowLabel}
          onCancelEdit={onCancelEditArrow}
        />
      )}
      {api && selectedArrow && onStartEditArrow && (
        <CanvasSelectedArrowToolbar
          api={api}
          arrow={selectedArrow}
          onEditLabel={onStartEditArrow}
          onCommitSnapshot={onCommitSnapshot}
        />
      )}
      {mode !== "map" && mindmaps && mindmaps.length > 0 && onChangeMindmaps && (
        <NativeMindmapCanvas
          mode="embedded"
          mindmaps={mindmaps}
          onChangeMindmaps={onChangeMindmaps}
          viewportStore={controller.viewport}
          selection={selectedMindmap}
          selectedMindmapIds={selectedMindmapIds}
          onSelectNode={onSelectMindmapNode}
          editingNodeId={editingMindmapNodeId}
          onEditingNodeChange={onEditingMindmapNodeChange}
          resolveCardPreview={resolveMindmapCardPreview}
          renderCardBody={renderMindmapCardBody}
          onOpenCard={onOpenMindmapCard}
          onLocateCardInPdf={onLocateMindmapCardInPdf}
          onTurnNodeIntoCard={onTurnMindmapNodeIntoCard}
          onDetachNodeToWhiteboard={onDetachMindmapNodeToWhiteboard}
          onCopyMarkdown={onCopyMindmapMarkdown}
          onExportSvg={onExportMindmapSvg}
          onUndo={onMindmapUndo}
          onRedo={onMindmapRedo}
          externalDropTarget={externalMindmapDropTarget}
          readOnly={scene.viewModeEnabled}
        />
      )}
      <CanvasCodeBlockLayer
        elements={scene.overlayElements}
        viewportStore={controller.viewport}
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
      {workspaceTitles && onOpenWorkspaceShortcut && (
        <CanvasWorkspaceShortcutLayer
          elements={scene.elements}
          viewportStore={controller.viewport}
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
      <CanvasNoteCardLayer
        workspaceId={workspaceId}
        noteStore={noteStore}
        elements={scene.elements}
        viewportStore={controller.viewport}
        selectedElementId={selection.selectedElementId}
        editingElementId={editingNoteElementId}
        dropTargetElementId={dropTargetNoteElementId}
        dropTargetIndicatorTop={dropTargetNoteIndicatorTop}
        fullFoldedTitles={fullFoldedTitles}
        historyNoteId={historyNoteId}
        trashNoteId={trashNoteId}
        activationPoint={noteActivationPoint}
        highlightNoteId={highlightedBlock?.noteId ?? null}
        highlightBlockId={highlightedBlock?.blockId ?? null}
        onEditingChange={onEditingNoteChange}
        onHistoryNoteChange={onHistoryNoteChange}
        onTrashNoteChange={onTrashNoteChange}
        onRegisterFlush={onRegisterNoteFlush}
        onRegisterDocuments={onRegisterNoteDocuments}
        onUpdateNote={onUpdateNote}
        onAutoResize={onAutoResizeNote}
        onMoveNote={onMoveNote}
        onRemoveMissing={onRemoveMissingNote}
        onRemoveNotesByIds={onRemoveNotesByIds}
        onSuccess={onSuccess}
        onError={onError}
      />
    </>
  );
}
