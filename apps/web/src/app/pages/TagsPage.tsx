import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  Columns3,
  Copy,
  Download,
  ExternalLink,
  Filter,
  Kanban,
  LayoutGrid,
  LayoutTemplate,
  List,
  MapPin,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  SlidersHorizontal,
  Table2,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import type { NoteDocument } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import {
  BUILTIN_CARD_TEMPLATES,
  KANBAN_NONE_COLUMN,
  ROLLUP_AGGREGATIONS,
  SYSTEM_FILTER_FIELDS,
  TABLE_SUMMARY_MODES,
  TAG_DB_MEMBERSHIP_FILTER_FIELDS,
  TAG_OPTION_COLORS,
  TAG_PROPERTY_KINDS,
  TAG_SYSTEM_COLUMNS,
  TagPropertyValueCell,
  applyCardOrderToGroup,
  buildTagTree,
  coercePastedPropertyValue,
  collectTagDescendantIds,
  computeColumnSummary,
  computeUpdatedCardOrder,
  formatPropertyDisplayValue,
  groupCardsByKanbanColumn,
  isKanbanGroupKind,
  isValidTagParent,
  kanbanColumnsForProperty,
  kanbanOrderGroupKey,
  kanbanValueAfterMove,
  markdownToNoteDocument,
  moveCardInOrder,
  normalizeTagViewDisplayConfig,
  operatorNeedsValue,
  operatorsForField,
  parseClipboardGrid,
  resolveCardPropertyValue,
  NO_SELECTION,
  TITLE_FIELD,
  enterSelection,
  escapeSelection,
  extendSelection,
  extendSelectionTo,
  moveSelection,
  reconcileSelection,
  selectCell,
  selectRowRange,
  selectedAddresses,
  serializeSelectedCells,
  serializeTagTableCsv,
  serializeTagTableExcelXml,
  serializeTagTableTsv,
  type CardPropertyValue,
  type CellAddress,
  type Note,
  type NoteSummary,
  type RollupAggregation,
  type TableSummaryMode,
  type Tag,
  type TableGrid,
  type TableSelection,
  type TagDatabase,
  type TagFilterGroup,
  type TagFilterOperator,
  type TagProperty,
  type TagPropertyConfig,
  type TagPropertyKind,
  type TagPropertyOption,
  type TagSortRule,
  type TagSystemColumnId,
  type TagTreeNode,
  type TagView,
  type TagViewDisplayConfig,
  type TagViewKind,
} from "../../modules/note-editor";
import {
  AsyncStateView,
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  EmptyState,
  IconButton,
  Input,
  SearchInput,
  cn,
} from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { openNoteInSideCards } from "../shell/stores/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";
import { TagBulkActionBar } from "./tags/TagBulkActionBar";
import { TagGalleryView } from "./tags/TagGalleryView";
import { TagListView } from "./tags/TagListView";
import { TagTreeList, type TagRow } from "./tags/TagTreeList";

const TAG_DATABASE_PAGE_SIZE = 100;
const FILTER_DEBOUNCE_MS = 300;
const TAG_DB_CACHE_STALE_MS = 10_000;

const CARD_KIND_FILTER_OPTIONS = [
  { value: "note", label: "Note" },
  { value: "journal", label: "Journal" },
  { value: "source", label: "Source" },
  { value: "highlight", label: "Highlight" },
] as const;

type TagDatabaseQuery = {
  limit?: number;
  offset?: number;
  includeDescendants?: boolean;
  filter?: TagFilterGroup;
  sort?: TagSortRule[];
};

type TagsPageProps = {
  initialTagId?: string;
  listTags: () => Promise<Tag[]>;
  createTag: (name: string, parentId?: string | null) => Promise<Tag>;
  renameTag: (tagId: string, name: string) => Promise<Tag>;
  updateTag: (
    tagId: string,
    patch: { name?: string; parentId?: string | null; defaultTemplateId?: string | null },
  ) => Promise<Tag>;
  deleteTag: (tagId: string) => Promise<void>;
  getTagDatabase: (tagId: string, options?: TagDatabaseQuery) => Promise<TagDatabase>;
  batchUpdateNoteTags: (noteIds: string[], addTagIds: string[], removeTagIds: string[]) => Promise<void>;
  batchUpdateTagPropertyValues: (
    tagId: string,
    input: { noteIds: string[]; propertyId: string; value: unknown },
  ) => Promise<void>;
  batchTrashNotes: (noteIds: string[]) => Promise<void>;
  createTagProperty: (
    tagId: string,
    input: { name: string; kind: TagPropertyKind; options?: TagPropertyOption[]; config?: TagPropertyConfig },
  ) => Promise<TagProperty>;
  updateTagProperty: (
    tagId: string,
    propId: string,
    patch: {
      name?: string;
      kind?: TagPropertyKind;
      options?: TagPropertyOption[];
      config?: TagPropertyConfig;
      sortOrder?: number;
    },
  ) => Promise<TagProperty>;
  deleteTagProperty: (tagId: string, propId: string) => Promise<void>;
  createTagView: (
    tagId: string,
    input: { name: string; kind: TagViewKind; groupByPropertyId?: string; displayConfig?: TagViewDisplayConfig },
  ) => Promise<TagView>;
  updateTagView: (
    tagId: string,
    viewId: string,
    patch: {
      name?: string;
      kind?: TagViewKind;
      groupByPropertyId?: string;
      filter?: TagFilterGroup;
      sort?: TagSortRule[];
      hiddenColumns?: string[];
      cardOrder?: Record<string, string[]>;
      displayConfig?: TagViewDisplayConfig;
      sortOrder?: number;
    },
  ) => Promise<TagView>;
  deleteTagView: (tagId: string, viewId: string) => Promise<void>;
  putCardPropertyValue: (
    noteId: string,
    propId: string,
    value: unknown,
  ) => Promise<CardPropertyValue>;
  createNoteWithTitle: (title: string, initialDocument?: NoteDocument) => Promise<Note>;
  assignNoteTag: (noteId: string, tagId: string) => Promise<void>;
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
};

function buildTemplateNoteDocument(
  title: string,
  templateMarkdown?: string,
): NoteDocument | undefined {
  const tpl = templateMarkdown?.trim() ?? "";
  if (!tpl) return undefined;
  const trimmed = title.trim();
  const md = trimmed
    ? `# ${trimmed}\n\n${tpl.replace(/^#\s+[^\n]*\n?/, "").trimStart()}`
    : tpl;
  return markdownToNoteDocument(md);
}

function optionColorClasses(colorId: string): string {
  const found = TAG_OPTION_COLORS.find((c) => c.id === colorId) ?? TAG_OPTION_COLORS[0];
  return `${found.bg} ${found.text} border-line`;
}

function queryKeyOf(query: TagDatabaseQuery): string {
  return JSON.stringify([query.includeDescendants ?? false, query.filter ?? null, query.sort ?? []]);
}

function downloadFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function TagsPage({
  initialTagId,
  listTags,
  createTag,
  renameTag,
  updateTag,
  deleteTag,
  getTagDatabase,
  batchUpdateNoteTags,
  batchUpdateTagPropertyValues,
  batchTrashNotes,
  createTagProperty,
  updateTagProperty,
  deleteTagProperty,
  createTagView,
  updateTagView,
  deleteTagView,
  putCardPropertyValue,
  createNoteWithTitle,
  assignNoteTag,
  loadWorkspaces,
}: TagsPageProps) {
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagId, setSelectedTagId] = useState<string | null>(initialTagId ?? null);
  const [tagQuery, setTagQuery] = useState("");
  const [newTagName, setNewTagName] = useState("");
  const [showNewTagInput, setShowNewTagInput] = useState(false);
  const [creatingTag, setCreatingTag] = useState(false);

  const [database, setDatabase] = useState<TagDatabase | null>(null);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [loadingTags, setLoadingTags] = useState(true);
  const [loadingDb, setLoadingDb] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openMenu, setOpenMenu] = useState<
    "filter" | "sort" | "columns" | "display" | "export" | "addView" | "addProp" | null
  >(null);
  const [mobileTagsOpen, setMobileTagsOpen] = useState(false);
  const [editingViewId, setEditingViewId] = useState<string | null>(null);
  const [editingViewName, setEditingViewName] = useState("");

  const [newPropName, setNewPropName] = useState("");
  const [newPropKind, setNewPropKind] = useState<TagPropertyKind>("text");
  const [newPropConfig, setNewPropConfig] = useState<TagPropertyConfig>({});
  const [configuringProp, setConfiguringProp] = useState<TagProperty | null>(null);
  const [configuringPropConfig, setConfiguringPropConfig] = useState<TagPropertyConfig>({});
  const [editingPropId, setEditingPropId] = useState<string | null>(null);
  const [editingPropName, setEditingPropName] = useState("");

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [creatingCard, setCreatingCard] = useState(false);
  const [collapsedTableGroups, setCollapsedTableGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [colWidthDrafts, setColWidthDrafts] = useState<Record<string, number>>({});
  const [newCardTitle, setNewCardTitle] = useState("");
  const [kanbanDraftByCol, setKanbanDraftByCol] = useState<Record<string, string>>({});
  const [newOptionLabel, setNewOptionLabel] = useState("");
  const [addingOption, setAddingOption] = useState(false);
  const [openKanbanOptionId, setOpenKanbanOptionId] = useState<string | null>(null);
  const [editingOptionId, setEditingOptionId] = useState<string | null>(null);
  const [editingOptionLabel, setEditingOptionLabel] = useState("");
  const [deletingKanbanOption, setDeletingKanbanOption] = useState<TagPropertyOption | null>(null);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [dragOverColId, setDragOverColId] = useState<string | null>(null);
  const [draggingFromColId, setDraggingFromColId] = useState<string | null>(null);
  const [collapsedTagIds, setCollapsedTagIds] = useState<ReadonlySet<string>>(() => new Set());
  const [includeSubtags, setIncludeSubtags] = useState(false);
  const [selectedNoteIds, setSelectedNoteIds] = useState<ReadonlySet<string>>(() => new Set());
  const [cellSelection, setCellSelection] = useState<TableSelection>(NO_SELECTION);
  const rowAnchorRef = useRef<{ anchorId: string; activeId: string } | null>(null);
  const gridRef = useRef<HTMLTableElement | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [refetching, setRefetching] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState<{
    scope: string;
    filter?: TagFilterGroup;
    sort: TagSortRule[];
  }>({ scope: "", sort: [] });
  const appliedQueryRef = useRef<TagDatabaseQuery>({});
  const loadSeqRef = useRef(0);
  const loadedTagIdRef = useRef<string | null>(null);
  const queryScopeRef = useRef("");
  const initialTagIdRef = useRef(initialTagId);
  initialTagIdRef.current = initialTagId;
  const selectedTagIdRef = useRef(selectedTagId);
  selectedTagIdRef.current = selectedTagId;
  const tagsCountRef = useRef(0);
  tagsCountRef.current = tags.length;
  const dbCacheRef = useRef<Map<string, { db: TagDatabase; cachedAt: number }>>(new Map());
  const lastQueryByTagRef = useRef<Map<string, { viewId: string | null; query: TagDatabaseQuery }>>(new Map());
  const inFlightDbRef = useRef<Map<string, Promise<TagDatabase>>>(new Map());
  const [placingNotes, setPlacingNotes] = useState<Array<{ id: string; title: string }>>([]);
  const [deletingTag, setDeletingTag] = useState<Tag | null>(null);
  const [deletingProperty, setDeletingProperty] = useState<TagProperty | null>(null);

  useEffect(() => {
    let active = true;
    void loadWorkspaces()
      .then((items) => { if (active) setWorkspaces(items); })
      .catch(() => { if (active) setWorkspaces([]); });
    return () => { active = false; };
  }, [loadWorkspaces]);

  const workspaceTitleById = useMemo(
    () => new Map(workspaces.map((ws) => [ws.id, ws.title])),
    [workspaces],
  );

  const [filterDraft, setFilterDraft] = useState<TagFilterGroup | null>(null);
  const filterDebounceRef = useRef<number | null>(null);

  const clearFilterDebounce = useCallback(() => {
    if (filterDebounceRef.current !== null) {
      window.clearTimeout(filterDebounceRef.current);
      filterDebounceRef.current = null;
    }
  }, []);

  useEffect(() => clearFilterDebounce, [clearFilterDebounce]);

  useEffect(() => {
    clearFilterDebounce();
    setFilterDraft(null);
    setOpenKanbanOptionId(null);
    setEditingOptionId(null);
  }, [activeViewId, clearFilterDebounce, selectedTagId]);

  useEffect(() => {
    if (!openMenu && !openKanbanOptionId) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpenMenu(null);
        setOpenKanbanOptionId(null);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-tag-popover-root]")) {
        return;
      }
      setOpenMenu(null);
      setOpenKanbanOptionId(null);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [openKanbanOptionId, openMenu]);

  const fetchTagDatabaseDedup = useCallback(
    (tagId: string, query: TagDatabaseQuery, opts?: { bypassInFlight?: boolean }) => {
      const cacheKey = `${tagId}|${queryKeyOf(query)}`;
      if (!opts?.bypassInFlight) {
        const existing = inFlightDbRef.current.get(cacheKey);
        if (existing) return existing;
      }
      const promise = getTagDatabase(tagId, {
        ...query,
        offset: 0,
        limit: TAG_DATABASE_PAGE_SIZE,
      })
        .then((db) => {
          dbCacheRef.current.set(cacheKey, { db, cachedAt: Date.now() });
          return db;
        })
        .finally(() => {
          if (inFlightDbRef.current.get(cacheKey) === promise) {
            inFlightDbRef.current.delete(cacheKey);
          }
        });
      inFlightDbRef.current.set(cacheKey, promise);
      return promise;
    },
    [getTagDatabase],
  );

  const prefetchTag = useCallback(
    (tagId: string) => {
      if (tagId === selectedTagIdRef.current) return;
      const saved = lastQueryByTagRef.current.get(tagId);
      const query = saved?.query ?? { includeDescendants: false };
      const cacheKey = `${tagId}|${queryKeyOf(query)}`;
      const cached = dbCacheRef.current.get(cacheKey);
      if (cached && Date.now() - cached.cachedAt < TAG_DB_CACHE_STALE_MS) return;
      void fetchTagDatabaseDedup(tagId, query).catch(() => {
        // Silent prefetch failure; real selection handles error reporting.
      });
    },
    [fetchTagDatabaseDedup],
  );

  const refreshTags = useCallback(async (preferredId?: string | null) => {
    if (tagsCountRef.current === 0) setLoadingTags(true);
    setError(null);
    try {
      const list = await listTags();
      setTags(list);
      setSelectedTagId((prev) => {
        const candidate = preferredId ?? prev ?? initialTagIdRef.current ?? null;
        if (candidate && list.some((t) => t.id === candidate)) return candidate;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tags");
    } finally {
      setLoadingTags(false);
    }
  }, [listTags]);

  const refreshDatabase = useCallback(
    async (
      tagId: string,
      opts?: { fresh?: boolean; silent?: boolean; query?: TagDatabaseQuery; bypassInFlight?: boolean },
    ) => {
      const fresh = opts?.fresh === true;
      const silent = opts?.silent === true;
      const seq = ++loadSeqRef.current;
      const query = opts?.query ?? (fresh ? { includeDescendants: false } : appliedQueryRef.current);
      if (fresh) {
        appliedQueryRef.current = query;
        if (!silent) {
          setLoadingDb(true);
          setError(null);
        }
      } else if (!silent) {
        setRefetching(true);
      }
      try {
        const db = await fetchTagDatabaseDedup(tagId, query, {
          bypassInFlight: opts?.bypassInFlight ?? !fresh,
        });
        if (seq !== loadSeqRef.current) return;
        setDatabase((prev) => {
          if (fresh || !prev || prev.tag.id !== db.tag.id) return db;
          // Views are patched locally (filter, sort, card order); keep them authoritative.
          return {
            ...prev,
            tag: db.tag,
            properties: db.properties,
            cards: db.cards,
            values: db.values,
            totalCards: db.totalCards,
            hasMore: db.hasMore,
          };
        });
        setActiveViewId((prev) => {
          if (prev && db.views.some((v) => v.id === prev)) return prev;
          const savedViewId = lastQueryByTagRef.current.get(tagId)?.viewId;
          if (savedViewId && db.views.some((v) => v.id === savedViewId)) return savedViewId;
          return db.views[0]?.id ?? null;
        });
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        const message = err instanceof Error ? err.message : "Failed to load tag database";
        if (fresh && !silent) setError(message);
        else if (!silent) showToast({ kind: "error", message });
      } finally {
        if (seq === loadSeqRef.current) {
          setLoadingDb(false);
          setRefetching(false);
        }
      }
    },
    [fetchTagDatabaseDedup, showToast],
  );

  const handleLoadMoreCards = useCallback(async () => {
    if (!database || !database.hasMore || loadingMore) return;
    const seq = loadSeqRef.current;
    setLoadingMore(true);
    try {
      const page = await getTagDatabase(database.tag.id, {
        ...appliedQueryRef.current,
        offset: database.cards.length,
        limit: TAG_DATABASE_PAGE_SIZE,
      });
      if (seq !== loadSeqRef.current) return;
      setDatabase((prev) => {
        if (!prev || prev.tag.id !== database.tag.id) return prev;
        const seenCards = new Set(prev.cards.map((c) => c.id));
        const nextCards = [...prev.cards];
        for (const card of page.cards) {
          if (!seenCards.has(card.id)) {
            seenCards.add(card.id);
            nextCards.push(card);
          }
        }
        const valueMap = new Map<string, CardPropertyValue>();
        for (const val of prev.values) valueMap.set(`${val.noteId}:${val.propertyId}`, val);
        for (const val of page.values) valueMap.set(`${val.noteId}:${val.propertyId}`, val);
        return {
          ...prev,
          cards: nextCards,
          values: Array.from(valueMap.values()),
          totalCards: page.totalCards ?? prev.totalCards ?? nextCards.length,
          hasMore: Boolean(page.hasMore),
        };
      });
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to load more cards",
      });
    } finally {
      setLoadingMore(false);
    }
  }, [database, getTagDatabase, loadingMore, showToast]);

  useEffect(() => {
    void refreshTags();
  }, [refreshTags]);

  useEffect(() => {
    if (!initialTagId || initialTagId === selectedTagIdRef.current) return;
    if (tags.length > 0 && !tags.some((t) => t.id === initialTagId)) return;
    setSelectedTagId(initialTagId);
  }, [initialTagId, tags]);

  useEffect(() => {
    if (!database) return;
    const cacheKey = `${database.tag.id}|${queryKeyOf(appliedQueryRef.current)}`;
    const existing = dbCacheRef.current.get(cacheKey);
    dbCacheRef.current.set(cacheKey, {
      db: database,
      cachedAt: existing?.db === database ? existing.cachedAt : Date.now(),
    });
  }, [database]);

  useEffect(() => {
    if (!selectedTagId) {
      loadedTagIdRef.current = null;
      setDatabase(null);
      setActiveViewId(null);
      return;
    }
    loadedTagIdRef.current = selectedTagId;
    setSelectedNoteIds(new Set());
    const saved = lastQueryByTagRef.current.get(selectedTagId);
    const initialQuery = saved?.query ?? { includeDescendants: false };
    setIncludeSubtags(Boolean(initialQuery.includeDescendants));
    appliedQueryRef.current = initialQuery;
    const cacheKey = `${selectedTagId}|${queryKeyOf(initialQuery)}`;
    const cached = dbCacheRef.current.get(cacheKey);
    if (cached) {
      loadSeqRef.current += 1;
      setError(null);
      setLoadingDb(false);
      setRefetching(false);
      setDatabase(cached.db);
      setActiveViewId((prev) => {
        if (saved?.viewId && cached.db.views.some((v) => v.id === saved.viewId)) return saved.viewId;
        if (prev && cached.db.views.some((v) => v.id === prev)) return prev;
        return cached.db.views[0]?.id ?? null;
      });
      if (Date.now() - cached.cachedAt >= TAG_DB_CACHE_STALE_MS) {
        void refreshDatabase(selectedTagId, { fresh: true, silent: true, query: initialQuery });
      }
      return;
    }
    void refreshDatabase(selectedTagId, { fresh: true, query: initialQuery });
  }, [refreshDatabase, selectedTagId]);

  const selectTag = useCallback((tagId: string) => {
    if (tagId === selectedTagIdRef.current) {
      setMobileTagsOpen(false);
      return;
    }
    setSelectedTagId(tagId);
    setOpenMenu(null);
    setOpenKanbanOptionId(null);
    setMobileTagsOpen(false);
    void navigate({ to: "/tags" as "/", search: { tagId } as Record<string, unknown> });
  }, [navigate]);

  const tagTree = useMemo(() => buildTagTree(tags), [tags]);

  const tagPathById = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: TagTreeNode[], prefix: string) => {
      for (const node of nodes) {
        const path = prefix ? `${prefix} / ${node.tag.name}` : node.tag.name;
        map.set(node.tag.id, path);
        walk(node.children, path);
      }
    };
    walk(tagTree, "");
    return map;
  }, [tagTree]);

  const visibleTagRows = useMemo(() => {
    const q = tagQuery.trim().toLowerCase();
    const rows: TagRow[] = [];
    const matches = (node: TagTreeNode): boolean =>
      node.tag.name.toLowerCase().includes(q) || node.children.some(matches);
    const walk = (nodes: TagTreeNode[]) => {
      for (const node of nodes) {
        if (q && !matches(node)) continue;
        const hasChildren = node.children.length > 0;
        const expanded = q ? true : !collapsedTagIds.has(node.tag.id);
        rows.push({ tag: node.tag, depth: node.depth, hasChildren, expanded });
        if (hasChildren && expanded) walk(node.children);
      }
    };
    walk(tagTree);
    return rows;
  }, [collapsedTagIds, tagQuery, tagTree]);

  const selectedTagHasSubtags = useMemo(
    () => (selectedTagId ? collectTagDescendantIds(tags, selectedTagId).length > 0 : false),
    [selectedTagId, tags],
  );

  const moveTargetsFor = useCallback(
    (tag: Tag) =>
      tags
        .filter((t) => t.id !== tag.parentId && isValidTagParent(tags, tag.id, t.id))
        .map((t) => ({ id: t.id, label: tagPathById.get(t.id) ?? t.name }))
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" })),
    [tagPathById, tags],
  );

  const tagOptions = useMemo(
    () => tags.map((t) => ({ id: t.id, label: tagPathById.get(t.id) ?? t.name })),
    [tagPathById, tags],
  );

  const activeView = useMemo(() => {
    if (!database) return null;
    return database.views.find((v) => v.id === activeViewId) ?? database.views[0] ?? null;
  }, [activeViewId, database]);

  const propertiesById = useMemo(() => {
    const map = new Map<string, TagProperty>();
    for (const p of database?.properties ?? []) {
      map.set(p.id, p);
    }
    return map;
  }, [database]);

  const cardTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of database?.cards ?? []) {
      map.set(c.id, c.label || "Untitled");
    }
    return map;
  }, [database]);

  const valuesByCardId = useMemo(() => {
    const outer = new Map<string, Map<string, unknown>>();
    if (!database) return outer;
    for (const row of database.values) {
      let inner = outer.get(row.noteId);
      if (!inner) {
        inner = new Map<string, unknown>();
        outer.set(row.noteId, inner);
      }
      inner.set(row.propertyId, row.value);
    }
    return outer;
  }, [database]);

  const visibleProperties = useMemo(() => {
    if (!database) return [];
    const hiddenSet = new Set(activeView?.hiddenColumns ?? []);
    return database.properties.filter((p) => !hiddenSet.has(p.id));
  }, [activeView, database]);

  const groupableProperties = useMemo(
    () => (database?.properties ?? []).filter((p) => isKanbanGroupKind(p.kind)),
    [database],
  );

  const kanbanGroupProperty = useMemo(() => {
    if (!database) return null;
    if (activeView?.groupByPropertyId) {
      const found = groupableProperties.find((p) => p.id === activeView.groupByPropertyId);
      if (found) return found;
    }
    return groupableProperties[0] ?? null;
  }, [activeView, database, groupableProperties]);

  const tableGroupProperty = useMemo(() => {
    if (!database || activeView?.kind !== "table" || !activeView.groupByPropertyId) return null;
    return groupableProperties.find((p) => p.id === activeView.groupByPropertyId) ?? null;
  }, [activeView, database, groupableProperties]);

  const displayConfig = useMemo(
    () => normalizeTagViewDisplayConfig(activeView?.displayConfig),
    [activeView?.displayConfig],
  );

  const relationProperties = useMemo(
    () => (database?.properties ?? []).filter((p) => p.kind === "relation"),
    [database],
  );

  const cardDisplayProperties = useMemo(() => {
    if (!database) return [];
    if (displayConfig.visibleCardProperties.length === 0) {
      return database.properties.slice(0, 3);
    }
    const wanted = new Set(displayConfig.visibleCardProperties);
    return database.properties.filter((p) => wanted.has(p.id));
  }, [database, displayConfig.visibleCardProperties]);

  const activeDefaultTemplate = useMemo(() => {
    const id = database?.tag.defaultTemplateId?.trim();
    if (!id) return null;
    return BUILTIN_CARD_TEMPLATES.find((t) => t.id === id) ?? null;
  }, [database?.tag.defaultTemplateId]);

  const effectiveFilter = useMemo<TagFilterGroup>(
    () => filterDraft ?? activeView?.filter ?? { conjunction: "and", rules: [] },
    [activeView?.filter, filterDraft],
  );

  // Rules still awaiting a value are not sent to the server (they would only produce 400s).
  const serverQueryFilter = useMemo<TagFilterGroup | undefined>(() => {
    const rules = effectiveFilter.rules.filter(
      (r) => !operatorNeedsValue(r.operator) || (r.value ?? "").trim() !== "",
    );
    return rules.length > 0 ? { conjunction: effectiveFilter.conjunction, rules } : undefined;
  }, [effectiveFilter]);

  const dbTagId = database?.tag.id ?? null;
  const activeViewKey = activeView?.id ?? null;
  const activeViewSort = activeView?.sort;
  const queryScope = dbTagId && activeViewKey ? `${dbTagId}:${activeViewKey}` : "";

  // Debounce filter/sort edits; switching tag/view applies immediately.
  useEffect(() => {
    if (!queryScope) return undefined;
    const next = { scope: queryScope, filter: serverQueryFilter, sort: activeViewSort ?? [] };
    if (queryScopeRef.current !== queryScope) {
      queryScopeRef.current = queryScope;
      setDebouncedQuery(next);
      return undefined;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(next), FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [activeViewSort, queryScope, serverQueryFilter]);

  // Server-side filter/sort/descendants: refetch the first page when the effective query changes.
  useEffect(() => {
    if (!selectedTagId || dbTagId !== selectedTagId || loadedTagIdRef.current !== selectedTagId) return;
    if (!queryScope || debouncedQuery.scope !== queryScope) return;
    const next: TagDatabaseQuery = {
      includeDescendants: includeSubtags,
      filter: debouncedQuery.filter,
      sort: debouncedQuery.sort,
    };
    lastQueryByTagRef.current.set(selectedTagId, { viewId: activeViewKey, query: next });
    if (queryKeyOf(next) === queryKeyOf(appliedQueryRef.current)) return;
    appliedQueryRef.current = next;
    void refreshDatabase(selectedTagId, { query: next, bypassInFlight: true });
  }, [activeViewKey, dbTagId, debouncedQuery, includeSubtags, queryScope, refreshDatabase, selectedTagId]);

  // The server already filtered and sorted the full set; the page renders it as-is.
  const displayedCards = useMemo(() => database?.cards ?? [], [database]);

  // Cells and rows are addressed by card and property id; this order only resolves ranges.
  const tableGrid = useMemo<TableGrid>(
    () => ({
      rowIds: displayedCards.map((card) => card.id),
      fieldIds: [TITLE_FIELD, ...visibleProperties.map((prop) => prop.id)],
    }),
    [displayedCards, visibleProperties],
  );

  useEffect(() => {
    setCellSelection((prev) => {
      const next = reconcileSelection(tableGrid, prev);
      return next === prev ? prev : next;
    });
  }, [tableGrid]);

  const activeCell = cellSelection.kind === "cells" ? cellSelection.active : null;
  useEffect(() => {
    if (!activeCell) return;
    const cells = gridRef.current?.querySelectorAll<HTMLElement>("[data-cell-row]") ?? [];
    for (const cell of cells) {
      if (cell.dataset.cellRow === activeCell.rowId && cell.dataset.cellField === activeCell.fieldId) {
        cell.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
    }
  }, [activeCell]);

  const hasActiveSort = (activeView?.sort?.length ?? 0) > 0;

  const kanbanColumns = useMemo(
    () => (kanbanGroupProperty ? kanbanColumnsForProperty(kanbanGroupProperty) : []),
    [kanbanGroupProperty],
  );

  const kanbanColumnCards = useMemo(() => {
    const result = new Map<string, NoteSummary[]>();
    if (!kanbanGroupProperty) return result;
    const grouped = groupCardsByKanbanColumn(
      displayedCards,
      kanbanGroupProperty,
      valuesByCardId,
      kanbanGroupProperty.id,
    );
    for (const [columnId, cards] of grouped) {
      result.set(
        columnId,
        hasActiveSort
          ? cards
          : applyCardOrderToGroup(
              cards,
              activeView?.cardOrder?.[kanbanOrderGroupKey(kanbanGroupProperty.id, columnId)],
            ),
      );
    }
    return result;
  }, [activeView?.cardOrder, displayedCards, hasActiveSort, kanbanGroupProperty, valuesByCardId]);

  // Drop selections for cards that are no longer loaded (filter change, trash, untag).
  useEffect(() => {
    setSelectedNoteIds((prev) => {
      if (prev.size === 0) return prev;
      const loaded = new Set(displayedCards.map((c) => c.id));
      const next = new Set([...prev].filter((id) => loaded.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [displayedCards]);
  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTagName.trim().replace(/^#/, "");
    if (!trimmed) return;
    setCreatingTag(true);
    try {
      const created = await createTag(trimmed);
      setNewTagName("");
      await refreshTags(created.id);
      selectTag(created.id);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to create tag",
      });
    } finally {
      setCreatingTag(false);
    }
  };

  const handleCreateSubtag = async (parentId: string, name: string) => {
    setCreatingTag(true);
    try {
      const created = await createTag(name, parentId);
      setCollapsedTagIds((prev) => {
        const next = new Set(prev);
        next.delete(parentId);
        return next;
      });
      await refreshTags(created.id);
      selectTag(created.id);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to create subtag",
      });
    } finally {
      setCreatingTag(false);
    }
  };

  const toggleTagCollapsed = (tagId: string) => {
    setCollapsedTagIds((prev) => {
      const next = new Set(prev);
      if (next.has(tagId)) next.delete(tagId);
      else next.add(tagId);
      return next;
    });
  };

  const handleMoveTag = async (tag: Tag, parentId: string | null) => {
    if ((tag.parentId ?? null) === parentId) return;
    if (!isValidTagParent(tags, tag.id, parentId)) {
      showToast({ kind: "error", message: "A tag cannot be moved under itself or its own subtags." });
      return;
    }
    try {
      const saved = await updateTag(tag.id, { parentId });
      const updated: Tag = { ...saved, parentId: saved.parentId ?? null };
      setTags((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setDatabase((prev) => (prev && prev.tag.id === updated.id ? { ...prev, tag: updated } : prev));
      if (parentId) {
        setCollapsedTagIds((prev) => {
          const next = new Set(prev);
          next.delete(parentId);
          return next;
        });
      }
      if (includeSubtags && selectedTagId) void refreshDatabase(selectedTagId);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to move tag",
      });
    }
  };

  const handleRenameTag = async (tagId: string, name: string) => {
    try {
      const updated = await renameTag(tagId, name);
      setTags((prev) => prev.map((t) => (t.id === tagId ? updated : t)));
      if (database && database.tag.id === tagId) {
        setDatabase({ ...database, tag: updated });
      }
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to rename tag",
      });
    }
  };

  const handleConfirmDeleteTag = async () => {
    if (!deletingTag) return;
    const tag = deletingTag;
    setDeletingTag(null);
    try {
      await deleteTag(tag.id);
      const remaining = tags.filter((t) => t.id !== tag.id);
      setTags(remaining);
      if (selectedTagId === tag.id) {
        const nextId = remaining[0]?.id ?? null;
        setSelectedTagId(nextId);
        void navigate({
          to: "/tags" as "/",
          search: (nextId ? { tagId: nextId } : {}) as Record<string, unknown>,
        });
      }
      showToast({ kind: "success", message: `Deleted #${tag.name}` });
      // Resync: the server decides how a deleted parent's subtags are re-parented.
      void listTags().then(setTags).catch(() => undefined);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to delete tag",
      });
    }
  };

  const patchViewById = async (
    targetTagId: string,
    targetViewId: string,
    patch: Partial<{
      name: string;
      kind: TagViewKind;
      groupByPropertyId: string;
      filter: TagFilterGroup;
      sort: TagSortRule[];
      hiddenColumns: string[];
      cardOrder: Record<string, string[]>;
      displayConfig: TagViewDisplayConfig;
      sortOrder: number;
    }>,
  ) => {
    try {
      const updated = await updateTagView(targetTagId, targetViewId, patch);
      setDatabase((prev) =>
        prev && prev.tag.id === targetTagId
          ? { ...prev, views: prev.views.map((v) => (v.id === updated.id ? updated : v)) }
          : prev,
      );
      if (patch.filter !== undefined) {
        setFilterDraft((current) => (current === patch.filter ? null : current));
      }
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to update view",
      });
    }
  };

  const patchActiveView = async (
    patch: Partial<{
      name: string;
      kind: TagViewKind;
      groupByPropertyId: string;
      filter: TagFilterGroup;
      sort: TagSortRule[];
      hiddenColumns: string[];
      cardOrder: Record<string, string[]>;
      displayConfig: TagViewDisplayConfig;
      sortOrder: number;
    }>,
  ) => {
    if (!database || !activeView) return;
    if (patch.filter !== undefined) {
      clearFilterDebounce();
      setFilterDraft(patch.filter);
    }
    await patchViewById(database.tag.id, activeView.id, patch);
  };

  const patchDisplayConfig = (patch: Partial<TagViewDisplayConfig>) => {
    const next: TagViewDisplayConfig = {
      ...displayConfig,
      ...patch,
    };
    void patchActiveView({ displayConfig: next });
  };

  const handleUpdateDefaultTemplate = async (templateId: string | null) => {
    if (!database) return;
    try {
      const updated = await updateTag(database.tag.id, { defaultTemplateId: templateId });
      setTags((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setDatabase((prev) => (prev ? { ...prev, tag: updated } : prev));
      showToast({
        kind: "success",
        message: templateId ? "Default card template saved" : "Default card template cleared",
      });
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to update default template",
      });
    }
  };

  const handleStartColumnResize = (colKey: string, initialWidth: number, startClientX: number) => {
    let latestWidth = initialWidth;
    const onMove = (event: PointerEvent) => {
      latestWidth = Math.max(110, Math.min(560, Math.round(initialWidth + (event.clientX - startClientX))));
      setColWidthDrafts((prev) => ({ ...prev, [colKey]: latestWidth }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setColWidthDrafts((prev) => {
        const next = { ...prev };
        delete next[colKey];
        return next;
      });
      patchDisplayConfig({
        columnWidths: {
          ...displayConfig.columnWidths,
          [colKey]: latestWidth,
        },
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const resolveCardValue = useCallback(
    (card: NoteSummary, prop: TagProperty): unknown => {
      if (!database) return null;
      return resolveCardPropertyValue(card, prop, database.properties, valuesByCardId, cardTitleById);
    },
    [cardTitleById, database, valuesByCardId],
  );

  const scheduleFilterPatch = (nextFilter: TagFilterGroup) => {
    if (!database || !activeView) return;
    const targetTagId = database.tag.id;
    const targetViewId = activeView.id;
    setFilterDraft(nextFilter);
    clearFilterDebounce();
    filterDebounceRef.current = window.setTimeout(() => {
      filterDebounceRef.current = null;
      void patchViewById(targetTagId, targetViewId, { filter: nextFilter });
    }, FILTER_DEBOUNCE_MS);
  };

  const handleCreateView = async (kind: TagViewKind) => {
    if (!database) return;
    setOpenMenu(null);
    const nameMap: Record<TagViewKind, string> = {
      table: "Table",
      kanban: "Kanban",
      gallery: "Gallery",
      list: "List",
    };
    try {
      const created = await createTagView(database.tag.id, {
        name: nameMap[kind],
        kind,
        groupByPropertyId: kind === "kanban" ? groupableProperties[0]?.id : undefined,
      });
      setDatabase((prev) => (prev ? { ...prev, views: [...prev.views, created] } : prev));
      setActiveViewId(created.id);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to create view",
      });
    }
  };

  const handleDeleteView = async (view: TagView) => {
    if (!database || database.views.length <= 1) return;
    try {
      await deleteTagView(database.tag.id, view.id);
      const nextViews = database.views.filter((v) => v.id !== view.id);
      setDatabase({ ...database, views: nextViews });
      if (activeViewId === view.id) {
        setActiveViewId(nextViews[0]?.id ?? null);
      }
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to delete view",
      });
    }
  };

  const handleCreateProperty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!database) return;
    const trimmed = newPropName.trim();
    if (!trimmed) return;
    try {
      const defaultOptions: TagPropertyOption[] =
        newPropKind === "select" || newPropKind === "multi_select"
          ? [
              { id: "opt_1", label: "To Do", color: "neutral" },
              { id: "opt_2", label: "In Progress", color: "blue" },
              { id: "opt_3", label: "Done", color: "green" },
            ]
          : [];
      const config: TagPropertyConfig | undefined =
        newPropKind === "rollup"
          ? {
              relationPropertyId: newPropConfig.relationPropertyId || relationProperties[0]?.id || "",
              targetPropertyId: newPropConfig.targetPropertyId || "title",
              aggregation: newPropConfig.aggregation || "count",
            }
          : newPropKind === "formula"
            ? { expression: newPropConfig.expression ?? "" }
            : undefined;
      const created = await createTagProperty(database.tag.id, {
        name: trimmed,
        kind: newPropKind,
        options: defaultOptions,
        config,
      });
      setDatabase((prev) =>
        prev ? { ...prev, properties: [...prev.properties, created] } : prev,
      );
      setNewPropName("");
      setNewPropConfig({});
      setOpenMenu(null);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to add property",
      });
    }
  };

  const handleSavePropertyConfig = async () => {
    if (!database || !configuringProp) return;
    try {
      const updated = await updateTagProperty(database.tag.id, configuringProp.id, {
        config: configuringPropConfig,
      });
      setDatabase((prev) =>
        prev
          ? { ...prev, properties: prev.properties.map((p) => (p.id === updated.id ? updated : p)) }
          : prev,
      );
      setConfiguringProp(null);
      showToast({ kind: "success", message: `Updated ${updated.name}` });
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to update property configuration",
      });
    }
  };

  const handleRenameProperty = async (prop: TagProperty) => {
    if (!database) return;
    const trimmed = editingPropName.trim();
    setEditingPropId(null);
    if (!trimmed || trimmed === prop.name) return;
    try {
      const updated = await updateTagProperty(database.tag.id, prop.id, { name: trimmed });
      setDatabase((prev) =>
        prev
          ? { ...prev, properties: prev.properties.map((p) => (p.id === prop.id ? updated : p)) }
          : prev,
      );
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to rename property",
      });
    }
  };

  const handleConfirmDeleteProperty = async () => {
    if (!database || !deletingProperty) return;
    const prop = deletingProperty;
    setDeletingProperty(null);
    try {
      await deleteTagProperty(database.tag.id, prop.id);
      setDatabase((prev) =>
        prev
          ? {
              ...prev,
              properties: prev.properties.filter((p) => p.id !== prop.id),
              values: prev.values.filter((v) => v.propertyId !== prop.id),
            }
          : prev,
      );
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to delete property",
      });
    }
  };

  const handleChangePropertyValue = async (
    noteId: string,
    propertyId: string,
    value: unknown,
  ) => {
    if (!database) return;
    try {
      const saved = await putCardPropertyValue(noteId, propertyId, value);
      setDatabase((prev) => {
        if (!prev) return prev;
        const idx = prev.values.findIndex(
          (v) => v.noteId === noteId && v.propertyId === propertyId,
        );
        const nextValues =
          idx >= 0
            ? prev.values.map((v, i) => (i === idx ? saved : v))
            : [...prev.values, saved];
        return { ...prev, values: nextValues };
      });
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to save property value",
      });
    }
  };

  const handleUpdatePropertyOptions = async (prop: TagProperty, options: TagPropertyOption[]) => {
    if (!database) return;
    try {
      const updated = await updateTagProperty(database.tag.id, prop.id, { options });
      setDatabase((prev) =>
        prev
          ? { ...prev, properties: prev.properties.map((p) => (p.id === prop.id ? updated : p)) }
          : prev,
      );
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to update options",
      });
    }
  };

  const handleCreateCardInTag = async (
    titleInput: string,
    initialProp?: { propertyId: string; value: unknown },
  ) => {
    if (!database || creatingCard) return;
    const title = titleInput.trim() || "Untitled";
    setCreatingCard(true);
    try {
      const created = await createNoteWithTitle(
        title,
        buildTemplateNoteDocument(title, activeDefaultTemplate?.content),
      );
      await assignNoteTag(created.id, database.tag.id);
      if (initialProp && initialProp.value !== null && initialProp.value !== "") {
        await putCardPropertyValue(created.id, initialProp.propertyId, initialProp.value);
      }
      await refreshDatabase(database.tag.id);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to create card",
      });
    } finally {
      setCreatingCard(false);
    }
  };

  const handleAddKanbanOption = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kanbanGroupProperty) return;
    const label = newOptionLabel.trim();
    if (!label) return;
    const nextColor =
      TAG_OPTION_COLORS[kanbanGroupProperty.options.length % TAG_OPTION_COLORS.length]?.id ??
      "neutral";
    const nextOption: TagPropertyOption = {
      id: `opt_${Date.now().toString(36)}`,
      label,
      color: nextColor,
    };
    await handleUpdatePropertyOptions(kanbanGroupProperty, [
      ...kanbanGroupProperty.options,
      nextOption,
    ]);
    setNewOptionLabel("");
    setAddingOption(false);
  };

  const handleRenameKanbanOption = async (option: TagPropertyOption, nextLabelRaw: string) => {
    setEditingOptionId(null);
    if (!kanbanGroupProperty) return;
    const trimmed = nextLabelRaw.trim();
    if (!trimmed || trimmed === option.label) return;
    await handleUpdatePropertyOptions(
      kanbanGroupProperty,
      kanbanGroupProperty.options.map((opt) =>
        opt.id === option.id ? { ...opt, label: trimmed } : opt,
      ),
    );
  };

  const handleRecolorKanbanOption = async (option: TagPropertyOption, nextColor: string) => {
    if (!kanbanGroupProperty || option.color === nextColor) return;
    await handleUpdatePropertyOptions(
      kanbanGroupProperty,
      kanbanGroupProperty.options.map((opt) =>
        opt.id === option.id ? { ...opt, color: nextColor } : opt,
      ),
    );
  };

  const handleMoveKanbanOption = async (optionId: string, delta: -1 | 1) => {
    if (!kanbanGroupProperty) return;
    const idx = kanbanGroupProperty.options.findIndex((opt) => opt.id === optionId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= kanbanGroupProperty.options.length) return;
    const next = [...kanbanGroupProperty.options];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    await handleUpdatePropertyOptions(kanbanGroupProperty, next);
    setOpenKanbanOptionId(null);
  };

  const handleConfirmDeleteKanbanOption = async () => {
    if (!kanbanGroupProperty || !deletingKanbanOption) return;
    const target = deletingKanbanOption;
    setDeletingKanbanOption(null);
    setOpenKanbanOptionId(null);
    await handleUpdatePropertyOptions(
      kanbanGroupProperty,
      kanbanGroupProperty.options.filter((opt) => opt.id !== target.id),
    );
    if (!database) return;
    for (const card of database.cards) {
      const value = valuesByCardId.get(card.id)?.get(kanbanGroupProperty.id);
      const holdsOption = Array.isArray(value) ? value.includes(target.id) : value === target.id;
      if (!holdsOption) continue;
      await handleChangePropertyValue(
        card.id,
        kanbanGroupProperty.id,
        kanbanValueAfterMove(kanbanGroupProperty, value, target.id, KANBAN_NONE_COLUMN),
      );
    }
  };

  const handleMoveKanbanCard = async (
    cardId: string,
    fromColId: string,
    targetColId: string,
    insertBeforeCardId?: string,
  ) => {
    if (!database || !kanbanGroupProperty || !activeView) return;
    const property = kanbanGroupProperty;

    // Active sort rules win over manual order, so nothing is persisted while sorting.
    if (!hasActiveSort) {
      const groupKey = kanbanOrderGroupKey(property.id, targetColId);
      const visibleIds = (kanbanColumnCards.get(targetColId) ?? []).map((c) => c.id);
      const loadedIds = new Set(displayedCards.map((c) => c.id));
      // Keep the saved positions of cards that are not loaded yet (pagination).
      const unloadedIds = (activeView.cardOrder?.[groupKey] ?? []).filter((id) => !loadedIds.has(id));
      const cardOrder = computeUpdatedCardOrder(activeView.cardOrder, groupKey, [
        ...moveCardInOrder(visibleIds, cardId, insertBeforeCardId),
        ...unloadedIds,
      ]);
      setDatabase((prev) =>
        prev
          ? { ...prev, views: prev.views.map((v) => (v.id === activeView.id ? { ...v, cardOrder } : v)) }
          : prev,
      );
      void patchActiveView({ cardOrder });
    }

    if (fromColId !== targetColId) {
      const current = valuesByCardId.get(cardId)?.get(property.id);
      await handleChangePropertyValue(
        cardId,
        property.id,
        kanbanValueAfterMove(property, current, fromColId, targetColId),
      );
    }
  };

  const dropKanbanCard = (e: React.DragEvent, targetColId: string, insertBeforeCardId?: string) => {
    e.preventDefault();
    setDragOverColId(null);
    const droppedId = draggingCardId || e.dataTransfer.getData("text/plain");
    const fromColId = draggingFromColId;
    setDraggingCardId(null);
    setDraggingFromColId(null);
    if (!droppedId || !fromColId) return;
    void handleMoveKanbanCard(droppedId, fromColId, targetColId, insertBeforeCardId);
  };

  const toggleCardSelected = (noteId: string) => {
    setCellSelection(NO_SELECTION);
    rowAnchorRef.current = { anchorId: noteId, activeId: noteId };
    setSelectedNoteIds((prev) => {
      const next = new Set(prev);
      if (next.has(noteId)) next.delete(noteId);
      else next.add(noteId);
      return next;
    });
  };

  const selectAllLoaded = () => setSelectedNoteIds(new Set(displayedCards.map((c) => c.id)));

  const runBulk = async (action: (noteIds: string[]) => Promise<void>, successMessage: string) => {
    if (!database || bulkBusy || selectedNoteIds.size === 0) return;
    const noteIds = [...selectedNoteIds];
    setBulkBusy(true);
    try {
      await action(noteIds);
      showToast({ kind: "success", message: successMessage });
      await refreshDatabase(database.tag.id);
    } catch (err) {
      showToast({ kind: "error", message: err instanceof Error ? err.message : "Bulk action failed" });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleOpenCard = (e: React.MouseEvent, card: NoteSummary) => {
    if (e.altKey) {
      e.preventDefault();
      openNoteInSideCards(card.id, { focusDock: true });
      return;
    }
    void navigate({ to: "/cards/$noteId", params: { noteId: card.id } });
  };

  const currentTableSelection = (): TableSelection => {
    if (cellSelection.kind === "cells") return cellSelection;
    const rowIds = tableGrid.rowIds.filter((id) => selectedNoteIds.has(id));
    if (rowIds.length === 0) return NO_SELECTION;
    const anchor = rowAnchorRef.current;
    return {
      kind: "rows",
      rowIds,
      anchorId: anchor && selectedNoteIds.has(anchor.anchorId) ? anchor.anchorId : rowIds[0]!,
      activeId: anchor && selectedNoteIds.has(anchor.activeId) ? anchor.activeId : rowIds[rowIds.length - 1]!,
    };
  };

  const applyTableSelection = (next: TableSelection) => {
    setCellSelection(next.kind === "cells" ? next : NO_SELECTION);
    if (next.kind === "rows") {
      rowAnchorRef.current = { anchorId: next.anchorId, activeId: next.activeId };
      setSelectedNoteIds(new Set(next.rowIds));
    } else {
      rowAnchorRef.current = null;
      setSelectedNoteIds((prev) => (prev.size === 0 ? prev : new Set()));
    }
  };

  const cellText = (address: CellAddress): string => {
    if (address.fieldId === TITLE_FIELD) return cardTitleById.get(address.rowId) ?? "";
    const prop = propertiesById.get(address.fieldId);
    if (!prop) return "";
    const card = displayedCards.find((c) => c.id === address.rowId);
    const val = card ? resolveCardValue(card, prop) : (valuesByCardId.get(address.rowId)?.get(address.fieldId) ?? null);
    if (prop.kind === "rollup" || prop.kind === "formula") {
      return val === null || val === undefined ? "" : String(val);
    }
    return formatPropertyDisplayValue(prop, val, cardTitleById);
  };

  const findCellElement = (address: CellAddress): HTMLElement | null => {
    const cells = gridRef.current?.querySelectorAll<HTMLElement>("[data-cell-row]") ?? [];
    for (const cell of cells) {
      if (cell.dataset.cellRow === address.rowId && cell.dataset.cellField === address.fieldId) return cell;
    }
    return null;
  };

  const handleCellPointerDown = (event: React.MouseEvent<HTMLElement>, address: CellAddress) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey) return;
    // The row checkbox is the row selection area; it owns its own clicks.
    if (event.target instanceof Element && event.target.closest("[data-row-select]")) return;
    const onControl =
      event.target instanceof Element && event.target.closest("input,select,button,a,textarea,label") !== null;
    if (event.shiftKey && cellSelection.kind === "cells") {
      event.preventDefault();
      applyTableSelection(extendSelectionTo(tableGrid, cellSelection, address));
      gridRef.current?.focus();
      return;
    }
    applyTableSelection(selectCell(tableGrid, address));
    if (!onControl) {
      event.preventDefault();
      gridRef.current?.focus();
    }
  };

  /** Clears only the selected property cells that hold a value; one atomic request per property. */
  const clearSelectedCells = async () => {
    if (!database || bulkBusy || cellSelection.kind !== "cells") return;
    const byProperty = new Map<string, string[]>();
    for (const address of selectedAddresses(tableGrid, cellSelection)) {
      if (address.fieldId === TITLE_FIELD || !propertiesById.has(address.fieldId)) continue;
      const current = valuesByCardId.get(address.rowId)?.get(address.fieldId);
      if (current === null || current === undefined || current === "" || (Array.isArray(current) && current.length === 0)) continue;
      byProperty.set(address.fieldId, [...(byProperty.get(address.fieldId) ?? []), address.rowId]);
    }
    if (byProperty.size === 0) return;
    setBulkBusy(true);
    const cleared = new Set<string>();
    let failed = 0;
    try {
      for (const [propertyId, noteIds] of byProperty) {
        try {
          await batchUpdateTagPropertyValues(database.tag.id, { noteIds, propertyId, value: null });
          for (const noteId of noteIds) cleared.add(`${noteId}\u0000${propertyId}`);
        } catch {
          failed += noteIds.length;
        }
      }
    } finally {
      setBulkBusy(false);
    }
    setDatabase((prev) =>
      prev ? { ...prev, values: prev.values.filter((v) => !cleared.has(`${v.noteId}\u0000${v.propertyId}`)) } : prev,
    );
    if (failed > 0) {
      showToast({ kind: "error", message: `Cleared ${cleared.size} of ${cleared.size + failed} values; the rest were kept` });
      void refreshDatabase(database.tag.id);
    }
  };

  const handleGridKeyDown = (event: React.KeyboardEvent<HTMLTableElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.target !== event.currentTarget) {
      // An open editor consumes Escape first; the cell stays selected and the grid takes the focus back.
      if (event.key === "Escape" && event.target instanceof Element && event.target.closest("[data-cell-row]")) {
        event.preventDefault();
        event.stopPropagation();
        gridRef.current?.focus();
      }
      return;
    }
    const selection = currentTableSelection();
    if (selection.kind === "none") return;
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    const direction =
      event.key === "ArrowUp" ? "up" : event.key === "ArrowDown" ? "down" : event.key === "ArrowLeft" ? "left" : event.key === "ArrowRight" ? "right" : null;
    if (direction && !modified) {
      event.preventDefault();
      applyTableSelection(
        event.shiftKey ? extendSelection(tableGrid, selection, direction) : moveSelection(tableGrid, selection, direction),
      );
      return;
    }
    if (modified) return;
    if (event.key === "Enter") {
      event.preventDefault();
      const result = enterSelection(tableGrid, selection);
      applyTableSelection(result.selection);
      if (result.selection.kind !== "cells") return;
      const address = result.selection.active;
      if (result.action === "open") {
        const card = displayedCards.find((candidate) => candidate.id === address.rowId);
        if (card) void navigate({ to: "/cards/$noteId", params: { noteId: card.id } });
      } else if (result.action === "edit") {
        const control = findCellElement(address)?.querySelector<HTMLElement>("input,select,textarea,button");
        if (control instanceof HTMLInputElement && control.type === "checkbox") control.click();
        else control?.focus();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      applyTableSelection(escapeSelection(selection));
      return;
    }
    if ((event.key === "Delete" || event.key === "Backspace") && selection.kind === "cells") {
      event.preventDefault();
      void clearSelectedCells();
    }
  };

  const handleGridCopy = (event: React.ClipboardEvent<HTMLTableElement>) => {
    if (event.target !== event.currentTarget || cellSelection.kind !== "cells") return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", serializeSelectedCells(tableGrid, cellSelection, cellText));
  };

  const handleGridPaste = (event: React.ClipboardEvent<HTMLTableElement>) => {
    if (!database || event.target !== event.currentTarget || cellSelection.kind !== "cells") return;
    const raw = event.clipboardData.getData("text/plain");
    const grid = parseClipboardGrid(raw);
    if (grid.length === 0) return;
    event.preventDefault();
    const startRowIdx = tableGrid.rowIds.indexOf(cellSelection.active.rowId);
    const startColIdx = tableGrid.fieldIds.indexOf(cellSelection.active.fieldId);
    if (startRowIdx < 0 || startColIdx < 0) return;

    void (async () => {
      let updatedCells = 0;
      let createdCards = 0;
      for (let r = 0; r < grid.length; r += 1) {
        const rowCells = grid[r]!;
        const targetRowIdx = startRowIdx + r;
        let targetCardId: string | null = tableGrid.rowIds[targetRowIdx] ?? null;

        if (!targetCardId) {
          const titleCell = startColIdx === 0 ? (rowCells[0] ?? "").trim() : "";
          const resolvedTitle = titleCell || "Untitled";
          const created = await createNoteWithTitle(
            resolvedTitle,
            buildTemplateNoteDocument(resolvedTitle, activeDefaultTemplate?.content),
          );
          await assignNoteTag(created.id, database.tag.id);
          targetCardId = created.id;
          createdCards += 1;
        }

        for (let c = 0; c < rowCells.length; c += 1) {
          const fieldId = tableGrid.fieldIds[startColIdx + c];
          if (!fieldId || fieldId === TITLE_FIELD) continue;
          const prop = propertiesById.get(fieldId);
          if (!prop || prop.kind === "rollup" || prop.kind === "formula") continue;
          const coerced = coercePastedPropertyValue(prop, rowCells[c] ?? "");
          if (coerced === undefined) continue;
          await putCardPropertyValue(targetCardId, prop.id, coerced);
          updatedCells += 1;
        }
      }
      if (updatedCells > 0 || createdCards > 0) {
        await refreshDatabase(database.tag.id);
        const parts: string[] = [];
        if (createdCards > 0) parts.push(`created ${createdCards} card${createdCards === 1 ? "" : "s"}`);
        if (updatedCells > 0) parts.push(`updated ${updatedCells} cell${updatedCells === 1 ? "" : "s"}`);
        showToast({ kind: "success", message: `Pasted: ${parts.join(", ")}` });
      }
    })().catch((err) => {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to paste rows",
      });
    });
  };

  const isCellSelected = (rowId: string, fieldId: string) =>
    cellSelection.kind === "cells" && cellSelection.rowIds.includes(rowId) && cellSelection.fieldIds.includes(fieldId);
  const isCellActive = (rowId: string, fieldId: string) =>
    cellSelection.kind === "cells" && cellSelection.active.rowId === rowId && cellSelection.active.fieldId === fieldId;
  const cellClass = (rowId: string, fieldId: string) =>
    cn(isCellSelected(rowId, fieldId) && "bg-accent/10", isCellActive(rowId, fieldId) && "outline outline-2 -outline-offset-2 outline-accent");

  const buildExportGrid = () => {
    const headers = ["Title", ...visibleProperties.map((p) => p.name)];
    const rows = displayedCards.map((card) => {
      return [
        card.label || "Untitled",
        ...visibleProperties.map((prop) => {
          const val = resolveCardValue(card, prop);
          if (prop.kind === "rollup" || prop.kind === "formula") {
            return val === null || val === undefined ? "" : String(val);
          }
          return formatPropertyDisplayValue(prop, val, cardTitleById);
        }),
      ];
    });
    return { headers, rows };
  };

  const handleCopyTsv = async () => {
    if (!database) return;
    setOpenMenu(null);
    const { headers, rows } = buildExportGrid();
    const tsv = serializeTagTableTsv(headers, rows);
    try {
      await navigator.clipboard.writeText(tsv);
      showToast({ kind: "success", message: "Copied table to clipboard" });
    } catch {
      showToast({ kind: "error", message: "Failed to copy table" });
    }
  };

  const handleExportCsv = () => {
    if (!database) return;
    setOpenMenu(null);
    const { headers, rows } = buildExportGrid();
    const csv = serializeTagTableCsv(headers, rows);
    downloadFile(`${database.tag.name}.csv`, csv, "text/csv;charset=utf-8");
  };

  const handleExportExcel = () => {
    if (!database) return;
    setOpenMenu(null);
    const { headers, rows } = buildExportGrid();
    const xml = serializeTagTableExcelXml(database.tag.name, headers, rows);
    downloadFile(
      `${database.tag.name}.xls`,
      xml,
      "application/vnd.ms-excel;charset=utf-8",
    );
  };

  const activeFilterCount = effectiveFilter.rules.length;
  const activeSortCount = activeView?.sort?.length ?? 0;
  const totalCardCount = database ? (database.totalCards ?? database.cards.length) : 0;

  return (
    <div className="relative flex h-full min-h-0 bg-canvas text-ink">
      {mobileTagsOpen && (
        <button
          type="button"
          aria-label="Close tags sidebar"
          onClick={() => setMobileTagsOpen(false)}
          className="fixed inset-0 z-[var(--z-shell-backdrop)] hidden bg-black/30 max-[760px]:block"
        />
      )}

      {/* Left Tag List Sidebar */}
      <aside
        className={cn(
          "flex w-64 shrink-0 flex-col border-r border-line bg-surface",
          mobileTagsOpen
            ? "max-[760px]:absolute max-[760px]:inset-y-0 max-[760px]:left-0 max-[760px]:z-[var(--z-shell-overlay)]"
            : "max-[760px]:hidden",
        )}
      >
        <div
          className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 px-3 max-[760px]:pl-11"
          style={{ paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))" }}
        >
          <div className="flex items-center gap-2">
            <TabHistoryControls />
            <h1 className="text-sm font-semibold text-ink">Tags</h1>
            <span className="text-xs tabular-nums text-muted">
              {tagQuery.trim() ? `${visibleTagRows.length}/${tags.length}` : tags.length}
            </span>
          </div>
          <IconButton
            type="button"
            size="xs"
            active={showNewTagInput}
            aria-label="New tag"
            title="New tag"
            onClick={() => {
              setShowNewTagInput((open) => !open);
              setNewTagName("");
            }}
          >
            <Plus className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>

        <div className="space-y-2 border-b border-line/70 p-2">
          <SearchInput
            value={tagQuery}
            onChange={(value) => setTagQuery(value)}
            clearable
            placeholder="Filter tags…"
            aria-label="Filter tags"
          />
          {showNewTagInput && (
            <form
              onSubmit={(event) => {
                void handleCreateTag(event).then(() => setShowNewTagInput(false));
              }}
              className="flex items-center gap-1.5"
            >
              <Input
                autoFocus
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setShowNewTagInput(false);
                    setNewTagName("");
                  }
                }}
                placeholder="Tag name…"
                aria-label="New tag name"
                className="h-7 text-xs"
              />
              <Button
                type="submit"
                size="xs"
                variant="primary"
                disabled={creatingTag || !newTagName.trim()}
              >
                Add
              </Button>
            </form>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-1.5 no-scrollbar">
          {loadingTags ? (
            <p className="px-2 py-3 text-xs text-muted">Loading tags…</p>
          ) : visibleTagRows.length === 0 ? (
            <div className="px-2 py-4 text-center">
              <p className="m-0 text-xs text-muted">
                {tagQuery.trim() ? "No matching tags." : "No tags yet."}
              </p>
              {!tagQuery.trim() && !showNewTagInput && (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  className="mt-2"
                  onClick={() => setShowNewTagInput(true)}
                >
                  <Plus className="size-3" aria-hidden="true" />
                  <span>New tag</span>
                </Button>
              )}
            </div>
          ) : (
            <TagTreeList
              rows={visibleTagRows}
              selectedTagId={selectedTagId}
              moveTargetsFor={moveTargetsFor}
              onSelect={selectTag}
              onPrefetch={prefetchTag}
              onToggle={toggleTagCollapsed}
              onRename={(tagId, name) => void handleRenameTag(tagId, name)}
              onCreateSubtag={(parentId, name) => void handleCreateSubtag(parentId, name)}
              onMove={(tag, parentId) => void handleMoveTag(tag, parentId)}
              onDelete={setDeletingTag}
            />
          )}
        </div>
      </aside>

      {/* Main Tag Database Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {!selectedTagId ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <header
              className="hidden h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 max-[760px]:flex max-[760px]:pl-11"
              style={{
                paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
                paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))",
              }}
            >
              <TabHistoryControls />
              <Button type="button" size="xs" variant="secondary" onClick={() => setMobileTagsOpen(true)}>
                <PanelLeft className="size-3.5" aria-hidden="true" />
                <span>Tags ({tags.length})</span>
              </Button>
            </header>
            <div className="flex flex-1 items-center justify-center p-8">
              <EmptyState
                icon={<Tags className="size-6" aria-hidden="true" />}
                title="No tag selected"
                message="Create or select a tag on the left to manage its cards, properties, and Table/Kanban views."
              />
            </div>
          </div>
        ) : (
          <AsyncStateView
            status={loadingDb && !database ? "loading" : error ? "error" : "ready"}
            errorMessage={error ?? undefined}
            empty={!database}
            onRetry={() => void refreshDatabase(selectedTagId)}
            emptyFallback={
              <EmptyState
                icon={<Tags className="size-6" aria-hidden="true" />}
                title="Tag database unavailable"
                message="Select another tag or try again."
              />
            }
          >
            {database && activeView ? (
              <div className="flex min-h-0 flex-1 flex-col">
                {/* Tag Header + View Tabs */}
                <header
                  className="border-b border-line bg-surface px-5 pt-3 pb-2 max-[760px]:pl-11"
                  style={{ paddingRight: "calc(20px + var(--desktop-top-right-inset, 0px))" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="hidden items-center gap-1 max-[760px]:flex">
                        <TabHistoryControls />
                        <IconButton
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label="Toggle tags sidebar"
                          onClick={() => setMobileTagsOpen((v) => !v)}
                        >
                          <PanelLeft className="size-3.5" aria-hidden="true" />
                        </IconButton>
                      </div>
                      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-tint text-accent">
                        <Tags className="size-4" aria-hidden="true" />
                      </span>
                      <h2 className="truncate text-title font-semibold text-ink">#{database.tag.name}</h2>
                      <Badge variant="outline" className="shrink-0 tabular-nums">
                        {database.hasMore || displayedCards.length !== database.cards.length
                          ? `${displayedCards.length} of ${totalCardCount} cards`
                          : `${totalCardCount} ${totalCardCount === 1 ? "card" : "cards"}`}
                      </Badge>
                      {activeDefaultTemplate ? (
                        <Badge variant="outline" className="shrink-0 gap-1" title={`Default template: ${activeDefaultTemplate.label}`}>
                          <LayoutTemplate className="size-3" aria-hidden="true" />
                          <span>{activeDefaultTemplate.label}</span>
                        </Badge>
                      ) : null}
                    </div>

                    <div className="relative flex flex-wrap items-center gap-1.5">
                      {selectedTagHasSubtags ? (
                        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted">
                          <input
                            type="checkbox"
                            checked={includeSubtags}
                            onChange={(e) => setIncludeSubtags(e.target.checked)}
                            className="size-3.5 accent-accent"
                          />
                          <span>Include subtags</span>
                        </label>
                      ) : null}
                      {refetching ? <span role="status" className="text-xs text-muted">Updating…</span> : null}
                      {/* Filter Button & Popover */}
                      <div className="relative" data-tag-popover-root="filter">
                        <Button
                          size="sm"
                          variant={activeFilterCount > 0 ? "secondary" : "ghost"}
                          onClick={() => setOpenMenu((m) => (m === "filter" ? null : "filter"))}
                        >
                          <Filter className="size-3.5" aria-hidden="true" />
                          <span>Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
                        </Button>
                        {openMenu === "filter" ? (
                          <div className="absolute right-0 top-9 z-[var(--z-popover)] w-96 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-surface p-3">
                            <div className="mb-2 flex items-center justify-between">
                              <div className="flex items-center gap-1.5 text-xs">
                                <span className="text-muted">Match</span>
                                <select
                                  value={effectiveFilter.conjunction}
                                  onChange={(e) =>
                                    void patchActiveView({
                                      filter: {
                                        ...effectiveFilter,
                                        conjunction: e.target.value as "and" | "or",
                                      },
                                    })
                                  }
                                  className="rounded-md border border-line bg-canvas px-1.5 py-0.5 text-xs text-ink"
                                >
                                  <option value="and">All (AND)</option>
                                  <option value="or">Any (OR)</option>
                                </select>
                              </div>
                              <IconButton size="sm" aria-label="Close filter" onClick={() => setOpenMenu(null)}>
                                <X className="size-3.5" aria-hidden="true" />
                              </IconButton>
                            </div>

                            <div className="space-y-1.5">
                              {effectiveFilter.rules.map((rule, idx) => {
                                const allowedOps = operatorsForField(rule.field, propertiesById);
                                const selectedProp = propertiesById.get(rule.field);
                                const activeOp = allowedOps.some((op) => op.value === rule.operator)
                                  ? rule.operator
                                  : allowedOps[0]?.value ?? "contains";
                                return (
                                  <div key={rule.id || `${rule.field}-${idx}`} className="flex items-center gap-1.5">
                                    <select
                                      aria-label="Filter field"
                                      value={rule.field}
                                      onChange={(e) => {
                                        const nextField = e.target.value;
                                        const nextOps = operatorsForField(nextField, propertiesById);
                                        const nextOp = nextOps.some((op) => op.value === rule.operator)
                                          ? rule.operator
                                          : nextOps[0]?.value ?? "contains";
                                        const next = effectiveFilter.rules.map((r, i) =>
                                          i === idx
                                            ? {
                                                ...r,
                                                field: nextField,
                                                operator: nextOp,
                                                value: "",
                                              }
                                            : r,
                                        );
                                        void patchActiveView({
                                          filter: { ...effectiveFilter, rules: next },
                                        });
                                      }}
                                      className="w-28 rounded-md border border-line bg-canvas px-1.5 py-1 text-xs text-ink"
                                    >
                                      <optgroup label="Card">
                                        {SYSTEM_FILTER_FIELDS.map((f) => (
                                          <option key={f.field} value={f.field}>{f.label}</option>
                                        ))}
                                      </optgroup>
                                      <optgroup label="Membership">
                                        {TAG_DB_MEMBERSHIP_FILTER_FIELDS.map((f) => (
                                          <option key={f.field} value={f.field}>{f.label}</option>
                                        ))}
                                      </optgroup>
                                      {database.properties.length > 0 && (
                                        <optgroup label="Properties">
                                          {database.properties.map((p) => (
                                            <option key={p.id} value={p.id}>
                                              {p.name}
                                            </option>
                                          ))}
                                        </optgroup>
                                      )}
                                    </select>
                                    <select
                                      aria-label="Filter operator"
                                      value={activeOp}
                                      onChange={(e) => {
                                        const nextOp = e.target.value as TagFilterOperator;
                                        const next = effectiveFilter.rules.map((r, i) =>
                                          i === idx
                                            ? {
                                                ...r,
                                                operator: nextOp,
                                                value: operatorNeedsValue(nextOp) ? (r.value ?? "") : "",
                                              }
                                            : r,
                                        );
                                        void patchActiveView({
                                          filter: { ...effectiveFilter, rules: next },
                                        });
                                      }}
                                      className="w-28 rounded-md border border-line bg-canvas px-1.5 py-1 text-xs text-ink"
                                    >
                                      {allowedOps.map((op) => (
                                        <option key={op.value} value={op.value}>
                                          {op.label}
                                        </option>
                                      ))}
                                    </select>
                                    {operatorNeedsValue(activeOp) ? (
                                      rule.field === "workspace_id" ? (
                                        <select
                                          aria-label="Filter whiteboard"
                                          value={String(rule.value ?? "")}
                                          onChange={(e) => {
                                            const next = effectiveFilter.rules.map((r, i) =>
                                              i === idx ? { ...r, value: e.target.value } : r,
                                            );
                                            void patchActiveView({ filter: { ...effectiveFilter, rules: next } });
                                          }}
                                          className="h-7 flex-1 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
                                        >
                                          <option value="">Choose whiteboard…</option>
                                          {workspaces.map((ws) => (
                                            <option key={ws.id} value={ws.id}>{ws.title}</option>
                                          ))}
                                        </select>
                                      ) : rule.field === "tag_id" ? (
                                        <select
                                          aria-label="Filter tag"
                                          value={String(rule.value ?? "")}
                                          onChange={(e) => {
                                            const next = effectiveFilter.rules.map((r, i) =>
                                              i === idx ? { ...r, value: e.target.value } : r,
                                            );
                                            void patchActiveView({ filter: { ...effectiveFilter, rules: next } });
                                          }}
                                          className="h-7 flex-1 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
                                        >
                                          <option value="">Choose tag…</option>
                                          {tags.map((t) => (
                                            <option key={t.id} value={t.id}>#{t.name}</option>
                                          ))}
                                        </select>
                                      ) : rule.field === "kind" ? (
                                        <select
                                          aria-label="Filter card type"
                                          value={String(rule.value ?? "")}
                                          onChange={(e) => {
                                            const next = effectiveFilter.rules.map((r, i) =>
                                              i === idx ? { ...r, value: e.target.value } : r,
                                            );
                                            void patchActiveView({ filter: { ...effectiveFilter, rules: next } });
                                          }}
                                          className="h-7 flex-1 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
                                        >
                                          <option value="">Choose type…</option>
                                          {CARD_KIND_FILTER_OPTIONS.map((opt) => (
                                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                                          ))}
                                        </select>
                                      ) : (selectedProp?.kind === "select" || selectedProp?.kind === "multi_select") && selectedProp.options.length > 0 ? (
                                        <select
                                          aria-label="Filter option"
                                          value={String(rule.value ?? "")}
                                          onChange={(e) => {
                                            const next = effectiveFilter.rules.map((r, i) =>
                                              i === idx ? { ...r, value: e.target.value } : r,
                                            );
                                            void patchActiveView({
                                              filter: { ...effectiveFilter, rules: next },
                                            });
                                          }}
                                          className="h-7 flex-1 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
                                        >
                                          <option value="">Choose option…</option>
                                          {selectedProp.options.map((opt) => (
                                            <option key={opt.id} value={opt.id}>
                                              {opt.label}
                                            </option>
                                          ))}
                                        </select>
                                      ) : (
                                        <Input
                                          type={
                                            rule.field === "created_at" || rule.field === "updated_at" || selectedProp?.kind === "date"
                                              ? "date"
                                              : selectedProp?.kind === "number"
                                                ? "number"
                                                : "text"
                                          }
                                          value={String(rule.value ?? "")}
                                          onChange={(e) => {
                                            const next = effectiveFilter.rules.map((r, i) =>
                                              i === idx ? { ...r, value: e.target.value } : r,
                                            );
                                            scheduleFilterPatch({
                                              ...effectiveFilter,
                                              rules: next,
                                            });
                                          }}
                                          placeholder="Value..."
                                          className="h-7 flex-1 text-xs"
                                        />
                                      )
                                    ) : (
                                      <span className="flex-1" />
                                    )}
                                    <IconButton
                                      size="sm"
                                      aria-label="Remove filter rule"
                                      onClick={() => {
                                        const next = effectiveFilter.rules.filter((_, i) => i !== idx);
                                        void patchActiveView({
                                          filter: { ...effectiveFilter, rules: next },
                                        });
                                      }}
                                    >
                                      <X className="size-3" aria-hidden="true" />
                                    </IconButton>
                                  </div>
                                );
                              })}
                            </div>

                            <Button
                              size="sm"
                              variant="ghost"
                              className="mt-2 w-full justify-start"
                              onClick={() => {
                                const defaultField = database.properties[0]?.id ?? "title";
                                const defaultOp =
                                  operatorsForField(defaultField, propertiesById)[0]?.value ?? "contains";
                                void patchActiveView({
                                  filter: {
                                    ...effectiveFilter,
                                    rules: [
                                      ...effectiveFilter.rules,
                                      {
                                        id: `flt_${Date.now().toString(36)}`,
                                        field: defaultField,
                                        operator: defaultOp,
                                        value: "",
                                      },
                                    ],
                                  },
                                });
                              }}
                            >
                              <Plus className="size-3.5" aria-hidden="true" />
                              <span>Add filter</span>
                            </Button>
                          </div>
                        ) : null}
                      </div>

                      {/* Sort Button & Popover */}
                      <div className="relative" data-tag-popover-root="sort">
                        <Button
                          size="sm"
                          variant={activeSortCount > 0 ? "secondary" : "ghost"}
                          onClick={() => setOpenMenu((m) => (m === "sort" ? null : "sort"))}
                        >
                          <ArrowUpDown className="size-3.5" aria-hidden="true" />
                          <span>Sort{activeSortCount > 0 ? ` (${activeSortCount})` : ""}</span>
                        </Button>
                        {openMenu === "sort" ? (
                          <div className="absolute right-0 top-9 z-[var(--z-popover)] w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-surface p-3">
                            <div className="mb-2 flex items-center justify-between">
                              <span className="text-xs font-medium text-ink">Sort rules</span>
                              <IconButton size="sm" aria-label="Close sort" onClick={() => setOpenMenu(null)}>
                                <X className="size-3.5" aria-hidden="true" />
                              </IconButton>
                            </div>
                            <div className="space-y-1.5">
                              {activeView.sort.map((rule, idx) => (
                                <div key={rule.id || `${rule.field}-${idx}`} className="flex items-center gap-1.5">
                                  <select
                                    value={rule.field}
                                    onChange={(e) => {
                                      const next = activeView.sort.map((r, i) =>
                                        i === idx ? { ...r, field: e.target.value } : r,
                                      );
                                      void patchActiveView({ sort: next });
                                    }}
                                    className="flex-1 rounded-md border border-line bg-canvas px-1.5 py-1 text-xs text-ink"
                                  >
                                    <option value="title">Title</option>
                                    <option value="updated_at">Updated at</option>
                                    <option value="created_at">Created at</option>
                                    {database.properties.map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.name}
                                      </option>
                                    ))}
                                  </select>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                      const next = activeView.sort.map((r, i) =>
                                        i === idx
                                          ? {
                                              ...r,
                                              direction:
                                                r.direction === "asc"
                                                  ? ("desc" as const)
                                                  : ("asc" as const),
                                            }
                                          : r,
                                      );
                                      void patchActiveView({ sort: next });
                                    }}
                                  >
                                    {rule.direction === "asc" ? (
                                      <ArrowUp className="size-3" aria-hidden="true" />
                                    ) : (
                                      <ArrowDown className="size-3" aria-hidden="true" />
                                    )}
                                    <span>{rule.direction === "asc" ? "Asc" : "Desc"}</span>
                                  </Button>
                                  <IconButton
                                    size="sm"
                                    aria-label="Remove sort"
                                    onClick={() =>
                                      void patchActiveView({
                                        sort: activeView.sort.filter((_, i) => i !== idx),
                                      })
                                    }
                                  >
                                    <X className="size-3" aria-hidden="true" />
                                  </IconButton>
                                </div>
                              ))}
                            </div>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="mt-2 w-full justify-start"
                              onClick={() =>
                                void patchActiveView({
                                  sort: [
                                    ...activeView.sort,
                                    {
                                      id: `srt_${Date.now().toString(36)}`,
                                      field: "title",
                                      direction: "asc",
                                    },
                                  ],
                                })
                              }
                            >
                              <Plus className="size-3.5" aria-hidden="true" />
                              <span>Add sort</span>
                            </Button>
                          </div>
                        ) : null}
                      </div>

                      {/* Columns / Group by / Display options per View */}
                      {activeView.kind === "table" ? (
                        <div className="relative" data-tag-popover-root="columns">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setOpenMenu((m) => (m === "columns" ? null : "columns"))}
                          >
                            <Columns3 className="size-3.5" aria-hidden="true" />
                            <span>Columns</span>
                          </Button>
                          {openMenu === "columns" ? (
                            <div className="absolute right-0 top-9 z-[var(--z-popover)] max-h-[min(70vh,420px)] w-64 space-y-2.5 overflow-y-auto rounded-lg border border-line bg-surface p-3">
                              <div className="flex items-center justify-between text-xs font-medium text-ink">
                                <span>Table options</span>
                                <IconButton size="sm" aria-label="Close columns" onClick={() => setOpenMenu(null)}>
                                  <X className="size-3.5" aria-hidden="true" />
                                </IconButton>
                              </div>

                              {groupableProperties.length > 0 && (
                                <label className="flex items-center justify-between gap-2 text-xs text-muted">
                                  <span>Group by</span>
                                  <select
                                    aria-label="Group table by property"
                                    value={activeView.groupByPropertyId ?? ""}
                                    onChange={(e) => void patchActiveView({ groupByPropertyId: e.target.value })}
                                    className="h-6 max-w-36 rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
                                  >
                                    <option value="">None</option>
                                    {groupableProperties.map((p) => (
                                      <option key={p.id} value={p.id}>{p.name}</option>
                                    ))}
                                  </select>
                                </label>
                              )}

                              <div className="space-y-1 border-t border-line/70 pt-2">
                                <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-tint">
                                  <input
                                    type="checkbox"
                                    checked={displayConfig.stickyTitle}
                                    onChange={(e) => patchDisplayConfig({ stickyTitle: e.target.checked })}
                                    className="accent-accent"
                                  />
                                  <span>Freeze Title column</span>
                                </label>
                                <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-tint">
                                  <input
                                    type="checkbox"
                                    checked={displayConfig.wrapCells}
                                    onChange={(e) => patchDisplayConfig({ wrapCells: e.target.checked })}
                                    className="accent-accent"
                                  />
                                  <span>Wrap cell text</span>
                                </label>
                              </div>

                              <div className="space-y-1 border-t border-line/70 pt-2">
                                <div className="px-1.5 text-2xs font-medium text-muted">System columns</div>
                                {TAG_SYSTEM_COLUMNS.map((col) => {
                                  const active = displayConfig.systemColumns.includes(col.id);
                                  return (
                                    <label key={col.id} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-tint">
                                      <input
                                        type="checkbox"
                                        checked={active}
                                        onChange={() => {
                                          const next: TagSystemColumnId[] = active
                                            ? displayConfig.systemColumns.filter((id) => id !== col.id)
                                            : [...displayConfig.systemColumns, col.id];
                                          patchDisplayConfig({ systemColumns: next });
                                        }}
                                        className="accent-accent"
                                      />
                                      <span>{col.label}</span>
                                    </label>
                                  );
                                })}
                              </div>

                              <div className="space-y-1 border-t border-line/70 pt-2">
                                <div className="px-1.5 text-2xs font-medium text-muted">Properties</div>
                                {database.properties.length === 0 ? (
                                  <p className="px-1.5 py-1 text-xs text-muted">No properties yet.</p>
                                ) : (
                                  <ul className="max-h-40 space-y-0.5 overflow-y-auto no-scrollbar">
                                    {database.properties.map((prop) => {
                                      const hidden = activeView.hiddenColumns ?? [];
                                      const checked = !hidden.includes(prop.id);
                                      return (
                                        <li key={prop.id}>
                                          <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-tint">
                                            <input
                                              type="checkbox"
                                              checked={checked}
                                              onChange={() => {
                                                const nextHidden = checked
                                                  ? [...hidden, prop.id]
                                                  : hidden.filter((id) => id !== prop.id);
                                                void patchActiveView({ hiddenColumns: nextHidden });
                                              }}
                                              className="accent-accent"
                                            />
                                            <span className="truncate">{prop.name}</span>
                                          </label>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </div>
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <>
                          {activeView.kind === "kanban" && groupableProperties.length > 0 ? (
                            <label className="flex items-center gap-1.5 text-xs text-muted">
                              <span>Group by</span>
                              <select
                                value={kanbanGroupProperty?.id ?? ""}
                                onChange={(e) =>
                                  void patchActiveView({ groupByPropertyId: e.target.value })
                                }
                                className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink"
                              >
                                {groupableProperties.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : null}
                          <div className="relative" data-tag-popover-root="display">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setOpenMenu((m) => (m === "display" ? null : "display"))}
                            >
                              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                              <span>Display</span>
                            </Button>
                            {openMenu === "display" ? (
                              <div className="absolute right-0 top-9 z-[var(--z-popover)] w-60 space-y-2 rounded-lg border border-line bg-surface p-3">
                                <div className="flex items-center justify-between text-xs font-medium text-ink">
                                  <span>Card display</span>
                                  <IconButton size="sm" aria-label="Close display options" onClick={() => setOpenMenu(null)}>
                                    <X className="size-3.5" aria-hidden="true" />
                                  </IconButton>
                                </div>
                                {activeView.kind === "kanban" && (
                                  <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-tint">
                                    <input
                                      type="checkbox"
                                      checked={displayConfig.hideEmptyColumns}
                                      onChange={(e) => patchDisplayConfig({ hideEmptyColumns: e.target.checked })}
                                      className="accent-accent"
                                    />
                                    <span>Hide empty columns</span>
                                  </label>
                                )}
                                <div className="space-y-1 border-t border-line/70 pt-2">
                                  <div className="px-1.5 text-2xs font-medium text-muted">Properties on cards</div>
                                  {database.properties.length === 0 ? (
                                    <p className="px-1.5 py-1 text-xs text-muted">No properties yet.</p>
                                  ) : (
                                    <ul className="max-h-44 space-y-0.5 overflow-y-auto no-scrollbar">
                                      {database.properties.map((prop) => {
                                        const effective = displayConfig.visibleCardProperties.length > 0
                                          ? displayConfig.visibleCardProperties
                                          : database.properties.slice(0, 3).map((p) => p.id);
                                        const checked = effective.includes(prop.id);
                                        return (
                                          <li key={prop.id}>
                                            <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-tint">
                                              <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={() => {
                                                  const next = checked
                                                    ? effective.filter((id) => id !== prop.id)
                                                    : [...effective, prop.id];
                                                  patchDisplayConfig({ visibleCardProperties: next });
                                                }}
                                                className="accent-accent"
                                              />
                                              <span className="truncate">{prop.name}</span>
                                            </label>
                                          </li>
                                        );
                                      })}
                                    </ul>
                                  )}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </>
                      )}

                      {/* Export / Default Template / More Menu */}
                      <div className="relative" data-tag-popover-root="export">
                        <IconButton
                          size="sm"
                          aria-label="Export table options"
                          onClick={() => setOpenMenu((m) => (m === "export" ? null : "export"))}
                        >
                          <MoreHorizontal className="size-4" aria-hidden="true" />
                        </IconButton>
                        {openMenu === "export" ? (
                          <div className="absolute right-0 top-9 z-[var(--z-popover)] w-60 space-y-1 rounded-lg border border-line bg-surface p-2">
                            <div className="space-y-1 border-b border-line/70 pb-2">
                              <label className="flex items-center gap-1.5 px-1 text-2xs font-medium text-muted">
                                <LayoutTemplate className="size-3" aria-hidden="true" />
                                <span>Default card template</span>
                              </label>
                              <select
                                aria-label="Default card template"
                                value={database.tag.defaultTemplateId ?? ""}
                                onChange={(e) => {
                                  const next = e.target.value || null;
                                  setOpenMenu(null);
                                  void handleUpdateDefaultTemplate(next);
                                }}
                                className="h-7 w-full rounded-md border border-line bg-canvas px-2 text-xs text-ink"
                              >
                                <option value="">None (blank card)</option>
                                {BUILTIN_CARD_TEMPLATES.map((tpl) => (
                                  <option key={tpl.id} value={tpl.id}>{tpl.label}</option>
                                ))}
                              </select>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopyTsv()}
                              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-ink hover:bg-tint"
                            >
                              <Copy className="size-3.5 text-muted" aria-hidden="true" />
                              <span>Copy table</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleExportCsv}
                              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-ink hover:bg-tint"
                            >
                              <Download className="size-3.5 text-muted" aria-hidden="true" />
                              <span>Export CSV</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleExportExcel}
                              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-ink hover:bg-tint"
                            >
                              <Download className="size-3.5 text-muted" aria-hidden="true" />
                              <span>Export Excel</span>
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* View Tabs Bar */}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {database.views.map((view) => {
                      const isActive = view.id === activeView.id;
                      const isRenaming = editingViewId === view.id;
                      return isRenaming ? (
                        <form
                          key={view.id}
                          onSubmit={(e) => {
                            e.preventDefault();
                            const trimmed = editingViewName.trim();
                            setEditingViewId(null);
                            if (trimmed && trimmed !== view.name) {
                              void updateTagView(database.tag.id, view.id, { name: trimmed }).then(
                                (updated) => {
                                  setDatabase((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          views: prev.views.map((v) =>
                                            v.id === updated.id ? updated : v,
                                          ),
                                        }
                                      : prev,
                                  );
                                },
                              );
                            }
                          }}
                        >
                          <Input
                            autoFocus
                            value={editingViewName}
                            onChange={(e) => setEditingViewName(e.target.value)}
                            onBlur={() => setEditingViewId(null)}
                            className="h-7 w-28 text-xs"
                          />
                        </form>
                      ) : (
                        <div
                          key={view.id}
                          className={cn(
                            "group flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors",
                            isActive
                              ? "border-accent/40 bg-tint font-medium text-accent"
                              : "border-transparent text-muted hover:bg-tint hover:text-ink",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveViewId(view.id)}
                            onDoubleClick={() => {
                              setEditingViewId(view.id);
                              setEditingViewName(view.name);
                            }}
                            className="flex items-center gap-1.5"
                          >
                            {view.kind === "kanban" ? (
                              <Kanban className="size-3.5" aria-hidden="true" />
                            ) : view.kind === "gallery" ? (
                              <LayoutGrid className="size-3.5" aria-hidden="true" />
                            ) : view.kind === "list" ? (
                              <List className="size-3.5" aria-hidden="true" />
                            ) : (
                              <Table2 className="size-3.5" aria-hidden="true" />
                            )}
                            <span>{view.name}</span>
                          </button>
                          {database.views.length > 1 ? (
                            <button
                              type="button"
                              aria-label={`Delete view ${view.name}`}
                              onClick={() => void handleDeleteView(view)}
                              className="ml-0.5 rounded-md opacity-0 transition-opacity hover:text-ink group-hover:opacity-100"
                            >
                              <X className="size-3" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}

                    <div className="relative" data-tag-popover-root="addView">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setOpenMenu((m) => (m === "addView" ? null : "addView"))}
                      >
                        <Plus className="size-3.5" aria-hidden="true" />
                        <span>View</span>
                      </Button>
                      {openMenu === "addView" ? (
                        <div className="absolute left-0 top-8 z-[var(--z-popover)] w-44 rounded-lg border border-line bg-surface p-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCreateView("table")}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-tint"
                          >
                            <Table2 className="size-3.5 text-muted" aria-hidden="true" />
                            <span>New Table</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCreateView("kanban")}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-tint"
                          >
                            <Kanban className="size-3.5 text-muted" aria-hidden="true" />
                            <span>New Kanban</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCreateView("gallery")}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-tint"
                          >
                            <LayoutGrid className="size-3.5 text-muted" aria-hidden="true" />
                            <span>New Gallery</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCreateView("list")}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-tint"
                          >
                            <List className="size-3.5 text-muted" aria-hidden="true" />
                            <span>New List</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </header>

                {selectedNoteIds.size > 0 ? (
                  <TagBulkActionBar
                    selectedCount={selectedNoteIds.size}
                    loadedCount={displayedCards.length}
                    tagOptions={tagOptions}
                    properties={database.properties}
                    cardTitles={cardTitleById}
                    busy={bulkBusy}
                    onSelectAll={selectAllLoaded}
                    onClear={() => setSelectedNoteIds(new Set())}
                    onPlace={() => {
                      const chosen = displayedCards
                        .filter((c) => selectedNoteIds.has(c.id))
                        .map((c) => ({ id: c.id, title: c.label || "Untitled" }));
                      if (chosen.length > 0) setPlacingNotes(chosen);
                    }}
                    onChangeTags={(add, remove) =>
                      void runBulk(
                        (noteIds) => batchUpdateNoteTags(noteIds, add, remove),
                        add.length > 0 ? "Tag added" : "Tag removed",
                      )
                    }
                    onSetProperty={(propertyId, value) =>
                      void runBulk(
                        (noteIds) => batchUpdateTagPropertyValues(database.tag.id, { noteIds, propertyId, value }),
                        "Property updated",
                      )
                    }
                    onTrash={() => void runBulk(batchTrashNotes, "Moved to Trash")}
                  />
                ) : null}

                {/* Active View Body */}
                {activeView.kind === "table" ? (() => {
                  const titleColWidth = colWidthDrafts[TITLE_FIELD] ?? displayConfig.columnWidths[TITLE_FIELD] ?? 260;
                  const titleColStyle = { width: titleColWidth, minWidth: titleColWidth, maxWidth: titleColWidth };
                  const activeSystemCols = displayConfig.systemColumns;
                  const totalColSpan = 2 + visibleProperties.length + activeSystemCols.length;
                  const formatShortDate = (iso: string) => {
                    const d = new Date(iso);
                    return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
                  };
                  const renderCardRow = (card: NoteSummary) => (
                    <tr
                      key={card.id}
                      aria-selected={selectedNoteIds.has(card.id) || undefined}
                      className={cn(
                        "border-b border-line transition-colors hover:bg-tint/40",
                        selectedNoteIds.has(card.id) && "bg-accent/10",
                      )}
                    >
                      <td
                        data-cell-row={card.id}
                        data-cell-field={TITLE_FIELD}
                        aria-selected={isCellSelected(card.id, TITLE_FIELD) || undefined}
                        onMouseDownCapture={(e) => handleCellPointerDown(e, { rowId: card.id, fieldId: TITLE_FIELD })}
                        style={titleColStyle}
                        className={cn(
                          "border-r border-line px-3 py-1.5",
                          displayConfig.stickyTitle && "sticky left-0 z-[var(--z-base)] bg-surface",
                          selectedNoteIds.has(card.id) && displayConfig.stickyTitle && "bg-tint",
                          cellClass(card.id, TITLE_FIELD),
                        )}
                      >
                        <div className="group/row flex min-w-0 items-center gap-2 overflow-hidden">
                          <input
                            type="checkbox"
                            aria-label={`Select ${card.label || "Untitled"}`}
                            checked={selectedNoteIds.has(card.id)}
                            data-row-select=""
                            onChange={(e) => {
                              // Shift+Click selects the consecutive rows from the anchor; a plain click toggles one row.
                              const anchor = rowAnchorRef.current;
                              if ((e.nativeEvent as MouseEvent).shiftKey && anchor) {
                                applyTableSelection(selectRowRange(tableGrid, anchor.anchorId, card.id));
                                return;
                              }
                              toggleCardSelected(card.id);
                            }}
                            className="size-3.5 shrink-0 accent-accent"
                          />
                          <button
                            type="button"
                            onClick={(e) => handleOpenCard(e, card)}
                            title="Click to open, Alt+Click to open in Side Panel"
                            className={cn(
                              "min-w-0 flex-1 text-left font-medium text-ink hover:text-accent",
                              displayConfig.wrapCells ? "whitespace-normal break-words" : "truncate",
                            )}
                          >
                            {card.label || "Untitled"}
                          </button>
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100">
                            <IconButton
                              size="xs"
                              aria-label={`Open ${card.label || "Untitled"} in side panel`}
                              onClick={() =>
                                openNoteInSideCards(card.id, { focusDock: true })
                              }
                            >
                              <ExternalLink className="size-3" aria-hidden="true" />
                            </IconButton>
                            <IconButton
                              size="xs"
                              aria-label={`Place ${card.label || "Untitled"} in workspace`}
                              onClick={() =>
                                setPlacingNotes([{
                                  id: card.id,
                                  title: card.label || "Untitled",
                                }])
                              }
                            >
                              <MapPin className="size-3" aria-hidden="true" />
                            </IconButton>
                          </div>
                        </div>
                      </td>
                      {visibleProperties.map((prop) => {
                        const colW = colWidthDrafts[prop.id] ?? displayConfig.columnWidths[prop.id];
                        return (
                          <td
                            key={prop.id}
                            data-cell-row={card.id}
                            data-cell-field={prop.id}
                            aria-selected={isCellSelected(card.id, prop.id) || undefined}
                            onMouseDownCapture={(e) => handleCellPointerDown(e, { rowId: card.id, fieldId: prop.id })}
                            style={colW ? { width: colW, minWidth: colW } : undefined}
                            className={cn("border-r border-line px-2 py-1", cellClass(card.id, prop.id))}
                          >
                            <TagPropertyValueCell
                              property={prop}
                              value={resolveCardValue(card, prop)}
                              wrap={displayConfig.wrapCells}
                              cardTitles={cardTitleById}
                              onCommit={(nextVal) =>
                                void handleChangePropertyValue(card.id, prop.id, nextVal)
                              }
                              onUpdatePropertyOptions={(nextOpts) =>
                                void handleUpdatePropertyOptions(prop, nextOpts)
                              }
                            />
                          </td>
                        );
                      })}
                      {activeSystemCols.map((sysCol) => (
                        <td key={sysCol} className="border-r border-line px-2.5 py-1 text-xs text-muted">
                          {sysCol === "workspaces" ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {(card.workspaceIds ?? []).length === 0 ? (
                                <span className="text-muted/60">—</span>
                              ) : (
                                (card.workspaceIds ?? []).map((wsId) => (
                                  <button
                                    key={wsId}
                                    type="button"
                                    onClick={() => void navigate({ to: "/workspaces/$workspaceId", params: { workspaceId: wsId } })}
                                    className="max-w-[120px] truncate rounded border border-line bg-canvas px-1.5 py-0.5 text-2xs text-ink hover:border-accent/50 hover:text-accent"
                                  >
                                    {workspaceTitleById.get(wsId) ?? "Workspace"}
                                  </button>
                                ))
                              )}
                            </div>
                          ) : sysCol === "tags" ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {(card.tags ?? []).map((t) => (
                                <Badge key={t.id} variant="neutral">#{t.name}</Badge>
                              ))}
                            </div>
                          ) : sysCol === "created_at" ? (
                            <span className="tabular-nums">{formatShortDate(card.createdAt)}</span>
                          ) : (
                            <span className="tabular-nums">{formatShortDate(card.updatedAt)}</span>
                          )}
                        </td>
                      ))}
                      <td className="px-2 py-1" />
                    </tr>
                  );

                  const tableGroups = tableGroupProperty
                    ? kanbanColumnsForProperty(tableGroupProperty).map((col) => {
                        const groupedMap = groupCardsByKanbanColumn(displayedCards, tableGroupProperty, valuesByCardId, tableGroupProperty.id);
                        return { col, cards: groupedMap.get(col.id) ?? [] };
                      })
                    : null;

                  return (
                  <div className="flex min-h-0 flex-1 flex-col p-4">
                    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-line bg-surface">
                      <table
                        ref={gridRef}
                        role="grid"
                        aria-label="Cards"
                        aria-multiselectable="true"
                        tabIndex={0}
                        onKeyDown={handleGridKeyDown}
                        onCopy={handleGridCopy}
                        onPaste={handleGridPaste}
                        className="w-max min-w-full border-collapse text-left text-xs focus:outline-none"
                      >
                        <thead>
                          <tr className="border-b border-line bg-canvas text-muted">
                            <th
                              style={titleColStyle}
                              className={cn(
                                "relative border-r border-line bg-canvas px-3 py-2 font-medium",
                                displayConfig.stickyTitle && "sticky left-0 z-[var(--z-sticky)]",
                              )}
                            >
                              <label className="flex items-center gap-2 pr-2">
                                <input
                                  type="checkbox"
                                  aria-label="Select all loaded cards"
                                  checked={displayedCards.length > 0 && selectedNoteIds.size === displayedCards.length}
                                  onChange={(e) =>
                                    e.target.checked ? selectAllLoaded() : setSelectedNoteIds(new Set())
                                  }
                                  className="size-3.5 accent-accent"
                                />
                                <span>Title</span>
                              </label>
                              <div
                                role="separator"
                                aria-orientation="vertical"
                                aria-label="Resize Title column"
                                onPointerDown={(e) => {
                                  e.preventDefault();
                                  const thWidth = e.currentTarget.parentElement?.getBoundingClientRect().width ?? 224;
                                  handleStartColumnResize(TITLE_FIELD, thWidth, e.clientX);
                                }}
                                className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-accent/40"
                              />
                            </th>
                            {visibleProperties.map((prop) => {
                              const colW = colWidthDrafts[prop.id] ?? displayConfig.columnWidths[prop.id];
                              const isComputed = prop.kind === "rollup" || prop.kind === "formula";
                              return (
                              <th
                                key={prop.id}
                                style={colW ? { width: colW, minWidth: colW } : undefined}
                                className="group relative min-w-40 border-r border-line px-3 py-2 font-medium"
                              >
                                {editingPropId === prop.id ? (
                                  <form
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      void handleRenameProperty(prop);
                                    }}
                                  >
                                    <Input
                                      autoFocus
                                      value={editingPropName}
                                      onChange={(e) => setEditingPropName(e.target.value)}
                                      onBlur={() => void handleRenameProperty(prop)}
                                      className="h-6 text-xs"
                                    />
                                  </form>
                                ) : (
                                  <div className="flex items-center justify-between gap-1.5 pr-1">
                                    <button
                                      type="button"
                                      onDoubleClick={() => {
                                        setEditingPropId(prop.id);
                                        setEditingPropName(prop.name);
                                      }}
                                      className="truncate text-left font-medium text-ink"
                                      title={`${prop.name} (${prop.kind})`}
                                    >
                                      {prop.name}
                                    </button>
                                    <div className="flex shrink-0 items-center gap-0.5">
                                      {isComputed ? (
                                        <button
                                          type="button"
                                          aria-label={`Configure ${prop.name}`}
                                          title={`Configure ${prop.kind}`}
                                          onClick={() => {
                                            setConfiguringProp(prop);
                                            setConfiguringPropConfig(prop.config ?? {});
                                          }}
                                          className="rounded-md p-0.5 text-muted hover:bg-tint hover:text-ink"
                                        >
                                          <SlidersHorizontal className="size-3" aria-hidden="true" />
                                        </button>
                                      ) : null}
                                      <button
                                        type="button"
                                        aria-label={`Delete property ${prop.name}`}
                                        onClick={() => setDeletingProperty(prop)}
                                        className="rounded-md opacity-0 transition-opacity hover:text-ink group-hover:opacity-100"
                                      >
                                        <Trash2 className="size-3" aria-hidden="true" />
                                      </button>
                                    </div>
                                  </div>
                                )}
                                <div
                                  role="separator"
                                  aria-orientation="vertical"
                                  aria-label={`Resize ${prop.name} column`}
                                  onPointerDown={(e) => {
                                    e.preventDefault();
                                    const thWidth = e.currentTarget.parentElement?.getBoundingClientRect().width ?? 160;
                                    handleStartColumnResize(prop.id, thWidth, e.clientX);
                                  }}
                                  className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-accent/40"
                                />
                              </th>
                              );
                            })}
                            {activeSystemCols.map((sysCol) => (
                              <th key={sysCol} className="min-w-36 border-r border-line px-3 py-2 font-medium text-muted">
                                {TAG_SYSTEM_COLUMNS.find((c) => c.id === sysCol)?.label ?? sysCol}
                              </th>
                            ))}
                            <th className="relative w-36 px-2 py-1.5" data-tag-popover-root="addProp">
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setOpenMenu((m) => (m === "addProp" ? null : "addProp"))}
                              >
                                <Plus className="size-3.5" aria-hidden="true" />
                                <span>Add property</span>
                              </Button>
                              {openMenu === "addProp" ? (
                                <form
                                  onSubmit={handleCreateProperty}
                                  className="absolute right-0 top-9 z-[var(--z-popover)] w-68 space-y-2 rounded-lg border border-line bg-surface p-3 font-normal"
                                >
                                  <Input
                                    autoFocus
                                    value={newPropName}
                                    onChange={(e) => setNewPropName(e.target.value)}
                                    placeholder="Property name..."
                                    className="h-7 text-xs"
                                  />
                                  <select
                                    aria-label="New property kind"
                                    value={newPropKind}
                                    onChange={(e) => {
                                      const nextKind = e.target.value as TagPropertyKind;
                                      setNewPropKind(nextKind);
                                      setNewPropConfig(
                                        nextKind === "rollup"
                                          ? { relationPropertyId: relationProperties[0]?.id ?? "", targetPropertyId: "title", aggregation: "count" }
                                          : nextKind === "formula"
                                            ? { expression: "" }
                                            : {},
                                      );
                                    }}
                                    className="w-full rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink"
                                  >
                                    {TAG_PROPERTY_KINDS.map((kind) => (
                                      <option key={kind.kind} value={kind.kind}>
                                        {kind.label}
                                      </option>
                                    ))}
                                  </select>
                                  {newPropKind === "rollup" && (
                                    <div className="space-y-1.5 rounded-md border border-line/70 bg-canvas p-2">
                                      <select
                                        aria-label="Rollup relation property"
                                        value={newPropConfig.relationPropertyId ?? ""}
                                        onChange={(e) => setNewPropConfig((prev) => ({ ...prev, relationPropertyId: e.target.value }))}
                                        className="w-full rounded border border-line bg-surface px-1.5 py-1 text-xs text-ink"
                                      >
                                        <option value="">Relation property…</option>
                                        {relationProperties.map((rp) => (
                                          <option key={rp.id} value={rp.id}>{rp.name}</option>
                                        ))}
                                      </select>
                                      <select
                                        aria-label="Rollup target property"
                                        value={newPropConfig.targetPropertyId ?? "title"}
                                        onChange={(e) => setNewPropConfig((prev) => ({ ...prev, targetPropertyId: e.target.value }))}
                                        className="w-full rounded border border-line bg-surface px-1.5 py-1 text-xs text-ink"
                                      >
                                        <option value="title">Related Title</option>
                                        {database.properties
                                          .filter((p) => p.kind !== "rollup" && p.kind !== "formula")
                                          .map((p) => (
                                            <option key={p.id} value={p.id}>{p.name}</option>
                                          ))}
                                      </select>
                                      <select
                                        aria-label="Rollup aggregation"
                                        value={newPropConfig.aggregation ?? "count"}
                                        onChange={(e) => setNewPropConfig((prev) => ({ ...prev, aggregation: e.target.value as RollupAggregation }))}
                                        className="w-full rounded border border-line bg-surface px-1.5 py-1 text-xs text-ink"
                                      >
                                        {ROLLUP_AGGREGATIONS.map((agg) => (
                                          <option key={agg.value} value={agg.value}>{agg.label}</option>
                                        ))}
                                      </select>
                                    </div>
                                  )}
                                  {newPropKind === "formula" && (
                                    <div className="space-y-1">
                                      <Input
                                        value={newPropConfig.expression ?? ""}
                                        onChange={(e) => setNewPropConfig({ expression: e.target.value })}
                                        placeholder='e.g. prop("Score") * 2'
                                        aria-label="Formula expression"
                                        className="h-7 font-mono text-xs"
                                      />
                                      <p className="m-0 text-2xs text-muted">
                                        Supports prop("Name"), title, + - * /, if(), round(), concat(), len(), min(), max()
                                      </p>
                                    </div>
                                  )}
                                  <div className="flex justify-end gap-1.5">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => setOpenMenu(null)}
                                    >
                                      Cancel
                                    </Button>
                                    <Button
                                      type="submit"
                                      size="sm"
                                      disabled={!newPropName.trim()}
                                    >
                                      Add
                                    </Button>
                                  </div>
                                </form>
                              ) : null}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {tableGroups ? (
                            tableGroups.map(({ col, cards: groupCards }) => {
                              const collapsed = collapsedTableGroups.has(col.id);
                              return (
                                <Fragment key={col.id}>
                                  <tr className="border-b border-line bg-canvas/70">
                                    <td colSpan={totalColSpan} className="px-3 py-1.5">
                                      <div className="flex items-center justify-between gap-2">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setCollapsedTableGroups((prev) => {
                                              const next = new Set(prev);
                                              if (next.has(col.id)) next.delete(col.id);
                                              else next.add(col.id);
                                              return next;
                                            });
                                          }}
                                          className="flex items-center gap-1.5 text-xs font-medium text-ink"
                                        >
                                          {collapsed ? <ChevronRight className="size-3.5 text-muted" /> : <ChevronDown className="size-3.5 text-muted" />}
                                          <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium", optionColorClasses(col.color))}>
                                            {col.label}
                                          </span>
                                          <span className="text-2xs tabular-nums text-muted">{groupCards.length}</span>
                                        </button>
                                        {tableGroupProperty ? (
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="ghost"
                                            onClick={() =>
                                              void handleCreateCardInTag("Untitled", {
                                                propertyId: tableGroupProperty.id,
                                                value: kanbanValueAfterMove(tableGroupProperty, null, KANBAN_NONE_COLUMN, col.id),
                                              })
                                            }
                                          >
                                            <Plus className="size-3" aria-hidden="true" />
                                            <span>Add</span>
                                          </Button>
                                        ) : null}
                                      </div>
                                    </td>
                                  </tr>
                                  {!collapsed ? groupCards.map(renderCardRow) : null}
                                </Fragment>
                              );
                            })
                          ) : (
                            displayedCards.map(renderCardRow)
                          )}

                          {/* + New card inline row */}
                          <tr>
                            <td
                              style={titleColStyle}
                              className={cn(
                                "border-r border-line bg-surface px-3 py-1.5",
                                displayConfig.stickyTitle && "sticky left-0 z-[var(--z-base)]",
                              )}
                            >
                              <form
                                className="flex min-w-0 items-center gap-2"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const title = newCardTitle;
                                  setNewCardTitle("");
                                  void handleCreateCardInTag(title);
                                }}
                              >
                                <Plus className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                                <input
                                  type="text"
                                  value={newCardTitle}
                                  onChange={(e) => setNewCardTitle(e.target.value)}
                                  placeholder="New card title... (Enter to add)"
                                  className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder:text-muted focus:outline-none"
                                />
                              </form>
                            </td>
                            {totalColSpan > 1 && <td colSpan={totalColSpan - 1} className="px-3 py-1.5" />}
                          </tr>
                        </tbody>
                        <tfoot>
                          <tr className="border-t border-line bg-canvas/60 text-2xs text-muted">
                            <td
                              style={titleColStyle}
                              className={cn(
                                "border-r border-line px-3 py-1.5 tabular-nums",
                                displayConfig.stickyTitle && "sticky left-0 z-[var(--z-base)] bg-canvas",
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span>{computeColumnSummary(displayConfig.summaries[TITLE_FIELD] ?? "count", displayedCards.map((c) => c.label))}</span>
                                <select
                                  aria-label="Title column summary"
                                  value={displayConfig.summaries[TITLE_FIELD] ?? "count"}
                                  onChange={(e) =>
                                    patchDisplayConfig({
                                      summaries: { ...displayConfig.summaries, [TITLE_FIELD]: e.target.value as TableSummaryMode },
                                    })
                                  }
                                  className="max-w-24 rounded border border-transparent bg-transparent text-right text-2xs text-muted hover:border-line hover:bg-surface focus:border-accent focus:outline-none"
                                >
                                  {TABLE_SUMMARY_MODES.filter((m) => !m.numericOnly && !m.checkboxOnly).map((m) => (
                                    <option key={m.mode} value={m.mode}>{m.label}</option>
                                  ))}
                                </select>
                              </div>
                            </td>
                            {visibleProperties.map((prop) => {
                              const mode = displayConfig.summaries[prop.id] ?? "none";
                              const isNum = prop.kind === "number" || prop.kind === "rollup" || prop.kind === "formula";
                              const isCheck = prop.kind === "checkbox";
                              const rawVals = displayedCards.map((c) => resolveCardValue(c, prop));
                              const summaryText = computeColumnSummary(mode, rawVals);
                              return (
                                <td key={prop.id} className="border-r border-line px-2 py-1.5 tabular-nums">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="truncate font-medium text-ink">{summaryText}</span>
                                    <select
                                      aria-label={`${prop.name} summary`}
                                      value={mode}
                                      onChange={(e) =>
                                        patchDisplayConfig({
                                          summaries: { ...displayConfig.summaries, [prop.id]: e.target.value as TableSummaryMode },
                                        })
                                      }
                                      className="max-w-24 rounded border border-transparent bg-transparent text-right text-2xs text-muted hover:border-line hover:bg-surface focus:border-accent focus:outline-none"
                                    >
                                      {TABLE_SUMMARY_MODES.filter(
                                        (m) => (!m.numericOnly || isNum) && (!m.checkboxOnly || isCheck),
                                      ).map((m) => (
                                        <option key={m.mode} value={m.mode}>{m.mode === "none" ? "Calculate" : m.label}</option>
                                      ))}
                                    </select>
                                  </div>
                                </td>
                              );
                            })}
                            {activeSystemCols.map((sysCol) => (
                              <td key={sysCol} className="border-r border-line px-2 py-1.5" />
                            ))}
                            <td className="px-2 py-1.5" />
                          </tr>
                        </tfoot>
                      </table>
                    </div>

                    {database.hasMore && (
                      <div className="mt-4 flex justify-center">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={loadingMore}
                          onClick={() => void handleLoadMoreCards()}
                        >
                          {loadingMore
                            ? "Loading…"
                            : `Load more cards (${database.cards.length} of ${totalCardCount})`}
                        </Button>
                      </div>
                    )}
                  </div>
                  );
                })() : activeView.kind === "gallery" ? (
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <TagGalleryView
                      cards={displayedCards}
                      visibleProperties={cardDisplayProperties}
                      resolveValue={resolveCardValue}
                      cardTitleById={cardTitleById}
                      selectedIds={selectedNoteIds}
                      onToggleSelect={toggleCardSelected}
                      onOpenCard={(cardId) => void navigate({ to: "/cards/$noteId", params: { noteId: cardId } })}
                      onPlaceCard={(card) => setPlacingNotes([{ id: card.id, title: card.label || "Untitled" }])}
                      onCreateCard={(title) => handleCreateCardInTag(title ?? "Untitled")}
                      creatingCard={creatingCard}
                    />
                    {database.hasMore && (
                      <div className="flex justify-center pb-6">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={loadingMore}
                          onClick={() => void handleLoadMoreCards()}
                        >
                          {loadingMore ? "Loading…" : `Load more cards (${database.cards.length} of ${totalCardCount})`}
                        </Button>
                      </div>
                    )}
                  </div>
                ) : activeView.kind === "list" ? (
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <TagListView
                      cards={displayedCards}
                      visibleProperties={cardDisplayProperties}
                      resolveValue={resolveCardValue}
                      cardTitleById={cardTitleById}
                      selectedIds={selectedNoteIds}
                      onToggleSelect={toggleCardSelected}
                      onOpenCard={(cardId) => void navigate({ to: "/cards/$noteId", params: { noteId: cardId } })}
                      onPlaceCard={(card) => setPlacingNotes([{ id: card.id, title: card.label || "Untitled" }])}
                      onCreateCard={(title) => handleCreateCardInTag(title ?? "Untitled")}
                      creatingCard={creatingCard}
                    />
                    {database.hasMore && (
                      <div className="flex justify-center pb-6">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={loadingMore}
                          onClick={() => void handleLoadMoreCards()}
                        >
                          {loadingMore ? "Loading…" : `Load more cards (${database.cards.length} of ${totalCardCount})`}
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  /* Kanban Board View */
                  <div className="flex min-h-0 flex-1 flex-col overflow-x-auto p-4">
                    {!kanbanGroupProperty ? (
                      <EmptyState
                        icon={<Kanban className="size-6" aria-hidden="true" />}
                        title="No property to group by"
                        message="Add a Select, Multi-select or Checkbox property in Table view to organize cards into columns."
                        action={
                          <Button
                            size="sm"
                            onClick={() =>
                              void createTagProperty(database.tag.id, {
                                name: "Status",
                                kind: "select",
                                options: [
                                  { id: "opt_todo", label: "To Do", color: "neutral" },
                                  { id: "opt_doing", label: "In Progress", color: "blue" },
                                  { id: "opt_done", label: "Done", color: "green" },
                                ],
                              }).then(() => refreshDatabase(database.tag.id))
                            }
                          >
                            <Plus className="size-3.5" aria-hidden="true" />
                            <span>Create Status Select property</span>
                          </Button>
                        }
                      />
                    ) : (
                      <div className="flex min-h-0 flex-1 flex-col gap-3">
                        <div className="flex min-h-0 flex-1 items-start gap-3">
                          {(displayConfig.hideEmptyColumns
                            ? kanbanColumns.filter((c) => (kanbanColumnCards.get(c.id)?.length ?? 0) > 0)
                            : kanbanColumns
                          ).map((col) => {
                            const colCards = kanbanColumnCards.get(col.id) ?? [];
                            const isRealOption = col.isOption;
                            const optionIndex = kanbanGroupProperty.options.findIndex((o) => o.id === col.id);
                            const isEditingOption = isRealOption && editingOptionId === col.id;
                            const isMenuOpen = isRealOption && openKanbanOptionId === col.id;
                            const kanbanCardProps = cardDisplayProperties.filter(
                              (p) => p.id !== kanbanGroupProperty.id,
                            );

                            return (
                              <section
                                key={col.id}
                                onDragOver={(e) => {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = "move";
                                  if (dragOverColId !== col.id) setDragOverColId(col.id);
                                }}
                                onDragLeave={(e) => {
                                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                    setDragOverColId((prev) => (prev === col.id ? null : prev));
                                  }
                                }}
                                onDrop={(e) => dropKanbanCard(e, col.id)}
                                className={cn(
                                  "flex max-h-full w-72 shrink-0 flex-col rounded-lg border bg-surface p-2.5 transition-colors",
                                  dragOverColId === col.id ? "border-accent bg-tint/30" : "border-line",
                                )}
                              >
                                <header className="relative mb-2 flex items-center justify-between gap-2">
                                  {isEditingOption ? (
                                    <form
                                      className="flex flex-1 items-center gap-1"
                                      onSubmit={(e) => {
                                        e.preventDefault();
                                        void handleRenameKanbanOption(col, editingOptionLabel);
                                      }}
                                    >
                                      <Input
                                        autoFocus
                                        value={editingOptionLabel}
                                        onChange={(e) => setEditingOptionLabel(e.target.value)}
                                        onBlur={() => void handleRenameKanbanOption(col, editingOptionLabel)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Escape") {
                                            e.stopPropagation();
                                            setEditingOptionId(null);
                                          }
                                        }}
                                        className="h-6 text-xs"
                                        aria-label="Option name"
                                      />
                                    </form>
                                  ) : (
                                    <div className="flex min-w-0 items-center gap-1.5">
                                      <span
                                        onDoubleClick={() => {
                                          if (!isRealOption) return;
                                          setEditingOptionId(col.id);
                                          setEditingOptionLabel(col.label);
                                        }}
                                        title={isRealOption ? "Double-click to rename" : undefined}
                                        className={cn(
                                          "inline-flex items-center truncate rounded-full border px-2 py-0.5 text-xs font-medium",
                                          optionColorClasses(col.color),
                                        )}
                                      >
                                        {col.label}
                                      </span>
                                      <span className="text-xs tabular-nums text-muted">{colCards.length}</span>
                                    </div>
                                  )}

                                  {isRealOption && !isEditingOption && (
                                    <div className="relative shrink-0" data-tag-popover-root={`kanban-opt-${col.id}`}>
                                      <IconButton
                                        size="xs"
                                        aria-label={`Manage ${col.label} column`}
                                        onClick={() =>
                                          setOpenKanbanOptionId((prev) => (prev === col.id ? null : col.id))
                                        }
                                      >
                                        <MoreHorizontal className="size-3.5" aria-hidden="true" />
                                      </IconButton>
                                      {isMenuOpen && (
                                        <div className="absolute right-0 top-7 z-[var(--z-popover)] w-48 rounded-lg border border-line bg-surface p-1.5">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setOpenKanbanOptionId(null);
                                              setEditingOptionId(col.id);
                                              setEditingOptionLabel(col.label);
                                            }}
                                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-tint"
                                          >
                                            <Pencil className="size-3 text-muted" aria-hidden="true" />
                                            <span>Rename option</span>
                                          </button>
                                          <div className="my-1 border-t border-line/70 px-2 py-1.5">
                                            <span className="mb-1 block text-2xs font-medium text-muted">Color</span>
                                            <div className="flex items-center gap-1.5">
                                              {TAG_OPTION_COLORS.map((swatch) => (
                                                <button
                                                  key={swatch.id}
                                                  type="button"
                                                  aria-label={`Set ${col.label} color ${swatch.id}`}
                                                  aria-pressed={col.color === swatch.id}
                                                  onClick={() => void handleRecolorKanbanOption(col, swatch.id)}
                                                  className={cn(
                                                    "size-4 rounded-full border border-line transition-transform hover:scale-110",
                                                    swatch.bg,
                                                    col.color === swatch.id && "ring-1 ring-accent ring-offset-1",
                                                  )}
                                                />
                                              ))}
                                            </div>
                                          </div>
                                          {optionIndex > 0 && (
                                            <button
                                              type="button"
                                              onClick={() => void handleMoveKanbanOption(col.id, -1)}
                                              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-tint"
                                            >
                                              <ArrowLeft className="size-3 text-muted" aria-hidden="true" />
                                              <span>Move left</span>
                                            </button>
                                          )}
                                          {optionIndex < kanbanGroupProperty.options.length - 1 && (
                                            <button
                                              type="button"
                                              onClick={() => void handleMoveKanbanOption(col.id, 1)}
                                              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ink hover:bg-tint"
                                            >
                                              <ArrowRight className="size-3 text-muted" aria-hidden="true" />
                                              <span>Move right</span>
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setOpenKanbanOptionId(null);
                                              setDeletingKanbanOption(col);
                                            }}
                                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-danger hover:bg-tint"
                                          >
                                            <Trash2 className="size-3" aria-hidden="true" />
                                            <span>Delete option</span>
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </header>

                                <div className="flex-1 space-y-2 overflow-y-auto no-scrollbar">
                                  {colCards.map((card) => (
                                    <article
                                      key={card.id}
                                      draggable
                                      onDragStart={(e) => {
                                        e.dataTransfer.effectAllowed = "move";
                                        e.dataTransfer.setData("text/plain", card.id);
                                        setDraggingCardId(card.id);
                                        setDraggingFromColId(col.id);
                                      }}
                                      onDragOver={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                      }}
                                      onDrop={(e) => {
                                        e.stopPropagation();
                                        dropKanbanCard(e, col.id, card.id);
                                      }}
                                      onDragEnd={() => {
                                        setDraggingCardId(null);
                                        setDraggingFromColId(null);
                                        setDragOverColId(null);
                                      }}
                                      className={cn(
                                        "group/kcard cursor-grab rounded-lg border border-line bg-canvas p-2.5 transition-colors hover:border-accent/50 active:cursor-grabbing",
                                        draggingCardId === card.id && "opacity-60",
                                      )}
                                    >
                                      <div className="flex items-start gap-1.5">
                                        <input
                                          type="checkbox"
                                          aria-label={`Select ${card.label || "Untitled"}`}
                                          checked={selectedNoteIds.has(card.id)}
                                          onChange={() => toggleCardSelected(card.id)}
                                          className="mt-0.5 size-3.5 shrink-0 accent-accent"
                                        />
                                        <button
                                          type="button"
                                          onClick={(e) => handleOpenCard(e, card)}
                                          className="min-w-0 flex-1 text-left text-xs font-medium text-ink hover:text-accent"
                                        >
                                          {card.label || "Untitled"}
                                        </button>
                                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/kcard:opacity-100 group-focus-within/kcard:opacity-100">
                                          <IconButton
                                            size="xs"
                                            aria-label={`Open ${card.label || "Untitled"} in side panel`}
                                            onClick={() =>
                                              openNoteInSideCards(card.id, { focusDock: true })
                                            }
                                          >
                                            <ExternalLink className="size-3" aria-hidden="true" />
                                          </IconButton>
                                          <IconButton
                                            size="xs"
                                            aria-label={`Place ${card.label || "Untitled"} in workspace`}
                                            onClick={() =>
                                              setPlacingNotes([
                                                {
                                                  id: card.id,
                                                  title: card.label || "Untitled",
                                                },
                                              ])
                                            }
                                          >
                                            <MapPin className="size-3" aria-hidden="true" />
                                          </IconButton>
                                        </div>
                                      </div>
                                      {(() => {
                                        const rawExcerpt = (card.excerpt ?? "").trim();
                                        const label = (card.label ?? "").trim();
                                        const snippet = label && rawExcerpt.startsWith(label)
                                          ? rawExcerpt.slice(label.length).replace(/^\s+/, "")
                                          : rawExcerpt;
                                        return snippet ? (
                                          <p className="mt-1 line-clamp-2 text-2xs text-muted">{snippet}</p>
                                        ) : null;
                                      })()}
                                      {kanbanCardProps.length > 0 ? (
                                        <div className="mt-2 space-y-1 border-t border-line/60 pt-1.5">
                                          {kanbanCardProps.map((prop) => {
                                            const rawVal = resolveCardValue(card, prop);
                                            if (prop.kind === "multi_select" && Array.isArray(rawVal) && rawVal.length > 0) {
                                              const opts = rawVal
                                                .map((id) => prop.options.find((o) => o.id === String(id)))
                                                .filter((o): o is TagPropertyOption => Boolean(o));
                                              if (opts.length === 0) return null;
                                              return (
                                                <div key={prop.id} className="flex flex-wrap items-center gap-1">
                                                  {opts.slice(0, 4).map((opt) => {
                                                    const tone = TAG_OPTION_COLORS.find((c) => c.id === opt.color) ?? TAG_OPTION_COLORS[0];
                                                    return (
                                                      <span
                                                        key={opt.id}
                                                        className={cn("max-w-[104px] truncate rounded px-1.5 py-0.5 text-2xs font-medium", tone.bg, tone.text)}
                                                      >
                                                        {opt.label}
                                                      </span>
                                                    );
                                                  })}
                                                  {opts.length > 4 && (
                                                    <span className="text-2xs text-muted">+{opts.length - 4}</span>
                                                  )}
                                                </div>
                                              );
                                            }
                                            if (prop.kind === "select" && typeof rawVal === "string" && rawVal) {
                                              const opt = prop.options.find((o) => o.id === rawVal);
                                              if (!opt) return null;
                                              const tone = TAG_OPTION_COLORS.find((c) => c.id === opt.color) ?? TAG_OPTION_COLORS[0];
                                              return (
                                                <div key={prop.id} className="flex items-center justify-between gap-2 text-2xs">
                                                  <span className="truncate text-muted">{prop.name}</span>
                                                  <span className={cn("max-w-[120px] truncate rounded px-1.5 py-0.5 text-2xs font-medium", tone.bg, tone.text)}>
                                                    {opt.label}
                                                  </span>
                                                </div>
                                              );
                                            }
                                            const formatted = formatPropertyDisplayValue(
                                              prop,
                                              rawVal,
                                              cardTitleById,
                                            );
                                            if (!formatted && prop.kind !== "checkbox") return null;
                                            return (
                                              <div
                                                key={prop.id}
                                                className="flex items-center justify-between gap-2 text-2xs"
                                              >
                                                <span className="truncate text-muted">{prop.name}</span>
                                                <span className="truncate font-medium text-ink tabular-nums">
                                                  {prop.kind === "checkbox"
                                                    ? rawVal
                                                      ? "Yes"
                                                      : "No"
                                                    : formatted}
                                                </span>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      ) : null}
                                      <div className="mt-2 flex items-center justify-end">
                                        <select
                                          aria-label={`Move ${card.label || "Untitled"} to column`}
                                          value={col.id}
                                          onChange={(e) => {
                                            const targetId = e.target.value;
                                            void handleMoveKanbanCard(card.id, col.id, targetId);
                                          }}
                                          className="h-5 max-w-full rounded border border-line bg-surface px-1 text-2xs text-muted focus:border-accent focus:text-ink focus:outline-none"
                                        >
                                          {kanbanColumns.map((target) => (
                                            <option key={target.id} value={target.id}>
                                              {target.label}
                                            </option>
                                          ))}
                                        </select>
                                      </div>
                                    </article>
                                  ))}
                                </div>

                                <form
                                  className="mt-2 border-t border-line pt-2"
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    const draft = kanbanDraftByCol[col.id] ?? "";
                                    setKanbanDraftByCol((prev) => ({ ...prev, [col.id]: "" }));
                                    void handleCreateCardInTag(draft, {
                                      propertyId: kanbanGroupProperty.id,
                                      value: kanbanValueAfterMove(kanbanGroupProperty, null, KANBAN_NONE_COLUMN, col.id),
                                    });
                                  }}
                                >
                                  <input
                                    type="text"
                                    value={kanbanDraftByCol[col.id] ?? ""}
                                    onChange={(e) =>
                                      setKanbanDraftByCol((prev) => ({
                                        ...prev,
                                        [col.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="+ New card..."
                                    className="w-full rounded-md px-1.5 py-1 text-xs text-ink placeholder:text-muted focus:bg-tint focus:outline-none"
                                  />
                                </form>
                              </section>
                            );
                          })}

                          {/* + Add option column */}
                          {kanbanGroupProperty.kind !== "checkbox" && <div className="w-60 shrink-0 rounded-lg border border-dashed border-line bg-surface/60 p-2.5">
                            {addingOption ? (
                              <form onSubmit={handleAddKanbanOption} className="space-y-2">
                                <Input
                                  autoFocus
                                  value={newOptionLabel}
                                  onChange={(e) => setNewOptionLabel(e.target.value)}
                                  placeholder="Option name..."
                                  className="h-7 text-xs"
                                />
                                <div className="flex justify-end gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setAddingOption(false)}
                                  >
                                    Cancel
                                  </Button>
                                  <Button
                                    type="submit"
                                    size="sm"
                                    disabled={!newOptionLabel.trim()}
                                  >
                                    Add
                                  </Button>
                                </div>
                              </form>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="w-full justify-start"
                                onClick={() => setAddingOption(true)}
                              >
                                <Plus className="size-3.5" aria-hidden="true" />
                                <span>Add option</span>
                              </Button>
                            )}
                          </div>}
                        </div>

                        {database.hasMore && (
                          <div className="flex justify-center py-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={loadingMore}
                              onClick={() => void handleLoadMoreCards()}
                            >
                              {loadingMore
                                ? "Loading…"
                                : `Load more cards (${database.cards.length} of ${totalCardCount})`}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : null}
          </AsyncStateView>
        )}
      </div>

      <PlaceCardInWorkspaceDialog
        notes={placingNotes}
        loadWorkspaces={loadWorkspaces}
        onClose={() => setPlacingNotes([])}
      />

      <Dialog
        open={Boolean(configuringProp)}
        onOpenChange={(open) => {
          if (!open) setConfiguringProp(null);
        }}
      >
        <DialogContent size="sm" padded={false}>
          <DialogDescription className="sr-only">
            Configure computed property settings.
          </DialogDescription>
          <DialogHeader
            title={
              configuringProp?.kind === "rollup"
                ? `Configure Rollup · ${configuringProp.name}`
                : `Configure Formula · ${configuringProp?.name ?? ""}`
            }
            subtitle={
              configuringProp?.kind === "rollup"
                ? "Aggregate values from linked cards in a Relation property."
                : 'Compute values using prop("Name"), title, arithmetic, and helpers.'
            }
            closeLabel="Close property configuration"
            onClose={() => setConfiguringProp(null)}
          />
          {configuringProp ? (
            <form
              className="space-y-3 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSavePropertyConfig();
              }}
            >
              {configuringProp.kind === "rollup" ? (
                <>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-ink">Relation property</label>
                    <select
                      aria-label="Rollup relation property"
                      value={configuringPropConfig.relationPropertyId ?? ""}
                      onChange={(e) =>
                        setConfiguringPropConfig((prev) => ({
                          ...prev,
                          relationPropertyId: e.target.value,
                        }))
                      }
                      className="w-full rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink"
                    >
                      <option value="">Select a Relation property…</option>
                      {relationProperties.map((rel) => (
                        <option key={rel.id} value={rel.id}>
                          {rel.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-ink">Target property</label>
                    <select
                      aria-label="Rollup target property"
                      value={configuringPropConfig.targetPropertyId ?? "title"}
                      onChange={(e) =>
                        setConfiguringPropConfig((prev) => ({
                          ...prev,
                          targetPropertyId: e.target.value,
                        }))
                      }
                      className="w-full rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink"
                    >
                      <option value="title">Related Title</option>
                      {(database?.properties ?? [])
                        .filter((p) => p.kind !== "rollup" && p.kind !== "formula")
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-ink">Aggregation</label>
                    <select
                      aria-label="Rollup aggregation"
                      value={configuringPropConfig.aggregation ?? "count"}
                      onChange={(e) =>
                        setConfiguringPropConfig((prev) => ({
                          ...prev,
                          aggregation: e.target.value as RollupAggregation,
                        }))
                      }
                      className="w-full rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink"
                    >
                      {ROLLUP_AGGREGATIONS.map((agg) => (
                        <option key={agg.value} value={agg.value}>
                          {agg.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              ) : (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-ink">Formula expression</label>
                  <Input
                    autoFocus
                    value={configuringPropConfig.expression ?? ""}
                    onChange={(e) =>
                      setConfiguringPropConfig({ expression: e.target.value })
                    }
                    placeholder='e.g. if(prop("Score") >= 80, "High", "Normal")'
                    aria-label="Formula expression"
                    className="font-mono text-xs"
                  />
                  <p className="m-0 text-2xs text-muted">
                    Available: <code>prop("Name")</code>, <code>title</code>,{" "}
                    <code>+ - * / == != &lt; &gt;</code>, <code>if()</code>,{" "}
                    <code>round()</code>, <code>concat()</code>, <code>len()</code>,{" "}
                    <code>min()</code>, <code>max()</code>, <code>abs()</code>,{" "}
                    <code>empty()</code>.
                  </p>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setConfiguringProp(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm">
                  Save
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deletingTag)}
        title={deletingTag ? `Delete tag #${deletingTag.name}?` : "Delete tag?"}
        description="Cards tagged with this tag will be preserved."
        confirmLabel="Delete tag"
        onOpenChange={(open) => { if (!open) setDeletingTag(null); }}
        onConfirm={() => void handleConfirmDeleteTag()}
      />

      <ConfirmDialog
        open={Boolean(deletingProperty)}
        title={deletingProperty ? `Delete property “${deletingProperty.name}”?` : "Delete property?"}
        description="This permanently removes the property column and its saved values across cards."
        confirmLabel="Delete property"
        onOpenChange={(open) => { if (!open) setDeletingProperty(null); }}
        onConfirm={() => void handleConfirmDeleteProperty()}
      />

      <ConfirmDialog
        open={Boolean(deletingKanbanOption)}
        title={deletingKanbanOption ? `Delete option “${deletingKanbanOption.label}”?` : "Delete option?"}
        description="Cards in this column will be moved to the ungrouped column."
        confirmLabel="Delete option"
        onOpenChange={(open) => { if (!open) setDeletingKanbanOption(null); }}
        onConfirm={() => void handleConfirmDeleteKanbanOption()}
      />
    </div>
  );
}
