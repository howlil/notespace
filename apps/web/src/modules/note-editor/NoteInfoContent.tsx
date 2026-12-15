import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { ArrowUpRight, ChevronRight, Link2, MapPin, Plus, Spline, Tag as TagIcon } from "lucide-react";
import type { ConnectedObject } from "../../entities/connected-object";
import {
  subscribeEntityEvents,
  subscribeLibraryChanges,
} from "../../platform/api/library-invalidation";
import {
  getNoteInfo,
  type NoteBacklinkInfo,
  type NoteBacklinkKind,
  type NoteInfo,
  type NoteOutgoingRefInfo,
  type NotePlacementInfo,
} from "../../platform/api/note-api";
import {
  assignNoteTag,
  removeNoteTag,
  type Tag,
} from "../../platform/api/tag-api";
import {
  AsyncStateView,
  Badge,
  Button,
  EmptyState,
  SearchInput,
  SelectMenu,
  Skeleton,
  cn,
} from "../../shared/ui";
import { useNoteSurfaceActions, type SideCardOpenOptions } from "./note-surface-actions";
import { TagPickerChips } from "./TagPickerChips";
import { CardTagPropertiesSection } from "./TagPropertyEditors";
import { useSharedNoteStore } from "./use-note-store";

export type NoteInfoContentProps = {
  noteId: string | null;
  active?: boolean;
  currentWorkspaceId?: string;
  onAfterNavigate?: () => void;
  onFocusNote?: (noteId: string) => void;
  /** Drawn connections on the active board, separate from backlinks; absent when no board is open. */
  connectedObjects?: readonly ConnectedObject[];
  onFocusElement?: (elementId: string) => void;
  onNavigateNote?: (noteId: string, options?: { blockId?: string; openInSidePanel?: boolean }) => void;
  onOpenNoteInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onPlaceNote?: (noteId: string) => void;
  onFilterByTag?: (tag: Tag) => void;
};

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
  currentWorkspaceId,
  onAfterNavigate,
  onFocusNote,
  connectedObjects,
  onFocusElement,
  onNavigateNote,
  onOpenNoteInSideCards,
  onPlaceNote,
  onFilterByTag,
}: NoteInfoContentProps) {
  const router = useRouter({ warn: false });
  const surfaceActions = useNoteSurfaceActions();
  const noteStore = useSharedNoteStore();
  const [state, setState] = useState<InfoLoadState>({ status: "loading" });
  const [retryCount, setRetryCount] = useState(0);
  const [backlinkQuery, setBacklinkQuery] = useState("");
  const [backlinkSort, setBacklinkSort] = useState<BacklinkSortMode>("recent");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const silentRefreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setBacklinkQuery("");
    setCollapsedGroups({});
  }, [noteId]);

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

  const filteredBacklinkCount = useMemo(
    () => backlinkGroups.reduce((sum, group) => sum + group.items.length, 0),
    [backlinkGroups],
  );

  if (!noteId) {
    return (
      <EmptyState
        compact
        message="Select a card to inspect its workspaces and incoming backlinks."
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

  const onlyOnCurrentCanvas = Boolean(
    currentWorkspaceId
    && state.status === "ready"
    && state.info.placements.length === 1
    && state.info.placements[0]?.workspaceId === currentWorkspaceId,
  );

  const canOpenAnyCard = Boolean(
    onNavigateNote || onOpenNoteInSideCards || surfaceActions.openInSideCards || router,
  );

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
        <div className="grid gap-4">
          <section aria-label="Tags">
            <div className="mb-1.5 flex items-center justify-between px-1">
              <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold text-muted">
                <TagIcon size={12} aria-hidden="true" />
                <span>Tags</span>
              </h3>
              <span className="text-2xs font-medium tabular-nums text-muted">
                {(state.info.tags ?? []).length}
              </span>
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

          <section aria-label="Placed in Workspaces">
            <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
              <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold text-muted">
                <MapPin size={12} aria-hidden="true" />
                <span>Placed in Workspaces</span>
              </h3>
              <div className="flex items-center gap-1.5">
                {onPlaceNote && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-accent"
                    onClick={() => onPlaceNote(state.info.noteId)}
                  >
                    <Plus size={11} aria-hidden="true" />
                    <span>{currentWorkspaceId ? "Place here" : "Place"}</span>
                  </Button>
                )}
                <span className="text-xs font-medium tabular-nums text-muted">
                  {state.info.placements.length}
                </span>
              </div>
            </div>

            {state.info.placements.length === 0 ? (
              <p className="m-0 px-1 text-xs text-muted">Not placed in any workspace yet.</p>
            ) : (
              <div className="grid gap-1">
                {state.info.placements.map((placement) => {
                  const isCurrent = Boolean(currentWorkspaceId && placement.workspaceId === currentWorkspaceId);
                  return (
                    <button
                      key={placement.instanceId}
                      type="button"
                      className="flex w-full items-center justify-between gap-2 rounded-md border border-transparent px-2.5 py-1.5 text-left text-sm text-ink transition-colors duration-100 hover:bg-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      onClick={() => handlePlacementClick(placement, state.info.noteId)}
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {placement.workspaceTitle.trim() || "Untitled workspace"}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {placement.compact && <Badge variant="outline">Folded</Badge>}
                        {isCurrent ? (
                          <Badge variant="accent">Current</Badge>
                        ) : (
                          <ArrowUpRight size={13} className="text-muted" aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  );
                })}
                {onlyOnCurrentCanvas && (
                  <p className="m-0 px-2.5 pt-0.5 text-xs text-muted">
                    Only placed in this workspace
                  </p>
                )}
              </div>
            )}
          </section>

          {connectedObjects && (
            <section aria-label="Connected Objects">
              <div className="mb-1.5 flex items-center justify-between px-1">
                <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold text-muted">
                  <Spline size={12} aria-hidden="true" />
                  <span>Connected in this Workspace</span>
                </h3>
                <span className="text-2xs font-medium tabular-nums text-muted">{connectedObjects.length}</span>
              </div>
              {connectedObjects.length === 0 ? (
                <EmptyState compact message="No connections drawn here yet" />
              ) : (
                <div className="grid gap-1">
                  {connectedObjects.map((item) => (
                    <button
                      key={item.connectionId}
                      type="button"
                      disabled={!onFocusElement}
                      className="flex w-full items-center justify-between gap-2 rounded-md border border-transparent px-2.5 py-1.5 text-left transition-colors duration-100 hover:bg-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      onClick={() => {
                        onAfterNavigate?.();
                        onFocusElement?.(item.elementId);
                      }}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">{item.label}</span>
                        {item.connectionLabel && <span className="block truncate text-2xs text-muted">{item.connectionLabel}</span>}
                      </span>
                      <Badge variant="outline" className="shrink-0">{DIRECTION_LABEL[item.direction]}</Badge>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          <section aria-label="Incoming Backlinks">
            <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
              <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold text-muted">
                <Link2 size={12} aria-hidden="true" />
                <span>Incoming Backlinks</span>
              </h3>
              <span className="text-2xs font-medium tabular-nums text-muted">
                {backlinkQuery.trim()
                  ? `${filteredBacklinkCount} / ${rawBacklinks.length}`
                  : rawBacklinks.length}
              </span>
            </div>

            {rawBacklinks.length === 0 ? (
              <p className="m-0 px-1 text-xs text-muted">No incoming backlinks yet</p>
            ) : (
              <div className="space-y-2">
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
                      { value: "kind", label: "Reference type" },
                    ]}
                  />
                </div>

                {backlinkGroups.length === 0 ? (
                  <EmptyState compact message="No backlinks match your filter." />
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
              </div>
            )}
          </section>

          <section aria-label="Outgoing Links">
            <div className="mb-1.5 flex items-center justify-between px-1">
              <h3 className="m-0 flex items-center gap-1.5 text-xs font-semibold text-muted">
                <ArrowUpRight size={12} aria-hidden="true" />
                <span>Outgoing Links</span>
              </h3>
              <span className="text-2xs font-medium tabular-nums text-muted">
                {(state.info.outgoing ?? []).length}
              </span>
            </div>

            {(state.info.outgoing ?? []).length === 0 ? (
              <p className="m-0 px-1 text-xs text-muted">No outgoing links yet</p>
            ) : (
              <div className="grid gap-1">
                {(state.info.outgoing ?? []).map((ref, idx) => {
                  const targetBlockId = readOutgoingTargetBlockId(ref);
                  const canOpen = !ref.unresolved && Boolean(
                    onNavigateNote || onOpenNoteInSideCards || surfaceActions.openInSideCards || (currentWorkspaceId && onFocusNote) || router,
                  );
                  return (
                    <div
                      key={`${ref.noteId}:${ref.kind}:${ref.sourceBlockId ?? ""}:${targetBlockId ?? ""}:${idx}`}
                      className="flex items-center gap-1 rounded-md border border-transparent px-1 py-0.5 transition-colors hover:bg-tint"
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
                          <span className="block truncate text-sm font-medium text-ink">
                            {ref.label.trim() || "Untitled card"}
                          </span>
                          {ref.excerpt && (
                            <span className="block truncate text-2xs text-muted">
                              {ref.excerpt}
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          {ref.unresolved && <Badge variant="danger">Unresolved</Badge>}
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
          </section>
        </div>
      )}
    </AsyncStateView>
  );
}
