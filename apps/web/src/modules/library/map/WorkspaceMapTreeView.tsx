import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronRight,
  MoreHorizontal,
  MoveRight,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import type { WorkspaceSummary } from "../../../entities/workspace";
import {
  AnchoredPopover,
  EmptyState,
  IconButton,
  Input,
  MenuDivider,
  MenuItem,
  WorkspaceEntityIcon,
  cn,
} from "../../../shared/ui";
import type { WorkspaceLibraryModel } from "../collection/use-workspace-library";

export type MapTreeSort = "updated" | "created" | "title";

export const MAP_TREE_SORT_OPTIONS = [
  { value: "updated", label: "Updated" },
  { value: "created", label: "Created" },
  { value: "title", label: "Title" },
] as const;

type WorkspaceMapTreeViewProps = {
  model: WorkspaceLibraryModel;
  sort: MapTreeSort;
  onOpenWorkspace: (workspaceId: string, options?: { background?: boolean }) => void;
};

type TreeEntry = {
  workspace: WorkspaceSummary;
  depth: number;
  hasChildren: boolean;
};

function compareWorkspaces(a: WorkspaceSummary, b: WorkspaceSummary, sort: MapTreeSort): number {
  if (sort === "updated") {
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      || a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
      || a.id.localeCompare(b.id);
  }
  if (sort === "created") {
    return Date.parse(b.createdAt) - Date.parse(a.createdAt)
      || a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
      || a.id.localeCompare(b.id);
  }
  return a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);
}

function WorkspaceRowActions({
  workspace,
  onNewSubWorkspace,
  onRename,
  onMove,
  onDelete,
}: {
  workspace: WorkspaceSummary;
  onNewSubWorkspace: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <div
      className={cn(
        "flex shrink-0 items-center gap-0.5 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100",
        menuOpen ? "opacity-100" : "opacity-0 [@media(hover:none)]:opacity-100",
      )}
    >
      <IconButton
        type="button"
        size="xs"
        aria-label={`New sub-workspace in ${workspace.title}`}
        title="New sub-workspace"
        onClick={onNewSubWorkspace}
      >
        <Plus size={13} aria-hidden="true" />
      </IconButton>
      <IconButton
        ref={moreButtonRef}
        type="button"
        size="xs"
        active={menuOpen}
        aria-label={`More actions for ${workspace.title}`}
        aria-expanded={menuOpen}
        title="More actions"
        onClick={() => setMenuOpen((prev) => !prev)}
      >
        <MoreHorizontal size={13} aria-hidden="true" />
      </IconButton>
      <AnchoredPopover
        open={menuOpen}
        anchorRef={moreButtonRef}
        onClose={() => setMenuOpen(false)}
        width={172}
        height={132}
        horizontalAlignment="end"
        role="menu"
        aria-label={`Actions for ${workspace.title}`}
        className="w-[172px] p-1"
      >
        <div className="grid gap-0.5">
          <MenuItem
            icon={<Pencil size={13} />}
            label="Rename"
            onClick={() => {
              setMenuOpen(false);
              onRename();
            }}
          />
          <MenuItem
            icon={<MoveRight size={13} />}
            label="Move to…"
            onClick={() => {
              setMenuOpen(false);
              onMove();
            }}
          />
          <MenuDivider />
          <MenuItem
            icon={<Trash2 size={13} />}
            label="Delete"
            danger
            onClick={() => {
              setMenuOpen(false);
              onDelete();
            }}
          />
        </div>
      </AnchoredPopover>
    </div>
  );
}

export function WorkspaceMapTreeView({
  model,
  sort,
  onOpenWorkspace,
}: WorkspaceMapTreeViewProps) {
  const {
    allWorkspaces,
    editingWorkspaceId,
    workspaceTitleDraft,
    savingWorkspaceId,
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

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const rows = useMemo(() => {
    const byId = new Map<string, WorkspaceSummary>();
    const childrenByParent = new Map<string | null, WorkspaceSummary[]>();

    for (const ws of allWorkspaces) {
      byId.set(ws.id, ws);
    }
    for (const ws of allWorkspaces) {
      const parentKey = ws.parentId && byId.has(ws.parentId) && ws.parentId !== ws.id ? ws.parentId : null;
      const list = childrenByParent.get(parentKey);
      if (list) list.push(ws);
      else childrenByParent.set(parentKey, [ws]);
    }
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => compareWorkspaces(a, b, sort));
    }

    const entries: TreeEntry[] = [];
    const visited = new Set<string>();

    function visit(ws: WorkspaceSummary, depth: number) {
      if (visited.has(ws.id)) return;
      visited.add(ws.id);

      const rawChildren = childrenByParent.get(ws.id) ?? [];

      entries.push({
        workspace: ws,
        depth,
        hasChildren: rawChildren.length > 0,
      });

      const isCollapsed = collapsedIds.has(ws.id);
      if (isCollapsed) {
        const markCollapsedDescendants = (parentId: string) => {
          for (const child of childrenByParent.get(parentId) ?? []) {
            if (visited.has(child.id)) continue;
            visited.add(child.id);
            markCollapsedDescendants(child.id);
          }
        };
        markCollapsedDescendants(ws.id);
      } else {
        for (const child of rawChildren) {
          visit(child, depth + 1);
        }
      }
    }

    for (const root of childrenByParent.get(null) ?? []) {
      visit(root, 0);
    }
    for (const ws of allWorkspaces) {
      if (!visited.has(ws.id)) {
        visit(ws, 0);
      }
    }

    return entries;
  }, [allWorkspaces, collapsedIds, sort]);

  function toggleExpanded(workspaceId: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(workspaceId)) next.delete(workspaceId);
      else next.add(workspaceId);
      return next;
    });
  }

  function handleRenameKeyDown(event: KeyboardEvent<HTMLInputElement>, workspace: WorkspaceSummary) {
    if (event.key === "Enter") {
      event.preventDefault();
      void saveWorkspaceTitle(workspace);
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelWorkspaceRename();
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-surface px-4 pt-1 pb-8 no-scrollbar">
      <div className="mx-auto flex w-full max-w-[1240px] min-w-0 flex-col">
        {rows.length === 0 ? (
          <EmptyState
            icon={<WorkspaceEntityIcon size={20} />}
            title="No workspaces yet"
            message="Create a workspace to organize boards and cards."
            className="mt-6"
          />
        ) : (
          <ul role="tree" aria-label="Workspaces hierarchy" className="m-0 flex min-w-0 flex-col list-none gap-0.5 p-0">
            {rows.map(({ workspace, depth, hasChildren }) => {
              const isExpanded = !collapsedIds.has(workspace.id);
              const isEditing = editingWorkspaceId === workspace.id;
              const isSaving = savingWorkspaceId === workspace.id;

              return (
                <li
                  key={workspace.id}
                  role="treeitem"
                  aria-expanded={hasChildren ? isExpanded : undefined}
                  aria-level={depth + 1}
                  className="group flex min-h-8 min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-tint/60 focus-within:bg-tint/60"
                >
                  {depth > 0 && (
                    <span className="flex shrink-0 items-stretch self-stretch" aria-hidden="true">
                      {Array.from({ length: depth }, (_, level) => (
                        <span
                          key={level}
                          className="ml-2.5 w-2.5 shrink-0 self-stretch border-l border-line/55"
                        />
                      ))}
                    </span>
                  )}

                  {hasChildren ? (
                    <button
                      type="button"
                      aria-label={isExpanded ? `Collapse ${workspace.title}` : `Expand ${workspace.title}`}
                      onClick={() => toggleExpanded(workspace.id)}
                      className="grid size-5 shrink-0 place-items-center rounded text-muted hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      <ChevronRight
                        size={13}
                        aria-hidden="true"
                        className={cn("transition-transform duration-150", isExpanded && "rotate-90")}
                      />
                    </button>
                  ) : (
                    <span className="size-5 shrink-0" aria-hidden="true" />
                  )}

                  <WorkspaceEntityIcon size={15} className="shrink-0 text-muted" />

                  {isEditing ? (
                    <Input
                      autoFocus
                      inputSize="sm"
                      aria-label={`Rename ${workspace.title}`}
                      value={workspaceTitleDraft}
                      disabled={isSaving}
                      onChange={(event) => setWorkspaceTitleDraft(event.target.value)}
                      onKeyDown={(event) => handleRenameKeyDown(event, workspace)}
                      onBlur={() => { void saveWorkspaceTitle(workspace); }}
                      className="h-7 flex-1"
                    />
                  ) : (
                    <a
                      href={`/workspaces/${workspace.id}`}
                      onClick={(event) => {
                        event.preventDefault();
                        onOpenWorkspace(workspace.id, { background: event.metaKey || event.ctrlKey });
                      }}
                      className={cn(
                        "min-w-0 flex-1 truncate text-sm font-medium text-ink no-underline hover:text-accent focus-visible:outline-2 focus-visible:outline-accent",
                      )}
                    >
                      {workspace.title}
                    </a>
                  )}

                  <WorkspaceRowActions
                    workspace={workspace}
                    onNewSubWorkspace={() => {
                      setCreatingParentId(workspace.id);
                      setNewWorkspaceTitle("");
                      setCreatingWorkspace(true);
                    }}
                    onRename={() => beginWorkspaceRename(workspace)}
                    onMove={() => setMovingWorkspace(workspace)}
                    onDelete={() => requestDeleteWorkspace(workspace)}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
