import { useRef, useState, type DragEvent, type MouseEvent } from "react";
import { Plus } from "lucide-react";
import { cn } from "../../../shared/ui";
import { PinnedFolderSection } from "./tabs/PinnedFolderSection";
import { TabGroupBar } from "./tabs/TabGroupBar";
import { TabRow, TabRowActionMenu } from "./tabs/TabRow";
import {
  FOLDER_DRAG_MIME,
  GROUP_DRAG_MIME,
  TAB_DRAG_MIME,
  hasDragType,
  type BrowserNavTabItem,
  type BrowserTabsSectionProps,
} from "./tabs/types";

export type {
  BrowserNavDestination,
  BrowserNavGroupItem,
  BrowserNavPinnedFolderItem,
  BrowserNavTabItem,
  BrowserPinnedFolderItem,
  BrowserTabGroupItem,
  BrowserTabItem,
  BrowserTabsSectionProps,
} from "./tabs/types";

export function BrowserTabsSection({
  activeGroupId,
  activeTabId,
  groups,
  tabs,
  pinnedFolders,
  storageWarning,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onPinTab,
  onUnpinTab,
  onMoveTabToGroup,
  onReorderTabs,
  onSwitchGroup,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onReorderGroups,
  onClearUnpinnedTabs,
  onCreatePinnedFolder,
  onRenamePinnedFolder,
  onTogglePinnedFolder,
  onDeletePinnedFolder,
  onReorderPinnedFolders,
  onMovePinToFolder,
}: BrowserTabsSectionProps) {
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [groupDropdownOpen, setGroupDropdownOpen] = useState(false);
  const [openTabMenuId, setOpenTabMenuId] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);

  // Atomic transient drag state (never persisted; always cleared on drop/cancel/dragend).
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [draggingFolderId, setDraggingFolderId] = useState<string | null>(null);
  const [draggingGroupId, setDraggingGroupId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [dragOverZone, setDragOverZone] = useState<"pinned" | "open" | null>(null);
  const [dragOverGroupId, setDragOverGroupId] = useState<string | null>(null);

  const tabMenuTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const activeTabMenuAnchorRef = useRef<HTMLButtonElement | null>(null);

  const tabById = new Map(tabs.map((tab) => [tab.id, tab]));
  const activeGroup = groups.find((g) => g.id === activeGroupId) ?? groups[0];
  const openTabs = (activeGroup?.tabIds ?? [])
    .map((id) => tabById.get(id))
    .filter((tab): tab is BrowserNavTabItem => Boolean(tab && !tab.pinned));
  const groupFolders = pinnedFolders.filter((folder) => folder.groupId === activeGroup?.id);
  const ungroupedPins = (activeGroup?.pinnedTabIds ?? [])
    .map((id) => tabById.get(id))
    .filter((tab): tab is BrowserNavTabItem => Boolean(tab && tab.pinned && tab.folderId === null));
  const hasPinnedContent = groupFolders.length > 0 || ungroupedPins.length > 0 || creatingFolder;
  const openTabMenuTab = openTabMenuId ? tabById.get(openTabMenuId) : undefined;

  function clearDragState() {
    setDraggingTabId(null);
    setDraggingFolderId(null);
    setDraggingGroupId(null);
    setDragOverTabId(null);
    setDragOverFolderId(null);
    setDragOverZone(null);
    setDragOverGroupId(null);
  }

  function handleTabDragStart(tabId: string, event: DragEvent<HTMLDivElement>) {
    event.dataTransfer.setData(TAB_DRAG_MIME, tabId);
    event.dataTransfer.effectAllowed = "move";
    setDraggingTabId(tabId);
  }

  function handleFolderDragStart(folderId: string, event: DragEvent<HTMLDivElement>) {
    event.dataTransfer.setData(FOLDER_DRAG_MIME, folderId);
    event.dataTransfer.effectAllowed = "move";
    setDraggingFolderId(folderId);
  }

  function handleGroupDragStart(groupId: string, event: DragEvent<HTMLDivElement>) {
    event.dataTransfer.setData(GROUP_DRAG_MIME, groupId);
    event.dataTransfer.effectAllowed = "move";
    setDraggingGroupId(groupId);
  }

  function handleTabDrop(targetTabId: string, event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    const sourceTabId = event.dataTransfer.getData(TAB_DRAG_MIME);
    clearDragState();
    if (!sourceTabId || sourceTabId === targetTabId) return;
    const sourceTab = tabById.get(sourceTabId);
    const targetTab = tabById.get(targetTabId);
    if (!sourceTab || !targetTab) return;

    if (sourceTab.pinned !== targetTab.pinned) {
      if (targetTab.pinned) {
        onMovePinToFolder(sourceTabId, targetTab.folderId);
      } else {
        onUnpinTab(sourceTabId);
      }
      return;
    }
    if (sourceTab.pinned && targetTab.pinned && sourceTab.folderId !== targetTab.folderId) {
      onMovePinToFolder(sourceTabId, targetTab.folderId);
      return;
    }
    onReorderTabs(sourceTabId, targetTabId);
  }

  function handleFolderDrop(targetFolderId: string, event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    const sourceFolderId = event.dataTransfer.getData(FOLDER_DRAG_MIME);
    const sourceTabId = event.dataTransfer.getData(TAB_DRAG_MIME);
    clearDragState();

    if (sourceFolderId && sourceFolderId !== targetFolderId) {
      onReorderPinnedFolders?.(sourceFolderId, targetFolderId);
      return;
    }
    if (sourceTabId) {
      onMovePinToFolder(sourceTabId, targetFolderId);
    }
  }

  function handleGroupDrop(targetGroupId: string, event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const sourceId = event.dataTransfer.getData(GROUP_DRAG_MIME);
    clearDragState();
    if (sourceId && sourceId !== targetGroupId) {
      onReorderGroups?.(sourceId, targetGroupId);
    }
  }

  function handlePinnedZoneDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const sourceTabId = event.dataTransfer.getData(TAB_DRAG_MIME);
    clearDragState();
    if (!sourceTabId) return;
    const sourceTab = tabById.get(sourceTabId);
    if (!sourceTab) return;
    if (!sourceTab.pinned) {
      onPinTab(sourceTabId);
    } else if (sourceTab.folderId !== null) {
      onMovePinToFolder(sourceTabId, null);
    }
  }

  function handleOpenZoneDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const sourceTabId = event.dataTransfer.getData(TAB_DRAG_MIME);
    clearDragState();
    if (!sourceTabId) return;
    const sourceTab = tabById.get(sourceTabId);
    if (sourceTab?.pinned) {
      onUnpinTab(sourceTabId);
    }
  }

  function registerMenuTriggerRef(tabId: string, el: HTMLButtonElement | null, isMenuOpen: boolean) {
    tabMenuTriggerRefs.current[tabId] = el;
    if (isMenuOpen) activeTabMenuAnchorRef.current = el;
  }

  function handleToggleTabMenu(tabId: string, event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    setGroupMenuOpen(false);
    setGroupDropdownOpen(false);
    if (openTabMenuId === tabId) {
      setOpenTabMenuId(null);
    } else {
      activeTabMenuAnchorRef.current = tabMenuTriggerRefs.current[tabId] ?? event.currentTarget;
      setOpenTabMenuId(tabId);
    }
  }

  function renderTabRow(tab: BrowserNavTabItem) {
    return (
      <TabRow
        key={tab.id}
        tab={tab}
        isActive={tab.id === activeTabId}
        isMenuOpen={openTabMenuId === tab.id}
        isDragging={draggingTabId === tab.id}
        isDropTarget={dragOverTabId === tab.id}
        groupFolders={groupFolders}
        groups={groups}
        registerMenuTriggerRef={registerMenuTriggerRef}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onPinTab={onPinTab}
        onUnpinTab={onUnpinTab}
        onMoveTabToGroup={onMoveTabToGroup}
        onMovePinToFolder={onMovePinToFolder}
        onToggleMenu={handleToggleTabMenu}
        onCloseMenu={() => setOpenTabMenuId(null)}
        onDragStart={handleTabDragStart}
        onDragEnd={clearDragState}
        onDragOver={(tabId) => {
          if (dragOverTabId !== tabId) setDragOverTabId(tabId);
        }}
        onDragLeave={(tabId) => {
          if (dragOverTabId === tabId) setDragOverTabId(null);
        }}
        onDrop={handleTabDrop}
      />
    );
  }

  return (
    <section
      aria-label="Browser navigation"
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto border-t border-line/70 pt-2 no-scrollbar"
    >
      {storageWarning && (
        <p className="mx-1 rounded-md bg-tint px-2 py-1 text-xs text-muted" role="status">
          {storageWarning}
        </p>
      )}

      <TabGroupBar
        activeGroup={activeGroup}
        groups={groups}
        openTabsCount={openTabs.length}
        groupMenuOpen={groupMenuOpen}
        groupDropdownOpen={groupDropdownOpen}
        draggingGroupId={draggingGroupId}
        dragOverGroupId={dragOverGroupId}
        onToggleGroupMenu={() => {
          setOpenTabMenuId(null);
          setGroupDropdownOpen(false);
          setGroupMenuOpen((prev) => !prev);
        }}
        onCloseGroupMenu={() => setGroupMenuOpen(false)}
        onToggleGroupDropdown={() => {
          setOpenTabMenuId(null);
          setGroupMenuOpen(false);
          setGroupDropdownOpen((prev) => !prev);
        }}
        onCloseGroupDropdown={() => setGroupDropdownOpen(false)}
        onSwitchGroup={onSwitchGroup}
        onCreateGroup={onCreateGroup}
        onRenameGroup={onRenameGroup}
        onDeleteGroup={onDeleteGroup}
        onReorderGroups={onReorderGroups}
        onClearUnpinnedTabs={onClearUnpinnedTabs}
        onStartNewFolder={() => setCreatingFolder(true)}
        onGroupDragStart={handleGroupDragStart}
        onGroupDragOver={(groupId, event) => {
          if (!onReorderGroups || !hasDragType(event, GROUP_DRAG_MIME)) return;
          event.preventDefault();
          if (dragOverGroupId !== groupId) setDragOverGroupId(groupId);
        }}
        onGroupDragLeave={(groupId) => {
          if (dragOverGroupId === groupId) setDragOverGroupId(null);
        }}
        onGroupDrop={handleGroupDrop}
        onDragEnd={clearDragState}
      />

      {/* Pinned Folders & Pinned Tabs (also accepts drops from normal tabs to pin even when empty) */}
      <PinnedFolderSection
        groupFolders={groupFolders}
        ungroupedPins={ungroupedPins}
        tabById={tabById}
        hasPinnedContent={hasPinnedContent}
        creatingFolder={creatingFolder}
        draggingTabId={draggingTabId}
        draggingFolderId={draggingFolderId}
        dragOverFolderId={dragOverFolderId}
        isPinnedZoneDragOver={dragOverZone === "pinned"}
        canReorderFolders={Boolean(onReorderPinnedFolders)}
        onFinishCreatingFolder={() => setCreatingFolder(false)}
        onCreatePinnedFolder={onCreatePinnedFolder}
        onRenamePinnedFolder={onRenamePinnedFolder}
        onTogglePinnedFolder={onTogglePinnedFolder}
        onDeletePinnedFolder={onDeletePinnedFolder}
        onFolderDragStart={handleFolderDragStart}
        onFolderDragOver={(folderId) => {
          if (dragOverFolderId !== folderId) setDragOverFolderId(folderId);
        }}
        onFolderDragLeave={(folderId) => {
          if (dragOverFolderId === folderId) setDragOverFolderId(null);
        }}
        onFolderDrop={handleFolderDrop}
        onPinnedZoneDragOver={() => {
          if (dragOverZone !== "pinned") setDragOverZone("pinned");
        }}
        onPinnedZoneDragLeave={() => {
          if (dragOverZone === "pinned") setDragOverZone(null);
        }}
        onPinnedZoneDrop={handlePinnedZoneDrop}
        onDragEnd={clearDragState}
        renderTabRow={renderTabRow}
      />

      {/* Normal (Unpinned) Tabs for Active Group */}
      <div
        data-drop-zone="open"
        onDragOver={(event) => {
          if (!hasDragType(event, TAB_DRAG_MIME)) return;
          event.preventDefault();
          if (dragOverZone !== "open") setDragOverZone("open");
        }}
        onDragLeave={() => {
          if (dragOverZone === "open") setDragOverZone(null);
        }}
        onDrop={handleOpenZoneDrop}
        className={cn(
          "flex min-h-[32px] flex-1 flex-col gap-0.5 rounded-md px-0.5 transition-colors",
          hasPinnedContent && "border-t border-line/60 pt-2",
          dragOverZone === "open" && "bg-tint/40 ring-1 ring-inset ring-accent/40",
        )}
      >
        {openTabs.map((tab) => renderTabRow(tab))}

        <button
          type="button"
          onClick={onNewTab}
          aria-label="New tab"
          title="New tab"
          className="mt-0.5 flex h-8 w-full items-center gap-2 rounded-md border border-transparent bg-transparent px-2.5 text-left text-nav font-medium text-muted/80 transition-colors hover:bg-ink/[0.04] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Plus size={14} className="shrink-0 opacity-75" aria-hidden="true" />
          <span>New tab</span>
        </button>
      </div>

      <TabRowActionMenu
        tab={openTabMenuTab}
        anchorRef={activeTabMenuAnchorRef}
        groupFolders={groupFolders}
        groups={groups}
        onClose={() => setOpenTabMenuId(null)}
        onPinTab={onPinTab}
        onUnpinTab={onUnpinTab}
        onMovePinToFolder={onMovePinToFolder}
        onMoveTabToGroup={onMoveTabToGroup}
        onCloseTab={onCloseTab}
      />
    </section>
  );
}
