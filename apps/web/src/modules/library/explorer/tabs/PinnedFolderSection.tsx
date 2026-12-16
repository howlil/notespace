import { useState, type DragEvent, type ReactNode } from "react";
import { Folder, FolderOpen, Pencil, Trash2 } from "lucide-react";
import {
  Collapsible,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  Input,
  cn,
} from "../../../../shared/ui";
import { SidebarNavRow } from "../SidebarNavRow";
import {
  FOLDER_DRAG_MIME,
  TAB_DRAG_MIME,
  hasDragType,
  type BrowserNavPinnedFolderItem,
  type BrowserNavTabItem,
} from "./types";

type PinnedFolderSectionProps = {
  groupFolders: BrowserNavPinnedFolderItem[];
  ungroupedPins: BrowserNavTabItem[];
  tabById: Map<string, BrowserNavTabItem>;
  hasPinnedContent: boolean;
  creatingFolder: boolean;
  draggingTabId: string | null;
  draggingFolderId: string | null;
  dragOverFolderId: string | null;
  isPinnedZoneDragOver: boolean;
  canReorderFolders: boolean;
  onFinishCreatingFolder: () => void;
  onCreatePinnedFolder: (name: string) => void;
  onRenamePinnedFolder: (folderId: string, name: string) => void;
  onTogglePinnedFolder: (folderId: string) => void;
  onDeletePinnedFolder: (folderId: string) => void;
  onFolderDragStart: (folderId: string, event: DragEvent<HTMLDivElement>) => void;
  onFolderDragOver: (folderId: string) => void;
  onFolderDragLeave: (folderId: string) => void;
  onFolderDrop: (folderId: string, event: DragEvent<HTMLDivElement>) => void;
  onPinnedZoneDragOver: () => void;
  onPinnedZoneDragLeave: () => void;
  onPinnedZoneDrop: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  renderTabRow: (tab: BrowserNavTabItem) => ReactNode;
};

export function PinnedFolderSection({
  groupFolders,
  ungroupedPins,
  tabById,
  hasPinnedContent,
  creatingFolder,
  draggingTabId,
  draggingFolderId,
  dragOverFolderId,
  isPinnedZoneDragOver,
  canReorderFolders,
  onFinishCreatingFolder,
  onCreatePinnedFolder,
  onRenamePinnedFolder,
  onTogglePinnedFolder,
  onDeletePinnedFolder,
  onFolderDragStart,
  onFolderDragOver,
  onFolderDragLeave,
  onFolderDrop,
  onPinnedZoneDragOver,
  onPinnedZoneDragLeave,
  onPinnedZoneDrop,
  onDragEnd,
  renderTabRow,
}: PinnedFolderSectionProps) {
  const [folderDraft, setFolderDraft] = useState("");
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  return (
    <div
      data-drop-zone="pinned"
      onDragOver={(event) => {
        if (!hasDragType(event, TAB_DRAG_MIME)) return;
        event.preventDefault();
        onPinnedZoneDragOver();
      }}
      onDragLeave={onPinnedZoneDragLeave}
      onDrop={onPinnedZoneDrop}
      className={cn(
        "flex flex-col gap-0.5 rounded-md px-0.5 transition-colors",
        !hasPinnedContent && draggingTabId && "min-h-[28px] border border-dashed border-line/80",
        isPinnedZoneDragOver && "bg-tint/40 ring-1 ring-inset ring-accent/40",
      )}
    >
      {!hasPinnedContent && draggingTabId && (
        <span className="flex h-7 items-center justify-center text-xs text-muted">
          Drop to pin
        </span>
      )}

      {creatingFolder && (
        <form
          className="px-1 py-0.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (folderDraft.trim()) onCreatePinnedFolder(folderDraft.trim());
            setFolderDraft("");
            onFinishCreatingFolder();
          }}
        >
          <Input
            autoFocus
            value={folderDraft}
            onChange={(event) => setFolderDraft(event.target.value)}
            onBlur={() => {
              onFinishCreatingFolder();
              setFolderDraft("");
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                onFinishCreatingFolder();
                setFolderDraft("");
              }
            }}
            placeholder="Folder name"
            className="h-6 px-1.5 text-xs"
            aria-label="New folder name"
          />
        </form>
      )}

      {groupFolders.map((folder) => {
        const folderTabs = folder.tabIds
          .map((id) => tabById.get(id))
          .filter((tab): tab is BrowserNavTabItem => Boolean(tab && tab.pinned));

        return (
          <div key={folder.id} className="flex flex-col gap-0.5">
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <SidebarNavRow
                  draggable={canReorderFolders}
                  dragging={draggingFolderId === folder.id}
                  dropTarget={dragOverFolderId === folder.id}
                  data-folder-id={folder.id}
                  onDragStart={(event) => onFolderDragStart(folder.id, event)}
                  onDragEnd={onDragEnd}
                  onDragOver={(event) => {
                    if (!hasDragType(event, TAB_DRAG_MIME) && !hasDragType(event, FOLDER_DRAG_MIME)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    onFolderDragOver(folder.id);
                  }}
                  onDragLeave={() => onFolderDragLeave(folder.id)}
                  onDrop={(event) => onFolderDrop(folder.id, event)}
                >
                  <button
                    type="button"
                    onClick={() => onTogglePinnedFolder(folder.id)}
                    aria-expanded={!folder.collapsed}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {folder.collapsed ? (
                      <Folder size={15} className="shrink-0 fill-ink/70 text-ink/75" aria-hidden="true" />
                    ) : (
                      <FolderOpen size={15} className="shrink-0 fill-ink/15 text-ink/80" aria-hidden="true" />
                    )}
                    {renamingFolderId === folder.id ? (
                      <Input
                        autoFocus
                        value={renameDraft}
                        onChange={(event) => setRenameDraft(event.target.value)}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            if (renameDraft.trim()) onRenamePinnedFolder(folder.id, renameDraft.trim());
                            setRenamingFolderId(null);
                          } else if (event.key === "Escape") {
                            setRenamingFolderId(null);
                          }
                        }}
                        onBlur={() => setRenamingFolderId(null)}
                        className="h-5 px-1 text-xs"
                        aria-label="Rename folder"
                      />
                    ) : (
                      <span className="truncate font-medium">{folder.name}</span>
                    )}
                  </button>
                </SidebarNavRow>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem
                  onSelect={() => {
                    setRenamingFolderId(folder.id);
                    setRenameDraft(folder.name);
                  }}
                >
                  <Pencil size={13} aria-hidden="true" />
                  Rename
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onDeletePinnedFolder(folder.id)}>
                  <Trash2 size={13} aria-hidden="true" />
                  Delete
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>

            <Collapsible open={!folder.collapsed && folderTabs.length > 0}>
              <div className="flex flex-col gap-0.5 pl-4">
                {folderTabs.map((tab) => renderTabRow(tab))}
              </div>
            </Collapsible>
          </div>
        );
      })}

      {ungroupedPins.map((tab) => renderTabRow(tab))}
    </div>
  );
}
