import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpRight, Check, SlidersHorizontal, X } from "lucide-react";
import type { WorkspaceSummary } from "../../../entities/workspace";
import { subscribeLibraryChanges } from "../../../platform/api/library-invalidation";
import type { NoteKind, NoteSortMode, NoteSummary } from "../../../platform/api/note-api";
import { listTags, type Tag } from "../../../platform/api/tag-api";
import { fetchAllWorkspaces } from "../../../platform/api/workspace-api";
import {
  AnchoredPopover,
  AsyncStateView,
  Button,
  EmptyState,
  SearchInput,
  SegmentedControl,
  SelectMenu,
  Skeleton,
  cn,
} from "../../../shared/ui";
import { NoteCardPreview } from "./NoteCardPreview";
import { useNoteCollection } from "../store/use-note-collection";

export type DockedCardLibraryViewProps = {
  drawerWidth: number;
  activeWorkspaceId?: string;
  selectedNoteId: string | null;
  requestedTagFilterId?: string | null;
  requestedTagFilterToken?: number;
  onOpenInSideCards: (noteId: string) => void;
  onPlaceNote: (noteId: string, options?: { clientPoint?: { x: number; y: number } }) => Promise<void> | void;
  onFilterByTag?: (tagId: string) => void;
  onOpenWorkspace?: (workspaceId: string) => void;
};

type ScopeMode = "related" | "all" | "unplaced";

const KIND_LABELS: Record<NoteKind, string> = {
  note: "Note",
  journal: "Journal",
  source: "Media / PDF",
  highlight: "Highlight",
};

const MAX_VISIBLE_FILTER_TAGS = 40;

export function DockedCardLibraryView({
  activeWorkspaceId,
  selectedNoteId,
  requestedTagFilterId = null,
  requestedTagFilterToken = 0,
  onOpenInSideCards,
  onPlaceNote,
  onFilterByTag,
  onOpenWorkspace,
}: DockedCardLibraryViewProps) {
  const [scope, setScope] = useState<ScopeMode>(activeWorkspaceId ? "related" : "all");
  const [tags, setTags] = useState<Tag[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [whiteboardFilterId, setWhiteboardFilterId] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [tagQuery, setTagQuery] = useState("");
  const filterAnchorRef = useRef<HTMLButtonElement>(null);
  const [dragGhost, setDragGhost] = useState<{ note: NoteSummary; x: number; y: number } | null>(null);

  const collection = useNoteCollection({
    workspaceId: activeWorkspaceId && scope === "related" ? activeWorkspaceId : undefined,
    initialPlaced: "all",
    initialScope: activeWorkspaceId ? "related" : "all",
    selectedNoteId,
    pageSize: 30,
  });

  useEffect(() => {
    collection.setSelectedNoteId(selectedNoteId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteId]);

  useEffect(() => {
    if (!requestedTagFilterId || !requestedTagFilterToken) return;
    setScope("all");
    collection.setTagIds([requestedTagFilterId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedTagFilterId, requestedTagFilterToken]);

  useEffect(() => {
    let mounted = true;
    const loadMetadata = () => {
      void listTags()
        .then((loaded) => {
          if (mounted) setTags(loaded);
        })
        .catch(() => {
          // Non-fatal: tag filter chips stay hidden if tags fail to load.
        });
      void fetchAllWorkspaces()
        .then((items) => {
          if (mounted) setWorkspaces(items);
        })
        .catch(() => {
          // Non-fatal: whiteboard filter stays minimal.
        });
    };
    loadMetadata();
    const unsub = subscribeLibraryChanges(loadMetadata);
    return () => {
      mounted = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!activeWorkspaceId && scope === "related") {
      setScope("all");
    }
  }, [activeWorkspaceId, scope]);

  useEffect(() => {
    if (scope === "unplaced") {
      collection.setScope("all");
      collection.setPlaced("unplaced");
      collection.setScopeWorkspaceId(undefined);
    } else if (scope === "related" && activeWorkspaceId) {
      collection.setScope("related");
      collection.setPlaced("all");
      collection.setScopeWorkspaceId(activeWorkspaceId);
    } else {
      collection.setScope("all");
      collection.setPlaced("all");
      collection.setScopeWorkspaceId(whiteboardFilterId || undefined);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkspaceId, scope, whiteboardFilterId]);

  const handleCardPointerDown = (event: ReactPointerEvent<HTMLElement>, note: NoteSummary) => {
    if (event.button !== 0 || !activeWorkspaceId) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    const onMove = (moveEvent: PointerEvent) => {
      const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
      if (!dragging && distance > 6) {
        dragging = true;
      }
      if (dragging) {
        setDragGhost({ note, x: moveEvent.clientX, y: moveEvent.clientY });
      }
    };

    const onUp = (upEvent: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragGhost(null);
      if (!dragging) return;
      const target = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
      if (target instanceof Element && target.closest("[data-notespace-canvas-surface]")) {
        void Promise.resolve(onPlaceNote(note.id, { clientPoint: { x: upEvent.clientX, y: upEvent.clientY } }))
          .finally(() => collection.refresh());
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const scopeOptions = activeWorkspaceId
    ? [
      { value: "related" as const, label: "This board" },
      { value: "all" as const, label: "All" },
      { value: "unplaced" as const, label: "Unplaced" },
    ]
    : [
      { value: "all" as const, label: "All" },
      { value: "unplaced" as const, label: "Unplaced" },
    ];

  const activeFilterCount =
    (collection.kind !== "all" ? 1 : 0)
    + (collection.sort !== "updated" ? 1 : 0)
    + (whiteboardFilterId ? 1 : 0)
    + collection.tagIds.length;

  const selectedTagSet = useMemo(() => new Set(collection.tagIds), [collection.tagIds]);

  const selectedTags = useMemo(
    () => tags.filter((tag) => selectedTagSet.has(tag.id)),
    [selectedTagSet, tags],
  );

  const filteredTags = useMemo(() => {
    const q = tagQuery.trim().toLowerCase().replace(/^#/, "");
    const matching = q
      ? tags.filter((tag) => tag.name.toLowerCase().includes(q))
      : tags;
    if (selectedTagSet.size === 0) return matching;
    const pinned: Tag[] = [];
    const rest: Tag[] = [];
    for (const tag of matching) {
      if (selectedTagSet.has(tag.id)) pinned.push(tag);
      else rest.push(tag);
    }
    return [...pinned, ...rest];
  }, [selectedTagSet, tagQuery, tags]);

  const visibleFilterTags = useMemo(
    () => filteredTags.slice(0, MAX_VISIBLE_FILTER_TAGS),
    [filteredTags],
  );
  const hiddenFilterTagCount = Math.max(0, filteredTags.length - visibleFilterTags.length);

  const selectedWhiteboardTitle = useMemo(() => {
    if (!whiteboardFilterId) return "";
    if (whiteboardFilterId === activeWorkspaceId) return "This board";
    return workspaces.find((ws) => ws.id === whiteboardFilterId)?.title ?? "Whiteboard";
  }, [activeWorkspaceId, whiteboardFilterId, workspaces]);

  const handleResetFilters = () => {
    collection.setKind("all");
    collection.setSort("updated");
    collection.setTagIds([]);
    setWhiteboardFilterId("");
    setTagQuery("");
  };

  const hasVisibleActiveChips =
    collection.kind !== "all" || Boolean(whiteboardFilterId) || selectedTags.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-line/70 bg-surface px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <SearchInput
              value={collection.query}
              onChange={(value) => collection.setQuery(value)}
              onClear={() => collection.setQuery("")}
              placeholder="Search cards…"
              aria-label="Search cards"
            />
          </div>
          <button
            ref={filterAnchorRef}
            type="button"
            aria-label="Filter and sort cards"
            aria-haspopup="dialog"
            aria-expanded={filterOpen}
            title="Filter & sort"
            onClick={() => setFilterOpen((prev) => !prev)}
            className={cn(
              "relative inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              filterOpen || activeFilterCount > 0
                ? "border-accent bg-tint text-accent"
                : "border-line bg-canvas text-muted hover:border-accent/50 hover:text-ink",
            )}
          >
            <SlidersHorizontal size={13} aria-hidden="true" />
            {activeFilterCount > 0 && (
              <span className="text-2xs font-semibold tabular-nums">{activeFilterCount}</span>
            )}
          </button>
          <AnchoredPopover
            open={filterOpen}
            anchorRef={filterAnchorRef}
            onClose={() => {
              setFilterOpen(false);
              setTagQuery("");
            }}
            width={264}
            height={tags.length > 0 ? 360 : 210}
            horizontalAlignment="end"
            insideSelector="[role='menu']"
            role="dialog"
            aria-label="Card filters"
            className="w-[264px] p-2.5"
          >
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">Filter & sort</span>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="text-2xs font-medium text-accent hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <div className="min-w-0 space-y-1">
                  <span className="block text-2xs font-medium text-muted">Type</span>
                  <SelectMenu
                    aria-label="Filter by card type"
                    size="sm"
                    className="w-full justify-between"
                    menuWidth={156}
                    value={collection.kind}
                    onChange={(next) => collection.setKind(next as NoteKind | "all")}
                    options={[
                      { value: "all", label: "All types" },
                      { value: "note", label: "Note" },
                      { value: "journal", label: "Journal" },
                      { value: "source", label: "Media / PDF" },
                      { value: "highlight", label: "Highlight" },
                    ]}
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <span className="block text-2xs font-medium text-muted">Sort by</span>
                  <SelectMenu
                    aria-label="Sort cards"
                    size="sm"
                    className="w-full justify-between"
                    menuWidth={140}
                    horizontalAlignment="end"
                    value={collection.sort}
                    onChange={(next) => collection.setSort(next as NoteSortMode)}
                    options={[
                      { value: "updated", label: "Updated" },
                      { value: "created", label: "Created" },
                      { value: "title", label: "Title" },
                    ]}
                  />
                </div>
              </div>

              {workspaces.length > 0 && (
                <div className="space-y-1">
                  <span className="block text-2xs font-medium text-muted">Workspace</span>
                  <div className="flex items-center gap-1">
                    <div className="min-w-0 flex-1">
                      <SelectMenu
                        aria-label="Filter by whiteboard"
                        size="sm"
                        className="w-full justify-between"
                        menuWidth={244}
                        value={whiteboardFilterId}
                        onChange={(nextId) => {
                          setWhiteboardFilterId(nextId);
                          if (nextId && scope !== "all") {
                            setScope("all");
                          }
                        }}
                        options={[
                          { value: "", label: "All workspaces" },
                          ...(activeWorkspaceId ? [{ value: activeWorkspaceId, label: "This board" }] : []),
                          ...workspaces
                            .filter((ws) => ws.id !== activeWorkspaceId)
                            .map((ws) => ({ value: ws.id, label: ws.title })),
                        ]}
                      />
                    </div>
                    {whiteboardFilterId && onOpenWorkspace && (
                      <button
                        type="button"
                        title="Open workspace"
                        aria-label="Go to Whiteboard"
                        onClick={() => {
                          setFilterOpen(false);
                          onOpenWorkspace(whiteboardFilterId);
                        }}
                        className="grid size-7 shrink-0 place-items-center rounded-md border border-line bg-canvas text-muted hover:border-accent/50 hover:text-accent"
                      >
                        <ArrowUpRight className="size-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              )}

              {tags.length > 0 && (
                <div className="space-y-1.5 border-t border-line/60 pt-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-2xs font-medium text-muted">
                      Tags
                      <span className="ml-1 font-normal tabular-nums text-muted/75">
                        ({tags.length})
                      </span>
                    </span>
                    {collection.tagIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => collection.setTagIds([])}
                        className="text-2xs font-medium text-accent hover:underline"
                      >
                        Clear ({collection.tagIds.length})
                      </button>
                    )}
                  </div>

                  {tags.length > 5 && (
                    <SearchInput
                      value={tagQuery}
                      onChange={setTagQuery}
                      onClear={() => setTagQuery("")}
                      placeholder="Filter tags…"
                      aria-label="Filter tags"
                      clearable
                    />
                  )}

                  <div
                    className="max-h-40 space-y-0.5 overflow-y-auto pr-0.5 no-scrollbar"
                    aria-label="Filter by tag"
                  >
                    {visibleFilterTags.length === 0 ? (
                      <p className="m-0 py-3 text-center text-2xs text-muted">
                        No tags matching “{tagQuery.trim()}”
                      </p>
                    ) : (
                      <>
                        {visibleFilterTags.map((tag) => {
                          const active = selectedTagSet.has(tag.id);
                          return (
                            <button
                              key={tag.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                collection.toggleTagId(tag.id);
                                onFilterByTag?.(tag.id);
                              }}
                              className={cn(
                                "flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors",
                                active
                                  ? "bg-tint font-medium text-accent"
                                  : "text-ink hover:bg-tint/60",
                              )}
                            >
                              <span className="truncate">#{tag.name}</span>
                              {active && <Check size={12} className="shrink-0 text-accent" aria-hidden="true" />}
                            </button>
                          );
                        })}
                        {hiddenFilterTagCount > 0 && (
                          <p className="m-0 px-2 pt-1 text-2xs text-muted">
                            +{hiddenFilterTagCount} more — type to narrow
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          </AnchoredPopover>
        </div>

        <SegmentedControl
          aria-label="Filter library scope"
          variant="tabs"
          className="w-full"
          options={scopeOptions}
          value={scope}
          onChange={(nextScope) => {
            setScope(nextScope);
            if (nextScope !== "all" && whiteboardFilterId) {
              setWhiteboardFilterId("");
            }
          }}
        />

        {hasVisibleActiveChips && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {collection.kind !== "all" && (
              <button
                type="button"
                onClick={() => collection.setKind("all")}
                className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-tint px-2 py-0.5 text-2xs font-medium text-accent"
              >
                <span>{KIND_LABELS[collection.kind]}</span>
                <X size={10} aria-hidden="true" />
              </button>
            )}
            {whiteboardFilterId && (
              <button
                type="button"
                onClick={() => setWhiteboardFilterId("")}
                className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-tint px-2 py-0.5 text-2xs font-medium text-accent"
              >
                <span className="max-w-[120px] truncate">{selectedWhiteboardTitle}</span>
                <X size={10} aria-hidden="true" />
              </button>
            )}
            {selectedTags.map((tag) => (
              <button
                key={tag.id}
                type="button"
                onClick={() => collection.toggleTagId(tag.id)}
                className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-tint px-2 py-0.5 text-2xs font-medium text-accent"
              >
                <span>#{tag.name}</span>
                <X size={10} aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-1 text-2xs font-medium text-muted hover:text-ink"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5 no-scrollbar">
        <AsyncStateView
          status={collection.status}
          loadingFallback={(
            <div className="grid gap-1.5" role="status" aria-live="polite" aria-label="Loading cards">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          )}
          errorMessage={collection.errorMessage ?? undefined}
          onRetry={collection.refresh}
        >
          {collection.notes.length === 0 ? (
            <EmptyState
              compact
              message={
                collection.query.trim() || hasVisibleActiveChips
                  ? "No cards match your filter."
                  : scope === "unplaced"
                    ? "Every card is already placed on a workspace."
                    : scope === "related"
                      ? "No cards on this board yet."
                      : "No cards yet."
              }
            />
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 gap-1.5">
                {collection.notes.map((note) => (
                  <NoteCardPreview
                    key={note.id}
                    note={note}
                    layout="compact"
                    selected={selectedNoteId === note.id}
                    hidePlacementBadge
                    onSelect={(item) => onOpenInSideCards(item.id)}
                    onPlace={activeWorkspaceId ? (item) => onPlaceNote(item.id) : undefined}
                    onPointerDown={handleCardPointerDown}
                  />
                ))}
              </div>
              {collection.hasMore && (
                <div className="flex justify-center pt-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={collection.loadingMore}
                    onClick={() => void collection.loadMore()}
                  >
                    {collection.loadingMore ? "Loading…" : "Load more"}
                  </Button>
                </div>
              )}
            </div>
          )}
        </AsyncStateView>
      </div>

      {dragGhost && (
        <div
          className="pointer-events-none fixed z-[var(--z-popover)] w-52 rounded-lg border border-accent bg-surface p-2.5"
          style={{ left: dragGhost.x + 12, top: dragGhost.y + 12 }}
        >
          <div className="truncate text-xs font-semibold text-ink">
            {dragGhost.note.label.trim() || "Untitled card"}
          </div>
          <div className="text-xs text-muted">Drop on Canvas to place linked</div>
        </div>
      )}
    </div>
  );
}
