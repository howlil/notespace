import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, RotateCcw } from "lucide-react";
import { useStore } from "../../shared/lib/use-store";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  IconButton,
  MenuDivider,
} from "../../shared/ui";
import {
  browserNavStore,
  canGoBack,
  canGoForward,
  getTabCurrentDestination,
  goBack,
  goForward,
  jumpToHistoryIndex,
  reopenClosedTab,
  type NavDestination,
} from "./stores/browser-nav-store";

export function TabHistoryControls() {
  const navigate = useNavigate();
  const browserNav = useStore(browserNavStore);

  const navigateToDestination = useCallback((dest: NavDestination | null) => {
    if (!dest) return;
    if (dest.kind === "home") {
      void navigate({ to: "/", search: {} });
    } else if (dest.kind === "map") {
      void navigate({ to: "/map", search: {} });
    } else if (dest.kind === "cards") {
      void navigate({ to: "/cards" });
    } else if (dest.kind === "journal") {
      void navigate({ to: "/journal" });
    } else if (dest.kind === "highlights") {
      void navigate({ to: "/highlights" as "/" });
    } else if (dest.kind === "tags") {
      void navigate({ to: "/tags" as "/" });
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

  const backAvailable = canGoBack(browserNav);
  const forwardAvailable = canGoForward(browserNav);

  const backEntries = browserNav.historyIndex > 0
    ? browserNav.history
        .slice(0, browserNav.historyIndex)
        .map((entry, idx) => ({ entry, idx }))
        .reverse()
    : [];

  const forwardEntries = browserNav.historyIndex >= 0 && browserNav.historyIndex < browserNav.history.length - 1
    ? browserNav.history
        .slice(browserNav.historyIndex + 1)
        .map((entry, offset) => ({ entry, idx: browserNav.historyIndex + 1 + offset }))
    : [];

  return (
    <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Navigation history">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <IconButton
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Back"
            title="Back · Alt+← (Right-click for history)"
            disabled={!backAvailable}
            className="text-ink/75 hover:bg-ink/[0.06] hover:text-ink disabled:opacity-35"
            onClick={() => navigateToDestination(goBack())}
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </IconButton>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {backEntries.length === 0 ? (
            <ContextMenuItem disabled>No back history</ContextMenuItem>
          ) : (
            backEntries.slice(0, 12).map(({ entry, idx }) => (
              <ContextMenuItem
                key={`back-${idx}-${entry.visitedAt}`}
                onSelect={() => navigateToDestination(jumpToHistoryIndex(idx))}
              >
                <span className="truncate">{entry.title}</span>
              </ContextMenuItem>
            ))
          )}
          {browserNav.closedTabs.length > 0 && (
            <>
              <MenuDivider />
              <ContextMenuItem
                onSelect={() => {
                  const reopened = reopenClosedTab();
                  navigateToDestination(getTabCurrentDestination(reopened));
                }}
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>Reopen closed: {browserNav.closedTabs[0].tab.title}</span>
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <IconButton
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Forward"
            title="Forward · Alt+→ (Right-click for history)"
            disabled={!forwardAvailable}
            className="text-ink/75 hover:bg-ink/[0.06] hover:text-ink disabled:opacity-35"
            onClick={() => navigateToDestination(goForward())}
          >
            <ArrowRight size={14} aria-hidden="true" />
          </IconButton>
        </ContextMenuTrigger>
        <ContextMenuContent>
          {forwardEntries.length === 0 ? (
            <ContextMenuItem disabled>No forward history</ContextMenuItem>
          ) : (
            forwardEntries.slice(0, 12).map(({ entry, idx }) => (
              <ContextMenuItem
                key={`fwd-${idx}-${entry.visitedAt}`}
                onSelect={() => navigateToDestination(jumpToHistoryIndex(idx))}
              >
                <span className="truncate">{entry.title}</span>
              </ContextMenuItem>
            ))
          )}
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}
