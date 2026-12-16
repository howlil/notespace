import { useRef, useState, type DragEvent } from "react";
import {
  Check,
  ChevronDown,
  FolderPlus,
  GripVertical,
  Layers,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { AnchoredPopover, IconButton, Input, MenuDivider, MenuItem, cn } from "../../../../shared/ui";
import { type BrowserNavGroupItem } from "./types";

type TabGroupBarProps = {
  activeGroup: BrowserNavGroupItem | undefined;
  groups: BrowserNavGroupItem[];
  openTabsCount: number;
  groupMenuOpen: boolean;
  groupDropdownOpen: boolean;
  draggingGroupId: string | null;
  dragOverGroupId: string | null;
  onToggleGroupMenu: () => void;
  onCloseGroupMenu: () => void;
  onToggleGroupDropdown: () => void;
  onCloseGroupDropdown: () => void;
  onSwitchGroup: (groupId: string) => void;
  onCreateGroup: (name: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onReorderGroups?: (sourceGroupId: string, targetGroupId: string) => void;
  onClearUnpinnedTabs?: (groupId: string) => void;
  onStartNewFolder: () => void;
  onGroupDragStart: (groupId: string, event: DragEvent<HTMLDivElement>) => void;
  onGroupDragOver: (groupId: string, event: DragEvent<HTMLDivElement>) => void;
  onGroupDragLeave: (groupId: string) => void;
  onGroupDrop: (groupId: string, event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
};

export function TabGroupBar({
  activeGroup,
  groups,
  openTabsCount,
  groupMenuOpen,
  groupDropdownOpen,
  draggingGroupId,
  dragOverGroupId,
  onToggleGroupMenu,
  onCloseGroupMenu,
  onToggleGroupDropdown,
  onCloseGroupDropdown,
  onSwitchGroup,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onReorderGroups,
  onClearUnpinnedTabs,
  onStartNewFolder,
  onGroupDragStart,
  onGroupDragOver,
  onGroupDragLeave,
  onGroupDrop,
  onDragEnd,
}: TabGroupBarProps) {
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupDraft, setGroupDraft] = useState("");
  const [renamingActiveGroup, setRenamingActiveGroup] = useState(false);
  const [groupRenameDraft, setGroupRenameDraft] = useState("");

  const groupMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const groupDropdownTriggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      {/* Active Tab Group Header */}
      <div className="flex h-7 shrink-0 items-center justify-between gap-1 px-1">
        {renamingActiveGroup && activeGroup ? (
          <form
            className="min-w-0 flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (groupRenameDraft.trim()) {
                onRenameGroup(activeGroup.id, groupRenameDraft.trim());
              }
              setRenamingActiveGroup(false);
            }}
          >
            <Input
              autoFocus
              value={groupRenameDraft}
              onChange={(event) => setGroupRenameDraft(event.target.value)}
              onBlur={() => {
                if (groupRenameDraft.trim()) {
                  onRenameGroup(activeGroup.id, groupRenameDraft.trim());
                }
                setRenamingActiveGroup(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setRenamingActiveGroup(false);
                }
              }}
              className="h-6 px-1.5 text-xs"
              aria-label="Rename tab group"
            />
          </form>
        ) : (
          <button
            type="button"
            onClick={onToggleGroupDropdown}
            className="min-w-0 flex-1 truncate rounded-md px-1 py-0.5 text-left text-sm font-medium text-muted transition-colors hover:text-ink"
            title={`Tab group: ${activeGroup?.name ?? "Default"}`}
          >
            {activeGroup?.name ?? "Default"}
          </button>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            ref={groupMenuTriggerRef}
            size="xs"
            variant="ghost"
            aria-label="Tab group options"
            aria-expanded={groupMenuOpen}
            title="Tab group options"
            onClick={onToggleGroupMenu}
          >
            <MoreHorizontal size={13} aria-hidden="true" />
          </IconButton>

          <IconButton
            ref={groupDropdownTriggerRef}
            size="xs"
            variant="ghost"
            active={groupDropdownOpen}
            aria-label="Switch tab group"
            aria-expanded={groupDropdownOpen}
            title="Switch tab group"
            onClick={onToggleGroupDropdown}
          >
            <ChevronDown size={13} aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      {/* Tab Group Action Menu (...): Rename tab group / New tab folder / Clear unpinned tabs / Delete */}
      <AnchoredPopover
        open={groupMenuOpen}
        anchorRef={groupMenuTriggerRef}
        onClose={onCloseGroupMenu}
        width={192}
        height={176}
        preferredAxis="vertical"
        horizontalAlignment="end"
        aria-label="Tab group actions"
        className="w-[192px] rounded-lg p-1"
      >
        <div className="grid gap-0.5">
          {activeGroup && (
            <MenuItem
              role="button"
              icon={<Pencil size={13} aria-hidden="true" />}
              label="Rename tab group"
              onClick={() => {
                onCloseGroupMenu();
                setGroupRenameDraft(activeGroup.name);
                setRenamingActiveGroup(true);
              }}
            />
          )}
          <MenuItem
            role="button"
            icon={<FolderPlus size={13} aria-hidden="true" />}
            label="New tab folder"
            onClick={() => {
              onCloseGroupMenu();
              onStartNewFolder();
            }}
          />
          {activeGroup && onClearUnpinnedTabs && (
            <MenuItem
              role="button"
              icon={<X size={13} aria-hidden="true" />}
              label="Clear unpinned tabs"
              disabled={openTabsCount === 0}
              onClick={() => {
                onCloseGroupMenu();
                onClearUnpinnedTabs(activeGroup.id);
              }}
            />
          )}
          {activeGroup && groups.length > 1 && (
            <>
              <MenuDivider />
              <MenuItem
                role="button"
                icon={<Trash2 size={13} aria-hidden="true" />}
                label="Delete"
                danger
                onClick={() => {
                  onCloseGroupMenu();
                  onDeleteGroup(activeGroup.id);
                }}
              />
            </>
          )}
        </div>
      </AnchoredPopover>

      {/* Tab Groups Switcher Popover (v) */}
      <AnchoredPopover
        open={groupDropdownOpen}
        anchorRef={groupDropdownTriggerRef}
        onClose={() => {
          onCloseGroupDropdown();
          setCreatingGroup(false);
          setGroupDraft("");
          onDragEnd();
        }}
        width={224}
        height={Math.min(320, groups.length * 34 + 92)}
        preferredAxis="vertical"
        horizontalAlignment="start"
        aria-label="Tab groups"
        className="w-[224px] rounded-lg p-1.5"
      >
        <div className="px-2 pt-0.5 pb-1.5 text-xs font-medium text-muted">
          Tab groups
        </div>
        <div className="grid gap-0.5">
          {groups.map((group) => {
            const selected = group.id === activeGroup?.id;
            return (
              <div
                key={group.id}
                draggable={Boolean(onReorderGroups)}
                onDragStart={(event) => onGroupDragStart(group.id, event)}
                onDragEnd={onDragEnd}
                onDragOver={(event) => onGroupDragOver(group.id, event)}
                onDragLeave={() => onGroupDragLeave(group.id)}
                onDrop={(event) => onGroupDrop(group.id, event)}
                className={cn(
                  "flex h-8 items-center gap-1 rounded-md px-1.5 transition-colors",
                  selected ? "bg-tint/75 text-ink" : "text-ink/85 hover:bg-tint/45 hover:text-ink",
                  draggingGroupId === group.id && "opacity-45",
                  dragOverGroupId === group.id && "ring-1 ring-accent",
                )}
              >
                <GripVertical size={12} className="shrink-0 cursor-grab text-muted/55" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => {
                    onSwitchGroup(group.id);
                    onCloseGroupDropdown();
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left text-nav"
                >
                  <Layers size={14} className={cn("shrink-0", selected ? "text-accent" : "text-muted")} aria-hidden="true" />
                  <span className={cn("truncate", selected && "font-medium")}>{group.name}</span>
                </button>
                {selected && <Check size={13} className="shrink-0 text-accent" aria-hidden="true" />}
              </div>
            );
          })}
        </div>

        <MenuDivider />
        {creatingGroup ? (
          <form
            className="px-1 pt-0.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (groupDraft.trim()) {
                onCreateGroup(groupDraft.trim());
                onCloseGroupDropdown();
              }
              setGroupDraft("");
              setCreatingGroup(false);
            }}
          >
            <Input
              autoFocus
              value={groupDraft}
              onChange={(event) => setGroupDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setCreatingGroup(false);
                  setGroupDraft("");
                }
              }}
              placeholder="Tab group name…"
              className="h-7 px-2 text-xs"
              aria-label="New tab group name"
            />
          </form>
        ) : (
          <MenuItem
            role="button"
            icon={<Plus size={14} aria-hidden="true" />}
            label="New tab group"
            onClick={() => setCreatingGroup(true)}
          />
        )}
      </AnchoredPopover>
    </>
  );
}
