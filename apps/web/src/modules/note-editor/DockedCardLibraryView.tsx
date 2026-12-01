import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { NoteSummary } from "../../platform/api/note-api";
import { listTags, type Tag } from "../../platform/api/tag-api";
import {
  AsyncStateView,
  Button,
  EmptyState,
  SearchInput,
  SegmentedControl,
  Skeleton,
  cn,
} from "../../shared/ui";
import { NoteCardPreview } from "./NoteCardPreview";
import { useNoteCollection } from "./use-note-collection";

export type DockedCardLibraryViewProps = {
  drawerWidth: number;
  activeWorkspaceId?: string;
  selectedNoteId: string | null;
  onOpenInSideCards: (noteId: string) => void;
  onPlaceNote: (noteId: string, options?: { clientPoint?: { x: number; y: number } }) => void;
  onFilterByTag?: (tagId: string) => void;
};

type ScopeMode = "related" | "all" | "unplaced";

export function DockedCardLibraryView({
  drawerWidth,
  activeWorkspaceId,
  selectedNoteId,
  onOpenInSideCards,
  onPlaceNote,
  onFilterByTag,
}: DockedCardLibraryViewProps) {
  const [scope, setScope] = useState<ScopeMode>(activeWorkspaceId ? "related" : "all");
  const [tags, setTags] = useState<Tag[]>([]);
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
    let mounted = true;
    void listTags()
      .then((loaded) => {
        if (mounted) setTags(loaded);
      })
      .catch(() => {
        // Non-fatal: tag filter chips stay hidden if tags fail to load.
      });
    return () => {
      mounted = false;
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
      collection.setScopeWorkspaceId(undefined);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkspaceId, scope]);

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
        onPlaceNote(note.id, { clientPoint: { x: upEvent.clientX, y: upEvent.clientY } });
        window.setTimeout(() => collection.refresh(), 250);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const scopeOptions = activeWorkspaceId
    ? [
      { value: "related" as const, label: "Related" },
      { value: "all" as const, label: "All" },
      { value: "unplaced" as const, label: "Unplaced" },
    ]
    : [
      { value: "all" as const, label: "All" },
      { value: "unplaced" as const, label: "Unplaced" },
    ];

  const twoColumns = drawerWidth >= 420;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-line/70 bg-surface px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-nav font-semibold text-ink">Cards</h2>
          <SegmentedControl
            aria-label="Filter library scope"
            variant="tabs"
            options={scopeOptions}
            value={scope}
            onChange={setScope}
          />
        </div>
        <SearchInput
          value={collection.query}
          onChange={(value) => collection.setQuery(value)}
          onClear={() => collection.setQuery("")}
          placeholder="Search cards…"
          aria-label="Search cards"
        />
        {tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1" aria-label="Filter by tag">
            {tags.map((tag) => {
              const active = collection.tagIds.includes(tag.id);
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
                    "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
                    active
                      ? "border-accent bg-tint text-accent"
                      : "border-line/80 bg-canvas text-muted hover:border-accent/50 hover:text-ink",
                  )}
                >
                  #{tag.name}
                </button>
              );
            })}
            {collection.tagIds.length > 0 && (
              <button
                type="button"
                onClick={() => collection.setTagIds([])}
                className="px-1.5 py-0.5 text-xs font-medium text-muted hover:text-ink"
              >
                Clear
              </button>
            )}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2 no-scrollbar">
        <AsyncStateView
          status={collection.status}
          loadingFallback={(
            <div className="grid gap-1.5" role="status" aria-live="polite" aria-label="Loading cards">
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
                collection.query.trim() || scope !== "all" || collection.tagIds.length > 0
                  ? "No matching cards."
                  : "No cards yet. Create a card in a workspace."
              }
            />
          ) : (
            <div className="space-y-2.5">
              <div className={twoColumns ? "grid grid-cols-2 gap-2" : "grid grid-cols-1 gap-1.5"}>
                {collection.notes.map((note) => (
                  <NoteCardPreview
                    key={note.id}
                    note={note}
                    layout={twoColumns ? "grid" : "compact"}
                    selected={selectedNoteId === note.id}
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
