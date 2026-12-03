import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useBlocker } from "@tanstack/react-router";
import { registerDesktopFlush } from "../../../platform/runtime/durability-barrier";
import {
  ArrowUpDown,
  ArrowUpRight,
  LayoutGrid,
  ListTree,
  Map as MapIcon,
  MoveRight,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import type { Snapshot, WorkspaceSummary } from "../../../entities/workspace";
import { listPlacedNotesForMap, type NoteSummary } from "../../../platform/api/note-api";
import {
  APIError,
  getMapCanvas,
  updateMapCanvas,
  type CanvasState,
} from "../../../platform/api/workspace-api";
import {
  AnchoredPopover,
  Button,
  IconButton,
  MenuDivider,
  MenuItem,
  SearchInput,
  SelectMenu,
  WorkspaceEntityIcon,
} from "../../../shared/ui";
import { useTheme } from "../../../shared/ui/theme/theme-provider";
import { useToast } from "../../../shared/ui/feedback/toast-provider";
import type { ThemePalette } from "../../../shared/ui/theme/theme-model";
import { WorkspaceCrudDialogs } from "../dialogs/WorkspaceCrudDialogs";
import { buildWorkspaceTree } from "../model/hierarchy";
import { useLibraryRevision } from "../use-library-revision";
import type { WorkspaceLibraryModel } from "../collection/use-workspace-library";
import { syncMapCanvasSnapshot } from "./map-canvas-sync";
import {
  MAP_TREE_SORT_OPTIONS,
  WorkspaceMapTreeView,
  type MapTreeSort,
} from "./WorkspaceMapTreeView";

export type MapCanvasState = CanvasState;
export type MapNoteSummary = NoteSummary;

export type MapWorkspaceTileDetail = {
  workspace: {
    id: string;
    title: string;
    updatedAt: string;
    childCount: number;
    hasCanvas?: boolean;
  };
  subWorkspaces: ReadonlyArray<{ id: string; title: string }>;
  notes: ReadonlyArray<{ id: string; label: string }>;
  editing?: boolean;
  editingTitle?: string;
  editLoading?: boolean;
  onEditingTitleChange?: (value: string) => void;
  onCommitTitle?: () => void;
  onCancelTitle?: () => void;
};

export type MapCanvasRenderProps = {
  initial: Snapshot;
  onChange: (snapshot: Snapshot) => void;
  dark: boolean;
  palette: ThemePalette;
  workspaceId: string;
  canvasVersion: number;
  workspaceTitles: ReadonlyMap<string, string>;
  workspaceTileDetails: ReadonlyMap<string, MapWorkspaceTileDetail>;
  subWhiteboardView: "list" | "preview";
  onSubWhiteboardViewChange: (view: "list" | "preview") => void;
  onOpenWorkspaceShortcut: (workspaceId: string, options?: { background?: boolean }) => void;
  renderShortcutContextMenu: (workspaceId: string, helpers: { onClose: () => void }) => ReactNode;
};

const MAP_AUTOSAVE_DELAY_MS = 450;

type WorkspaceMapCanvasProps = {
  model: WorkspaceLibraryModel;
  initialMapCanvas: MapCanvasState;
  initialNotes: MapNoteSummary[];
  topLeftBar?: ReactNode;
  onOpenWorkspace: (workspaceId: string, options?: { background?: boolean }) => void;
  onOpenDataSettings?: () => void;
  renderCanvas: (props: MapCanvasRenderProps) => ReactNode;
};

export function WorkspaceMapCanvas({
  model,
  initialMapCanvas,
  initialNotes,
  topLeftBar,
  onOpenWorkspace,
  onOpenDataSettings,
  renderCanvas,
}: WorkspaceMapCanvasProps) {
  const { dark, palette } = useTheme();
  const { showToast } = useToast();
  const libraryRevision = useLibraryRevision();
  const handledNotesRevision = useRef(libraryRevision);

  const {
    allWorkspaces,
    pageLoading,
    loadError,
    editingWorkspaceId,
    workspaceTitleDraft,
    savingWorkspaceId,
    items,
    retry,
    setCreatingWorkspace,
    setCreatingParentId,
    setNewWorkspaceTitle,
    setWorkspaceTitleDraft,
    setMovingWorkspace,
    beginWorkspaceRename,
    cancelWorkspaceRename,
    saveWorkspaceTitle,
    requestDeleteWorkspace,
  } = model;

  const [viewMode, setViewMode] = useState<"map" | "list">("map");
  const [subWhiteboardView, setSubWhiteboardView] = useState<"list" | "preview">(() => {
    try {
      const saved = typeof window !== "undefined"
        ? window.localStorage.getItem("notespace:map-sub-whiteboard-view")
        : null;
      return saved === "preview" ? "preview" : "list";
    } catch {
      return "list";
    }
  });
  const toggleSubWhiteboardView = useCallback(() => {
    setSubWhiteboardView((prev) => {
      const next = prev === "list" ? "preview" : "list";
      try {
        window.localStorage.setItem("notespace:map-sub-whiteboard-view", next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  const [treeSort, setTreeSort] = useState<MapTreeSort>("updated");
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const [quickJumpQuery, setQuickJumpQuery] = useState("");
  const quickJumpButtonRef = useRef<HTMLButtonElement>(null);

  const quickJumpNodes = useMemo(() => {
    const tree = buildWorkspaceTree(allWorkspaces);
    const normalized = quickJumpQuery.trim().toLowerCase();
    if (!normalized) return tree;
    return tree.filter((node) => (
      node.workspace.title.toLowerCase().includes(normalized)
      || node.ancestorTitles.some((title) => title.toLowerCase().includes(normalized))
    ));
  }, [allWorkspaces, quickJumpQuery]);

  const [notes, setNotes] = useState<NoteSummary[]>(initialNotes);
  useEffect(() => {
    setNotes(initialNotes);
  }, [initialNotes]);

  useEffect(() => {
    if (handledNotesRevision.current === libraryRevision) return;
    handledNotesRevision.current = libraryRevision;
    let active = true;
    void listPlacedNotesForMap()
      .then((next) => { if (active) setNotes(next); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [libraryRevision]);

  const rootWorkspaces = useMemo(() => {
    // `items` is one listing page; roots past it come from the wider `allWorkspaces` listing.
    const paged = items.filter((workspace) => workspace.parentId === null);
    const pagedIds = new Set(paged.map((workspace) => workspace.id));
    return [...paged, ...allWorkspaces.filter((workspace) => workspace.parentId === null && !pagedIds.has(workspace.id))];
  }, [allWorkspaces, items]);

  const rootById = useMemo(
    () => new Map(rootWorkspaces.map((workspace) => [workspace.id, workspace])),
    [rootWorkspaces],
  );

  const workspaceTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const workspace of allWorkspaces) map.set(workspace.id, workspace.title);
    for (const workspace of items) map.set(workspace.id, workspace.title);
    return map;
  }, [allWorkspaces, items]);

  const childrenByParentId = useMemo(() => {
    const map = new Map<string, WorkspaceSummary[]>();
    for (const workspace of allWorkspaces) {
      if (!workspace.parentId) continue;
      const list = map.get(workspace.parentId);
      if (list) list.push(workspace);
      else map.set(workspace.parentId, [workspace]);
    }
    return map;
  }, [allWorkspaces]);

  const notesByWorkspaceId = useMemo(() => {
    const map = new Map<string, Array<{ id: string; label: string }>>();
    for (const note of notes) {
      for (const workspaceId of note.workspaceIds) {
        const list = map.get(workspaceId);
        const item = { id: note.id, label: note.label || "Untitled card" };
        if (list) list.push(item);
        else map.set(workspaceId, [item]);
      }
    }
    return map;
  }, [notes]);

  const [mapSnapshot, setMapSnapshot] = useState<Snapshot>(() => (
    syncMapCanvasSnapshot(initialMapCanvas.canvas, rootWorkspaces).snapshot
  ));
  const [canvasVersion, setCanvasVersion] = useState(initialMapCanvas.version);
  const [mapConflict, setMapConflict] = useState<{ serverCanvas: CanvasState; localSnapshot: Snapshot } | null>(null);
  const versionRef = useRef(initialMapCanvas.version);
  const latestSnapshotRef = useRef<Snapshot>(mapSnapshot);
  const saveTimerRef = useRef<number | null>(null);
  const saveInFlightRef = useRef(false);
  const pendingSaveRef = useRef<Snapshot | null>(null);
  const rootWorkspacesRef = useRef(rootWorkspaces);
  rootWorkspacesRef.current = rootWorkspaces;

  const flushMapSave = useCallback(async (snapshotToSave?: Snapshot) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const candidate = snapshotToSave ?? pendingSaveRef.current;
    if (!candidate) return;
    if (saveInFlightRef.current) {
      pendingSaveRef.current = candidate;
      return;
    }
    pendingSaveRef.current = null;
    saveInFlightRef.current = true;
    try {
      const saved = await updateMapCanvas(candidate, versionRef.current);
      versionRef.current = saved.version;
      setCanvasVersion(saved.version);
      setMapConflict(null);
    } catch (error) {
      if (error instanceof APIError && error.status === 409) {
        try {
          const latest = await getMapCanvas();
          setMapConflict({ serverCanvas: latest, localSnapshot: candidate });
        } catch {
          showToast({ kind: "error", message: "Map layout conflict detected. Reload to sync." });
        }
      } else {
        pendingSaveRef.current = candidate;
        showToast({ kind: "error", message: "Could not save Map layout." });
      }
    } finally {
      saveInFlightRef.current = false;
      if (pendingSaveRef.current) {
        const queued = pendingSaveRef.current;
        pendingSaveRef.current = null;
        void flushMapSave(queued);
      }
    }
  }, [showToast]);

  const handleResolveMapConflictReload = useCallback(() => {
    if (!mapConflict) return;
    const synced = syncMapCanvasSnapshot(mapConflict.serverCanvas.canvas, rootWorkspacesRef.current).snapshot;
    versionRef.current = mapConflict.serverCanvas.version;
    setCanvasVersion(mapConflict.serverCanvas.version);
    latestSnapshotRef.current = synced;
    pendingSaveRef.current = null;
    setMapSnapshot(synced);
    setMapConflict(null);
  }, [mapConflict]);

  const handleResolveMapConflictOverwrite = useCallback(async () => {
    if (!mapConflict) return;
    try {
      const reconciled = syncMapCanvasSnapshot(mapConflict.localSnapshot, rootWorkspacesRef.current).snapshot;
      const saved = await updateMapCanvas(reconciled, mapConflict.serverCanvas.version);
      versionRef.current = saved.version;
      setCanvasVersion(saved.version);
      latestSnapshotRef.current = reconciled;
      setMapConflict(null);
      showToast({ kind: "success", message: "Saved your Map layout." });
    } catch {
      showToast({ kind: "error", message: "Could not save Map layout." });
    }
  }, [mapConflict, showToast]);

  useEffect(() => registerDesktopFlush(async () => {
    await flushMapSave();
  }), [flushMapSave]);

  useBlocker({
    shouldBlockFn: async () => {
      if (saveTimerRef.current === null && !pendingSaveRef.current && !saveInFlightRef.current) {
        return false;
      }
      await flushMapSave();
      return false;
    },
    enableBeforeUnload: Boolean(mapConflict),
  });

  const scheduleMapSave = useCallback((nextSnapshot: Snapshot) => {
    latestSnapshotRef.current = nextSnapshot;
    pendingSaveRef.current = nextSnapshot;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushMapSave();
    }, MAP_AUTOSAVE_DELAY_MS);
  }, [flushMapSave]);

  useEffect(() => () => {
    if (saveTimerRef.current !== null || pendingSaveRef.current) {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      void flushMapSave();
    }
  }, [flushMapSave]);

  // Keep the live Excalidraw Map scene synchronized with newly created, deleted, or moved root workspaces.
  useEffect(() => {
    const reconciled = syncMapCanvasSnapshot(latestSnapshotRef.current, rootWorkspaces);
    if (!reconciled.changed) return;
    latestSnapshotRef.current = reconciled.snapshot;
    setMapSnapshot(reconciled.snapshot);
    scheduleMapSave(reconciled.snapshot);
  }, [rootWorkspaces, scheduleMapSave]);

  const workspaceTileDetails = useMemo(() => {
    const details = new Map<string, MapWorkspaceTileDetail>();
    for (const workspace of rootWorkspaces) {
      const editing = editingWorkspaceId === workspace.id;
      details.set(workspace.id, {
        workspace,
        subWorkspaces: childrenByParentId.get(workspace.id) ?? [],
        notes: notesByWorkspaceId.get(workspace.id) ?? [],
        editing,
        editingTitle: editing ? workspaceTitleDraft : undefined,
        editLoading: savingWorkspaceId === workspace.id,
        onEditingTitleChange: editing ? setWorkspaceTitleDraft : undefined,
        onCommitTitle: editing ? () => { void saveWorkspaceTitle(workspace); } : undefined,
        onCancelTitle: editing ? cancelWorkspaceRename : undefined,
      });
    }
    return details;
  }, [
    cancelWorkspaceRename,
    childrenByParentId,
    editingWorkspaceId,
    notesByWorkspaceId,
    rootWorkspaces,
    saveWorkspaceTitle,
    savingWorkspaceId,
    setWorkspaceTitleDraft,
    workspaceTitleDraft,
  ]);

  const renderShortcutContextMenu = useCallback((workspaceId: string, { onClose }: { onClose: () => void }) => {
    const workspace = rootById.get(workspaceId);
    if (!workspace) return null;
    return (
      <div className="grid gap-0.5 p-1">
        <MenuItem
          icon={<ArrowUpRight size={13} />}
          label="Open workspace"
          onClick={() => {
            onClose();
            onOpenWorkspace(workspace.id);
          }}
        />
        <MenuItem
          icon={<Plus size={13} />}
          label="New sub-workspace"
          onClick={() => {
            onClose();
            setCreatingParentId(workspace.id);
            setCreatingWorkspace(true);
            setNewWorkspaceTitle("");
          }}
        />
        <MenuItem
          icon={<Pencil size={13} />}
          label="Edit title"
          onClick={() => {
            onClose();
            beginWorkspaceRename(workspace);
          }}
        />
        <MenuItem
          icon={<MoveRight size={13} />}
          label="Move to…"
          onClick={() => {
            onClose();
            setMovingWorkspace(workspace);
          }}
        />
        <MenuDivider />
        <MenuItem
          icon={<Trash2 size={13} />}
          label="Delete"
          danger
          onClick={() => {
            onClose();
            requestDeleteWorkspace(workspace);
          }}
        />
      </div>
    );
  }, [
    beginWorkspaceRename,
    onOpenWorkspace,
    requestDeleteWorkspace,
    rootById,
    setCreatingParentId,
    setCreatingWorkspace,
    setMovingWorkspace,
    setNewWorkspaceTitle,
  ]);

  const handleCanvasChange = useCallback((nextSnapshot: Snapshot) => {
    scheduleMapSave(nextSnapshot);
  }, [scheduleMapSave]);

  if (pageLoading) {
    return (
      <div className="flex h-full min-h-[240px] w-full items-center justify-center text-sm text-muted">
        Loading Map…
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="mx-auto flex h-full w-full max-w-lg items-center justify-center px-6">
        <div role="alert" className="flex w-full flex-col items-start justify-center gap-3 rounded-md border border-line bg-surface px-4 py-5">
          <p className="m-0 text-sm text-danger">Workspaces could not be loaded. {loadError}</p>
          <Button variant="secondary" size="sm" onClick={retry}>Retry</Button>
        </div>
      </div>
    );
  }

  const addWorkspaceButton = (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      aria-label="Add workspace"
      onClick={() => {
        setCreatingParentId(null);
        setNewWorkspaceTitle("");
        setCreatingWorkspace(true);
      }}
    >
      <Plus size={14} aria-hidden="true" />
      <span>Workspace</span>
    </Button>
  );

  const headerControls = (
    <>
      {viewMode === "map" && rootWorkspaces.length > 0 && (
        <>
          <IconButton
            ref={quickJumpButtonRef}
            type="button"
            size="sm"
            variant="ghost"
            active={quickJumpOpen}
            aria-label="Quick jump to workspace"
            aria-expanded={quickJumpOpen}
            title="Quick jump to workspace"
            onClick={() => setQuickJumpOpen((prev) => !prev)}
          >
            <Search size={15} aria-hidden="true" />
          </IconButton>
          <AnchoredPopover
            open={quickJumpOpen}
            anchorRef={quickJumpButtonRef}
            onClose={() => setQuickJumpOpen(false)}
            width={280}
            height={320}
            horizontalAlignment="end"
            aria-label="Quick jump to workspace"
            className="w-[280px] max-h-[320px] p-2"
          >
            <SearchInput
              autoFocus
              value={quickJumpQuery}
              onChange={setQuickJumpQuery}
              onClear={() => setQuickJumpQuery("")}
              placeholder="Jump to workspace…"
              aria-label="Jump to workspace"
              clearable
              className="h-7 text-xs"
            />
            <div className="mt-1.5 grid gap-0.5">
              {quickJumpNodes.length === 0 ? (
                <p className="m-0 px-2 py-4 text-center text-xs text-muted">
                  No workspaces match “{quickJumpQuery.trim()}”.
                </p>
              ) : (
                quickJumpNodes.map((node) => (
                  <button
                    key={node.workspace.id}
                    type="button"
                    onClick={() => {
                      setQuickJumpOpen(false);
                      setQuickJumpQuery("");
                      onOpenWorkspace(node.workspace.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink transition-colors hover:bg-tint focus-visible:outline-2 focus-visible:outline-accent"
                    style={{ paddingLeft: `${8 + node.depth * 12}px` }}
                  >
                    <WorkspaceEntityIcon size={13} className="shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate font-medium">{node.workspace.title}</span>
                  </button>
                ))
              )}
            </div>
          </AnchoredPopover>
        </>
      )}

      {viewMode === "list" && (
        <SelectMenu
          iconOnly
          triggerIcon={<ArrowUpDown size={15} aria-hidden="true" />}
          aria-label="Sort workspaces"
          title="Sort workspaces"
          size="sm"
          horizontalAlignment="end"
          menuWidth={160}
          value={treeSort}
          onChange={(v) => setTreeSort(v as MapTreeSort)}
          options={MAP_TREE_SORT_OPTIONS}
        />
      )}

      {viewMode === "map" && (
        <IconButton
          type="button"
          size="sm"
          variant="ghost"
          active={subWhiteboardView === "preview"}
          aria-label={`Sub-whiteboard view: ${subWhiteboardView === "preview" ? "Preview" : "List"}`}
          title={`Sub-whiteboard view: ${subWhiteboardView === "preview" ? "Preview" : "List"} (click to toggle)`}
          aria-pressed={subWhiteboardView === "preview"}
          onClick={toggleSubWhiteboardView}
        >
          <LayoutGrid size={15} aria-hidden="true" />
        </IconButton>
      )}

      {(viewMode === "list" || rootWorkspaces.length > 0) && (
        <span className="h-4 w-px bg-line" aria-hidden="true" />
      )}

      <IconButton
        type="button"
        size="sm"
        variant="ghost"
        active={viewMode === "list"}
        aria-label="List"
        title="List"
        aria-pressed={viewMode === "list"}
        onClick={() => {
          setViewMode("list");
          setQuickJumpOpen(false);
        }}
      >
        <ListTree size={15} aria-hidden="true" />
      </IconButton>
      <IconButton
        type="button"
        size="sm"
        variant="ghost"
        active={viewMode === "map"}
        aria-label="Map"
        title="Map"
        aria-pressed={viewMode === "map"}
        onClick={() => setViewMode("map")}
      >
        <MapIcon size={15} aria-hidden="true" />
      </IconButton>
    </>
  );

  return (
    <div
      className={viewMode === "list"
        ? "flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface"
        : "relative h-full min-h-0 w-full overflow-hidden"}
    >
      <h1 id="library-list-title" className="sr-only">Map</h1>

      {viewMode === "list" ? (
        <header
          className="sticky top-0 z-[var(--z-sticky)] flex h-10 shrink-0 items-center justify-between gap-2 bg-surface max-[760px]:pl-11"
          style={{
            paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
            paddingRight: "calc(20px + var(--desktop-top-right-inset, 0px))",
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {topLeftBar}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {addWorkspaceButton}
            {headerControls}
          </div>
        </header>
      ) : (
        <header
          className="pointer-events-none absolute top-0 left-0 right-0 z-[var(--z-sticky)] flex h-10 items-center justify-between gap-2 max-[760px]:pl-11"
          style={{
            paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
            paddingRight: rootWorkspaces.length > 0
              ? "calc(44px + var(--desktop-top-right-inset, 0px))"
              : "calc(20px + var(--desktop-top-right-inset, 0px))",
          }}
        >
          <div className="pointer-events-auto flex min-w-0 items-center gap-1.5">
            {topLeftBar}
          </div>
          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            {addWorkspaceButton}
            {headerControls}
          </div>
        </header>
      )}

      {mapConflict && (
        <div
          role="alert"
          className="absolute top-12 left-1/2 z-[var(--z-popover)] flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-danger/40 bg-surface px-3.5 py-2 text-xs text-ink"
        >
          <span className="font-medium text-danger">Map layout changed in another tab.</span>
          <Button type="button" size="xs" variant="secondary" onClick={handleResolveMapConflictReload}>
            Reload latest Map
          </Button>
          <Button type="button" size="xs" variant="primary" onClick={() => void handleResolveMapConflictOverwrite()}>
            Overwrite with my layout
          </Button>
        </div>
      )}

      {viewMode === "list" ? (
        <WorkspaceMapTreeView
          model={model}
          sort={treeSort}
          onOpenWorkspace={onOpenWorkspace}
        />
      ) : rootWorkspaces.length === 0 ? (
        <section className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-3.5 px-6 text-center" aria-label="Empty workspace map">
          <span className="grid size-10 place-items-center rounded-lg border border-line bg-surface text-accent">
            <WorkspaceEntityIcon size={20} />
          </span>
          <div className="grid gap-1.5">
            <h2 className="m-0 text-title font-semibold tracking-tight text-ink">No workspaces yet</h2>
            <p className="m-0 text-nav leading-6 text-muted">
              Create your first workspace to start organizing boards and cards on the Map.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                setCreatingParentId(null);
                setNewWorkspaceTitle("");
                setCreatingWorkspace(true);
              }}
            >
              <Plus size={13} aria-hidden="true" />
              <span>Add workspace</span>
            </Button>
            {onOpenDataSettings && (
              <Button type="button" variant="secondary" size="sm" onClick={onOpenDataSettings}>
                Restore backup
              </Button>
            )}
          </div>
        </section>
      ) : (
        renderCanvas({
          initial: mapSnapshot,
          onChange: handleCanvasChange,
          dark,
          palette,
          workspaceId: "__map__",
          canvasVersion,
          workspaceTitles,
          workspaceTileDetails,
          subWhiteboardView,
          onSubWhiteboardViewChange: (next) => {
            setSubWhiteboardView(next);
            try {
              window.localStorage.setItem("notespace:map-sub-whiteboard-view", next);
            } catch {
              // ignore
            }
          },
          onOpenWorkspaceShortcut: onOpenWorkspace,
          renderShortcutContextMenu,
        })
      )}

      <WorkspaceCrudDialogs model={model} allowTopLevelCreate />
    </div>
  );
}
