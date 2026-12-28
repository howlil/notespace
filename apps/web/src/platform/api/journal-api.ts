import type { Note } from "./note-api";
import { fetchTransport, json, request, type HttpTransport } from "./client";

export type JournalDayEntry = {
  date: string;
  noteId: string;
  isEmpty: boolean;
  updatedAt: string;
};

export type JournalDueTodo = {
  noteId: string;
  noteLabel: string;
  blockId?: string;
  taskIndex: number;
  text: string;
  checked: boolean;
  dueDate: string;
};

export type JournalOverview = {
  entries: JournalDayEntry[];
  dueTodos: JournalDueTodo[];
};

interface JournalHttpClient {
  getJournalOverview(options?: { includeTodos?: boolean }): Promise<JournalOverview>;
  ensureJournalNote(date: string): Promise<Note>;
  ensureJournalNotesBatch(dates: readonly string[]): Promise<Note[]>;
}

function createJournalHttpClient(transport: HttpTransport = fetchTransport): JournalHttpClient {
  return {
    getJournalOverview: async (options) => {
      const path = options?.includeTodos === false ? "/api/journal?includeTodos=false" : "/api/journal";
      const result = await request<JournalOverview>(path, undefined, transport);
      return {
        entries: Array.isArray(result?.entries) ? result.entries : [],
        dueTodos: Array.isArray(result?.dueTodos) ? result.dueTodos : [],
      };
    },
    ensureJournalNote: (date) =>
      request<Note>(`/api/journal/${encodeURIComponent(date)}`, { method: "POST" }, transport),
    ensureJournalNotesBatch: async (dates) => {
      if (dates.length === 0) return [];
      const result = await request<{ notes?: Note[] }>("/api/journal/batch", {
        method: "POST",
        ...json({ dates }),
      }, transport);
      return Array.isArray(result?.notes) ? result.notes : [];
    },
  };
}

const defaultClient = createJournalHttpClient();

export function getJournalOverview(options?: { includeTodos?: boolean }) {
  return defaultClient.getJournalOverview(options);
}

export function ensureJournalNote(date: string) {
  return defaultClient.ensureJournalNote(date);
}

export function ensureJournalNotesBatch(dates: readonly string[]) {
  return defaultClient.ensureJournalNotesBatch(dates);
}
