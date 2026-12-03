import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Columns3,
  Copy,
  Download,
  ExternalLink,
  Filter,
  Kanban,
  MapPin,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plus,
  Table2,
  Tags,
  Trash2,
  X,
} from "lucide-react";
import type { WorkspaceSummary } from "../../entities/workspace";
import {
  TAG_OPTION_COLORS,
  TAG_PROPERTY_KINDS,
  TagPropertyValueCell,
  evaluateTagFilter,
  formatPropertyDisplayValue,
  serializeTagTableCsv,
  serializeTagTableExcelXml,
  serializeTagTableTsv,
  sortTagCards,
  type CardPropertyValue,
  type Note,
  type NoteSummary,
  type Tag,
  type TagDatabase,
  type TagFilterGroup,
  type TagFilterOperator,
  type TagProperty,
  type TagPropertyKind,
  type TagPropertyOption,
  type TagSortRule,
  type TagView,
} from "../../modules/note-editor";
import {
  AsyncStateView,
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Input,
  SearchInput,
  cn,
} from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { openNoteInSideCards } from "../shell/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";

const TAG_DATABASE_PAGE_SIZE = 100;
const FILTER_DEBOUNCE_MS = 300;

type TagsPageProps = {
  initialTagId?: string;
  listTags: () => Promise<Tag[]>;
  createTag: (name: string) => Promise<Tag>;
  renameTag: (tagId: string, name: string) => Promise<Tag>;
  deleteTag: (tagId: string) => Promise<void>;
  getTagDatabase: (tagId: string, options?: { limit?: number; offset?: number }) => Promise<TagDatabase>;
  createTagProperty: (
    tagId: string,
    input: { name: string; kind: TagPropertyKind; options?: TagPropertyOption[] },
  ) => Promise<TagProperty>;
  updateTagProperty: (
    tagId: string,
    propId: string,
    patch: { name?: string; kind?: TagPropertyKind; options?: TagPropertyOption[]; sortOrder?: number },
  ) => Promise<TagProperty>;
  deleteTagProperty: (tagId: string, propId: string) => Promise<void>;
  createTagView: (
    tagId: string,
    input: { name: string; kind: "table" | "kanban"; groupByPropertyId?: string },
  ) => Promise<TagView>;
  updateTagView: (
    tagId: string,
    viewId: string,
    patch: {
      name?: string;
      kind?: "table" | "kanban";
      groupByPropertyId?: string;
      filter?: TagFilterGroup;
      sort?: TagSortRule[];
      hiddenColumns?: string[];
      sortOrder?: number;
    },
  ) => Promise<TagView>;
  deleteTagView: (tagId: string, viewId: string) => Promise<void>;
  putCardPropertyValue: (
    noteId: string,
    propId: string,
    value: unknown,
  ) => Promise<CardPropertyValue>;
  createNoteWithTitle: (title: string) => Promise<Note>;
  assignNoteTag: (noteId: string, tagId: string) => Promise<void>;
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
};

type FilterOperatorOption = { value: TagFilterOperator; label: string };

const NUMBER_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is", label: "=" },
  { value: "is_not", label: "!=" },
  { value: "gt", label: ">" },
  { value: "lt", label: "<" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
];

const CHECKBOX_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is_checked", label: "Is checked" },
  { value: "is_unchecked", label: "Is unchecked" },
];

const DATE_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is", label: "=" },
  { value: "lt", label: "Before" },
  { value: "gt", label: "After" },
  { value: "is_empty", label: "Is empty" },
];

const SELECT_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "is", label: "Is" },
  { value: "is_not", label: "Is not" },
  { value: "is_empty", label: "Is empty" },
];

const TEXT_OPERATORS: ReadonlyArray<FilterOperatorOption> = [
  { value: "contains", label: "Contains" },
  { value: "does_not_contain", label: "Not contains" },
  { value: "is", label: "=" },
  { value: "is_empty", label: "Is empty" },
];

function operatorsForField(
  field: string,
  propertiesById: ReadonlyMap<string, TagProperty>,
): ReadonlyArray<FilterOperatorOption> {
  if (field === "title") return TEXT_OPERATORS;
  if (field === "created_at" || field === "updated_at") return DATE_OPERATORS;
  const kind = propertiesById.get(field)?.kind;
  switch (kind) {
    case "number":
      return NUMBER_OPERATORS;
    case "checkbox":
      return CHECKBOX_OPERATORS;
    case "date":
      return DATE_OPERATORS;
    case "select":
    case "multi_select":
      return SELECT_OPERATORS;
    case "text":
    case "url":
    case "email":
    case "phone":
    default:
      return TEXT_OPERATORS;
  }
}

function operatorNeedsValue(operator: TagFilterOperator): boolean {
  return (
    operator !== "is_empty"
    && operator !== "is_not_empty"
    && operator !== "is_checked"
    && operator !== "is_unchecked"
  );
}

function optionColorClasses(colorId: string): string {
  const found = TAG_OPTION_COLORS.find((c) => c.id === colorId) ?? TAG_OPTION_COLORS[0];
  return `${found.bg} ${found.text} border-line`;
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
  deleteTag,
  getTagDatabase,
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
  const [creatingTag, setCreatingTag] = useState(false);
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [editingTagName, setEditingTagName] = useState("");

  const [database, setDatabase] = useState<TagDatabase | null>(null);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [loadingTags, setLoadingTags] = useState(true);
  const [loadingDb, setLoadingDb] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openMenu, setOpenMenu] = useState<
    "filter" | "sort" | "columns" | "export" | "addView" | "addProp" | null
  >(null);
  const [mobileTagsOpen, setMobileTagsOpen] = useState(false);
  const [editingViewId, setEditingViewId] = useState<string | null>(null);
  const [editingViewName, setEditingViewName] = useState("");

  const [newPropName, setNewPropName] = useState("");
  const [newPropKind, setNewPropKind] = useState<TagPropertyKind>("text");
  const [editingPropId, setEditingPropId] = useState<string | null>(null);
  const [editingPropName, setEditingPropName] = useState("");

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
  const [cardOrderByView, setCardOrderByView] = useState<Record<string, string[]>>({});
  const [placingNote, setPlacingNote] = useState<{ id: string; title: string } | null>(null);
  const [deletingTag, setDeletingTag] = useState<Tag | null>(null);
  const [deletingProperty, setDeletingProperty] = useState<TagProperty | null>(null);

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

  const refreshTags = useCallback(async (preferredId?: string | null) => {
    setLoadingTags(true);
    setError(null);
    try {
      const list = await listTags();
      setTags(list);
      setSelectedTagId((prev) => {
        const candidate = preferredId ?? prev ?? initialTagId ?? null;
        if (candidate && list.some((t) => t.id === candidate)) return candidate;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tags");
    } finally {
      setLoadingTags(false);
    }
  }, [initialTagId, listTags]);

  const refreshDatabase = useCallback(async (tagId: string) => {
    setLoadingDb(true);
    setError(null);
    try {
      const db = await getTagDatabase(tagId, { offset: 0, limit: TAG_DATABASE_PAGE_SIZE });
      setDatabase(db);
      setActiveViewId((prev) => {
        if (prev && db.views.some((v) => v.id === prev)) return prev;
        return db.views[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tag database");
    } finally {
      setLoadingDb(false);
    }
  }, [getTagDatabase]);

  const handleLoadMoreCards = useCallback(async () => {
    if (!database || !database.hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await getTagDatabase(database.tag.id, {
        offset: database.cards.length,
        limit: TAG_DATABASE_PAGE_SIZE,
      });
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
    if (!selectedTagId) {
      setDatabase(null);
      setActiveViewId(null);
      return;
    }
    void refreshDatabase(selectedTagId);
  }, [refreshDatabase, selectedTagId]);

  const selectTag = (tagId: string) => {
    setSelectedTagId(tagId);
    setOpenMenu(null);
    setOpenKanbanOptionId(null);
    setMobileTagsOpen(false);
    void navigate({ to: "/tags" as "/", search: { tagId } as Record<string, unknown> });
  };

  const filteredTags = useMemo(() => {
    const q = tagQuery.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((t) => t.name.toLowerCase().includes(q));
  }, [tagQuery, tags]);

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

  const selectProperties = useMemo(
    () => (database?.properties ?? []).filter((p) => p.kind === "select"),
    [database],
  );

  const kanbanGroupProperty = useMemo(() => {
    if (!database) return null;
    if (activeView?.groupByPropertyId) {
      const found = selectProperties.find((p) => p.id === activeView.groupByPropertyId);
      if (found) return found;
    }
    return selectProperties[0] ?? null;
  }, [activeView, database, selectProperties]);

  const effectiveFilter = useMemo<TagFilterGroup>(
    () => filterDraft ?? activeView?.filter ?? { conjunction: "and", rules: [] },
    [activeView?.filter, filterDraft],
  );

  const displayedCards = useMemo(() => {
    if (!database) return [];
    const sorts = activeView?.sort ?? [];
    const emptyMap = new Map<string, unknown>();
    const filtered = database.cards.filter((card) =>
      evaluateTagFilter(
        card,
        valuesByCardId.get(card.id) ?? emptyMap,
        propertiesById,
        effectiveFilter,
        cardTitleById,
      ),
    );
    const sorted = sortTagCards(filtered, valuesByCardId, propertiesById, sorts, cardTitleById);
    const manualOrder = activeView ? cardOrderByView[activeView.id] : undefined;
    if (!manualOrder || manualOrder.length === 0 || sorts.length > 0) {
      return sorted;
    }
    const orderIdx = new Map(manualOrder.map((id, idx) => [id, idx]));
    return [...sorted].sort((a, b) => {
      const ia = orderIdx.get(a.id);
      const ib = orderIdx.get(b.id);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return 0;
    });
  }, [activeView, cardOrderByView, cardTitleById, database, effectiveFilter, propertiesById, valuesByCardId]);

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

  const handleCommitRenameTag = async (tagId: string) => {
    const trimmed = editingTagName.trim().replace(/^#/, "");
    setEditingTagId(null);
    if (!trimmed) return;
    try {
      const updated = await renameTag(tagId, trimmed);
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
      kind: "table" | "kanban";
      groupByPropertyId: string;
      filter: TagFilterGroup;
      sort: TagSortRule[];
      hiddenColumns: string[];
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
      kind: "table" | "kanban";
      groupByPropertyId: string;
      filter: TagFilterGroup;
      sort: TagSortRule[];
      hiddenColumns: string[];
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

  const handleCreateView = async (kind: "table" | "kanban") => {
    if (!database) return;
    setOpenMenu(null);
    const name = kind === "kanban" ? "Kanban" : "Table";
    try {
      const created = await createTagView(database.tag.id, {
        name,
        kind,
        groupByPropertyId: kind === "kanban" ? selectProperties[0]?.id : undefined,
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
      const created = await createTagProperty(database.tag.id, {
        name: trimmed,
        kind: newPropKind,
        options: defaultOptions,
      });
      setDatabase((prev) =>
        prev ? { ...prev, properties: [...prev.properties, created] } : prev,
      );
      setNewPropName("");
      setOpenMenu(null);
    } catch (err) {
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to add property",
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
    if (!database) return;
    const title = titleInput.trim() || "Untitled";
    try {
      const created = await createNoteWithTitle(title);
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
    if (database) {
      const affected = database.cards.filter(
        (c) => valuesByCardId.get(c.id)?.get(kanbanGroupProperty.id) === target.id,
      );
      for (const card of affected) {
        await handleChangePropertyValue(card.id, kanbanGroupProperty.id, null);
      }
    }
  };

  const handleMoveKanbanCard = async (
    cardId: string,
    targetColId: string,
    insertBeforeCardId?: string,
  ) => {
    if (!kanbanGroupProperty || !activeView) return;
    setCardOrderByView((prev) => {
      const base = prev[activeView.id]?.length
        ? [...prev[activeView.id]]
        : displayedCards.map((c) => c.id);
      const filtered = base.filter((id) => id !== cardId);
      if (insertBeforeCardId && insertBeforeCardId !== cardId) {
        const idx = filtered.indexOf(insertBeforeCardId);
        if (idx >= 0) {
          filtered.splice(idx, 0, cardId);
        } else {
          filtered.push(cardId);
        }
      } else {
        filtered.push(cardId);
      }
      return { ...prev, [activeView.id]: filtered };
    });

    const currentVal = valuesByCardId.get(cardId)?.get(kanbanGroupProperty.id);
    const knownIds = new Set(kanbanGroupProperty.options.map((o) => o.id));
    const currentColId =
      typeof currentVal === "string" && knownIds.has(currentVal) ? currentVal : "__none__";
    if (currentColId !== targetColId) {
      const nextVal = targetColId === "__none__" ? null : targetColId;
      await handleChangePropertyValue(cardId, kanbanGroupProperty.id, nextVal);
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

  const buildExportGrid = () => {
    const headers = ["Title", ...visibleProperties.map((p) => p.name)];
    const rows = displayedCards.map((card) => {
      const cardValues = valuesByCardId.get(card.id);
      return [
        card.label || "Untitled",
        ...visibleProperties.map((prop) =>
          formatPropertyDisplayValue(prop, cardValues?.get(prop.id) ?? null, cardTitleById),
        ),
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
          className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3 max-[760px]:pl-11"
          style={{ paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))" }}
        >
          <div className="flex items-center gap-2">
            <TabHistoryControls />
            <h1 className="text-sm font-semibold text-ink">Tags</h1>
          </div>
          <span className="text-xs tabular-nums text-muted">{tags.length}</span>
        </div>

        <div className="space-y-2 border-b border-line p-2.5">
          <SearchInput
            value={tagQuery}
            onChange={(value) => setTagQuery(value)}
            placeholder="Filter tags..."
            aria-label="Filter tags"
          />
          <form onSubmit={handleCreateTag} className="flex items-center gap-1.5">
            <Input
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="New tag..."
              className="h-7 text-xs"
            />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={creatingTag || !newTagName.trim()}
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </Button>
          </form>
        </div>

        <div className="flex-1 overflow-y-auto p-1.5 no-scrollbar">
          {loadingTags ? (
            <p className="px-2 py-3 text-xs text-muted">Loading tags...</p>
          ) : filteredTags.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted">No tags found.</p>
          ) : (
            <ul className="space-y-0.5">
              {filteredTags.map((tag) => {
                const isSelected = tag.id === selectedTagId;
                const isEditing = editingTagId === tag.id;
                return (
                  <li key={tag.id} className="group flex items-center gap-1">
                    {isEditing ? (
                      <form
                        className="flex flex-1 items-center gap-1 px-1 py-0.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleCommitRenameTag(tag.id);
                        }}
                      >
                        <Input
                          autoFocus
                          value={editingTagName}
                          onChange={(e) => setEditingTagName(e.target.value)}
                          onBlur={() => void handleCommitRenameTag(tag.id)}
                          className="h-7 text-xs"
                        />
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => selectTag(tag.id)}
                          className={cn(
                            "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                            isSelected
                              ? "bg-tint font-medium text-accent"
                              : "text-ink hover:bg-tint",
                          )}
                        >
                          <Tags className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                          <span className="truncate">#{tag.name}</span>
                        </button>
                        <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100">
                          <IconButton
                            size="sm"
                            aria-label={`Rename #${tag.name}`}
                            onClick={() => {
                              setEditingTagId(tag.id);
                              setEditingTagName(tag.name);
                            }}
                          >
                            <Pencil className="size-3" aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            size="sm"
                            aria-label={`Delete #${tag.name}`}
                            onClick={() => setDeletingTag(tag)}
                          >
                            <Trash2 className="size-3" aria-hidden="true" />
                          </IconButton>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      {/* Main Tag Database Workspace */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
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
                      <h2 className="truncate text-lg font-semibold text-ink">#{database.tag.name}</h2>
                      <span className="shrink-0 rounded-full border border-line bg-canvas px-2 py-0.5 text-xs tabular-nums text-muted">
                        {database.hasMore || displayedCards.length !== database.cards.length
                          ? `${displayedCards.length} of ${totalCardCount} cards`
                          : `${totalCardCount} ${totalCardCount === 1 ? "card" : "cards"}`}
                      </span>
                    </div>

                    <div className="relative flex flex-wrap items-center gap-1.5">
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
                                      <option value="title">Title</option>
                                      {database.properties.map((p) => (
                                        <option key={p.id} value={p.id}>
                                          {p.name}
                                        </option>
                                      ))}
                                    </select>
                                    <select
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
                                      selectedProp?.kind === "select" && selectedProp.options.length > 0 ? (
                                        <select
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
                                            selectedProp?.kind === "date"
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

                      {/* Columns (Table) or Group by (Kanban) */}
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
                            <div className="absolute right-0 top-9 z-[var(--z-popover)] w-56 rounded-lg border border-line bg-surface p-2.5">
                              <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-ink">
                                <span>Visible columns</span>
                                <IconButton size="sm" aria-label="Close columns" onClick={() => setOpenMenu(null)}>
                                  <X className="size-3.5" aria-hidden="true" />
                                </IconButton>
                              </div>
                              {database.properties.length === 0 ? (
                                <p className="py-1 text-xs text-muted">No properties yet.</p>
                              ) : (
                                <ul className="space-y-1">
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
                                          />
                                          <span className="truncate">{prop.name}</span>
                                        </label>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </div>
                          ) : null}
                        </div>
                      ) : selectProperties.length > 0 ? (
                        <label className="flex items-center gap-1.5 text-xs text-muted">
                          <span>Group by</span>
                          <select
                            value={kanbanGroupProperty?.id ?? ""}
                            onChange={(e) =>
                              void patchActiveView({ groupByPropertyId: e.target.value })
                            }
                            className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink"
                          >
                            {selectProperties.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : null}

                      {/* Export / More Menu */}
                      <div className="relative" data-tag-popover-root="export">
                        <IconButton
                          size="sm"
                          aria-label="Export table options"
                          onClick={() => setOpenMenu((m) => (m === "export" ? null : "export"))}
                        >
                          <MoreHorizontal className="size-4" aria-hidden="true" />
                        </IconButton>
                        {openMenu === "export" ? (
                          <div className="absolute right-0 top-9 z-[var(--z-popover)] w-48 rounded-lg border border-line bg-surface p-1.5">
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
                        <div className="absolute left-0 top-8 z-[var(--z-popover)] w-40 rounded-lg border border-line bg-surface p-1.5">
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
                        </div>
                      ) : null}
                    </div>
                  </div>
                </header>

                {/* Active View Body */}
                {activeView.kind === "table" ? (
                  <div className="min-h-0 flex-1 overflow-auto p-4">
                    <div className="inline-block min-w-full rounded-lg border border-line bg-surface">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-line bg-canvas text-muted">
                            <th className="min-w-56 border-r border-line px-3 py-2 font-medium">
                              Title
                            </th>
                            {visibleProperties.map((prop) => (
                              <th
                                key={prop.id}
                                className="group min-w-40 border-r border-line px-3 py-2 font-medium"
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
                                  <div className="flex items-center justify-between gap-1.5">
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
                                    <button
                                      type="button"
                                      aria-label={`Delete property ${prop.name}`}
                                      onClick={() => setDeletingProperty(prop)}
                                      className="rounded-md opacity-0 transition-opacity hover:text-ink group-hover:opacity-100"
                                    >
                                      <Trash2 className="size-3" aria-hidden="true" />
                                    </button>
                                  </div>
                                )}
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
                                  className="absolute right-0 top-9 z-[var(--z-popover)] w-60 space-y-2 rounded-lg border border-line bg-surface p-3 font-normal"
                                >
                                  <Input
                                    autoFocus
                                    value={newPropName}
                                    onChange={(e) => setNewPropName(e.target.value)}
                                    placeholder="Property name..."
                                    className="h-7 text-xs"
                                  />
                                  <select
                                    value={newPropKind}
                                    onChange={(e) =>
                                      setNewPropKind(e.target.value as TagPropertyKind)
                                    }
                                    className="w-full rounded-md border border-line bg-canvas px-2 py-1 text-xs text-ink"
                                  >
                                    {TAG_PROPERTY_KINDS.map((kind) => (
                                      <option key={kind.kind} value={kind.kind}>
                                        {kind.label}
                                      </option>
                                    ))}
                                  </select>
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
                          {displayedCards.map((card) => (
                            <tr
                              key={card.id}
                              className="border-b border-line transition-colors hover:bg-tint/40"
                            >
                              <td className="border-r border-line px-3 py-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={(e) => handleOpenCard(e, card)}
                                    title="Click to open, Alt+Click to open in Side Panel"
                                    className="truncate text-left font-medium text-ink hover:text-accent"
                                  >
                                    {card.label || "Untitled"}
                                  </button>
                                  <div className="flex shrink-0 items-center gap-0.5">
                                    <IconButton
                                      size="sm"
                                      aria-label={`Open ${card.label || "Untitled"} in side panel`}
                                      onClick={() =>
                                        openNoteInSideCards(card.id, { focusDock: true })
                                      }
                                    >
                                      <ExternalLink className="size-3" aria-hidden="true" />
                                    </IconButton>
                                    <IconButton
                                      size="sm"
                                      aria-label={`Place ${card.label || "Untitled"} in workspace`}
                                      onClick={() =>
                                        setPlacingNote({
                                          id: card.id,
                                          title: card.label || "Untitled",
                                        })
                                      }
                                    >
                                      <MapPin className="size-3" aria-hidden="true" />
                                    </IconButton>
                                  </div>
                                </div>
                              </td>
                              {visibleProperties.map((prop) => (
                                <td key={prop.id} className="border-r border-line px-2 py-1">
                                  <TagPropertyValueCell
                                    property={prop}
                                    value={valuesByCardId.get(card.id)?.get(prop.id) ?? null}
                                    onCommit={(nextVal) =>
                                      void handleChangePropertyValue(card.id, prop.id, nextVal)
                                    }
                                    onUpdatePropertyOptions={(nextOpts) =>
                                      void handleUpdatePropertyOptions(prop, nextOpts)
                                    }
                                  />
                                </td>
                              ))}
                              <td className="px-2 py-1" />
                            </tr>
                          ))}

                          {/* + New card inline row */}
                          <tr>
                            <td colSpan={visibleProperties.length + 2} className="px-3 py-1.5">
                              <form
                                className="flex items-center gap-2"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  const title = newCardTitle;
                                  setNewCardTitle("");
                                  void handleCreateCardInTag(title);
                                }}
                              >
                                <Plus className="size-3.5 text-muted" aria-hidden="true" />
                                <input
                                  type="text"
                                  value={newCardTitle}
                                  onChange={(e) => setNewCardTitle(e.target.value)}
                                  placeholder="New card title... (press Enter)"
                                  className="w-full bg-transparent text-xs text-ink placeholder:text-muted focus:outline-none"
                                />
                              </form>
                            </td>
                          </tr>
                        </tbody>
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
                ) : (
                  /* Kanban Board View */
                  <div className="flex min-h-0 flex-1 flex-col overflow-x-auto p-4">
                    {!kanbanGroupProperty ? (
                      <EmptyState
                        icon={<Kanban className="size-6" aria-hidden="true" />}
                        title="No Select property to group by"
                        message="Add a Select property in Table view to organize cards into Kanban columns."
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
                          {[
                            { id: "__none__", label: `No ${kanbanGroupProperty.name}`, color: "neutral" },
                            ...kanbanGroupProperty.options,
                          ].map((col, colIndex) => {
                            const knownIds = new Set(kanbanGroupProperty.options.map((o) => o.id));
                            const colCards = displayedCards.filter((card) => {
                              const val = valuesByCardId.get(card.id)?.get(kanbanGroupProperty.id);
                              if (col.id === "__none__") {
                                return val === null || val === undefined || val === "" || (typeof val === "string" && !knownIds.has(val));
                              }
                              return val === col.id;
                            });
                            const isRealOption = col.id !== "__none__";
                            const optionIndex = colIndex - 1;
                            const isEditingOption = isRealOption && editingOptionId === col.id;
                            const isMenuOpen = isRealOption && openKanbanOptionId === col.id;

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
                                onDrop={(e) => {
                                  e.preventDefault();
                                  setDragOverColId(null);
                                  const droppedId = draggingCardId || e.dataTransfer.getData("text/plain");
                                  if (!droppedId) return;
                                  setDraggingCardId(null);
                                  void handleMoveKanbanCard(droppedId, col.id);
                                }}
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
                                      }}
                                      onDragOver={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                      }}
                                      onDrop={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setDragOverColId(null);
                                        const droppedId = draggingCardId || e.dataTransfer.getData("text/plain");
                                        if (!droppedId) return;
                                        setDraggingCardId(null);
                                        void handleMoveKanbanCard(droppedId, col.id, card.id);
                                      }}
                                      onDragEnd={() => {
                                        setDraggingCardId(null);
                                        setDragOverColId(null);
                                      }}
                                      className={cn(
                                        "cursor-grab rounded-md border border-line bg-canvas p-2.5 transition-colors hover:border-accent/50 active:cursor-grabbing",
                                        draggingCardId === card.id && "opacity-60",
                                      )}
                                    >
                                      <div className="flex items-start justify-between gap-1.5">
                                        <button
                                          type="button"
                                          onClick={(e) => handleOpenCard(e, card)}
                                          className="text-left text-xs font-medium text-ink hover:text-accent"
                                        >
                                          {card.label || "Untitled"}
                                        </button>
                                        <div className="flex shrink-0 items-center gap-0.5">
                                          <IconButton
                                            size="sm"
                                            aria-label={`Open ${card.label || "Untitled"} in side panel`}
                                            onClick={() =>
                                              openNoteInSideCards(card.id, { focusDock: true })
                                            }
                                          >
                                            <ExternalLink className="size-3" aria-hidden="true" />
                                          </IconButton>
                                          <IconButton
                                            size="sm"
                                            aria-label={`Place ${card.label || "Untitled"} in workspace`}
                                            onClick={() =>
                                              setPlacingNote({
                                                id: card.id,
                                                title: card.label || "Untitled",
                                              })
                                            }
                                          >
                                            <MapPin className="size-3" aria-hidden="true" />
                                          </IconButton>
                                        </div>
                                      </div>
                                      {card.excerpt ? (
                                        <p className="mt-1 line-clamp-2 text-2xs text-muted">
                                          {card.excerpt}
                                        </p>
                                      ) : null}
                                      <div className="mt-2 flex items-center justify-end">
                                        <select
                                          aria-label={`Move ${card.label || "Untitled"} to column`}
                                          value={col.id}
                                          onChange={(e) => {
                                            const targetId = e.target.value;
                                            void handleMoveKanbanCard(card.id, targetId);
                                          }}
                                          className="h-5 max-w-full rounded border border-line bg-surface px-1 text-2xs text-muted focus:border-accent focus:text-ink focus:outline-none"
                                        >
                                          <option value="__none__">No {kanbanGroupProperty.name}</option>
                                          {kanbanGroupProperty.options.map((opt) => (
                                            <option key={opt.id} value={opt.id}>
                                              {opt.label}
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
                                      value: col.id === "__none__" ? null : col.id,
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
                          <div className="w-60 shrink-0 rounded-lg border border-dashed border-line bg-surface/60 p-2.5">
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
                          </div>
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
      </main>

      <PlaceCardInWorkspaceDialog
        note={placingNote}
        loadWorkspaces={loadWorkspaces}
        onClose={() => setPlacingNote(null)}
      />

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
