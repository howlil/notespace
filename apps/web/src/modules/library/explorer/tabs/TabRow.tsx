import type { DragEvent, MouseEvent, MutableRefObject } from "react";
import {
  ArrowRightLeft,
  Folder,
  Layers,
  MoreHorizontal,
  Pin,
  PinOff,
  X,
} from "lucide-react";
import {
  AnchoredPopover,
  CardEntityIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  MenuDivider,
  MenuItem,
  WorkspaceEntityIcon,
  cn,
} from "../../../../shared/ui";
import { SidebarNavRow } from "../SidebarNavRow";
import {
  TAB_DRAG_MIME,
  hasDragType,
  type BrowserNavDestination,
  type BrowserNavGroupItem,
  type BrowserNavPinnedFolderItem,
  type BrowserNavTabItem,
} from "./types";

function DestinationIcon({ destination, isActive }: { destination: BrowserNavDestination; isActive: boolean }) {
  if (destination.kind === "card") {
    return <CardEntityIcon size={15} className={isActive ? "text-accent" : "text-ink/65"} />;
  }
  return <WorkspaceEntityIcon size={15} className={isActive ? "text-accent" : "text-ink/65"} />;
}

type TabRowProps = {
  tab: BrowserNavTabItem;
  isActive: boolean;
  isMenuOpen: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  groupFolders: BrowserNavPinnedFolderItem[];
  groups: BrowserNavGroupItem[];
  registerMenuTriggerRef: (tabId: string, el: HTMLButtonElement | null, isMenuOpen: boolean) => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onPinTab: (tabId: string) => void;
  onUnpinTab: (tabId: string) => void;
  onMoveTabToGroup: (tabId: string, groupId: string) => void;
  onMovePinToFolder: (tabId: string, folderId: string | null) => void;
  onToggleMenu: (tabId: string, event: MouseEvent<HTMLButtonElement>) => void;
  onCloseMenu: () => void;
  onDragStart: (tabId: string, event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onDragOver: (tabId: string) => void;
  onDragLeave: (tabId: string) => void;
  onDrop: (tabId: string, event: DragEvent<HTMLDivElement>) => void;
};

export function TabRow({
  tab,
  isActive,
  isMenuOpen,
  isDragging,
  isDropTarget,
  groupFolders,
  groups,
  registerMenuTriggerRef,
  onSelectTab,
  onCloseTab,
  onPinTab,
  onUnpinTab,
  onMoveTabToGroup,
  onMovePinToFolder,
  onToggleMenu,
  onCloseMenu,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: TabRowProps) {
  const otherGroups = groups.filter((group) => group.id !== tab.groupId);
  const canMoveToPinnedRoot = tab.pinned && tab.folderId !== null;
  const targetFolders = groupFolders.filter((folder) => folder.id !== tab.folderId);
  const hasMoveTargets = canMoveToPinnedRoot || targetFolders.length > 0 || otherGroups.length > 0;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <SidebarNavRow
          active={isActive}
          dragging={isDragging}
          dropTarget={isDropTarget}
          draggable
          data-tab-id={tab.id}
          data-tab-pinned={tab.pinned ? "true" : "false"}
          onDragStart={(event) => onDragStart(tab.id, event)}
          onDragEnd={onDragEnd}
          onDragOver={(event) => {
            if (!hasDragType(event, TAB_DRAG_MIME)) return;
            event.preventDefault();
            event.stopPropagation();
            onDragOver(tab.id);
          }}
          onDragLeave={() => onDragLeave(tab.id)}
          onDrop={(event) => onDrop(tab.id, event)}
          onMouseDown={(event) => {
            if (event.button === 1) {
              event.preventDefault();
            }
          }}
          onAuxClick={(event) => {
            if (event.button === 1) {
              event.preventDefault();
              event.stopPropagation();
              if (!tab.pinned) {
                if (isMenuOpen) onCloseMenu();
                onCloseTab(tab.id);
              }
            }
          }}
          trailing={(
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                ref={(el) => registerMenuTriggerRef(tab.id, el, isMenuOpen)}
                type="button"
                aria-label={`Tab actions for ${tab.title}`}
                aria-expanded={isMenuOpen}
                title="Tab actions"
                onClick={(event) => onToggleMenu(tab.id, event)}
                className={cn(
                  "flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-opacity duration-150 hover:bg-ink/10 hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent",
                  isMenuOpen
                    ? "pointer-events-auto bg-ink/10 text-ink opacity-100"
                    : "pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100",
                )}
              >
                <MoreHorizontal size={13} aria-hidden="true" />
              </button>
              {!tab.pinned && (
                <button
                  type="button"
                  aria-label={`Close ${tab.title}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isMenuOpen) onCloseMenu();
                    onCloseTab(tab.id);
                  }}
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-opacity duration-150 hover:bg-ink/10 hover:text-ink focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-accent",
                    isMenuOpen
                      ? "pointer-events-auto opacity-100"
                      : "pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100",
                  )}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        >
          <button
            type="button"
            onClick={() => onSelectTab(tab.id)}
            className="flex h-full min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-accent"
            title={tab.title}
          >
            <span className="shrink-0">
              <DestinationIcon destination={tab.destination} isActive={isActive} />
            </span>
            <span className="truncate">{tab.title}</span>
          </button>
        </SidebarNavRow>
      </ContextMenuTrigger>

      {/* Strict Heptabase tab context menu:
          Normal tab: Pin / Move tab / Close
          Pinned tab: Unpin / Move tab (no Close — protected) */}
      <ContextMenuContent>
        {tab.pinned ? (
          <ContextMenuItem onSelect={() => onUnpinTab(tab.id)}>
            <PinOff size={13} aria-hidden="true" />
            Unpin
          </ContextMenuItem>
        ) : (
          <ContextMenuItem onSelect={() => onPinTab(tab.id)}>
            <Pin size={13} aria-hidden="true" />
            Pin
          </ContextMenuItem>
        )}

        {hasMoveTargets && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <ArrowRightLeft size={13} aria-hidden="true" />
              Move tab
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {canMoveToPinnedRoot && (
                <ContextMenuItem onSelect={() => onMovePinToFolder(tab.id, null)}>
                  <Pin size={12} aria-hidden="true" />
                  Pinned root
                </ContextMenuItem>
              )}
              {targetFolders.map((folder) => (
                <ContextMenuItem
                  key={folder.id}
                  onSelect={() => onMovePinToFolder(tab.id, folder.id)}
                >
                  <Folder size={12} aria-hidden="true" />
                  {folder.name}
                </ContextMenuItem>
              ))}
              {(canMoveToPinnedRoot || targetFolders.length > 0) && otherGroups.length > 0 && (
                <MenuDivider />
              )}
              {otherGroups.map((group) => (
                <ContextMenuItem
                  key={group.id}
                  onSelect={() => onMoveTabToGroup(tab.id, group.id)}
                >
                  <Layers size={12} aria-hidden="true" />
                  {group.name}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}

        {!tab.pinned && (
          <ContextMenuItem onSelect={() => onCloseTab(tab.id)}>
            <X size={13} aria-hidden="true" />
            Close
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

type TabRowActionMenuProps = {
  tab: BrowserNavTabItem | undefined;
  anchorRef: MutableRefObject<HTMLButtonElement | null>;
  groupFolders: BrowserNavPinnedFolderItem[];
  groups: BrowserNavGroupItem[];
  onClose: () => void;
  onPinTab: (tabId: string) => void;
  onUnpinTab: (tabId: string) => void;
  onMovePinToFolder: (tabId: string, folderId: string | null) => void;
  onMoveTabToGroup: (tabId: string, groupId: string) => void;
  onCloseTab: (tabId: string) => void;
};

export function TabRowActionMenu({
  tab,
  anchorRef,
  groupFolders,
  groups,
  onClose,
  onPinTab,
  onUnpinTab,
  onMovePinToFolder,
  onMoveTabToGroup,
  onCloseTab,
}: TabRowActionMenuProps) {
  const otherGroups = tab ? groups.filter((group) => group.id !== tab.groupId) : [];
  const canMoveToPinnedRoot = Boolean(tab?.pinned && tab.folderId !== null);
  const targetFolders = tab ? groupFolders.filter((folder) => folder.id !== tab.folderId) : [];
  const hasMoveTargets = Boolean(
    canMoveToPinnedRoot || targetFolders.length > 0 || otherGroups.length > 0,
  );

  return (
    <AnchoredPopover
      open={Boolean(tab)}
      anchorRef={anchorRef}
      onClose={onClose}
      width={200}
      height={240}
      preferredAxis="vertical"
      horizontalAlignment="end"
      role="menu"
      aria-label={tab ? `Actions for ${tab.title}` : "Tab actions"}
      className="w-[200px] rounded-lg p-1"
    >
      {tab && (
        <div className="grid gap-0.5">
          {tab.pinned ? (
            <MenuItem
              icon={<PinOff size={13} aria-hidden="true" />}
              label="Unpin"
              onClick={() => {
                onClose();
                onUnpinTab(tab.id);
              }}
            />
          ) : (
            <MenuItem
              icon={<Pin size={13} aria-hidden="true" />}
              label="Pin"
              onClick={() => {
                onClose();
                onPinTab(tab.id);
              }}
            />
          )}

          {hasMoveTargets && (
            <>
              <MenuDivider />
              <div className="px-2 py-0.5 text-xs font-medium text-muted">
                Move tab
              </div>
              {canMoveToPinnedRoot && (
                <MenuItem
                  icon={<Pin size={12} aria-hidden="true" />}
                  label="Pinned root"
                  onClick={() => {
                    onClose();
                    onMovePinToFolder(tab.id, null);
                  }}
                />
              )}
              {targetFolders.map((folder) => (
                <MenuItem
                  key={folder.id}
                  icon={<Folder size={12} aria-hidden="true" />}
                  label={folder.name}
                  onClick={() => {
                    onClose();
                    onMovePinToFolder(tab.id, folder.id);
                  }}
                />
              ))}
              {otherGroups.map((group) => (
                <MenuItem
                  key={group.id}
                  icon={<Layers size={12} aria-hidden="true" />}
                  label={group.name}
                  onClick={() => {
                    onClose();
                    onMoveTabToGroup(tab.id, group.id);
                  }}
                />
              ))}
            </>
          )}

          {!tab.pinned && (
            <>
              <MenuDivider />
              <MenuItem
                icon={<X size={13} aria-hidden="true" />}
                label="Close"
                onClick={() => {
                  onClose();
                  onCloseTab(tab.id);
                }}
              />
            </>
          )}
        </div>
      )}
    </AnchoredPopover>
  );
}
