import { startTransition, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useMatches, useNavigate } from "@tanstack/react-router";
import { emptyNoteDocument, noteFirstLine } from "../../entities/note";
import type { Workspace } from "../../entities/workspace";
import { subscribeEntityEvents, subscribeLibraryChanges } from "../../platform/api/library-invalidation";
import { APIError } from "../../platform/api/client";
import { createNote, getNote, type Note } from "../../platform/api/note-api";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { getWorkspace } from "../../platform/api/workspace-api";
import { useStore } from "../../shared/lib/use-store";
import {
  hasActiveOverlay,
  isBlockEditorTarget,
  isSafeGlobalShellShortcut,
  isTextInputTarget,
} from "../../shared/browser/keyboard-guards";
import { BrowserTabsSection, LibrarySidebar, type BrowserNavDestination } from "../../modules/library";
import {
  CanvasNoteStoreProvider,
  NoteSurfaceActionsProvider,
  getSharedNoteStore,
  type NoteSurfaceActions,
} from "../../modules/note-editor";
import { LibraryPageShell } from "./LibraryPageShell";
import { RightDockPanel } from "./RightDockPanel";
import { activeWorkspaceStore, requestPlaceNoteOnActiveCanvas } from "./stores/active-workspace-store";
import { openQuickOpen } from "./stores/app-shell-store";
import {
  browserNavStore,
  clearUnpinnedTabsInGroup,
  closeTab,
  consumeExplicitHomeNavigation,
  createPinnedFolder,
  createTabGroup,
  deletePinnedFolder,
  deleteTabGroup,
  getOrderedGroupTabIds,
  getRestorableActiveTarget,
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
  selectAdjacentTab,
  selectTab,
  switchTabGroup,
  syncEntityTitle,
  syncRouteToNavigation,
  togglePinnedFolder,
  unpinTab,
  type NavDestination,
  type TabTarget,
} from "./stores/browser-nav-store";
import {
  hydrateRightDockStoreFromStorage,
  openNoteInSideCards,
  pruneDeletedCard as pruneDeletedDockCard,
  rightDockStore,
  selectDockNote,
  toggleRecentRightDockPanel,
  toggleRightDockMode,
} from "./stores/right-dock-store";
import { CardPopupHost } from "./CardPopupHost";
import { openCardPopup, pruneCardPopup } from "./stores/card-popup-store";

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
  const { showToast } = useToast();
  const activeSession = useStore(activeWorkspaceStore, (state) => state.session);
  const browserNav = useStore(browserNavStore);

  const workspaceMatch = matches.find((match) => match.routeId === "/workspaces/$workspaceId");
  const cardMatch = matches.find((match) => match.routeId === "/cards/$noteId");
  const isCanvasRoute = Boolean(workspaceMatch);
  const isMapRoute = matches.some((match) => match.routeId === "/map");
  const isCardsRoute = matches.some((match) => match.routeId === "/cards");
  const isJournalRoute = matches.some((match) => (match.routeId as string) === "/journal");
  const isHighlightsRoute = matches.some((match) => (match.routeId as string) === "/highlights");
  const isTagsRoute = matches.some((match) => (match.routeId as string) === "/tags");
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

  const navigateToDestination = useCallback((dest: NavDestination | null, options?: { replace?: boolean }) => {
    const replace = options?.replace ?? false;
    if (!dest) {
      void navigate({ to: "/map", search: {}, replace });
    } else if (dest.kind === "home") {
      void navigate({ to: "/", search: {}, replace });
    } else if (dest.kind === "map") {
      void navigate({ to: "/map", search: {}, replace });
    } else if (dest.kind === "cards") {
      void navigate({ to: "/cards", replace });
    } else if (dest.kind === "journal") {
      void navigate({ to: "/journal" as "/", replace });
    } else if (dest.kind === "highlights") {
      void navigate({ to: "/highlights" as "/", replace });
    } else if (dest.kind === "tags") {
      void navigate({ to: "/tags" as "/", replace });
    } else if (dest.kind === "card") {
      void navigate({ to: "/cards/$noteId", params: { noteId: dest.noteId }, replace });
    } else {
      void navigate({
        to: "/workspaces/$workspaceId",
        params: { workspaceId: dest.workspaceId },
        search: { noteId: undefined },
        replace,
      });
    }
  }, [navigate]);

  const activeWorkspaceId = routeWorkspace?.id
    ?? (workspaceMatch?.params as { workspaceId?: string } | undefined)?.workspaceId
    ?? null;
  const activeWorkspaceIdRef = useRef<string | null>(activeWorkspaceId);
  const navigateToDestinationRef = useRef(navigateToDestination);
  const hasHydratedRef = useRef(false);
  const restoringTargetRef = useRef<TabTarget | null>(null);

  useEffect(() => {
    activeWorkspaceIdRef.current = activeWorkspaceId;
  }, [activeWorkspaceId]);

  useEffect(() => {
    navigateToDestinationRef.current = navigateToDestination;
  }, [navigateToDestination]);

  const reconcileInFlightRef = useRef(false);

  const reconcileLiveNavigationEntities = useCallback(async () => {
    if (reconcileInFlightRef.current) return;
    reconcileInFlightRef.current = true;
    try {
      const navSnap = browserNavStore.getSnapshot();
      const dockSnap = rightDockStore.getSnapshot();
      const workspaceIds = new Set<string>();
      const noteIds = new Set<string>();

      const collectTarget = (target: TabTarget) => {
        if (target.kind === "workspace") workspaceIds.add(target.workspaceId);
        else noteIds.add(target.noteId);
      };

      for (const tab of navSnap.tabs) collectTarget(tab.target);
      for (const closed of navSnap.closedTabs) collectTarget(closed.tab.target);
      for (const noteId of dockSnap.sideCardIds) noteIds.add(noteId);
      if (dockSnap.selectedNoteId) noteIds.add(dockSnap.selectedNoteId);

      await Promise.allSettled([
        ...[...workspaceIds].map(async (workspaceId) => {
          try {
            const ws = await getWorkspace(workspaceId);
            syncEntityTitle({ kind: "workspace", workspaceId }, ws.title);
          } catch (error) {
            if (error instanceof APIError && error.status === 404) {
              pruneDeletedWorkspace(workspaceId);
            }
          }
        }),
        ...[...noteIds].map(async (noteId) => {
          try {
            const note = await getNote(noteId);
            if (note.deletedAt) {
              pruneDeletedCard(noteId);
              pruneDeletedDockCard(noteId);
              pruneCardPopup(noteId);
            } else {
              const title = noteFirstLine(note.document).trim() || "Untitled card";
              syncEntityTitle({ kind: "card", noteId }, title);
            }
          } catch (error) {
            if (error instanceof APIError && error.status === 404) {
              pruneDeletedCard(noteId);
              pruneDeletedDockCard(noteId);
              pruneCardPopup(noteId);
            }
          }
        }),
      ]);
    } finally {
      reconcileInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeEntityEvents((event) => {
      if (event.kind === "card-deleted") {
        pruneDeletedCard(event.noteId);
        pruneDeletedDockCard(event.noteId);
        pruneCardPopup(event.noteId);
        getSharedNoteStore().markDeleted(event.noteId);
      } else if (event.kind === "card-restored") {
        getSharedNoteStore().retry(event.noteId);
        getSharedNoteStore().refresh(event.noteId);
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
    let timer: number | null = null;
    const unsubscribeLibrary = subscribeLibraryChanges(() => {
      if (typeof window === "undefined") return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void reconcileLiveNavigationEntities();
      }, 150);
    });
    return () => {
      unsubscribe();
      unsubscribeLibrary();
      if (timer !== null && typeof window !== "undefined") window.clearTimeout(timer);
    };
  }, [reconcileLiveNavigationEntities]);

  useEffect(() => {
    const isHomeRoute =
      !isCanvasRoute
      && !isCardDetailRoute
      && !isJournalRoute
      && !isHighlightsRoute
      && !isTagsRoute
      && !isMapRoute
      && !isCardsRoute;

    if (!hasHydratedRef.current) {
      hasHydratedRef.current = true;
      hydrateBrowserNavStoreFromStorage();
      hydrateRightDockStoreFromStorage();
      void reconcileLiveNavigationEntities();

      const explicitHome = consumeExplicitHomeNavigation();
      const hasLegacyCategoryRedirect = typeof window !== "undefined"
        && new URLSearchParams(window.location.search).has("category");

      if (isHomeRoute && !explicitHome && !hasLegacyCategoryRedirect) {
        const restorable = getRestorableActiveTarget();
        if (restorable) {
          const { target } = restorable;
          restoringTargetRef.current = target;
          // A target deleted while the app was closed must not strand startup on an error page.
          const lookup: Promise<unknown> = target.kind === "workspace" ? getWorkspace(target.workspaceId) : getNote(target.noteId);
          void lookup.then(() => false, (error: unknown) => error instanceof APIError && error.status === 404).then((missing) => {
            if (restoringTargetRef.current !== target || window.location.pathname !== "/") return;
            if (!missing) {
              navigateToDestinationRef.current(target, { replace: true });
              return;
            }
            restoringTargetRef.current = null;
            if (target.kind === "workspace") pruneDeletedWorkspace(target.workspaceId);
            else pruneDeletedCard(target.noteId);
          });
          return;
        }
      }
    }

    if (!isHomeRoute) {
      restoringTargetRef.current = null;
    } else if (restoringTargetRef.current) {
      if (!consumeExplicitHomeNavigation()) {
        return;
      }
      restoringTargetRef.current = null;
    }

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
      } else if (isHighlightsRoute) {
        syncRouteToNavigation({ kind: "highlights" }, "Highlights");
      } else if (isTagsRoute) {
        syncRouteToNavigation({ kind: "tags" }, "Tags");
      } else if (isMapRoute) {
        syncRouteToNavigation({ kind: "map" }, "Map");
      } else if (isCardsRoute) {
        syncRouteToNavigation({ kind: "cards" }, "Cards");
      } else {
        syncRouteToNavigation({ kind: "home" }, "Home");
      }
    });
  }, [activeCard, activeWorkspace, isCanvasRoute, isCardDetailRoute, isCardsRoute, isHighlightsRoute, isJournalRoute, isMapRoute, isTagsRoute, reconcileLiveNavigationEntities]);

  useEffect(() => {
    if (!isCardDetailRoute || !activeCard?.id || activeCard.deletedAt) return;
    const cardId = activeCard.id;
    selectDockNote(cardId);
    return () => {
      if (rightDockStore.getSnapshot().selectedNoteId === cardId) {
        selectDockNote(null);
      }
    };
  }, [activeCard?.deletedAt, activeCard?.id, isCardDetailRoute]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const blockedByInput = isTextInputTarget(event.target)
        && !(isBlockEditorTarget(event.target) && isSafeGlobalShellShortcut(event));
      if (event.defaultPrevented || event.isComposing || hasActiveOverlay() || blockedByInput) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const lower = event.key.toLowerCase();
        if (lower === "n" && !event.shiftKey) {
          // Heptabase Cmd/Ctrl+N: create a card and edit it in a popup without leaving the page.
          event.preventDefault();
          void createNote(emptyNoteDocument())
            .then((created) => openCardPopup(created.id))
            .catch((error: unknown) => showToast({
              kind: "error",
              message: error instanceof Error ? error.message : "Could not create card.",
            }));
          return;
        }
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
          const prevActiveId = browserNav.activeTabId;
          const prevTab = browserNav.tabs.find((t) => t.id === prevActiveId);
          if (prevTab && !prevTab.pinned) {
            event.preventDefault();
            closeTab(prevActiveId);
            if (browserNavStore.getSnapshot().activeTabId !== prevActiveId) {
              navigateToDestination(activeDestinationFromStore());
            }
          }
          return;
        }
        if (event.key === "Tab") {
          event.preventDefault();
          const prevActiveId = browserNavStore.getSnapshot().activeTabId;
          selectAdjacentTab(event.shiftKey ? -1 : 1);
          if (browserNavStore.getSnapshot().activeTabId !== prevActiveId) {
            const dest = activeDestinationFromStore();
            if (dest) navigateToDestination(dest);
          }
          return;
        }
        const digitNumber = !event.shiftKey
          ? (/^[1-9]$/.test(event.key)
              ? Number(event.key)
              : (/^Digit([1-9])$/.test(event.code) ? Number(event.code.slice(5)) : null))
          : null;
        // Heptabase: Cmd/Ctrl+2 shows/hides the Card Library panel, Cmd/Ctrl+3 the last other right
        // panel. Cmd/Ctrl+1 (Chat in Heptabase) and 4-9 keep switching tabs.
        if (digitNumber === 2) {
          event.preventDefault();
          toggleRightDockMode("library");
          return;
        }
        if (digitNumber === 3) {
          event.preventDefault();
          toggleRecentRightDockPanel();
          return;
        }
        if (digitNumber !== null) {
          const orderedIds = getOrderedGroupTabIds(browserNav, browserNav.activeGroupId);
          const targetId = orderedIds[digitNumber - 1];
          if (targetId) {
            event.preventDefault();
            selectTab(targetId);
            const dest = activeDestinationFromStore();
            if (dest) navigateToDestination(dest);
          }
          return;
        }
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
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
      // Alt+Shift+3 opens the Map, Alt+Shift+4 the Card Library (Heptabase). Match the physical key so
      // layouts that type "#", "£" or "$" still work.
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
        if (event.code === "Digit3") {
          event.preventDefault();
          navigateToDestination({ kind: "map" });
        } else if (event.code === "Digit4") {
          event.preventDefault();
          navigateToDestination({ kind: "cards" });
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [browserNav, navigateToDestination, showToast]);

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
    onOpenNoteInBackgroundTab: (noteId) => {
      const cachedEntry = getSharedNoteStore().getSnapshot().entries[noteId];
      const cachedTitle = cachedEntry?.status === "ready"
        ? (noteFirstLine(cachedEntry.note.document).trim() || "Untitled card")
        : "Card";
      openBackgroundTab({ kind: "card", noteId }, cachedTitle);
    },
    placeNoteOnCanvas: (noteId, options) => {
      requestPlaceNoteOnActiveCanvas(noteId, options);
    },
  }), []);

  return (
    <CanvasNoteStoreProvider value={getSharedNoteStore()}>
      <NoteSurfaceActionsProvider value={noteSurfaceActions}>
        <LibraryPageShell
      canvas={isCanvasRoute}
      rightDock={<RightDockPanel activeWorkspace={activeWorkspace} activeCard={activeCard} />}
      sidebar={(
        <LibrarySidebar
          activeRoute={isHighlightsRoute ? "highlights" : isTagsRoute ? "tags" : isJournalRoute ? "journal" : isCardsIndexRoute ? "cards" : isMapRoute ? "map" : isCanvasRoute || isCardDetailRoute ? "workspace" : "home"}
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
                const prevActiveId = browserNavStore.getSnapshot().activeTabId;
                closeTab(tabId);
                const nextActiveId = browserNavStore.getSnapshot().activeTabId;
                if (prevActiveId === tabId && nextActiveId !== prevActiveId) {
                  navigateToDestination(activeDestinationFromStore());
                }
              }}
              onNewTab={() => openQuickOpen("new-tab")}
              onPinTab={(tabId) => pinTab(tabId)}
              onUnpinTab={(tabId) => unpinTab(tabId)}
              onMoveTabToGroup={(tabId, groupId) => {
                const prevActiveId = browserNavStore.getSnapshot().activeTabId;
                moveTabToGroup(tabId, groupId);
                if (prevActiveId === tabId && browserNavStore.getSnapshot().activeTabId !== prevActiveId) {
                  const dest = activeDestinationFromStore();
                  if (dest) navigateToDestination(dest);
                }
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
                const prevActiveGroupId = browserNavStore.getSnapshot().activeGroupId;
                const prevActiveTabId = browserNavStore.getSnapshot().activeTabId;
                deleteTabGroup(groupId);
                if (prevActiveGroupId === groupId && prevActiveTabId !== null) {
                  navigateToDestination(activeDestinationFromStore());
                }
              }}
              onReorderGroups={(sourceId, targetId) => reorderTabGroups(sourceId, targetId)}
              onClearUnpinnedTabs={(groupId) => {
                const prevActiveId = browserNavStore.getSnapshot().activeTabId;
                clearUnpinnedTabsInGroup(groupId);
                if (prevActiveId !== null && browserNavStore.getSnapshot().activeTabId !== prevActiveId) {
                  navigateToDestination(activeDestinationFromStore());
                }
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
        <CardPopupHost />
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
