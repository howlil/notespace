import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { LayoutGrid } from "lucide-react";
import {
  Button,
  CardEntityIcon,
  CommandListDialog,
  Kbd,
  SectionLabel,
  WorkspaceEntityIcon,
  cn,
} from "../../shared/ui";
import { useStore } from "../../shared/lib/use-store";
import { hasActiveOverlay, isBlockEditorTarget } from "../../shared/browser/keyboard-guards";
import type { WorkspaceSummary } from "../../entities/workspace";
import { listRecentWorkspaces, searchNotespace } from "../../platform/api/workspace-api";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import {
  activeWorkspaceStore,
  requestFocusElementOnActiveCanvas,
  requestPlaceNoteOnActiveCanvas,
} from "../shell/stores/active-workspace-store";
import {
  appShellStore,
  openQuickOpen,
  setQuickOpen,
} from "../shell/stores/app-shell-store";
import { browserNavStore, openBackgroundTab, selectTab } from "../shell/stores/browser-nav-store";
import { openNoteInSideCards } from "../shell/stores/right-dock-store";
import {
  dedupeQuickOpenSearchResults,
  filterLocalQuickOpenDestinations,
  filterQuickOpenDestinations,
  matchSnippet,
  resolveQuickOpenAction,
  splitHighlightSegments,
  type QuickOpenDestination,
  type QuickOpenEntityFilter,
  type QuickOpenSearchResult,
} from "./quick-open-model";

const FILTER_CHIPS: ReadonlyArray<{ value: QuickOpenEntityFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "cards", label: "Cards" },
  { value: "workspaces", label: "Workspaces" },
  { value: "canvas", label: "Canvas" },
];

function HighlightedText({
  text,
  query,
  selected,
}: {
  text: string;
  query: string;
  selected: boolean;
}) {
  const segments = useMemo(() => splitHighlightSegments(text, query), [query, text]);
  if (segments.length === 1 && !segments[0]?.match) {
    return <>{text}</>;
  }
  return (
    <>
      {segments.map((segment, index) => (
        segment.match ? (
          <mark
            key={`${index}-${segment.text}`}
            className={cn(
              "rounded-sm px-0.5 font-medium text-accent",
              selected ? "bg-accent/15" : "bg-tint",
            )}
          >
            {segment.text}
          </mark>
        ) : (
          <span key={`${index}-${segment.text}`}>{segment.text}</span>
        )
      ))}
    </>
  );
}

export function QuickOpen() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const canPlaceOnCanvas = useStore(activeWorkspaceStore, (state) => state.notePlacer !== null);
  const canvasOutlineItems = useStore(activeWorkspaceStore, (state) => state.outlineItems);
  const openTabs = useStore(browserNavStore, (state) => state.tabs);
  const open = useStore(appShellStore, (state) => state.quickOpen);
  const quickOpenMode = useStore(appShellStore, (state) => state.quickOpenMode);
  const [query, setQuery] = useState("");
  const [entityFilter, setEntityFilter] = useState<QuickOpenEntityFilter>("all");
  const [recent, setRecent] = useState<WorkspaceSummary[]>([]);
  const [searchState, setSearchState] = useState<{
    query: string;
    status: "loading" | "ready" | "error";
    results: QuickOpenSearchResult[];
  }>({ query: "", status: "loading", results: [] });
  const [recentStatus, setRecentStatus] = useState<"loading" | "ready" | "error">("loading");
  const [recentRevision, setRecentRevision] = useState(0);
  const [searchRevision, setSearchRevision] = useState(0);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.isComposing || event.shiftKey || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      const lower = event.key.toLowerCase();
      if (lower !== "o" && lower !== "k") return;
      const alreadyOpen = appShellStore.getSnapshot().quickOpen;
      if (lower === "k" && !alreadyOpen && isBlockEditorTarget(event.target)) return;
      if (!alreadyOpen && hasActiveOverlay()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!alreadyOpen) {
        setRecentStatus("loading");
        openQuickOpen();
      }
    };

    window.addEventListener("keydown", handler, true);
    return () => {
      window.removeEventListener("keydown", handler, true);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setEntityFilter("all");
    setRecentStatus("loading");
    setSelected(0);
    let active = true;
    void listRecentWorkspaces(8)
      .then((nextRecent) => {
        if (!active) return;
        setRecent(nextRecent);
        setRecentStatus("ready");
      })
      .catch((error) => {
        if (!active) return;
        setRecentStatus("error");
        showToast({ kind: "error", message: error instanceof Error ? error.message : "Quick Open is unavailable." });
      });
    return () => { active = false; };
  }, [open, recentRevision, showToast]);

  const trimmedQuery = query.trim();
  const searching = trimmedQuery.length >= 2;
  const localFiltering = trimmedQuery.length === 1;

  useEffect(() => {
    if (!open) return;
    setSelected(0);
    if (trimmedQuery.length < 2) return;
    setSearchState({ query: trimmedQuery, status: "loading", results: [] });
    let active = true;
    const timer = window.setTimeout(() => {
      void searchNotespace(trimmedQuery)
        .then((next) => {
          if (active) setSearchState({ query: trimmedQuery, status: "ready", results: next.slice(0, 40) });
        })
        .catch((error) => {
          if (!active) return;
          setSearchState({ query: trimmedQuery, status: "error", results: [] });
          showToast({ kind: "error", message: error instanceof Error ? error.message : "Search is unavailable." });
        });
    }, 140);
    return () => { active = false; window.clearTimeout(timer); };
  }, [open, searchRevision, showToast, trimmedQuery]);

  useEffect(() => {
    setSelected(0);
  }, [entityFilter]);

  const resultStatus = searching
    ? searchState.query === trimmedQuery ? searchState.status : "loading"
    : recentStatus;

  const canvasDestinations = useMemo<QuickOpenDestination[]>(() => {
    if (!canPlaceOnCanvas || canvasOutlineItems.length === 0) return [];
    return canvasOutlineItems.map((item) => ({
      key: `canvas-${item.elementId}`,
      title: item.label.trim() || "Canvas item",
      context: `On this canvas · ${item.kind}`,
      href: "#",
      kind: "canvas" as const,
      elementId: item.elementId,
      noteId: item.noteId,
    }));
  }, [canPlaceOnCanvas, canvasOutlineItems]);

  const destinations = useMemo<QuickOpenDestination[]>(() => {
    if (searching) {
      if (searchState.query !== trimmedQuery || searchState.status !== "ready") return [];
      const deduped = dedupeQuickOpenSearchResults(searchState.results).slice(0, 20);
      const matchingCanvas = entityFilter === "canvas"
        ? filterLocalQuickOpenDestinations(canvasDestinations, trimmedQuery)
        : [];
      const combined = entityFilter === "canvas"
        ? [...matchingCanvas, ...filterQuickOpenDestinations(deduped, "canvas")]
        : filterQuickOpenDestinations(deduped, entityFilter);
      return combined;
    }

    if (recentStatus !== "ready") return [];

    const localItems: QuickOpenDestination[] = [];
    const seenWorkspaceIds = new Set<string>();
    const seenNoteIds = new Set<string>();

    for (const workspace of recent) {
      seenWorkspaceIds.add(workspace.id);
      localItems.push({
        key: `recent-${workspace.id}`,
        title: workspace.title,
        context: workspace.parentId ? "Sub-workspace" : "Root workspace",
        href: `/workspaces/${encodeURIComponent(workspace.id)}`,
        kind: "workspace",
        workspaceId: workspace.id,
      });
    }

    for (const tab of openTabs) {
      if (tab.target.kind === "workspace") {
        if (seenWorkspaceIds.has(tab.target.workspaceId)) continue;
        seenWorkspaceIds.add(tab.target.workspaceId);
        localItems.push({
          key: `tab-ws-${tab.target.workspaceId}`,
          title: tab.title,
          context: "Open tab",
          href: `/workspaces/${encodeURIComponent(tab.target.workspaceId)}`,
          kind: "workspace",
          workspaceId: tab.target.workspaceId,
        });
      } else if (!seenNoteIds.has(tab.target.noteId)) {
        seenNoteIds.add(tab.target.noteId);
        localItems.push({
          key: `tab-card-${tab.target.noteId}`,
          title: tab.title,
          context: "Open card tab",
          href: `/cards/${encodeURIComponent(tab.target.noteId)}`,
          kind: "note",
          noteId: tab.target.noteId,
        });
      }
    }

    if (entityFilter === "canvas" || localFiltering) {
      for (const item of canvasDestinations) {
        localItems.push(item);
      }
    }

    const byEntity = filterQuickOpenDestinations(localItems, entityFilter);
    return localFiltering ? filterLocalQuickOpenDestinations(byEntity, trimmedQuery) : byEntity;
  }, [
    canvasDestinations,
    entityFilter,
    localFiltering,
    openTabs,
    recent,
    recentStatus,
    searchState,
    searching,
    trimmedQuery,
  ]);

  const placeNoteDestination = useCallback((noteId: string | undefined) => {
    if (!noteId) return;
    setQuickOpen(false);
    requestPlaceNoteOnActiveCanvas(noteId);
  }, []);

  const openDestination = useCallback((
    destination: QuickOpenDestination | undefined,
    modifiers?: { ctrlOrMeta?: boolean; alt?: boolean; shift?: boolean },
  ) => {
    if (!destination) return;
    if (modifiers?.shift && canPlaceOnCanvas && destination.kind === "note" && destination.noteId) {
      placeNoteDestination(destination.noteId);
      return;
    }
    if (modifiers?.alt && destination.noteId) {
      setQuickOpen(false);
      openNoteInSideCards(destination.noteId, { focusDock: true });
      return;
    }
    if (modifiers?.ctrlOrMeta) {
      if (destination.kind === "workspace" && destination.workspaceId) {
        setQuickOpen(false);
        openBackgroundTab({ kind: "workspace", workspaceId: destination.workspaceId }, destination.title);
        return;
      }
      if (destination.kind === "note" && destination.noteId) {
        setQuickOpen(false);
        openBackgroundTab({ kind: "card", noteId: destination.noteId }, destination.title);
        return;
      }
    }
    if (quickOpenMode === "new-tab") {
      if (destination.kind === "workspace" && destination.workspaceId) {
        setQuickOpen(false);
        const tabId = openBackgroundTab({ kind: "workspace", workspaceId: destination.workspaceId }, destination.title);
        selectTab(tabId);
        void navigate({
          to: "/workspaces/$workspaceId",
          params: { workspaceId: destination.workspaceId },
          search: { noteId: undefined },
        });
        return;
      }
      if (destination.kind === "note" && destination.noteId) {
        setQuickOpen(false);
        const tabId = openBackgroundTab({ kind: "card", noteId: destination.noteId }, destination.title);
        selectTab(tabId);
        void navigate({
          to: "/cards/$noteId",
          params: { noteId: destination.noteId },
        });
        return;
      }
    }
    const action = resolveQuickOpenAction(destination, {
      canPlaceOnCanvas,
      placeRequested: Boolean(modifiers?.shift),
    });
    if (!action) return;
    if (action.type === "place-note") {
      placeNoteDestination(action.noteId);
      return;
    }
    setQuickOpen(false);
    if (action.type === "focus-canvas-element") {
      requestFocusElementOnActiveCanvas(action.elementId);
      return;
    }
    if (action.type === "navigate-card") {
      void navigate({
        to: "/cards/$noteId",
        params: { noteId: action.noteId },
      });
      return;
    }
    if (action.type === "toast-unplaced-note") {
      showToast({ kind: "info", message: action.message });
      return;
    }
    void navigate({
      to: "/workspaces/$workspaceId",
      params: { workspaceId: action.workspaceId },
      search: { noteId: action.noteId },
    });
  }, [canPlaceOnCanvas, navigate, placeNoteDestination, quickOpenMode, showToast]);

  useEffect(() => {
    if (!open) return;
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (
        event.isComposing
        || event.key !== "Enter"
        || !event.shiftKey
        || event.ctrlKey
        || event.metaKey
        || event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (target instanceof Element && !target.closest('[data-notespace-quick-open="true"]')) return;
      const chosen = destinations[selected] ?? destinations[0];
      if (!chosen || !canPlaceOnCanvas || chosen.kind !== "note" || !chosen.noteId) return;
      event.preventDefault();
      event.stopPropagation();
      placeNoteDestination(chosen.noteId);
    };
    window.addEventListener("keydown", onCaptureKeyDown, true);
    return () => window.removeEventListener("keydown", onCaptureKeyDown, true);
  }, [canPlaceOnCanvas, destinations, open, placeNoteDestination, selected]);

  const bodySectionTitle = searching
    ? "Search results"
    : localFiltering
      ? "Matching recent"
      : entityFilter === "canvas"
        ? "On this canvas"
        : "Recent workspaces";

  const emptyMessage = searching
    ? "No matching knowledge."
    : localFiltering
      ? "No matching recent items. Type more to search everything."
      : entityFilter === "canvas"
        ? "No canvas items available."
        : entityFilter === "cards"
          ? "No open card tabs. Type to search all cards."
          : "No recent workspaces.";

  return (
    <CommandListDialog
      open={open}
      onOpenChange={setQuickOpen}
      title="Quick Open"
      description="Open recent work or search workspaces and notes."
      size="md"
      dataAttribute={{ "data-notespace-quick-open": "true" }}
      query={query}
      onQueryChange={setQuery}
      placeholder="Search workspaces or cards…"
      searchRightSlot={<Kbd>Esc</Kbd>}
      subHeader={(
        <div
          role="group"
          aria-label="Filter Quick Open by entity type"
          className="flex items-center gap-1 border-b border-line/70 bg-surface px-2.5 py-1.5"
        >
          {FILTER_CHIPS.map((chip) => {
            const active = entityFilter === chip.value;
            return (
              <button
                key={chip.value}
                type="button"
                aria-pressed={active}
                onClick={() => setEntityFilter(chip.value)}
                className={cn(
                  "rounded-md border px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent",
                  active
                    ? "border-accent/40 bg-tint text-accent"
                    : "border-line bg-surface text-muted hover:bg-tint hover:text-ink",
                )}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      )}
      status={resultStatus}
      loadingFallback={(
        <p className="m-0 px-2 py-3 text-sm text-muted" role="status" aria-live="polite">
          {searching ? "Searching Notespace…" : "Loading recent workspaces…"}
        </p>
      )}
      errorMessage={searching ? "Search could not be loaded." : "Recent workspaces could not be loaded."}
      onRetry={() => {
        if (searching) setSearchRevision((value) => value + 1);
        else setRecentRevision((value) => value + 1);
      }}
      items={destinations}
      selectedIndex={selected}
      onSelectedIndexChange={setSelected}
      onSelect={(destination, modifiers) => openDestination(destination, modifiers)}
      bodyHeader={<SectionLabel title={bodySectionTitle} className="px-2 pt-0.5 pb-1" />}
      emptyFallback={<p className="m-0 px-2 py-3 text-xs text-muted">{emptyMessage}</p>}
      footer={(
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line/70 bg-surface px-3 py-1.5 text-xs text-muted">
          <span className="inline-flex items-center gap-1"><Kbd tone="surface">↵</Kbd> Open</span>
          {canPlaceOnCanvas && (
            <span className="inline-flex items-center gap-1"><Kbd tone="surface">⇧↵</Kbd> Place</span>
          )}
          <span className="inline-flex items-center gap-1"><Kbd tone="surface">⌥↵</Kbd> Side card</span>
          <span className="inline-flex items-center gap-1"><Kbd tone="surface">⌘↵</Kbd> Background tab</span>
        </div>
      )}
      renderItem={(destination, { selected: isSelected, index }) => {
        const snippet = searching ? matchSnippet(destination, trimmedQuery) : null;
        return (
        <div
          key={destination.key}
          className={cn("flex items-center gap-1 rounded-lg transition-colors", isSelected && "bg-tint")}
          onMouseEnter={() => setSelected(index)}
        >
          <button
            type="button"
            className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left focus-visible:outline-2 focus-visible:outline-accent"
            onClick={(event) => openDestination(destination, {
              ctrlOrMeta: event.ctrlKey || event.metaKey,
              alt: event.altKey,
              shift: event.shiftKey,
            })}
          >
            {destination.kind === "note" ? (
              <CardEntityIcon size={14} className={cn("shrink-0", isSelected ? "text-accent" : "text-muted")} />
            ) : destination.kind === "canvas" ? (
              <LayoutGrid size={14} className={cn("shrink-0", isSelected ? "text-accent" : "text-muted")} aria-hidden="true" />
            ) : (
              <WorkspaceEntityIcon size={14} className={cn("shrink-0", isSelected ? "text-accent" : "text-muted")} />
            )}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-center gap-2">
                <span className={cn("min-w-0 truncate text-nav font-medium", isSelected ? "text-accent" : "text-ink")}>
                  <HighlightedText text={destination.title} query={trimmedQuery} selected={isSelected} />
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted">
                  <HighlightedText text={destination.context} query={trimmedQuery} selected={isSelected} />
                </span>
              </span>
              {snippet && (
                <span className="min-w-0 truncate text-xs text-muted" data-search-snippet>
                  <HighlightedText text={snippet} query={trimmedQuery} selected={isSelected} />
                </span>
              )}
            </span>
            {destination.kind === "note" && (destination.placementCount ?? 0) > 1 && (
              <span className="shrink-0 rounded-full border border-line bg-surface px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted">
                {destination.placementCount} boards
              </span>
            )}
            {isSelected && <Kbd tone="surface">↵</Kbd>}
          </button>
          {canPlaceOnCanvas && destination.kind === "note" && destination.noteId && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              title={`Place "${destination.title}" on this canvas · Shift+↵`}
              className="mr-1 shrink-0"
              onClick={() => placeNoteDestination(destination.noteId)}
            >
              Place
            </Button>
          )}
        </div>
        );
      }}
    />
  );
}
