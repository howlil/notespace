import { noteFirstLine, normalizeNoteKind, type NoteDocument, type NoteKind } from "../../entities/note";
import type { Snapshot } from "../../entities/workspace";
import { fetchTransport, json, request, type HttpTransport } from "./client";
import { notifyEntityEvent, notifyLibraryChanged } from "./library-invalidation";
import { viewerUtcOffsetMinutes, type Tag, type TagFilterGroup } from "./tag-api";

export type { NoteKind } from "../../entities/note";

export type Note = {
  id: string;
  schemaVersion: number;
  revision: number;
  kind?: NoteKind;
  document: NoteDocument;
  createdAt: string;
  updatedAt: string;
  /** Set while the Note is in Trash; it stays readable but cannot be edited or placed. */
  deletedAt?: string;
};

export type TrashedNote = {
  id: string;
  kind: NoteKind;
  label: string;
  excerpt: string;
  deletedAt: string;
  placementCount: number;
};

type NoteInstance = {
  id: string;
  noteId: string;
  workspaceId: string;
  elementId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  compact: boolean;
  createdAt: string;
  updatedAt: string;
};

type NoteCanvasState = { canvas: Snapshot; version: number; updatedAt: string };

export type CreateNoteInstanceRequest = {
  clientRequestId: string;
  clientNoteId: string;
  clientInstanceId: string;
  existingNoteId?: string;
  elementId: string;
  expectedCanvasVersion: number;
  document?: NoteDocument;
  canvas: Snapshot;
  x: number;
  y: number;
  width: number;
  height: number;
  compact?: boolean;
};

export type CreateNoteInstanceResult = { note: Note; instance: NoteInstance; canvas: NoteCanvasState };

export type NoteSummary = {
  id: string;
  kind: NoteKind;
  label: string;
  excerpt: string;
  placementCount: number;
  workspaceIds: string[];
  isEmpty: boolean;
  tags?: Tag[];
  relatedReason?: string;
  createdAt: string;
  updatedAt: string;
};

export type NotePlacedFilter = "all" | "placed" | "unplaced";
export type NoteSortMode = "updated" | "created" | "title";
export type NoteCollectionScope = "all" | "related";

export type ListNotesParams = {
  q?: string;
  kind?: NoteKind | "all";
  placed?: NotePlacedFilter;
  unplaced?: boolean;
  workspaceId?: string;
  sort?: NoteSortMode;
  tagIds?: string[];
  scope?: NoteCollectionScope;
  selectedNoteId?: string;
  /** Title, created/edited day and Tag property rules (Tag Database semantics). */
  filter?: TagFilterGroup;
  offset?: number;
  limit?: number;
};

export type NoteListPage = {
  notes: NoteSummary[];
  total: number;
  hasMore: boolean;
};

export type NotePlacementInfo = {
  instanceId: string;
  workspaceId: string;
  workspaceTitle: string;
  elementId: string;
  compact: boolean;
};

export type NoteBacklinkKind = "link" | "embed" | "blockRef";

export type NoteBacklinkInfo = {
  noteId: string;
  label: string;
  excerpt?: string;
  workspaceId: string;
  workspaceTitle: string;
  kind: NoteBacklinkKind;
  sourceBlockId?: string | null;
  targetBlockId?: string | null;
  occurrenceIndex?: number;
};

export type NoteOutgoingRefInfo = {
  noteId: string;
  label: string;
  excerpt?: string;
  kind: NoteBacklinkKind;
  unresolved?: boolean;
  sourceBlockId?: string | null;
  targetBlockId?: string | null;
  occurrenceIndex?: number;
};

export type NoteInfo = {
  noteId: string;
  tags?: Tag[];
  placements: NotePlacementInfo[];
  backlinks: NoteBacklinkInfo[];
  outgoing?: NoteOutgoingRefInfo[];
};

export type NoteRevision = {
  id: number;
  noteId: string;
  revision: number;
  label: string;
  excerpt: string;
  document: NoteDocument;
  createdAt: string;
};

export type BatchGetNotesResult = {
  notes: Note[];
  missingIds: string[];
};

interface NoteHttpClient {
  createNote(document?: NoteDocument, options?: { kind?: NoteKind }): Promise<Note>;
  duplicateNote(noteId: string): Promise<Note>;
  getNote(noteId: string): Promise<Note>;
  getNotesBatch(noteIds: readonly string[]): Promise<BatchGetNotesResult>;
  listNotes(params?: ListNotesParams): Promise<NoteSummary[]>;
  listNotesPage(params?: ListNotesParams): Promise<NoteListPage>;
  getNoteInfo(noteId: string): Promise<NoteInfo>;
  listNoteRevisions(noteId: string): Promise<NoteRevision[]>;
  restoreNoteRevision(noteId: string, revisionId: number): Promise<Note>;
  updateNote(noteId: string, document: NoteDocument, expectedRevision: number): Promise<Note>;
  createNoteInstance(workspaceId: string, request: CreateNoteInstanceRequest): Promise<CreateNoteInstanceResult>;
  deleteNoteInstance(workspaceId: string, instanceId: string, canvas: Snapshot, expectedCanvasVersion: number): Promise<NoteCanvasState>;
  deleteNote(noteId: string): Promise<void>;
  trashNote(noteId: string): Promise<void>;
  batchTrashNotes(noteIds: string[]): Promise<void>;
  listTrashedNotes(): Promise<TrashedNote[]>;
  restoreTrashedNote(noteId: string): Promise<void>;
  deleteTrashedNote(noteId: string): Promise<void>;
}

function buildListNotesQuery(params?: ListNotesParams): string {
  const search = new URLSearchParams();
  const query = params?.q?.trim();
  if (query) search.set("q", query);
  if (params?.kind && params.kind !== "all") search.set("kind", params.kind);
  if (params?.placed && params.placed !== "all") search.set("placed", params.placed);
  if (params?.unplaced) search.set("unplaced", "true");
  if (params?.workspaceId) search.set("workspaceId", params.workspaceId);
  if (params?.sort) search.set("sort", params.sort);
  if (params?.tagIds?.length) {
    const cleanTagIds = params.tagIds.filter(Boolean);
    if (cleanTagIds.length) search.set("tagIds", cleanTagIds.join(","));
  }
  if (params?.scope && params.scope !== "all") search.set("scope", params.scope);
  if (params?.selectedNoteId) search.set("selectedNoteId", params.selectedNoteId);
  if (params?.filter && params.filter.rules.length > 0) {
    search.set("filterJson", JSON.stringify(params.filter));
    search.set("utcOffset", String(viewerUtcOffsetMinutes()));
  }
  if (typeof params?.offset === "number" && Number.isFinite(params.offset) && params.offset > 0) {
    search.set("offset", String(Math.floor(params.offset)));
  }
  if (typeof params?.limit === "number" && Number.isFinite(params.limit) && params.limit > 0) {
    search.set("limit", String(Math.floor(params.limit)));
  }
  return search.toString();
}

function normalizeNote(note: Note): Note {
  return { ...note, kind: normalizeNoteKind(note.kind) };
}

function normalizeNoteSummary(summary: NoteSummary): NoteSummary {
  return { ...summary, kind: normalizeNoteKind(summary.kind) };
}

function normalizeTrashedNote(item: TrashedNote): TrashedNote {
  return { ...item, kind: normalizeNoteKind(item.kind) };
}

function createNoteHttpClient(transport: HttpTransport = fetchTransport): NoteHttpClient {
  return {
    getNote: async (noteId) => normalizeNote(await request<Note>(`/api/notes/${encodeURIComponent(noteId)}`, undefined, transport)),
    getNotesBatch: async (noteIds) => {
      const ids = Array.from(new Set(noteIds.filter((id) => Boolean(id))));
      if (ids.length === 0) return { notes: [], missingIds: [] };
      const response = await request<{ notes?: Note[]; missingIds?: string[] }>("/api/notes/batch", {
        method: "POST",
        ...json({ ids }),
      }, transport);
      return {
        notes: Array.isArray(response?.notes) ? response.notes.map(normalizeNote) : [],
        missingIds: Array.isArray(response?.missingIds) ? response.missingIds : [],
      };
    },
    listNotesPage: async (params) => {
      const qs = buildListNotesQuery(params);
      const response = await request<{ notes?: NoteSummary[]; total?: number; hasMore?: boolean }>(`/api/notes${qs ? `?${qs}` : ""}`, undefined, transport);
      const notes = Array.isArray(response?.notes) ? response.notes.map(normalizeNoteSummary) : [];
      return {
        notes,
        total: typeof response?.total === "number" ? response.total : notes.length,
        hasMore: Boolean(response?.hasMore),
      };
    },
    listNotes: async (params) => {
      const qs = buildListNotesQuery(params);
      const response = await request<{ notes?: NoteSummary[] }>(`/api/notes${qs ? `?${qs}` : ""}`, undefined, transport);
      return Array.isArray(response?.notes) ? response.notes.map(normalizeNoteSummary) : [];
    },
    getNoteInfo: (noteId) => request<NoteInfo>(`/api/notes/${encodeURIComponent(noteId)}/info`, undefined, transport),
    listNoteRevisions: async (noteId) => {
      const items = await request<NoteRevision[] | null>(`/api/notes/${encodeURIComponent(noteId)}/revisions`, undefined, transport);
      return Array.isArray(items) ? items : [];
    },
    restoreNoteRevision: async (noteId, revisionId) => {
      const restored = normalizeNote(await request<Note>(
        `/api/notes/${encodeURIComponent(noteId)}/revisions/${encodeURIComponent(String(revisionId))}/restore`,
        { method: "POST" },
        transport,
      ));
      const derivedTitle = noteFirstLine(restored.document).trim() || "Untitled card";
      notifyEntityEvent({ kind: "card-renamed", noteId: restored.id, title: derivedTitle });
      return restored;
    },
    createNote: async (document, options) => {
      const created = normalizeNote(await request<Note>("/api/notes", {
        method: "POST",
        ...json({
          ...(document ? { document } : {}),
          ...(options?.kind ? { kind: options.kind } : {}),
        }),
      }, transport));
      notifyLibraryChanged();
      return created;
    },
    duplicateNote: async (noteId) => {
      const created = normalizeNote(await request<Note>(
        `/api/notes/${encodeURIComponent(noteId)}/duplicate`,
        { method: "POST" },
        transport,
      ));
      notifyLibraryChanged();
      return created;
    },
    updateNote: async (noteId, document, expectedRevision) => {
      const updated = normalizeNote(await request<Note>(`/api/notes/${encodeURIComponent(noteId)}`, {
        method: "PUT",
        ...json({ document, expectedRevision }),
      }, transport));
      const derivedTitle = noteFirstLine(updated.document).trim() || "Untitled card";
      notifyEntityEvent({ kind: "card-renamed", noteId: updated.id, title: derivedTitle });
      return updated;
    },
    createNoteInstance: async (workspaceId, body) => {
      const payload = json(body);
      const result = await request<{
        note: Note;
        instance: NoteInstance;
        canvas: Partial<NoteCanvasState> & { version: number; updatedAt: string };
      }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/note-instances`, {
        method: "POST",
        ...payload,
        headers: { ...payload.headers, "X-Notespace-Ack": "minimal" },
      }, transport);
      const normalized: CreateNoteInstanceResult = {
        ...result,
        note: normalizeNote(result.note),
        canvas: {
          canvas: result.canvas.canvas ?? body.canvas,
          version: result.canvas.version,
          updatedAt: result.canvas.updatedAt,
        },
      };
      notifyLibraryChanged();
      return normalized;
    },
    deleteNoteInstance: async (workspaceId, instanceId, canvas, expectedCanvasVersion) => {
      const payload = json({ canvas, expectedCanvasVersion });
      const result = await request<Partial<NoteCanvasState> & { version: number; updatedAt: string }>(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/note-instances/${encodeURIComponent(instanceId)}`,
        {
          method: "DELETE",
          ...payload,
          headers: { ...payload.headers, "X-Notespace-Ack": "minimal" },
        },
        transport,
      );
      notifyLibraryChanged();
      return {
        canvas: result.canvas ?? canvas,
        version: result.version,
        updatedAt: result.updatedAt,
      };
    },
    deleteNote: async (noteId) => {
      await request<void>(`/api/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" }, transport);
      notifyEntityEvent({ kind: "card-deleted", noteId });
      notifyLibraryChanged();
    },
    trashNote: async (noteId) => {
      await request<void>(`/api/notes/${encodeURIComponent(noteId)}/trash`, { method: "POST" }, transport);
      notifyEntityEvent({ kind: "card-deleted", noteId });
      notifyLibraryChanged();
    },
    batchTrashNotes: async (noteIds) => {
      await request<void>("/api/notes/batch-trash", {
        method: "POST",
        ...json({ noteIds }),
      }, transport);
      for (const noteId of noteIds) {
        if (noteId) notifyEntityEvent({ kind: "card-deleted", noteId });
      }
      notifyLibraryChanged();
    },
    listTrashedNotes: async () => {
      const items = await request<TrashedNote[] | null>("/api/trash/notes", undefined, transport);
      return Array.isArray(items) ? items.map(normalizeTrashedNote) : [];
    },
    restoreTrashedNote: async (noteId) => {
      await request<void>(`/api/trash/notes/${encodeURIComponent(noteId)}`, { method: "POST" }, transport);
      notifyEntityEvent({ kind: "card-restored", noteId });
      notifyLibraryChanged();
    },
    deleteTrashedNote: async (noteId) => {
      await request<void>(`/api/trash/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" }, transport);
      notifyEntityEvent({ kind: "card-deleted", noteId });
      notifyLibraryChanged();
    },
  };
}

const defaultClient = createNoteHttpClient();
export const getNote = defaultClient.getNote;
export const getNotesBatch = defaultClient.getNotesBatch;
export const listNotes = defaultClient.listNotes;
export const listNotesPage = defaultClient.listNotesPage;

export async function listPlacedNotesForMap(maxNotes = 500): Promise<NoteSummary[]> {
  const seen = new Set<string>();
  const collected: NoteSummary[] = [];
  let offset = 0;
  while (collected.length < maxNotes) {
    const limit = Math.min(100, maxNotes - collected.length);
    const page = await defaultClient.listNotesPage({ placed: "placed", limit, offset });
    if (page.notes.length === 0) break;
    for (const note of page.notes) {
      if (seen.has(note.id)) continue;
      seen.add(note.id);
      collected.push(note);
    }
    if (!page.hasMore) break;
    offset += page.notes.length;
  }
  return collected;
}

export const getNoteInfo = defaultClient.getNoteInfo;
export const listNoteRevisions = defaultClient.listNoteRevisions;
export const restoreNoteRevision = defaultClient.restoreNoteRevision;
export const createNote = defaultClient.createNote;
export const duplicateNote = defaultClient.duplicateNote;
export const updateNote = defaultClient.updateNote;
export const createNoteInstance = defaultClient.createNoteInstance;
export const deleteNoteInstance = defaultClient.deleteNoteInstance;
export const deleteNote = defaultClient.deleteNote;
export const trashNote = defaultClient.trashNote;
export const batchTrashNotes = defaultClient.batchTrashNotes;
export const listTrashedNotes = defaultClient.listTrashedNotes;
export const restoreTrashedNote = defaultClient.restoreTrashedNote;
export const deleteTrashedNote = defaultClient.deleteTrashedNote;
