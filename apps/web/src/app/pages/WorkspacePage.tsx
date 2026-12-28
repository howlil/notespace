import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { Workspace } from "../../entities/workspace";
import { useStore } from "../../shared/lib/use-store";
import { AnchoredPopover } from "../../shared/ui";
import { collapseAncestors } from "../../modules/library";
import { appShellStore, toggleCanvasFullMode } from "../shell/stores/app-shell-store";
import { openWorkspaceFromCanvas } from "../shell/PersistentAppShell";
import { closeRightDock, openNoteInSideCards, openRightDockMode, rightDockStore, selectDockNote } from "../shell/stores/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";
import {
  consumePendingPlaceNotes,
  placeNotesOnActiveCanvas,
  registerActiveCanvasFocusHandlers,
  registerActiveCanvasMindmapFromHighlights,
  registerActiveCanvasNotePlacer,
  registerActiveWorkspaceSession,
  setActiveCanvasOutlineItems,
  updateActiveWorkspaceVersion,
} from "../shell/stores/active-workspace-store";
import type { SideCardOpenOptions } from "../../modules/note-editor";
import type { WorkspaceShortcutTileDetail } from "../../modules/canvas";

type WorkspaceCardRef = { id: string; label: string };
import { useWorkspaceAuthoring } from "../../modules/workspace";

type Props = {
  workspace: Workspace;
  workspaceTitles?: Record<string, string>;
  workspaceParents?: Record<string, string | null>;
  canvasWorkspaceIds?: readonly string[];
  /** Cards placed on each whiteboard, loaded by the route only when this whiteboard has sub-boards. */
  cardsByWorkspace?: ReadonlyMap<string, readonly WorkspaceCardRef[]>;
  focusNoteId?: string;
  focusBlockId?: string;
  focusSectionId?: string;
  focusNonce?: string;
};

export function WorkspacePage({
  workspace,
  workspaceTitles,
  workspaceParents,
  canvasWorkspaceIds,
  cardsByWorkspace,
  focusNoteId,
  focusBlockId,
  focusSectionId,
  focusNonce,
}: Props) {
  return (
    <WorkspaceAuthoringSession
      key={workspace.id}
      workspace={workspace}
      workspaceTitles={workspaceTitles}
      workspaceParents={workspaceParents}
      canvasWorkspaceIds={canvasWorkspaceIds}
      cardsByWorkspace={cardsByWorkspace}
      focusNoteId={focusNoteId}
      focusBlockId={focusBlockId}
      focusSectionId={focusSectionId}
      focusNonce={focusNonce}
    />
  );
}

function CanvasBreadcrumb({
  workspace,
  currentTitle,
}: {
  workspace: Workspace;
  currentTitle: string;
}) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const ancestors = workspace.ancestors ?? [];
  const { leading, collapsed, trailing } = collapseAncestors(ancestors, 2);

  const handleAncestorClick = (
    event: MouseEvent<HTMLAnchorElement>,
    item: { id: string; title: string },
    closePopover = false,
  ) => {
    if (closePopover) setOpen(false);
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.button !== 0) return;
    openWorkspaceFromCanvas(item.id, item.title, false, { replaceCurrentTab: true });
  };

  return (
    <div
      className="pointer-events-auto absolute top-0 z-[var(--z-base)] flex h-10 max-w-[calc(100%-160px)] items-center gap-1 bg-transparent px-0.5 text-sm text-muted max-[760px]:left-11"
      style={{ left: "calc(12px + var(--desktop-top-left-inset, 0px))" }}
    >
      <TabHistoryControls />
      <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
      <nav aria-label="Workspace breadcrumb" className="flex min-w-0 items-center gap-0.5">
        <Link
          to="/map"
          search={{}}
          className="shrink-0 rounded px-1 py-0.5 text-muted transition-colors hover:bg-ink/[0.06] hover:text-ink"
        >
          Map
        </Link>
      {leading.map((item) => (
        <span key={item.id} className="flex min-w-0 items-center gap-0.5">
          <ChevronRight size={11} className="shrink-0 opacity-60" aria-hidden="true" />
          <Link
            to="/workspaces/$workspaceId"
            params={{ workspaceId: item.id }}
            search={{ noteId: undefined }}
            title={item.title}
            onClick={(event) => handleAncestorClick(event, item)}
            className="max-w-[200px] truncate rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            {item.title}
          </Link>
        </span>
      ))}
      {collapsed.length > 0 && (
        <span className="flex items-center gap-0.5">
          <ChevronRight size={11} className="shrink-0 opacity-60" aria-hidden="true" />
          <button
            ref={moreRef}
            type="button"
            className="rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
            aria-label="More ancestor workspaces"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            …
          </button>
          <AnchoredPopover
            open={open}
            anchorRef={moreRef}
            onClose={() => setOpen(false)}
            width={190}
            height={Math.min(220, collapsed.length * 32 + 12)}
            preferredAxis="vertical"
            horizontalAlignment="start"
            aria-label="Ancestor workspaces"
          >
            <div className="grid gap-0.5 p-1">
              {collapsed.map((item) => (
                <Link
                  key={item.id}
                  to="/workspaces/$workspaceId"
                  params={{ workspaceId: item.id }}
                  search={{ noteId: undefined }}
                  onClick={(event) => handleAncestorClick(event, item, true)}
                  className="truncate rounded-md px-2 py-1 text-sm text-ink hover:bg-tint hover:text-accent"
                >
                  {item.title}
                </Link>
              ))}
            </div>
          </AnchoredPopover>
        </span>
      )}
      {trailing.map((item) => (
        <span key={item.id} className="flex min-w-0 items-center gap-0.5">
          <ChevronRight size={11} className="shrink-0 opacity-60" aria-hidden="true" />
          <Link
            to="/workspaces/$workspaceId"
            params={{ workspaceId: item.id }}
            search={{ noteId: undefined }}
            title={item.title}
            onClick={(event) => handleAncestorClick(event, item)}
            className="max-w-[200px] truncate rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            {item.title}
          </Link>
        </span>
      ))}
      <ChevronRight size={11} className="shrink-0 opacity-60" aria-hidden="true" />
      <span title={currentTitle} className="max-w-[320px] truncate px-1 font-medium text-ink" aria-current="page">
        {currentTitle}
      </span>
      </nav>
    </div>
  );
}

function WorkspaceAuthoringSession({
  workspace,
  workspaceTitles,
  workspaceParents,
  canvasWorkspaceIds,
  cardsByWorkspace,
  focusNoteId,
  focusBlockId,
  focusSectionId,
  focusNonce,
}: {
  workspace: Workspace;
  workspaceTitles?: Record<string, string>;
  workspaceParents?: Record<string, string | null>;
  canvasWorkspaceIds?: readonly string[];
  cardsByWorkspace?: ReadonlyMap<string, readonly WorkspaceCardRef[]>;
  focusNoteId?: string;
  focusBlockId?: string;
  focusSectionId?: string;
  focusNonce?: string;
}) {
  const navigate = useNavigate();
  const fullMode = useStore(appShellStore, (state) => state.canvasFullMode);
  const rightPanelOpen = useStore(rightDockStore, (state) => state.open);
  const handleToggleRightPanel = useCallback(() => {
    const snap = rightDockStore.getSnapshot();
    if (snap.open) closeRightDock();
    else openRightDockMode(snap.mode === "outline" ? "library" : snap.mode);
  }, []);
  const [createdWorkspaces, setCreatedWorkspaces] = useState<Array<{ id: string; title: string; parentId: string | null }>>([]);

  useEffect(() => {
    setCreatedWorkspaces([]);
  }, [workspaceTitles, workspaceParents]);

  useEffect(() => () => {
    setActiveCanvasOutlineItems([]);
  }, []);

  const titleMap = useMemo(() => {
    const next = new Map(Object.entries(workspaceTitles ?? {}));
    for (const item of createdWorkspaces) {
      if (!next.has(item.id)) next.set(item.id, item.title);
    }
    return next;
  }, [createdWorkspaces, workspaceTitles]);
  const parentMap = useMemo(() => {
    const next = new Map<string, string | null>(Object.entries(workspaceParents ?? {}));
    for (const item of createdWorkspaces) {
      if (!next.has(item.id)) next.set(item.id, item.parentId);
    }
    return next;
  }, [createdWorkspaces, workspaceParents]);
  const childIds = useMemo(
    () => [...parentMap].flatMap(([id, parentId]) => (parentId === workspace.id ? [id] : [])),
    [parentMap, workspace.id],
  );
  // Sub-board tiles show what is inside each child whiteboard, in the shared list/preview view.
  const workspaceTileDetails = useMemo(() => {
    const details = new Map<string, WorkspaceShortcutTileDetail>();
    if (childIds.length === 0) return details;
    const canvasIds = new Set(canvasWorkspaceIds);
    const subWorkspaces = new Map<string, Array<{ id: string; title: string }>>();
    for (const [id, parentId] of parentMap) {
      if (!parentId) continue;
      const list = subWorkspaces.get(parentId) ?? [];
      list.push({ id, title: titleMap.get(id) ?? "Untitled whiteboard" });
      subWorkspaces.set(parentId, list);
    }
    for (const id of childIds) {
      const subs = subWorkspaces.get(id) ?? [];
      details.set(id, {
        workspace: { id, title: titleMap.get(id) ?? "Untitled whiteboard", childCount: subs.length, hasCanvas: canvasIds.has(id) },
        subWorkspaces: subs,
        notes: cardsByWorkspace?.get(id) ?? [],
      });
    }
    return details;
  }, [canvasWorkspaceIds, cardsByWorkspace, childIds, parentMap, titleMap]);
  const handleWorkspaceCreated = useCallback((created: { id: string; title: string; parentId: string | null }) => {
    setCreatedWorkspaces((current) => [...current, created]);
  }, []);
  const handleRegisterNotePlacer = useCallback((placer: Parameters<typeof registerActiveCanvasNotePlacer>[0]) => {
    const cleanup = registerActiveCanvasNotePlacer(placer);
    const pendingNoteIds = consumePendingPlaceNotes(workspace.id);
    if (pendingNoteIds.length > 0) {
      window.setTimeout(() => {
        void placeNotesOnActiveCanvas(pendingNoteIds);
      }, 60);
    }
    return cleanup;
  }, [workspace.id]);
  const handleOpenInSideCards = useCallback((noteId: string, options?: SideCardOpenOptions) => {
    openNoteInSideCards(noteId, { focusDock: true, ...options });
  }, []);
  const handleOpenNoteInfo = useCallback((noteId: string) => {
    selectDockNote(noteId);
    openRightDockMode("info");
  }, []);
  const handleOpenWorkspaceShortcut = useCallback((targetWorkspaceId: string, options?: { background?: boolean }) => {
    const title = titleMap.get(targetWorkspaceId);
    const background = Boolean(options?.background);
    const shouldNavigate = openWorkspaceFromCanvas(
      targetWorkspaceId,
      title,
      background,
      background ? undefined : { replaceCurrentTab: true },
    );
    if (shouldNavigate) {
      void navigate({
        to: "/workspaces/$workspaceId",
        params: { workspaceId: targetWorkspaceId },
        search: { noteId: undefined },
      });
    }
  }, [navigate, titleMap]);
  const authoring = useWorkspaceAuthoring({
    workspace,
    workspaceTitles: titleMap,
    workspaceParents: parentMap,
    workspaceTileDetails,
    onWorkspaceCreated: handleWorkspaceCreated,
    focusNoteId,
    focusBlockId,
    focusSectionId,
    focusNonce,
    fullMode,
    onToggleFullMode: toggleCanvasFullMode,
    rightPanelOpen,
    onToggleRightPanel: handleToggleRightPanel,
    onRegisterNotePlacer: handleRegisterNotePlacer,
    onRegisterMindmapFromHighlights: registerActiveCanvasMindmapFromHighlights,
    onRegisterFocusHandlers: registerActiveCanvasFocusHandlers,
    onSelectNoteId: selectDockNote,
    onOpenInSideCards: handleOpenInSideCards,
    onOpenNoteInfo: handleOpenNoteInfo,
    onOpenWorkspaceShortcut: handleOpenWorkspaceShortcut,
    onOutlineChange: setActiveCanvasOutlineItems,
  });
  const prepareRef = useRef(authoring.prepareForDestructiveAction);
  prepareRef.current = authoring.prepareForDestructiveAction;
  const prepareForDestructiveAction = useCallback(() => prepareRef.current(), []);
  const saveLabel = authoring.status.state === "saved" ? "Saved"
    : authoring.status.state === "saving" ? "Saving…"
    : authoring.status.state === "conflict" ? "Conflict"
    : authoring.status.state === "error" ? "Not saved" : "Unsaved";

  useEffect(() => registerActiveWorkspaceSession({
    workspaceId: workspace.id,
    version: workspace.version,
    prepareForDestructiveAction,
  }), [prepareForDestructiveAction, workspace.id, workspace.version]);

  useEffect(() => {
    updateActiveWorkspaceVersion(workspace.id, authoring.currentWorkspaceVersion);
  }, [authoring.currentWorkspaceVersion, workspace.id]);

  return (
    <div className="relative h-full min-h-0 min-w-0 overflow-hidden" aria-label={authoring.currentWorkspaceTitle}>
      {!fullMode && <CanvasBreadcrumb workspace={workspace} currentTitle={authoring.currentWorkspaceTitle} />}
      {authoring.authoringVisible}
      <span className="sr-only" role="status" aria-label="Workspace save status"
        aria-live="polite" aria-atomic="true">{saveLabel}</span>
      {authoring.overlays}
    </div>
  );
}
