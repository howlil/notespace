import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TagFilterGroup } from "../../../platform/api/tag-api";
import { isCompleteFilterRule } from "../model/tag-database/tag-database";
import {
  getLibraryRevision,
  subscribeEntityEvents,
  subscribeLibraryChanges,
} from "../../../platform/api/library-invalidation";
import {
  listNotesPage,
  type ListNotesParams,
  type NoteCollectionScope,
  type NoteKind,
  type NotePlacedFilter,
  type NoteSortMode,
  type NoteSummary,
} from "../../../platform/api/note-api";

export type UseNoteCollectionOptions = {
  workspaceId?: string;
  initialPlaced?: NotePlacedFilter;
  initialKind?: NoteKind | "all";
  initialSort?: NoteSortMode;
  initialScope?: NoteCollectionScope;
  initialTagIds?: string[];
  selectedNoteId?: string | null;
  pageSize?: number;
  enabled?: boolean;
};

const EMPTY_RULE_FILTER: TagFilterGroup = { conjunction: "and", rules: [] };

function parseRuleFilter(json: string): TagFilterGroup | undefined {
  return json ? (JSON.parse(json) as TagFilterGroup) : undefined;
}

export function useNoteCollection({
  workspaceId,
  initialPlaced = "all",
  initialKind = "all",
  initialSort = "updated",
  initialScope = "all",
  initialTagIds = [],
  selectedNoteId: initialSelectedNoteId = null,
  pageSize = 40,
  enabled = true,
}: UseNoteCollectionOptions = {}) {
  const [query, setQuery] = useState("");
  const [placed, setPlaced] = useState<NotePlacedFilter>(initialPlaced);
  const [kind, setKind] = useState<NoteKind | "all">(initialKind);
  const [sort, setSort] = useState<NoteSortMode>(initialSort);
  const [scope, setScope] = useState<NoteCollectionScope>(initialScope);
  const [tagIds, setTagIds] = useState<string[]>(initialTagIds);
  const [ruleFilter, setRuleFilter] = useState<TagFilterGroup>(EMPTY_RULE_FILTER);
  // Only rules that can be evaluated reach the server; a half-filled rule leaves the list as is.
  const ruleFilterJson = useMemo(() => {
    const rules = ruleFilter.rules.filter(isCompleteFilterRule);
    return rules.length > 0 ? JSON.stringify({ conjunction: ruleFilter.conjunction, rules }) : "";
  }, [ruleFilter]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(initialSelectedNoteId);
  const [scopeWorkspaceId, setScopeWorkspaceId] = useState<string | undefined>(workspaceId);
  const [collectionState, setCollectionState] = useState<{
    notes: NoteSummary[];
    total: number;
    hasMore: boolean;
  }>({ notes: [], total: 0, hasMore: false });
  const { notes, total, hasMore } = collectionState;
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshRevision, setRefreshRevision] = useState(0);

  const generationRef = useRef(0);
  const lastLibraryRevisionRef = useRef(getLibraryRevision());

  useEffect(() => {
    setScopeWorkspaceId(workspaceId);
  }, [workspaceId]);

  useEffect(() => {
    if (!enabled) return undefined;
    lastLibraryRevisionRef.current = getLibraryRevision();

    const unsubscribeLibrary = subscribeLibraryChanges(() => {
      const nextRevision = getLibraryRevision();
      if (nextRevision === lastLibraryRevisionRef.current) return;
      lastLibraryRevisionRef.current = nextRevision;
      setRefreshRevision((value) => value + 1);
    });

    const unsubscribeEntity = subscribeEntityEvents((event) => {
      if (event.kind === "card-deleted") {
        setCollectionState((prev) => {
          const nextNotes = prev.notes.filter((item) => item.id !== event.noteId);
          if (nextNotes.length === prev.notes.length) return prev;
          return {
            ...prev,
            notes: nextNotes,
            total: Math.max(0, prev.total - (prev.notes.length - nextNotes.length)),
          };
        });
      } else if (event.kind === "card-renamed" || event.kind === "card-restored") {
        setRefreshRevision((value) => value + 1);
      }
    });

    return () => {
      unsubscribeLibrary();
      unsubscribeEntity();
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    const generation = ++generationRef.current;
    const trimmed = query.trim();
    const delay = trimmed ? 140 : 0;
    setStatus((prev) => (prev === "ready" ? prev : "loading"));
    setErrorMessage(null);

    const timer = window.setTimeout(() => {
      void listNotesPage({
        q: trimmed || undefined,
        placed,
        ...(kind !== "all" ? { kind } : {}),
        workspaceId: scopeWorkspaceId,
        sort,
        tagIds: tagIds.length ? tagIds : undefined,
        scope,
        selectedNoteId: selectedNoteId ?? undefined,
        filter: parseRuleFilter(ruleFilterJson),
        offset: 0,
        limit: pageSize,
      } as ListNotesParams)
        .then((page) => {
          if (generationRef.current !== generation) return;
          setCollectionState({
            notes: page.notes,
            total: page.total,
            hasMore: page.hasMore,
          });
          setStatus("ready");
        })
        .catch((error) => {
          if (generationRef.current !== generation) return;
          setStatus("error");
          setErrorMessage(error instanceof Error ? error.message : "Could not load Notes.");
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
    };
  }, [enabled, kind, pageSize, placed, query, refreshRevision, ruleFilterJson, scope, scopeWorkspaceId, selectedNoteId, sort, tagIds]);

  const loadMore = useCallback(async () => {
    if (!hasMore || loadingMore) return;
    const generation = generationRef.current;
    setLoadingMore(true);
    try {
      const page = await listNotesPage({
        q: query.trim() || undefined,
        placed,
        ...(kind !== "all" ? { kind } : {}),
        workspaceId: scopeWorkspaceId,
        sort,
        tagIds: tagIds.length ? tagIds : undefined,
        scope,
        selectedNoteId: selectedNoteId ?? undefined,
        filter: parseRuleFilter(ruleFilterJson),
        offset: notes.length,
        limit: pageSize,
      } as ListNotesParams);
      if (generationRef.current !== generation) return;
      setCollectionState((prev) => {
        const seen = new Set(prev.notes.map((item) => item.id));
        const nextNotes = [...prev.notes];
        for (const item of page.notes) {
          if (!seen.has(item.id)) nextNotes.push(item);
        }
        return {
          notes: nextNotes,
          total: page.total,
          hasMore: page.hasMore,
        };
      });
    } catch {
      // Retain existing list; user can retry load more.
    } finally {
      if (generationRef.current === generation) {
        setLoadingMore(false);
      }
    }
  }, [hasMore, kind, loadingMore, notes.length, pageSize, placed, query, ruleFilterJson, scope, scopeWorkspaceId, selectedNoteId, sort, tagIds]);

  const toggleTagId = useCallback((tagId: string) => {
    setTagIds((prev) => (prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId]));
  }, []);

  const refresh = useCallback(() => {
    setRefreshRevision((value) => value + 1);
  }, []);

  const resetFilters = useCallback(() => {
    setQuery("");
    setPlaced("all");
    setKind("all");
    setSort("updated");
    setScope("all");
    setTagIds([]);
    setRuleFilter(EMPTY_RULE_FILTER);
  }, []);

  return {
    query,
    setQuery,
    placed,
    setPlaced,
    kind,
    setKind,
    sort,
    setSort,
    scope,
    setScope,
    tagIds,
    setTagIds,
    toggleTagId,
    ruleFilter,
    setRuleFilter,
    activeRuleCount: ruleFilterJson ? (JSON.parse(ruleFilterJson) as TagFilterGroup).rules.length : 0,
    selectedNoteId,
    setSelectedNoteId,
    scopeWorkspaceId,
    setScopeWorkspaceId,
    notes,
    total,
    hasMore,
    status,
    loadingMore,
    errorMessage,
    loadMore,
    refresh,
    resetFilters,
  };
}
