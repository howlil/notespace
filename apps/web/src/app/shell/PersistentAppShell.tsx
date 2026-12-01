import { startTransition, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { noteFirstLine } from "../../entities/note";
import type { Workspace } from "../../entities/workspace";
import { subscribeEntityEvents } from "../../platform/api/library-invalidation";
import type { Note } from "../../platform/api/note-api";
import { useStore } from "../../shared/lib/use-store";
import { hasActiveOverlay, isTextInputTarget } from "../../shared/browser/keyboard-guards";
import { BrowserTabsSection, LibrarySidebar, type BrowserNavDestination } from "../../modules/library";
import {
  CanvasNoteStoreProvider,
  NoteSurfaceActionsProvider,
  getSharedNoteStore,
  type NoteSurfaceActions,
} from "../../modules/note-editor";
import { LibraryPageShell } from "./LibraryPageShell";
import { RightDockPanel } from "./RightDockPanel";
import { activeWorkspaceStore } from "./active-workspace-store";
import { openQuickOpen } from "./app-shell-store";
import {
  browserNavStore,
  clearUnpinnedTabsInGroup,
  closeTab,
  createPinnedFolder,
  createTabGroup,
  deletePinnedFolder,
  deleteTabGroup,
  getOrderedGroupTabIds,
  getTabCurrentDestination,
  goBack,
  goForward,
  hydrateBrowserNavStoreFromStorage,
  movePinToFolder,
  moveTabToGroup,
  navigateActiveTabInPlace,
  openBackgroundTab,
  openDestinationInCurrentTab,
  pinTab,
  pruneDeletedCard,
  pruneDeletedWorkspace,
  renamePinnedFolder,
  renameTabGroup,
  reopenClosedTab,
  reorderPinnedFolders,
  reorderTabGroups,
  reorderTabs,
  selectTab,
  switchTabGroup,
  syncEntityTitle,
  syncRouteToNavigation,
  togglePinnedFolder,
  unpinTab,
  type NavDestination,
  type TabTarget,
} from "./browser-nav-store";
import {
  openNoteInSideCards,
  pruneDeletedCard as pruneDeletedDockCard,
  selectDockNote,
} from "./right-dock-store";

type Props = {
  children: ReactNode;
};

type WorkspaceLoaderData = {
  workspace?: Workspace;
};

type CardLoaderData = {
  note?: Note;
};

function activeDestinationFromStore(): NavDestination | null {
  const snap = browserNavStore.getSnapshot();
  const activeTab = snap.activeTabId ? snap.tabs.find((t) => t.id === snap.activeTabId) : undefined;
  return getTabCurrentDestination(activeTab);
}

export function PersistentAppShell({ children }: Props) {
  const matches = useMatches();
  const navigate = useNavigate();
  const activeSession = useStore(activeWorkspaceStore, (state) => state.session);
  const browserNav = useStore(browserNavStore);

  const workspaceMatch = matches.find((match) => match.routeId === "/workspaces/$workspaceId");
  const cardMatch = matches.find((match) => match.routeId === "/cards/$noteId");
  const isCanvasRoute = Boolean(workspaceMatch);
  const isMapRoute = matches.some((match) => match.routeId === "/map");
  const isCardsRoute = matches.some((match) => match.routeId === "/cards");
  const isJournalRoute = matches.some((match) => (match.routeId as string) === "/journal");
  const isCardDetailRoute = Boolean(cardMatch);
  const isCardsIndexRoute = isCardsRoute && !isCardDetailRoute;

  const workspaceLoaderData = workspaceMatch?.loaderData as WorkspaceLoaderData | undefined;
  const cardLoaderData = cardMatch?.loaderData as CardLoaderData | undefined;
  const activeCard = cardLoaderData?.note;
  const routeWorkspace = workspaceLoaderData?.workspace;
  const activeWorkspace = useMemo(() => {
    if (!routeWorkspace) return undefined;
    const liveVersion = activeSession?.workspaceId === routeWorkspace.id ? activeSession.version : routeWorkspace.version;
    return { ...routeWorkspace, version: Math.max(routeWorkspace.version, liveVersion) };
  }, [activeSession, routeWorkspace]);

  const navigateToDestination = useCallback((dest: NavDestination | null) => {
    if (!dest) {
      void navigate({ to: "/map", search: {} });
    } else if (dest.kind === "home") {
      void navigate({ to: "/", search: {} });
    } else if (dest.kind === "map") {
      void navigate({ to: "/map", search: {} });
    } else if (dest.kind === "cards") {
      void navigate({ to: "/cards" });
    } else if (dest.kind === "journal") {
      void navigate({ to: "/journal" as "/" });
    } else if (dest.kind === "card") {
      void navigate({ to: "/cards/$noteId", params: { noteId: dest.noteId } });
    } else {
      void navigate({
        to: "/workspaces/$workspaceId",
        params: { workspaceId: dest.workspaceId },
        search: { noteId: undefined },
      });
    }
  }, [navigate]);

  const activeWorkspaceId = routeWorkspace?.id
    ?? (workspaceMatch?.params as { workspaceId?: string } | undefined)?.workspaceId
    ?? null;
  const activeWorkspaceIdRef = useRef<string | null>(activeWorkspaceId);
  const navigateToDestinationRef = useRef(navigateToDestination);

  useEffect(() => {
    activeWorkspaceIdRef.current = activeWorkspaceId;
  }, [activeWorkspaceId]);

  useEffect(() => {
    navigateToDestinationRef.current = navigateToDestination;
  }, [navigateToDestination]);

  useEffect(() => {
    startTransition(() => {
      hydrateBrowserNavStoreFromStorage();
    });
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeEntityEvents((event) => {
      if (event.kind === "card-deleted") {
        pruneDeletedCard(event.noteId);
        pruneDeletedDockCard(event.noteId);
      } else if (event.kind === "workspace-deleted") {
        pruneDeletedWorkspace(event.workspaceId);
        if (activeWorkspaceIdRef.current === event.workspaceId) {
          navigateToDestinationRef.current(activeDestinationFromStore());
        }
      } else if (event.kind === "card-renamed") {
        syncEntityTitle({ kind: "card", noteId: event.noteId }, event.title);
      } else if (event.kind === "workspace-renamed") {
        syncEntityTitle({ kind: "workspace", workspaceId: event.workspaceId }, event.title);
      }
    });
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    startTransition(() => {
      if (isCanvasRoute && activeWorkspace) {
        syncRouteToNavigation({ kind: "workspace", workspaceId: activeWorkspace.id }, activeWorkspace.title);
      } else if (isCardDetailRoute) {
        if (activeCard && !activeCard.deletedAt) {
          const cardTitle = noteFirstLine(activeCard.document).trim() || "Untitled card";
          syncRouteToNavigation({ kind: "card", noteId: activeCard.id }, cardTitle);
        }
      } else if (isJournalRoute) {
        syncRouteToNavigation({ kind: "journal" }, "Journal");
      } else if (isMapRoute) {
        syncRouteToNavigation({ kind: "map" }, "Map");
      } else if (isCardsRoute) {
        syncRouteToNavigation({ kind: "cards" }, "Cards");
      } else {
        syncRouteToNavigation({ kind: "home" }, "Home");
      }
    });
  }, [activeCard, activeWorkspace, isCanvasRoute, isCardDetailRoute, isCardsRoute, isJournalRoute, isMapRoute]);

  useEffect(() => {
    if (isCardDetailRoute && activeCard?.id && !activeCard.deletedAt) {
      selectDockNote(activeCard.id);
    }
  }, [activeCard?.deletedAt, activeCard?.id, isCardDetailRoute]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || hasActiveOverlay() || isTextInputTarget(event.target)) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const lower = event.key.toLowerCase();
        if (lower === "t" && event.shiftKey) {
          event.preventDefault();
          const tab = reopenClosedTab();
          const dest = getTabCurrentDestination(tab);
          if (dest) navigateToDestination(dest);
          return;
        }
        if (lower === "t" && !event.shiftKey) {
          event.preventDefault();
          openQuickOpen("new-tab");
          return;
        }
        if (lower === "w" && !event.shiftKey && browserNav.activeTabId) {
          event.preventDefault();
          closeTab(browserNav.activeTabId);
          navigateToDestination(activeDestinationFromStore());
          return;
        }
        if (/^[1-9]$/.test(event.key)) {
          const orderedIds = getOrderedGroupTabIds(browserNav, browserNav.activeGroupId);
          const targetId = orderedIds[Number(event.key) - 1];
          if (targetId) {
            event.preventDefault();
            selectTab(targetId);
            const dest = activeDestinationFromStore();
            if (dest) navigateToDestination(dest);
          }
          return;
        }
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          const dest = goBack();
          if (dest) navigateToDestination(dest);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          const dest = goForward();
          if (dest) navigateToDestination(dest);
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [browserNav, navigateToDestination]);

  const tabItems = useMemo(() => (
    browserNav.tabs.map((tab) => ({
      id: tab.id,
      groupId: tab.groupId,
      pinned: tab.pinned,
      folderId: tab.folderId,
      title: tab.title,
      destination: tab.target as BrowserNavDestination,
    }))
  ), [browserNav.tabs]);

  const noteSurfaceActions = useMemo<NoteSurfaceActions>(() => ({
    openInSideCards: (noteId, options) => {
      openNoteInSideCards(noteId, {
        focusDock: true,
        blockId: options?.blockId,
        page: options?.page,
        highlightId: options?.highlightId,
        timestampSeconds: options?.timestampSeconds,
      });
    },
  }), []);

  return (
    <CanvasNoteStoreProvider value={getSharedNoteStore()}>
      <NoteSurfaceActionsProvider value={noteSurfaceActions}>
        <LibraryPageShell
      canvas={isCanvasRoute || isMapRoute}
      rightDock={(isCanvasRoute || isCardDetailRoute || isJournalRoute)
        ? <RightDockPanel activeWorkspace={activeWorkspace} activeCard={activeCard} />
        : undefined}
      sidebar={(
        <LibrarySidebar
          activeRoute={isJournalRoute ? "journal" : isCardsIndexRoute ? "cards" : isMapRoute ? "map" : isCanvasRoute || isCardDetailRoute ? "workspace" : "home"}
          browserTabs={(
            <BrowserTabsSection
              activeGroupId={browserNav.activeGroupId}
              activeTabId={browserNav.activeTabId}
              groups={browserNav.groups}
              tabs={tabItems}
              pinnedFolders={browserNav.pinnedFolders}
              storageWarning={browserNav.storageWarning}
              onSelectTab={(tabId) => {
                selectTab(tabId);
                const dest = activeDestinationFromStore();
                if (dest) navigateToDestination(dest);
              }}
              onCloseTab={(tabId) => {
                closeTab(tabId);
                navigateToDestination(activeDestinationFromStore());
              }}
              onNewTab={() => openQuickOpen("new-tab")}
              onPinTab={(tabId) => pinTab(tabId)}
              onUnpinTab={(tabId) => unpinTab(tabId)}
              onMoveTabToGroup={(tabId, groupId) => {
                moveTabToGroup(tabId, groupId);
                const dest = activeDestinationFromStore();
                if (dest) navigateToDestination(dest);
              }}
              onReorderTabs={(sourceId, targetId) => reorderTabs(sourceId, targetId)}
              onSwitchGroup={(groupId) => {
                if (groupId === browserNavStore.getSnapshot().activeGroupId) return;
                switchTabGroup(groupId);
                navigateToDestination(activeDestinationFromStore());
              }}
              onCreateGroup={(name) => {
                createTabGroup(name);
                navigateToDestination(null);
              }}
              onRenameGroup={(groupId, name) => renameTabGroup(groupId, name)}
              onDeleteGroup={(groupId) => {
                deleteTabGroup(groupId);
                navigateToDestination(activeDestinationFromStore());
              }}
              onReorderGroups={(sourceId, targetId) => reorderTabGroups(sourceId, targetId)}
              onClearUnpinnedTabs={(groupId) => {
                clearUnpinnedTabsInGroup(groupId);
                navigateToDestination(activeDestinationFromStore());
              }}
              onCreatePinnedFolder={(name) => createPinnedFolder(name)}
              onRenamePinnedFolder={(folderId, name) => renamePinnedFolder(folderId, name)}
              onTogglePinnedFolder={(folderId) => togglePinnedFolder(folderId)}
              onDeletePinnedFolder={(folderId) => deletePinnedFolder(folderId)}
              onReorderPinnedFolders={(sourceId, targetId) => reorderPinnedFolders(sourceId, targetId)}
              onMovePinToFolder={(tabId, folderId) => movePinToFolder(tabId, folderId)}
            />
          )}
        />
      )}
    >
      {children}
        </LibraryPageShell>
      </NoteSurfaceActionsProvider>
    </CanvasNoteStoreProvider>
  );
}

export function openWorkspaceFromCanvas(
  workspaceId: string,
  title?: string,
  background = false,
  options?: { replaceCurrentTab?: boolean },
) {
  const dest: TabTarget = { kind: "workspace", workspaceId };
  if (background) {
    openBackgroundTab(dest, title ?? "Workspace");
    return false;
  }
  if (options?.replaceCurrentTab) {
    navigateActiveTabInPlace(dest, title ?? "Workspace");
    return true;
  }
  openDestinationInCurrentTab(dest, title ?? "Workspace");
  return true;
}
