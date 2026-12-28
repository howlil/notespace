import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { BookOpen, Info, LayoutGrid, ListTree, PanelRightClose, Sparkles } from "lucide-react";
import type { Workspace } from "../../entities/workspace";
import { noteFirstLine } from "../../entities/note";
import type { Note } from "../../platform/api/note-api";
import { DockedAIPanelView } from "../../modules/ai";
import {
  DockedCardLibraryView,
  DockedSideCardsView,
  NoteInfoContent,
} from "../../modules/note-editor";
import { useStore } from "../../shared/lib/use-store";
import {
  hasActiveOverlay,
  isBlockEditorTarget,
  isSafeGlobalShellShortcut,
  isTextInputTarget,
} from "../../shared/browser/keyboard-guards";
import { useDesktopChrome } from "../../platform/desktop";
import { useLibraryExplorer } from "../../modules/library";
import { IconButton, cn } from "../../shared/ui";
import {
  activeWorkspaceStore,
  requestCreateMindmapFromHighlightsOnActiveCanvas,
  requestFocusElementOnActiveCanvas,
  requestFocusNoteOnActiveCanvas,
  requestPlaceNoteOnActiveCanvas,
} from "./stores/active-workspace-store";
import { DockedOutlineView } from "./DockedOutlineView";
import { openCardPopup } from "./stores/card-popup-store";
import {
  RIGHT_DOCK_MAX_WIDTH,
  clampRightDockWidth,
  clearPendingAIContext,
  clearRightDockLibraryTagFilter,
  closeRightDock,
  closeSideCard,
  filterRightDockLibraryByTag,
  openAIWithContext,
  openNoteInSideCards,
  openRightDockMode,
  requestPlaceNoteDialog,
  rightDockStore,
  setDockHighlightBlockId,
  setRightDockWidth,
  toggleRightDock,
  toggleRightDockMode,
  type PendingAIContext,
  type RightDockMode,
} from "./stores/right-dock-store";

type Props = {
  activeWorkspace?: Workspace;
  activeCard?: Note;
};

const RAIL_ITEMS: ReadonlyArray<{
  mode: RightDockMode;
  label: string;
  shortcut: string;
  icon: typeof LayoutGrid;
}> = [
  { mode: "library", label: "Cards", shortcut: "Alt+1", icon: LayoutGrid },
  { mode: "sidecards", label: "Side Cards", shortcut: "Alt+2", icon: BookOpen },
  { mode: "info", label: "Info", shortcut: "Alt+3", icon: Info },
  { mode: "outline", label: "Outline", shortcut: "Alt+4", icon: ListTree },
  { mode: "ai", label: "AI", shortcut: "Alt+5", icon: Sparkles },
];

export function RightDockPanel({ activeWorkspace, activeCard }: Props) {
  const navigate = useNavigate();
  const dock = useStore(rightDockStore);
  const connectedObjects = useStore(activeWorkspaceStore, (state) => state.connectedObjects);
  const { setPreference } = useLibraryExplorer();
  const { customChromeActive, platform } = useDesktopChrome();
  const isWindowsCustom = customChromeActive && platform === "windows";
  const [narrow, setNarrow] = useState(false);
  const [resizingWidth, setResizingWidth] = useState<number | null>(null);
  const railRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevOpenRef = useRef(dock.open);
  const prevWorkspaceIdRef = useRef<string | undefined>(activeWorkspace?.id);
  const workspaceChanged = prevWorkspaceIdRef.current !== activeWorkspace?.id;

  const contextNoteId = dock.selectedNoteId ?? activeCard?.id ?? null;
  const activeCardTitle = activeCard ? (noteFirstLine(activeCard.document) || "Untitled card") : undefined;
  const hasActiveWorkspace = Boolean(activeWorkspace);
  const visibleRailItems = hasActiveWorkspace
    ? RAIL_ITEMS.filter((item) => item.mode !== "outline")
    : RAIL_ITEMS;
  const effectiveMode: RightDockMode = hasActiveWorkspace && dock.mode === "outline"
    ? "library"
    : dock.mode;
  const [hasOpenedAI, setHasOpenedAI] = useState(() => effectiveMode === "ai");

  useEffect(() => {
    if (effectiveMode === "ai") {
      setHasOpenedAI(true);
    }
  }, [effectiveMode]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onAskAI = (event: Event) => {
      const detail = (event as CustomEvent<Omit<PendingAIContext, "token">>).detail ?? {};
      openAIWithContext({
        ...detail,
        ...(detail.noteId
          ? {}
          : activeCard
            ? { noteId: activeCard.id, noteTitle: activeCardTitle }
            : {}),
      });
    };
    window.addEventListener("notespace:ask-ai", onAskAI);
    return () => window.removeEventListener("notespace:ask-ai", onAskAI);
  }, [activeCard, activeCardTitle]);

  useEffect(() => {
    if (hasActiveWorkspace && dock.open && dock.mode === "outline") {
      openRightDockMode("library");
    }
  }, [dock.mode, dock.open, hasActiveWorkspace]);

  useEffect(() => {
    if (prevWorkspaceIdRef.current !== activeWorkspace?.id) {
      prevWorkspaceIdRef.current = activeWorkspace?.id;
      clearRightDockLibraryTagFilter();
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = dock.open;
    if (!wasOpen && dock.open && typeof window !== "undefined") {
      if (window.innerWidth > 760 && window.innerWidth < 1280) {
        setPreference("closed");
      }
    }
  }, [dock.open, setPreference]);

  const openCardPage = (noteId: string) => {
    void navigate({ to: "/cards/$noteId", params: { noteId } });
  };

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || hasActiveOverlay()) return;
      const blockedByInput = isTextInputTarget(event.target)
        && !(isBlockEditorTarget(event.target) && isSafeGlobalShellShortcut(event));

      if (
        (event.ctrlKey || event.metaKey)
        && event.altKey
        && !event.shiftKey
        && (event.key === "\\" || event.code === "Backslash")
        && !blockedByInput
      ) {
        event.preventDefault();
        toggleRightDock();
        return;
      }

      if (
        event.altKey
        && event.shiftKey
        && !event.ctrlKey
        && !event.metaKey
        && event.key.toLowerCase() === "i"
        && !isTextInputTarget(event.target)
      ) {
        event.preventDefault();
        if (contextNoteId) {
          if (dock.open && dock.mode === "sidecards" && dock.expandedInfoNoteId === contextNoteId) {
            closeRightDock();
          } else {
            openNoteInSideCards(contextNoteId, { focusDock: true, expandInfo: true });
          }
        } else {
          toggleRightDockMode("info");
        }
        return;
      }

      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !blockedByInput) {
        const keyMap: Record<string, RightDockMode> = {
          "1": "library",
          "2": "sidecards",
          "3": "info",
          "4": "outline",
          "5": "ai",
          Digit1: "library",
          Digit2: "sidecards",
          Digit3: "info",
          Digit4: "outline",
          Digit5: "ai",
        };
        const targetMode = keyMap[event.key] ?? keyMap[event.code];
        if (targetMode && !(hasActiveWorkspace && targetMode === "outline")) {
          event.preventDefault();
          toggleRightDockMode(targetMode);
          return;
        }
      }

      if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && !isTextInputTarget(event.target)) {
        const lower = event.key.toLowerCase();
        if (event.code === "Digit1" || event.key === "1" || event.key === "!") {
          event.preventDefault();
          toggleRightDockMode("sidecards");
          return;
        }
        if (event.code === "Digit2" || event.key === "2" || event.key === "@") {
          event.preventDefault();
          toggleRightDockMode("library");
          return;
        }
        if (!hasActiveWorkspace && (event.code === "Digit3" || event.key === "3" || event.key === "#")) {
          event.preventDefault();
          toggleRightDockMode("outline");
          return;
        }
        if (lower === "i") {
          event.preventDefault();
          toggleRightDockMode("info");
          return;
        }
      }

      if (
        event.key === "Escape"
        && !event.defaultPrevented
        && !hasActiveOverlay()
        && dock.open
        && !isTextInputTarget(event.target)
      ) {
        event.preventDefault();
        event.stopPropagation();
        closeRightDock();
        railRefs.current[effectiveMode]?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [contextNoteId, dock.expandedInfoNoteId, dock.mode, dock.open, effectiveMode, hasActiveWorkspace]);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (narrow) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = dock.width;
    const maxAllowed = Math.max(320, Math.min(RIGHT_DOCK_MAX_WIDTH, window.innerWidth - 340));

    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.min(maxAllowed, clampRightDockWidth(startWidth + (startX - moveEvent.clientX)));
      setResizingWidth(next);
      setRightDockWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setResizingWidth(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handlePlaceNote = (noteId: string, options?: { clientPoint?: { x: number; y: number } }) => {
    requestPlaceNoteOnActiveCanvas(noteId, options);
  };

  const handleFocusNote = (noteId: string) => {
    requestFocusNoteOnActiveCanvas(noteId);
  };

  const renderDrawerContent = () => {
    if (effectiveMode === "library") {
      return (
        <DockedCardLibraryView
          key={activeWorkspace?.id ?? "__global__"}
          drawerWidth={dock.width}
          activeWorkspaceId={activeWorkspace?.id}
          selectedNoteId={contextNoteId}
          requestedTagFilterId={workspaceChanged ? null : dock.libraryTagFilterId}
          requestedTagFilterToken={workspaceChanged ? 0 : dock.libraryTagFilterToken}
          onOpenInSideCards={(noteId) => openNoteInSideCards(noteId, { focusDock: true })}
          onPlaceNote={handlePlaceNote}
          onOpenWorkspace={(wsId) => {
            void navigate({
              to: "/workspaces/$workspaceId",
              params: { workspaceId: wsId },
              search: { noteId: undefined },
            });
          }}
        />
      );
    }
    if (effectiveMode === "sidecards") {
      return (
        <DockedSideCardsView
          sideCardIds={dock.sideCardIds}
          activeSideCardId={dock.activeSideCardId}
          highlightBlockId={dock.highlightBlockId}
          locateTarget={dock.sideCardLocateTarget}
          activeWorkspaceId={activeWorkspace?.id}
          expandedInfoNoteId={dock.expandedInfoNoteId}
          onCloseCard={closeSideCard}
          onOpenCardPage={openCardPage}
          onPlaceNote={activeWorkspace ? (noteId, options) => handlePlaceNote(noteId, options) : undefined}
          onPlaceNoteElsewhere={(noteId) => requestPlaceNoteDialog(noteId)}
          onCreateMindmapFromHighlights={activeWorkspace
            ? (input) => {
                requestCreateMindmapFromHighlightsOnActiveCanvas(input);
              }
            : undefined}
          onFocusNote={activeWorkspace ? handleFocusNote : undefined}
          connectedObjects={activeWorkspace ? connectedObjects : undefined}
          onFocusElement={requestFocusElementOnActiveCanvas}
          onOpenNoteInSideCards={(noteId, options) => openNoteInSideCards(noteId, { focusDock: true, ...options })}
          onFilterByTag={(tagId) => {
            filterRightDockLibraryByTag(tagId);
          }}
        />
      );
    }
    if (effectiveMode === "ai") {
      return null;
    }
    if (effectiveMode === "info") {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto p-3.5 no-scrollbar">
            <NoteInfoContent
              noteId={contextNoteId}
              active={dock.open && effectiveMode === "info"}
              showCardHeader
              currentWorkspaceId={activeWorkspace?.id}
              onFocusNote={activeWorkspace ? handleFocusNote : undefined}
              connectedObjects={activeWorkspace && contextNoteId ? connectedObjects.get(contextNoteId) ?? [] : undefined}
              onFocusElement={requestFocusElementOnActiveCanvas}
              onOpenNoteInSideCards={(noteId) => openNoteInSideCards(noteId, { focusDock: true })}
              onOpenCardPage={openCardPage}
              onPlaceNote={activeWorkspace
                ? (noteId) => handlePlaceNote(noteId)
                : (noteId) => requestPlaceNoteDialog(noteId)}
              onFilterByTag={(tag) => {
                filterRightDockLibraryByTag(typeof tag === "string" ? tag : tag.id);
              }}
            />
          </div>
        </div>
      );
    }
    return (
      <DockedOutlineView
        selectedNoteId={contextNoteId}
        onSelectHeading={(noteId, blockId, headingIndex, ancestorToggleIds) => {
          const detail = {
            noteId,
            blockId,
            index: headingIndex,
            headingIndex,
            ...(ancestorToggleIds?.length ? { ancestorToggleIds } : {}),
          };
          if (activeCard?.id === noteId || (!activeWorkspace && contextNoteId === noteId)) {
            window.dispatchEvent(new CustomEvent("notespace:scroll-heading", { detail }));
            return;
          }
          setDockHighlightBlockId(blockId ?? null);
          openNoteInSideCards(noteId, { focusDock: true, blockId });
          openRightDockMode("sidecards");
          window.requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent("notespace:scroll-heading", { detail }));
          });
        }}
      />
    );
  };

  const targetWidth = narrow ? Math.min(dock.width, 360) : dock.width;

  return (
    <AnimatePresence initial={false}>
      {dock.open && narrow && (
        <motion.button
          key="right-dock-backdrop"
          type="button"
          tabIndex={-1}
          aria-label="Close Right Sidebar"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          className="fixed inset-0 z-[var(--z-shell-backdrop)] bg-black/30"
          onClick={closeRightDock}
        />
      )}

      {dock.open && (
        <motion.aside
          key="right-dock-drawer"
          aria-label="Right sidebar drawer"
          data-notespace-right-drawer={effectiveMode}
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: targetWidth, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={resizingWidth !== null ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className={cn(
            "relative flex h-full min-h-0 shrink-0 overflow-hidden border-l border-line bg-surface",
            narrow && "fixed right-0 top-0 bottom-0 z-[var(--z-shell-overlay)] max-w-full",
          )}
        >
        {!narrow && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize right sidebar"
            className="w-1.5 -ml-[3px] shrink-0 cursor-col-resize transition-colors hover:bg-accent/50"
            onPointerDown={startResize}
          />
        )}
        {resizingWidth !== null && (
          <span className="pointer-events-none absolute left-2 top-2 z-[var(--z-popover)] rounded-md bg-button px-1.5 py-0.5 text-xs font-medium tabular-nums text-button-text">
            {resizingWidth}px
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-2.5"
            style={{ height: isWindowsCustom ? 72 : 40, paddingTop: isWindowsCustom ? 32 : 0 }}
          >
            <nav
              aria-label="Right sidebar tools"
              data-notespace-right-rail=""
              className="flex items-center gap-1"
            >
              {visibleRailItems.map((item) => {
                const Icon = item.icon;
                const active = effectiveMode === item.mode;
                return (
                  <div key={item.mode} className="relative">
                    <button
                      ref={(el) => { railRefs.current[item.mode] = el; }}
                      type="button"
                      data-right-rail-mode={item.mode}
                      aria-label={item.label}
                      aria-pressed={active}
                      title={`${item.label} · ${item.shortcut}`}
                      className={cn(
                        "inline-flex h-7 items-center justify-center gap-1.5 rounded-md transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                        active
                          ? "bg-tint px-2 text-xs font-medium text-accent"
                          : "w-7 text-muted hover:bg-tint hover:text-ink",
                      )}
                      onClick={() => openRightDockMode(item.mode)}
                    >
                      <Icon size={14} aria-hidden="true" className="shrink-0" />
                      {active && <span className="truncate">{item.label}</span>}
                    </button>
                  </div>
                );
              })}
            </nav>
            <IconButton
              type="button"
              size="xs"
              aria-label="Close right drawer"
              title="Hide side panel · Esc"
              className="text-muted hover:bg-tint hover:text-ink"
              onClick={closeRightDock}
            >
              <PanelRightClose size={14} aria-hidden="true" />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            {hasOpenedAI && (
              <div className={cn("h-full min-h-0", effectiveMode !== "ai" && "hidden")}>
                <DockedAIPanelView
                  activeWorkspaceId={activeWorkspace?.id}
                  activeWorkspaceTitle={activeWorkspace?.title}
                  selectedNoteId={contextNoteId}
                  selectedNoteTitle={activeCardTitle}
                  pendingContext={dock.pendingAIContext}
                  onConsumePendingContext={clearPendingAIContext}
                  onOpenCitation={(target) => {
                    if (target.noteId) {
                      if (target.page !== undefined || target.timestampSeconds !== undefined) {
                        setDockHighlightBlockId(target.blockId ?? null);
                        openNoteInSideCards(target.noteId, {
                          focusDock: true,
                          blockId: target.blockId ?? null,
                          ...(target.page !== undefined ? { page: target.page } : {}),
                          ...(target.timestampSeconds !== undefined
                            ? { timestampSeconds: target.timestampSeconds }
                            : {}),
                        });
                        openRightDockMode("sidecards");
                        return;
                      }
                      openCardPopup(target.noteId);
                      return;
                    }
                    if (target.elementId === "map_overview") {
                      void navigate({ to: "/map" });
                      return;
                    }
                    if (target.workspaceId) {
                      if (
                        activeWorkspace?.id === target.workspaceId
                        && target.elementId
                        && target.elementId !== "board_overview"
                      ) {
                        requestFocusElementOnActiveCanvas(target.elementId);
                      } else {
                        void navigate({
                          to: "/workspaces/$workspaceId",
                          params: { workspaceId: target.workspaceId },
                          search: { noteId: undefined },
                        });
                      }
                    }
                  }}
                  onSavedCard={(noteId) => {
                    openNoteInSideCards(noteId, { focusDock: false });
                  }}
                  onPlaceSavedCard={activeWorkspace
                    ? (noteId) => handlePlaceNote(noteId)
                    : undefined}
                />
              </div>
            )}
            {effectiveMode !== "ai" && renderDrawerContent()}
          </div>
        </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
