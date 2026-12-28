import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { ArrowUpRight, BookOpen, ChevronRight, ExternalLink, Link2, MapPin, Plus, Spline, Tag as TagIcon } from "lucide-react";
import type { ConnectedObject } from "../../../entities/connected-object";
import { noteFirstLine } from "../../../entities/note";
import {
  subscribeEntityEvents,
  subscribeLibraryChanges,
} from "../../../platform/api/library-invalidation";
import {
  getNoteInfo,
  type NoteBacklinkInfo,
  type NoteBacklinkKind,
  type NoteInfo,
  type NoteOutgoingRefInfo,
  type NotePlacementInfo,
} from "../../../platform/api/note-api";
import {
  assignNoteTag,
  removeNoteTag,
  type Tag,
} from "../../../platform/api/tag-api";
import {
  AsyncStateView,
  Badge,
  Button,
  CardEntityIcon,
  EmptyState,
  IconButton,
  SearchInput,
  SelectMenu,
  Skeleton,
  cn,
} from "../../../shared/ui";
import { useNoteSurfaceActions, type SideCardOpenOptions } from "./note-surface-actions";
import { TagPickerChips } from "../blocks/TagPickerChips";
import { CardTagPropertiesSection } from "../blocks/TagPropertyEditors";
import { useCanvasNoteSnapshot, useSharedNoteStore } from "../store/use-note-store";

export type NoteInfoContentProps = {
  noteId: string | null;
  active?: boolean;
  showCardHeader?: boolean;
  currentWorkspaceId?: string;
  onAfterNavigate?: () => void;
  onFocusNote?: (noteId: string) => void;
  /** Drawn connections on the active board, separate from backlinks; absent when no board is open. */
  connectedObjects?: readonly ConnectedObject[];
  onFocusElement?: (elementId: string) => void;
  onNavigateNote?: (noteId: string, options?: { blockId?: string; openInSidePanel?: boolean }) => void;
  onOpenNoteInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onOpenCardPage?: (noteId: string) => void;
  onPlaceNote?: (noteId: string) => void;
  onFilterByTag?: (tag: Tag) => void;
};

type ConnectionTab = "backlinks" | "outgoing" | "board";

type InfoLoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; info: NoteInfo };

type BacklinkSortMode = "recent" | "title" | "kind";

type ExtendedBacklink = NoteBacklinkInfo & {
  blockId?: string | null;
  updatedAt?: string;
};

type BacklinkGroup = {
  noteId: string;
  label: string;
  workspaceId: string;
  workspaceTitle: string;
  orderIndex: number;
  latestUpdatedAt: string;
  primaryKind: NoteBacklinkKind;
  items: ExtendedBacklink[];
};

const DIRECTION_LABEL: Record<ConnectedObject["direction"], string> = { out: "To", in: "From", both: "Both ways", none: "Linked" };

const BACKLINK_KIND_LABEL: Record<NoteBacklinkKind, string> = {
  link: "Link",
  embed: "Embed",
  blockRef: "Block ref",
};

const BACKLINK_KIND_PRIORITY: Record<NoteBacklinkKind, number> = {
  embed: 0,
  blockRef: 1,
  link: 2,
};

function readBacklinkSourceBlockId(backlink: ExtendedBacklink): string | undefined {
  if (typeof backlink.sourceBlockId === "string" && backlink.sourceBlockId.trim()) {
    return backlink.sourceBlockId.trim();
  }
  if (typeof backlink.blockId === "string" && backlink.blockId.trim()) {
    return backlink.blockId.trim();
  }
  return undefined;
}

function readOutgoingTargetBlockId(ref: NoteOutgoingRefInfo): string | undefined {
  if (typeof ref.targetBlockId === "string" && ref.targetBlockId.trim()) {
    return ref.targetBlockId.trim();
  }
  return undefined;
}

export function NoteInfoContent({
  noteId,
  active = true,
  showCardHeader = false,
  currentWorkspaceId,
  onAfterNavigate,
  onFocusNote,
  connectedObjects,
  onFocusElement,
  onNavigateNote,
  onOpenNoteInSideCards,
  onOpenCardPage,
  onPlaceNote,
  onFilterByTag,
}: NoteInfoContentProps) {
  const router = useRouter({ warn: false });
  const surfaceActions = useNoteSurfaceActions();
  const noteStore = useSharedNoteStore();
  const noteSnapshot = useCanvasNoteSnapshot(noteStore);
  const [state, setState] = useState<InfoLoadState>({ status: "loading" });
  const [retryCount, setRetryCount] = useState(0);
  const [backlinkQuery, setBacklinkQuery] = useState("");
  const [backlinkSort, setBacklinkSort] = useState<BacklinkSortMode>("recent");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [connectionTab, setConnectionTab] = useState<ConnectionTab>("backlinks");
  const autoPickedTabForNoteRef = useRef<string | null>(null);
  const silentRefreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setBacklinkQuery("");
    setCollapsedGroups({});
    autoPickedTabForNoteRef.current = null;
  }, [noteId]);

  useEffect(() => {
    if (!noteId || state.status !== "ready") return;
    if (autoPickedTabForNoteRef.current === noteId) return;
    autoPickedTabForNoteRef.current = noteId;
    if (state.info.backlinks.length > 0) {
      setConnectionTab("backlinks");
    } else if ((state.info.outgoing ?? []).length > 0) {
      setConnectionTab("outgoing");
    } else if (connectedObjects && connectedObjects.length > 0) {
      setConnectionTab("board");
    } else {
      setConnectionTab("backlinks");
    }
  }, [connectedObjects, noteId, state]);

  useEffect(() => {
    if (!active || !noteId) return undefined;
    let mounted = true;
    setState({ status: "loading" });
    void getNoteInfo(noteId)
      .then((info) => {
        if (mounted) setState({ status: "ready", info });
      })
      .catch((error) => {
        if (!mounted) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Could not load Note details.",
        });
      });

    const scheduleSilentRefresh = () => {
      if (silentRefreshTimerRef.current !== null) {
        window.clearTimeout(silentRefreshTimerRef.current);
      }
      silentRefreshTimerRef.current = window.setTimeout(() => {
        silentRefreshTimerRef.current = null;
        void getNoteInfo(noteId)
          .then((info) => {
            if (mounted) setState({ status: "ready", info });
          })
          .catch(() => undefined);
      }, 150);
    };

    const unsubscribeLibrary = subscribeLibraryChanges(scheduleSilentRefresh);
    const unsubscribeEntity = subscribeEntityEvents(scheduleSilentRefresh);
    const unsubscribeExternal = noteStore.onExternalUpdate((event) => {
      if (event.reason !== "queue") {
        scheduleSilentRefresh();
      }
    });

    return () => {
      mounted = false;
      unsubscribeLibrary();
      unsubscribeEntity();
      unsubscribeExternal();
      if (silentRefreshTimerRef.current !== null) {
        window.clearTimeout(silentRefreshTimerRef.current);
        silentRefreshTimerRef.current = null;
      }
    };
  }, [active, noteId, noteStore, retryCount]);

  const rawBacklinks = useMemo<ExtendedBacklink[]>(
    () => (state.status === "ready" ? (state.info.backlinks as ExtendedBacklink[]) : []),
    [state],
  );

  const backlinkGroups = useMemo<BacklinkGroup[]>(() => {
    const q = backlinkQuery.trim().toLowerCase();
    const filtered = q
      ? rawBacklinks.filter((item) => {
          const label = item.label.trim().toLowerCase();
          const excerpt = (item.excerpt ?? "").toLowerCase();
          const kindLabel = BACKLINK_KIND_LABEL[item.kind].toLowerCase();
          const rawKind = item.kind.toLowerCase();
          const ws = item.workspaceTitle.trim().toLowerCase();
          return (
            label.includes(q)
            || excerpt.includes(q)
            || kindLabel.includes(q)
            || rawKind.includes(q)
            || ws.includes(q)
          );
        })
      : rawBacklinks;

    const map = new Map<string, BacklinkGroup>();
    filtered.forEach((item, idx) => {
      const existing = map.get(item.noteId);
      const updatedAt = typeof item.updatedAt === "string" ? item.updatedAt : "";
      if (existing) {
        existing.items.push(item);
        if (updatedAt && updatedAt > existing.latestUpdatedAt) {
          existing.latestUpdatedAt = updatedAt;
        }
        if (BACKLINK_KIND_PRIORITY[item.kind] < BACKLINK_KIND_PRIORITY[existing.primaryKind]) {
          existing.primaryKind = item.kind;
        }
      } else {
        map.set(item.noteId, {
          noteId: item.noteId,
          label: item.label.trim() || "Untitled card",
          workspaceId: item.workspaceId,
          workspaceTitle: item.workspaceTitle,
          orderIndex: idx,
          latestUpdatedAt: updatedAt,
          primaryKind: item.kind,
          items: [item],
        });
      }
    });

    const groups = Array.from(map.values());
    if (backlinkSort === "title") {
      groups.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
    } else if (backlinkSort === "kind") {
      groups.sort((a, b) => {
        const diff = BACKLINK_KIND_PRIORITY[a.primaryKind] - BACKLINK_KIND_PRIORITY[b.primaryKind];
        return diff !== 0 ? diff : a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
      });
      for (const group of groups) {
        group.items.sort((a, b) => BACKLINK_KIND_PRIORITY[a.kind] - BACKLINK_KIND_PRIORITY[b.kind]);
      }
    } else {
      groups.sort((a, b) => {
        if (a.latestUpdatedAt && b.latestUpdatedAt && a.latestUpdatedAt !== b.latestUpdatedAt) {
          return b.latestUpdatedAt.localeCompare(a.latestUpdatedAt);
        }
        return a.orderIndex - b.orderIndex;
      });
    }
    return groups;
  }, [backlinkQuery, backlinkSort, rawBacklinks]);

  if (!noteId) {
    return (
      <EmptyState
        compact
        message="Select a card to inspect its workspaces and connections."
      />
    );
  }

  const navigateToNote = (workspaceId: string, targetNoteId: string, blockId?: string) => {
    onAfterNavigate?.();
    if (!blockId && workspaceId && workspaceId === currentWorkspaceId && onFocusNote) {
      onFocusNote(targetNoteId);
      return;
    }
    if (blockId) {
      const cardHref = `/cards/${encodeURIComponent(targetNoteId)}?blockId=${encodeURIComponent(blockId)}`;
      if (router) {
        void router.navigate({ href: cardHref });
      }
      return;
    }
    if (!workspaceId) {
      if (router) {
        void router.navigate({ href: `/cards/${encodeURIComponent(targetNoteId)}` });
      }
      return;
    }
    const href = `/workspaces/${encodeURIComponent(workspaceId)}?noteId=${encodeURIComponent(targetNoteId)}`;
    if (router) {
      void router.navigate({ href });
    }
  };

  const handlePlacementClick = (placement: NotePlacementInfo, targetNoteId: string) => {
    navigateToNote(placement.workspaceId, targetNoteId);
  };

  const handleBacklinkClick = (backlink: ExtendedBacklink) => {
    const sourceBlockId = readBacklinkSourceBlockId(backlink);
    if (onNavigateNote) {
      onAfterNavigate?.();
      onNavigateNote(backlink.noteId, sourceBlockId ? { blockId: sourceBlockId } : undefined);
      return;
    }
    if (onOpenNoteInSideCards) {
      onOpenNoteInSideCards(backlink.noteId, sourceBlockId ? { blockId: sourceBlockId } : undefined);
      return;
    }
    if (surfaceActions.openInSideCards) {
      surfaceActions.openInSideCards(
        backlink.noteId,
        sourceBlockId ? { blockId: sourceBlockId } : undefined,
      );
      return;
    }
    navigateToNote(backlink.workspaceId, backlink.noteId, sourceBlockId);
  };

  const handleOutgoingClick = (ref: NoteOutgoingRefInfo) => {
    if (ref.unresolved) return;
    const targetBlockId = readOutgoingTargetBlockId(ref);
    const blockOptions = targetBlockId ? { blockId: targetBlockId } : undefined;
    if (onNavigateNote) {
      onAfterNavigate?.();
      onNavigateNote(ref.noteId, blockOptions);
      return;
    }
    if (onOpenNoteInSideCards) {
      onOpenNoteInSideCards(ref.noteId, blockOptions);
      return;
    }
    if (surfaceActions.openInSideCards) {
      surfaceActions.openInSideCards(ref.noteId, blockOptions);
      return;
    }
    if (!targetBlockId && currentWorkspaceId && onFocusNote) {
      onAfterNavigate?.();
      onFocusNote(ref.noteId);
      return;
    }
    navigateToNote("", ref.noteId, targetBlockId);
  };

  const handleAssignTag = async (tag: Tag) => {
    if (state.status !== "ready") return;
    await assignNoteTag(state.info.noteId, tag.id);
    setState((prev) => {
      if (prev.status !== "ready") return prev;
      const existing = prev.info.tags ?? [];
      if (existing.some((t) => t.id === tag.id)) return prev;
      return {
        status: "ready",
        info: { ...prev.info, tags: [...existing, tag] },
      };
    });
  };

  const handleRemoveTag = async (tagId: string) => {
    if (state.status !== "ready") return;
    await removeNoteTag(state.info.noteId, tagId);
    setState((prev) => {
      if (prev.status !== "ready") return prev;
      return {
        status: "ready",
        info: {
          ...prev.info,
          tags: (prev.info.tags ?? []).filter((t) => t.id !== tagId),
        },
      };
    });
  };

  const isPlacedOnCurrentBoard = Boolean(
    currentWorkspaceId
    && state.status === "ready"
    && state.info.placements.some((p) => p.workspaceId === currentWorkspaceId),
  );

  const canOpenAnyCard = Boolean(
    onNavigateNote || onOpenNoteInSideCards || surfaceActions.openInSideCards || router,
  );

  const liveNoteEntry = noteId ? noteSnapshot.entries[noteId] : undefined;
  const liveCardTitle =
    liveNoteEntry && (liveNoteEntry.status === "ready" || liveNoteEntry.status === "trashed")
      ? noteFirstLine(liveNoteEntry.note.document).trim() || "Untitled card"
      : "Card details";

  const outgoingList = state.status === "ready" ? (state.info.outgoing ?? []) : [];
  const boardList = connectedObjects ?? [];
  const totalConnections = rawBacklinks.length + outgoingList.length + boardList.length;

  const activeConnectionTab: ConnectionTab =
    connectionTab === "board" && !connectedObjects ? "backlinks" : connectionTab;

  return (
    <AsyncStateView
      status={state.status}
      loadingFallback={(
        <div className="grid gap-2.5 py-2" role="status" aria-live="polite" aria-label="Loading Note info">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-8 w-full" />
        </div>
      )}
      errorMessage={state.status === "error" ? state.message : undefined}
      onRetry={() => setRetryCount((value) => value + 1)}
    >
      {state.status === "ready" && (
        <div className="flex flex-col divide-y divide-line/60">
          {showCardHeader && (
            <div className="flex items-center justify-between gap-2 pb-3">
              <div className="flex min-w-0 items-center gap-2">
                <CardEntityIcon size={14} className="shrink-0 text-muted" />
                <h2 className="m-0 min-w-0 truncate text-sm font-semibold text-ink">
                  {liveCardTitle}
                </h2>
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {onOpenNoteInSideCards && (
                  <IconButton
                    type="button"
                    size="xs"
                    aria-label="Open card in Side Cards"
                    title="Open in Side Cards"
                    onClick={() => onOpenNoteInSideCards(state.info.noteId)}
                  >
                    <BookOpen size={13} aria-hidden="true" />
                  </IconButton>
                )}
                {onOpenCardPage && (
                  <IconButton
                    type="button"
                    size="xs"
                    aria-label="Open card full page"
                    title="Open full page"
                    onClick={() => onOpenCardPage(state.info.noteId)}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                  </IconButton>
                )}
              </div>
            </div>
          )}

          {/* Section 1: Tags & Tag Properties */}
          <section aria-label="Tags" className={cn("space-y-2", showCardHeader ? "py-3.5" : "pb-3.5")}>
            <div className="flex items-center justify-between">
              <h3 className="m-0 flex items-center gap-1.5 text-xs font-medium text-muted">
                <TagIcon size={12} aria-hidden="true" />
                <span>Tags</span>
              </h3>
              {(state.info.tags ?? []).length > 0 && (
                <span className="text-2xs tabular-nums text-muted">
                  {(state.info.tags ?? []).length}
                </span>
              )}
            </div>
            <TagPickerChips
              tags={state.info.tags ?? []}
              onAssignTag={handleAssignTag}
              onRemoveTag={handleRemoveTag}
              onClickTag={onFilterByTag ? (tag) => {
                onAfterNavigate?.();
                onFilterByTag(tag);
              } : undefined}
              onTagsChanged={() => setRetryCount((value) => value + 1)}
            />
            <CardTagPropertiesSection
              noteId={state.info.noteId}
              tagIdsKey={(state.info.tags ?? []).map((t) => t.id).join(",")}
              firstTagId={(state.info.tags ?? [])[0]?.id}
              onOpenCard={onOpenNoteInSideCards ? (id) => onOpenNoteInSideCards(id) : undefined}
            />
          </section>

          {/* Section 2: Workspaces */}
          <section aria-label="Placed in Workspaces" className="space-y-2 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="m-0 flex items-center gap-1.5 text-xs font-medium text-muted">
                <MapPin size={12} aria-hidden="true" />
                <span>Workspaces</span>
              </h3>
              <div className="flex items-center gap-1.5">
                {onPlaceNote && !isPlacedOnCurrentBoard && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-accent"
                    onClick={() => onPlaceNote(state.info.noteId)}
                  >
                    <Plus size={11} aria-hidden="true" />
                    <span>{currentWorkspaceId ? "Add to board" : "Place"}</span>
                  </Button>
                )}
                {state.info.placements.length > 0 && (
                  <span className="text-2xs tabular-nums text-muted">
                    {state.info.placements.length}
                  </span>
                )}
              </div>
            </div>

            {state.info.placements.length === 0 ? (
              <p className="m-0 text-xs text-muted">Not on any workspace yet.</p>
            ) : (
              <div className="grid gap-1">
                {state.info.placements.map((placement) => {
                  const isCurrent = Boolean(currentWorkspaceId && placement.workspaceId === currentWorkspaceId);
                  return (
                    <button
                      key={placement.instanceId}
                      type="button"
                      className="flex w-full items-center justify-between gap-2 rounded-md border border-line/70 bg-canvas px-2.5 py-1.5 text-left text-xs text-ink transition-colors duration-100 hover:border-accent/50 hover:bg-tint/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      onClick={() => handlePlacementClick(placement, state.info.noteId)}
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {placement.workspaceTitle.trim() || "Untitled workspace"}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {placement.compact && <Badge variant="outline">Folded</Badge>}
                        {isCurrent ? (
                          <Badge variant="accent">This board</Badge>
                        ) : (
                          <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 3: Unified Connections (Backlinks, Outgoing Links, On-board Arrows) */}
          <section aria-label="Connections" className="space-y-2.5 pt-3.5">
            <div className="flex items-center justify-between">
              <h3 className="m-0 flex items-center gap-1.5 text-xs font-medium text-muted">
                <Link2 size={12} aria-hidden="true" />
                <span>Connections</span>
              </h3>
              {totalConnections > 0 && (
                <span className="text-2xs tabular-nums text-muted">{totalConnections}</span>
              )}
            </div>

            {totalConnections === 0 ? (
              <p className="m-0 rounded-lg border border-dashed border-line/80 bg-canvas/50 px-3 py-2.5 text-xs leading-relaxed text-muted">
                No connections yet. Mention another card with <code className="rounded bg-tint px-1 py-0.5 text-2xs text-ink">@</code> or draw an arrow on the board to link ideas.
              </p>
            ) : (
              <>
                <div
                  role="tablist"
                  aria-label="Connection types"
                  className={cn(
                    "grid gap-1 rounded-lg border border-line/80 bg-canvas p-0.5",
                    connectedObjects ? "grid-cols-3" : "grid-cols-2",
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeConnectionTab === "backlinks"}
                    onClick={() => setConnectionTab("backlinks")}
                    className={cn(
                      "flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                      activeConnectionTab === "backlinks"
                        ? "bg-surface text-ink ring-1 ring-line"
                        : "text-muted hover:text-ink",
                    )}
                  >
                    <span>Backlinks</span>
                    <span className="text-2xs tabular-nums opacity-70">{rawBacklinks.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeConnectionTab === "outgoing"}
                    onClick={() => setConnectionTab("outgoing")}
                    className={cn(
                      "flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                      activeConnectionTab === "outgoing"
                        ? "bg-surface text-ink ring-1 ring-line"
                        : "text-muted hover:text-ink",
                    )}
                  >
                    <span>Links</span>
                    <span className="text-2xs tabular-nums opacity-70">{outgoingList.length}</span>
                  </button>
                  {connectedObjects && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeConnectionTab === "board"}
                      onClick={() => setConnectionTab("board")}
                      className={cn(
                        "flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                        activeConnectionTab === "board"
                          ? "bg-surface text-ink ring-1 ring-line"
                          : "text-muted hover:text-ink",
                      )}
                    >
                      <span>On board</span>
                      <span className="text-2xs tabular-nums opacity-70">{boardList.length}</span>
                    </button>
                  )}
                </div>

                {activeConnectionTab === "backlinks" && (
                  <div role="tabpanel" aria-label="Incoming Backlinks" className="space-y-2">
                    {rawBacklinks.length === 0 ? (
                      <p className="m-0 py-2 text-center text-xs text-muted">
                        No cards mention this card yet.
                      </p>
                    ) : (
                      <>
                        {rawBacklinks.length > 2 && (
                          <div className="flex items-center gap-1.5">
                            <div className="min-w-0 flex-1">
                              <SearchInput
                                value={backlinkQuery}
                                onChange={setBacklinkQuery}
                                onClear={() => setBacklinkQuery("")}
                                placeholder="Filter backlinks…"
                                aria-label="Filter incoming backlinks"
                              />
                            </div>
                            <SelectMenu
                              aria-label="Sort incoming backlinks"
                              size="sm"
                              value={backlinkSort}
                              onChange={(next) => setBacklinkSort(next as BacklinkSortMode)}
                              options={[
                                { value: "recent", label: "Recent" },
                                { value: "title", label: "Title A–Z" },
                                { value: "kind", label: "Type" },
                              ]}
                            />
                          </div>
                        )}

                        {backlinkGroups.length === 0 ? (
                          <p className="m-0 py-2 text-center text-xs text-muted">
                            No backlinks match “{backlinkQuery.trim()}”.
                          </p>
                        ) : (
                          <div className="grid gap-1.5">
                            {backlinkGroups.map((group) => {
                              const isCollapsed = Boolean(collapsedGroups[group.noteId]);
                              const canOpen = Boolean(canOpenAnyCard || group.workspaceId);
                              return (
                                <div
                                  key={group.noteId}
                                  data-backlink-group={group.noteId}
                                  className="rounded-lg border border-line/80 bg-canvas"
                                >
                                  <div className="flex items-center gap-1 px-1.5 py-1">
                                    <button
                                      type="button"
                                      aria-expanded={!isCollapsed}
                                      aria-label={`${isCollapsed ? "Expand" : "Collapse"} references from ${group.label}`}
                                      onClick={() =>
                                        setCollapsedGroups((prev) => ({
                                          ...prev,
                                          [group.noteId]: !prev[group.noteId],
                                        }))
                                      }
                                      className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-ink"
                                    >
                                      <ChevronRight
                                        size={12}
                                        className={cn("transition-transform duration-150", !isCollapsed && "rotate-90")}
                                        aria-hidden="true"
                                      />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={!canOpen}
                                      onClick={() => handleBacklinkClick(group.items[0])}
                                      className={cn(
                                        "flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-1 py-0.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                                        canOpen ? "text-ink hover:bg-tint" : "cursor-not-allowed text-muted opacity-60",
                                      )}
                                    >
                                      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink">
                                        {group.label}
                                      </span>
                                      <Badge variant="neutral" className="shrink-0 tabular-nums">
                                        {group.items.length}
                                      </Badge>
                                    </button>
                                    {onPlaceNote && currentWorkspaceId && (
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="ghost"
                                        className="shrink-0 text-muted hover:text-accent"
                                        aria-label={`Place ${group.label} on current canvas`}
                                        onClick={() => onPlaceNote(group.noteId)}
                                      >
                                        <Plus size={11} aria-hidden="true" />
                                      </Button>
                                    )}
                                  </div>

                                  {!isCollapsed && (
                                    <div className="space-y-0.5 border-t border-line/60 px-1.5 py-1">
                                      {group.items.map((backlink, idx) => {
                                        const sourceBlockId = readBacklinkSourceBlockId(backlink);
                                        const excerpt = backlink.excerpt?.trim()
                                          || backlink.workspaceTitle.trim()
                                          || (backlink.workspaceId ? "Workspace reference" : "Referenced in note");
                                        return (
                                          <button
                                            key={`${backlink.noteId}:${backlink.kind}:${sourceBlockId ?? ""}:${backlink.targetBlockId ?? ""}:${idx}`}
                                            type="button"
                                            disabled={!canOpen}
                                            data-backlink-source-block={sourceBlockId}
                                            title={
                                              canOpen
                                                ? sourceBlockId
                                                  ? "Jump to referencing block"
                                                  : "Open referencing note"
                                                : "Unplaced card — place it in a workspace to open"
                                            }
                                            onClick={() => handleBacklinkClick(backlink)}
                                            className={cn(
                                              "flex w-full items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                                              canOpen
                                                ? "text-ink hover:bg-tint"
                                                : "cursor-not-allowed text-muted opacity-60",
                                            )}
                                          >
                                            <span className="line-clamp-2 min-w-0 flex-1 text-xs leading-snug text-muted">
                                              {excerpt}
                                            </span>
                                            <Badge variant="outline" className="mt-0.5 shrink-0">
                                              {BACKLINK_KIND_LABEL[backlink.kind]}
                                            </Badge>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {activeConnectionTab === "outgoing" && (
                  <div role="tabpanel" aria-label="Outgoing Links">
                    {outgoingList.length === 0 ? (
                      <p className="m-0 py-2 text-center text-xs text-muted">
                        This card doesn’t link to other cards yet.
                      </p>
                    ) : (
                      <div className="grid gap-1">
                        {outgoingList.map((ref, idx) => {
                          const targetBlockId = readOutgoingTargetBlockId(ref);
                          const canOpen = !ref.unresolved && Boolean(
                            onNavigateNote || onOpenNoteInSideCards || surfaceActions.openInSideCards || (currentWorkspaceId && onFocusNote) || router,
                          );
                          return (
                            <div
                              key={`${ref.noteId}:${ref.kind}:${ref.sourceBlockId ?? ""}:${targetBlockId ?? ""}:${idx}`}
                              className="flex items-center gap-1 rounded-md border border-line/70 bg-canvas px-1 py-0.5 transition-colors hover:border-accent/50 hover:bg-tint/40"
                            >
                              <button
                                type="button"
                                disabled={!canOpen}
                                data-outgoing-target-block={targetBlockId}
                                title={
                                  ref.unresolved
                                    ? "Target Note no longer exists"
                                    : targetBlockId
                                      ? "Jump to referenced block"
                                      : undefined
                                }
                                className={cn(
                                  "flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-1.5 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                                  canOpen ? "text-ink" : "cursor-not-allowed text-muted opacity-60",
                                )}
                                onClick={() => handleOutgoingClick(ref)}
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-xs font-medium text-ink">
                                    {ref.label.trim() || "Untitled card"}
                                  </span>
                                  {ref.excerpt && (
                                    <span className="block truncate text-2xs text-muted">
                                      {ref.excerpt}
                                    </span>
                                  )}
                                </span>
                                <span className="flex shrink-0 items-center gap-1">
                                  {ref.unresolved && <Badge variant="danger">Missing</Badge>}
                                  <Badge variant="outline">{BACKLINK_KIND_LABEL[ref.kind]}</Badge>
                                </span>
                              </button>
                              {onPlaceNote && currentWorkspaceId && !ref.unresolved && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  className="shrink-0 text-muted hover:text-accent"
                                  aria-label={`Place ${ref.label.trim() || "Note"} on current canvas`}
                                  onClick={() => onPlaceNote(ref.noteId)}
                                >
                                  <Plus size={11} aria-hidden="true" />
                                </Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {activeConnectionTab === "board" && connectedObjects && (
                  <div role="tabpanel" aria-label="Connected on this board">
                    {boardList.length === 0 ? (
                      <p className="m-0 py-2 text-center text-xs text-muted">
                        No arrows drawn to or from this card here.
                      </p>
                    ) : (
                      <div className="grid gap-1">
                        {boardList.map((item) => (
                          <button
                            key={item.connectionId}
                            type="button"
                            disabled={!onFocusElement}
                            className="flex w-full items-center justify-between gap-2 rounded-md border border-line/70 bg-canvas px-2.5 py-1.5 text-left transition-colors duration-100 hover:border-accent/50 hover:bg-tint/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                            onClick={() => {
                              onAfterNavigate?.();
                              onFocusElement?.(item.elementId);
                            }}
                          >
                            <span className="flex min-w-0 flex-1 items-center gap-2">
                              <Spline size={12} className="shrink-0 text-muted" aria-hidden="true" />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-xs font-medium text-ink">{item.label}</span>
                                {item.connectionLabel && (
                                  <span className="block truncate text-2xs text-muted">{item.connectionLabel}</span>
                                )}
                              </span>
                            </span>
                            <Badge variant="outline" className="shrink-0">{DIRECTION_LABEL[item.direction]}</Badge>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </AsyncStateView>
  );
}
