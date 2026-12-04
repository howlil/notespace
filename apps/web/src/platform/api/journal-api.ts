import type { Note } from "./note-api";
import { fetchTransport, request, type HttpTransport } from "./client";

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
  getJournalOverview(): Promise<JournalOverview>;
  ensureJournalNote(date: string): Promise<Note>;
}

function createJournalHttpClient(transport: HttpTransport = fetchTransport): JournalHttpClient {
  return {
    getJournalOverview: async () => {
      const result = await request<JournalOverview>("/api/journal", undefined, transport);
      return {
        entries: Array.isArray(result?.entries) ? result.entries : [],
        dueTodos: Array.isArray(result?.dueTodos) ? result.dueTodos : [],
      };
    },
    ensureJournalNote: (date) =>
      request<Note>(`/api/journal/${encodeURIComponent(date)}`, { method: "POST" }, transport),
  };
}

const defaultClient = createJournalHttpClient();

export function getJournalOverview() {
  return defaultClient.getJournalOverview();
}

export function ensureJournalNote(date: string) {
  return defaultClient.ensureJournalNote(date);
}
