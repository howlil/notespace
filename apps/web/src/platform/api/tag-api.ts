import { fetchTransport, json, request, type HttpTransport } from "./client";
import { notifyLibraryChanged } from "./library-invalidation";
import type { NoteSummary } from "./note-api";

export type Tag = {
  id: string;
  name: string;
  normalizedKey: string;
  parentId?: string | null;
  defaultTemplateId?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type TagPropertyKind =
  | "text"
  | "number"
  | "select"
  | "multi_select"
  | "date"
  | "checkbox"
  | "url"
  | "phone"
  | "email"
  | "relation"
  | "rollup"
  | "formula";

export type RollupAggregation =
  | "count"
  | "count_values"
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "percent_checked"
  | "show_original";

export type TagPropertyConfig = {
  /** For rollup properties: relation property ID on the same tag. */
  relationPropertyId?: string;
  /** For rollup properties: property ID on related cards (or "title"). */
  targetPropertyId?: string;
  /** For rollup properties: how to aggregate related values. */
  aggregation?: RollupAggregation;
  /** For formula properties: safe expression string. */
  expression?: string;
};

export type TagPropertyOption = {
  id: string;
  label: string;
  color: string;
};

export type TagProperty = {
  id: string;
  tagId: string;
  name: string;
  kind: TagPropertyKind;
  options: TagPropertyOption[];
  config?: TagPropertyConfig;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type CardPropertyValue = {
  noteId: string;
  propertyId: string;
  value: unknown;
  updatedAt: string;
};

export type TagFilterOperator =
  | "contains"
  | "does_not_contain"
  | "is"
  | "is_not"
  | "is_empty"
  | "is_not_empty"
  | "gt"
  | "lt"
  | "is_checked"
  | "is_unchecked";

export type TagFilterRule = {
  id: string;
  field: string; // "title" | "created_at" | "updated_at" | propertyId
  operator: TagFilterOperator;
  value?: string;
};

export type TagFilterGroup = {
  conjunction: "and" | "or";
  rules: TagFilterRule[];
};

/** Minutes east of UTC, so the server reads created/edited dates on the viewer's calendar day. */
export function viewerUtcOffsetMinutes(at: Date = new Date()): number {
  return -at.getTimezoneOffset();
}

export type TagSortRule = {
  id: string;
  field: string; // "title" | "created_at" | "updated_at" | propertyId
  direction: "asc" | "desc";
};

export type TagViewKind = "table" | "kanban" | "gallery" | "list";

export type TagSystemColumnId = "workspaces" | "tags" | "created_at" | "updated_at";

export type TableSummaryMode =
  | "none"
  | "count"
  | "empty"
  | "not_empty"
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "checked"
  | "percent_checked";

export type TagViewDisplayConfig = {
  columnWidths?: Record<string, number>;
  wrapCells?: boolean;
  stickyTitle?: boolean;
  summaries?: Record<string, TableSummaryMode>;
  systemColumns?: TagSystemColumnId[];
  hideEmptyColumns?: boolean;
  visibleCardProperties?: string[];
};

export type TagView = {
  id: string;
  tagId: string;
  name: string;
  kind: TagViewKind;
  groupByPropertyId: string;
  filter: TagFilterGroup;
  sort: TagSortRule[];
  hiddenColumns: string[];
  /** Manual card order per group key (persisted server-side). */
  cardOrder?: Record<string, string[]>;
  /** Per-view display preferences (column widths, wrap, summaries, system columns, Kanban/Gallery cards). */
  displayConfig?: TagViewDisplayConfig;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type TagDatabaseOptions = {
  limit?: number;
  offset?: number;
  includeDescendants?: boolean;
  filter?: TagFilterGroup;
  sort?: TagSortRule[];
};

export type BatchTagPropertyValuesInput = {
  noteIds: string[];
  propertyId: string;
  value: unknown;
};

export type TagDatabase = {
  tag: Tag;
  properties: TagProperty[];
  views: TagView[];
  cards: NoteSummary[];
  values: CardPropertyValue[];
  totalCards?: number;
  hasMore?: boolean;
};

export type NotePropertyDisplay = {
  propertyId: string;
  tagId: string;
  propertyName: string;
  kind: TagPropertyKind;
  options: TagPropertyOption[];
  value: unknown;
};

export type NotePropertiesResponse = {
  properties: TagProperty[];
  values: CardPropertyValue[];
};

interface TagHttpClient {
  listTags(): Promise<Tag[]>;
  createTag(name: string, parentId?: string | null): Promise<Tag>;
  renameTag(tagId: string, name: string): Promise<Tag>;
  updateTag(tagId: string, patch: { name?: string; parentId?: string | null; defaultTemplateId?: string | null }): Promise<Tag>;
  deleteTag(tagId: string): Promise<void>;
  assignNoteTag(noteId: string, tagId: string): Promise<void>;
  removeNoteTag(noteId: string, tagId: string): Promise<void>;
  batchUpdateNoteTags(noteIds: string[], addTagIds: string[], removeTagIds: string[]): Promise<void>;
  batchUpdateTagPropertyValues(tagId: string, input: BatchTagPropertyValuesInput): Promise<void>;
  getTagDatabase(tagId: string, options?: TagDatabaseOptions): Promise<TagDatabase>;
  createTagProperty(
    tagId: string,
    input: { name: string; kind: TagPropertyKind; options?: TagPropertyOption[]; config?: TagPropertyConfig },
  ): Promise<TagProperty>;
  updateTagProperty(
    tagId: string,
    propId: string,
    patch: { name?: string; kind?: TagPropertyKind; options?: TagPropertyOption[]; config?: TagPropertyConfig; sortOrder?: number },
  ): Promise<TagProperty>;
  deleteTagProperty(tagId: string, propId: string): Promise<void>;
  createTagView(
    tagId: string,
    input: { name: string; kind: TagViewKind; groupByPropertyId?: string; displayConfig?: TagViewDisplayConfig },
  ): Promise<TagView>;
  updateTagView(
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
  ): Promise<TagView>;
  deleteTagView(tagId: string, viewId: string): Promise<void>;
  getNoteProperties(noteId: string): Promise<NotePropertiesResponse>;
  listTagProperties(): Promise<TagProperty[]>;
  putCardPropertyValue(noteId: string, propId: string, value: unknown): Promise<CardPropertyValue>;
  listWorkspaceCardProperties(workspaceId: string): Promise<Record<string, NotePropertyDisplay[]>>;
}

function createTagHttpClient(transport: HttpTransport = fetchTransport): TagHttpClient {
  return {
    listTags: async () => {
      const response = await request<{ tags?: Tag[] } | Tag[] | null>("/api/tags", undefined, transport);
      if (Array.isArray(response)) return response;
      return Array.isArray(response?.tags) ? response.tags : [];
    },
    createTag: async (name, parentId) => {
      const created = await request<Tag>("/api/tags", {
        method: "POST",
        ...json(parentId ? { name, parentId } : { name }),
      }, transport);
      notifyLibraryChanged();
      return created;
    },
    updateTag: async (tagId, patch) => {
      const updated = await request<Tag>(`/api/tags/${encodeURIComponent(tagId)}`, {
        method: "PATCH",
        ...json(patch),
      }, transport);
      notifyLibraryChanged();
      return updated;
    },
    renameTag: async (tagId, name) => {
      const renamed = await request<Tag>(`/api/tags/${encodeURIComponent(tagId)}`, {
        method: "PATCH",
        ...json({ name }),
      }, transport);
      notifyLibraryChanged();
      return renamed;
    },
    deleteTag: async (tagId) => {
      await request<void>(`/api/tags/${encodeURIComponent(tagId)}`, {
        method: "DELETE",
      }, transport);
      notifyLibraryChanged();
    },
    assignNoteTag: async (noteId, tagId) => {
      await request<void>(`/api/notes/${encodeURIComponent(noteId)}/tags`, {
        method: "POST",
        ...json({ tagId }),
      }, transport);
      notifyLibraryChanged();
    },
    removeNoteTag: async (noteId, tagId) => {
      await request<void>(`/api/notes/${encodeURIComponent(noteId)}/tags/${encodeURIComponent(tagId)}`, {
        method: "DELETE",
      }, transport);
      notifyLibraryChanged();
    },
    batchUpdateNoteTags: async (noteIds, addTagIds, removeTagIds) => {
      await request<void>("/api/notes/batch-tags", {
        method: "POST",
        ...json({ noteIds, addTagIds, removeTagIds }),
      }, transport);
      notifyLibraryChanged();
    },
    batchUpdateTagPropertyValues: async (tagId, input) => {
      await request<void>(`/api/tags/${encodeURIComponent(tagId)}/batch-property-values`, {
        method: "POST",
        ...json(input),
      }, transport);
      notifyLibraryChanged();
    },
    getTagDatabase: (tagId, options) => {
      const params = new URLSearchParams();
      if (typeof options?.limit === "number") params.set("limit", String(options.limit));
      if (typeof options?.offset === "number") params.set("offset", String(options.offset));
      if (options?.includeDescendants) params.set("includeDescendants", "true");
      if (options?.filter && options.filter.rules.length > 0) {
        params.set("filterJson", JSON.stringify(options.filter));
        params.set("utcOffset", String(viewerUtcOffsetMinutes()));
      }
      if (options?.sort && options.sort.length > 0) params.set("sortJson", JSON.stringify(options.sort));
      const qs = params.toString();
      return request<TagDatabase>(
        `/api/tags/${encodeURIComponent(tagId)}/database${qs ? `?${qs}` : ""}`,
        undefined,
        transport,
      );
    },
    createTagProperty: async (tagId, input) => {
      const created = await request<TagProperty>(`/api/tags/${encodeURIComponent(tagId)}/properties`, {
        method: "POST",
        ...json(input),
      }, transport);
      notifyLibraryChanged();
      return created;
    },
    updateTagProperty: async (tagId, propId, patch) => {
      const updated = await request<TagProperty>(`/api/tags/${encodeURIComponent(tagId)}/properties/${encodeURIComponent(propId)}`, {
        method: "PATCH",
        ...json(patch),
      }, transport);
      notifyLibraryChanged();
      return updated;
    },
    deleteTagProperty: async (tagId, propId) => {
      await request<void>(`/api/tags/${encodeURIComponent(tagId)}/properties/${encodeURIComponent(propId)}`, {
        method: "DELETE",
      }, transport);
      notifyLibraryChanged();
    },
    createTagView: (tagId, input) =>
      request<TagView>(`/api/tags/${encodeURIComponent(tagId)}/views`, {
        method: "POST",
        ...json(input),
      }, transport),
    updateTagView: (tagId, viewId, patch) =>
      request<TagView>(`/api/tags/${encodeURIComponent(tagId)}/views/${encodeURIComponent(viewId)}`, {
        method: "PATCH",
        ...json(patch),
      }, transport),
    deleteTagView: (tagId, viewId) =>
      request<void>(`/api/tags/${encodeURIComponent(tagId)}/views/${encodeURIComponent(viewId)}`, {
        method: "DELETE",
      }, transport),
    getNoteProperties: (noteId) =>
      request<NotePropertiesResponse>(`/api/notes/${encodeURIComponent(noteId)}/properties`, undefined, transport),
    listTagProperties: async () => {
      const res = await request<{ properties?: TagProperty[] }>("/api/tag-properties", undefined, transport);
      return Array.isArray(res?.properties) ? res.properties : [];
    },
    putCardPropertyValue: async (noteId, propId, value) => {
      const updated = await request<CardPropertyValue>(`/api/notes/${encodeURIComponent(noteId)}/properties/${encodeURIComponent(propId)}`, {
        method: "PUT",
        ...json({ value }),
      }, transport);
      notifyLibraryChanged();
      return updated;
    },
    listWorkspaceCardProperties: async (workspaceId) => {
      const res = await request<{ propertiesByNoteId?: Record<string, NotePropertyDisplay[]> }>(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/note-properties`,
        undefined,
        transport,
      );
      return res?.propertiesByNoteId ?? {};
    },
  };
}

const defaultClient = createTagHttpClient();
export const listTags = defaultClient.listTags;
export const createTag = defaultClient.createTag;
export const renameTag = defaultClient.renameTag;
export const updateTag = defaultClient.updateTag;
export const batchUpdateTagPropertyValues = defaultClient.batchUpdateTagPropertyValues;
export const deleteTag = defaultClient.deleteTag;
export const assignNoteTag = defaultClient.assignNoteTag;
export const removeNoteTag = defaultClient.removeNoteTag;
export const batchUpdateNoteTags = defaultClient.batchUpdateNoteTags;
export const getTagDatabase = defaultClient.getTagDatabase;
export const createTagProperty = defaultClient.createTagProperty;
export const updateTagProperty = defaultClient.updateTagProperty;
export const deleteTagProperty = defaultClient.deleteTagProperty;
export const createTagView = defaultClient.createTagView;
export const updateTagView = defaultClient.updateTagView;
export const deleteTagView = defaultClient.deleteTagView;
export const getNoteProperties = defaultClient.getNoteProperties;
export const listTagProperties = defaultClient.listTagProperties;
export const putCardPropertyValue = defaultClient.putCardPropertyValue;
export const listWorkspaceCardProperties = defaultClient.listWorkspaceCardProperties;
