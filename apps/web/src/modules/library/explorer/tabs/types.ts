import type { DragEvent } from "react";

export type BrowserNavDestination =
  | { kind: "card"; noteId: string }
  | { kind: "workspace"; workspaceId: string };

export type BrowserNavTabItem = {
  id: string;
  groupId: string;
  pinned: boolean;
  folderId: string | null;
  title: string;
  destination: BrowserNavDestination;
};

export type BrowserNavGroupItem = {
  id: string;
  name: string;
  tabIds: string[];
  pinnedTabIds: string[];
};

export type BrowserNavPinnedFolderItem = {
  id: string;
  groupId: string;
  name: string;
  collapsed: boolean;
  tabIds: string[];
};

export type BrowserTabItem = BrowserNavTabItem;
export type BrowserTabGroupItem = BrowserNavGroupItem;
export type BrowserPinnedFolderItem = BrowserNavPinnedFolderItem;

export type BrowserTabsSectionProps = {
  activeGroupId: string;
  activeTabId: string | null;
  groups: BrowserNavGroupItem[];
  tabs: BrowserNavTabItem[];
  pinnedFolders: BrowserNavPinnedFolderItem[];
  storageWarning?: string | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onPinTab: (tabId: string) => void;
  onUnpinTab: (tabId: string) => void;
  onMoveTabToGroup: (tabId: string, groupId: string) => void;
  onReorderTabs: (sourceTabId: string, targetTabId: string) => void;
  onSwitchGroup: (groupId: string) => void;
  onCreateGroup: (name: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onReorderGroups?: (sourceGroupId: string, targetGroupId: string) => void;
  onClearUnpinnedTabs?: (groupId: string) => void;
  onCreatePinnedFolder: (name: string) => void;
  onRenamePinnedFolder: (folderId: string, name: string) => void;
  onTogglePinnedFolder: (folderId: string) => void;
  onDeletePinnedFolder: (folderId: string) => void;
  onReorderPinnedFolders?: (sourceFolderId: string, targetFolderId: string) => void;
  onMovePinToFolder: (tabId: string, folderId: string | null) => void;
};

export const TAB_DRAG_MIME = "text/notespace-browser-tab";
export const FOLDER_DRAG_MIME = "text/notespace-tab-folder";
export const GROUP_DRAG_MIME = "text/notespace-tab-group";

export function hasDragType(event: DragEvent, mime: string): boolean {
  return Array.from(event.dataTransfer.types).includes(mime);
}
