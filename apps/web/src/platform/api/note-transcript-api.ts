import { json, request } from "./client";
import type { NoteHighlight } from "./note-highlight-api";

export type TranscriptSegment = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
};

export type NoteTranscript = {
  noteId: string;
  status: "idle" | "processing" | "ready" | "failed";
  source: "youtube" | "whisper" | "manual";
  language: string;
  segments: TranscriptSegment[];
  errorMessage?: string;
  updatedAt: string;
};

export type MediaMetadata = {
  title: string;
  mediaType: string;
  youtubeId?: string;
};

export type HighlightSourceSummary = {
  sourceNoteId: string;
  sourceKind: string;
  label: string;
  mediaType: string;
  highlightCount: number;
  updatedAt: string;
  /** "" available, "trashed" (restorable) or "missing" (permanently deleted). */
  state?: "trashed" | "missing";
};

export type HighlightsOverview = {
  sources: HighlightSourceSummary[];
  highlights: NoteHighlight[];
};

export type TranscriptionSettings = {
  apiUrl: string;
  apiKey: string;
  model: string;
  language: string;
  rememberApiKey?: boolean;
};

const TRANSCRIPTION_STORAGE_KEY = "notespace.transcriptionConfig.v1";
const TRANSCRIPTION_SESSION_KEY = "notespace.transcriptionApiKey.session.v1";

export function readTranscriptionSettings(): TranscriptionSettings {
  if (typeof window === "undefined") {
    return { apiUrl: "", apiKey: "", model: "whisper-1", language: "", rememberApiKey: false };
  }
  try {
    const raw = window.localStorage.getItem(TRANSCRIPTION_STORAGE_KEY);
    const sessionKey = window.sessionStorage.getItem(TRANSCRIPTION_SESSION_KEY) ?? "";
    if (!raw) {
      return { apiUrl: "", apiKey: sessionKey, model: "whisper-1", language: "", rememberApiKey: false };
    }
    const parsed = JSON.parse(raw) as Partial<TranscriptionSettings>;
    const persistedKey = typeof parsed.apiKey === "string" ? parsed.apiKey : "";
    const rememberApiKey = parsed.rememberApiKey === true || Boolean(persistedKey);
    return {
      apiUrl: typeof parsed.apiUrl === "string" ? parsed.apiUrl : "",
      apiKey: rememberApiKey ? (persistedKey || sessionKey) : sessionKey,
      model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model : "whisper-1",
      language: typeof parsed.language === "string" ? parsed.language : "",
      rememberApiKey,
    };
  } catch {
    return { apiUrl: "", apiKey: "", model: "whisper-1", language: "", rememberApiKey: false };
  }
}

export function writeTranscriptionSettings(next: TranscriptionSettings): void {
  if (typeof window === "undefined") return;
  try {
    const trimmedKey = next.apiKey.trim();
    const remember = next.rememberApiKey === true;
    window.localStorage.setItem(TRANSCRIPTION_STORAGE_KEY, JSON.stringify({
      apiUrl: next.apiUrl.trim(),
      apiKey: remember ? trimmedKey : "",
      model: next.model.trim() || "whisper-1",
      language: next.language.trim(),
      rememberApiKey: remember,
    }));
    if (trimmedKey && !remember) {
      window.sessionStorage.setItem(TRANSCRIPTION_SESSION_KEY, trimmedKey);
    } else {
      window.sessionStorage.removeItem(TRANSCRIPTION_SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function fetchMediaMetadata(rawUrl: string): Promise<MediaMetadata> {
  return request<MediaMetadata>(`/api/media/metadata?url=${encodeURIComponent(rawUrl)}`);
}

export function getNoteTranscript(noteId: string): Promise<NoteTranscript> {
  return request<NoteTranscript>(`/api/notes/${encodeURIComponent(noteId)}/transcript`);
}

export function saveNoteTranscript(
  noteId: string,
  input: { language?: string; source?: "youtube" | "whisper" | "manual"; segments?: TranscriptSegment[]; rawText?: string },
): Promise<NoteTranscript> {
  return request<NoteTranscript>(`/api/notes/${encodeURIComponent(noteId)}/transcript`, {
    method: "PUT",
    ...json(input),
  });
}

export function generateNoteTranscript(
  noteId: string,
  config?: Partial<TranscriptionSettings>,
): Promise<NoteTranscript> {
  const stored = readTranscriptionSettings();
  return request<NoteTranscript>(`/api/notes/${encodeURIComponent(noteId)}/transcript/generate`, {
    method: "POST",
    ...json({
      apiUrl: config?.apiUrl ?? stored.apiUrl,
      apiKey: config?.apiKey ?? stored.apiKey,
      model: config?.model ?? stored.model,
      language: config?.language ?? stored.language,
    }),
  });
}

export function listHighlightsOverview(sourceNoteId?: string): Promise<HighlightsOverview> {
  const qs = sourceNoteId ? `?sourceNoteId=${encodeURIComponent(sourceNoteId)}` : "";
  return request<HighlightsOverview>(`/api/highlights${qs}`);
}

export type NoteSourceTextPage = {
  page: number;
  text: string;
};

export type NoteSourceTextOutlineItem = {
  title: string;
  page: number;
  level?: number;
};

export type NoteSourceText = {
  noteId: string;
  assetId: string;
  sourceSha256: string;
  pageCount: number;
  /** Text stored for assetId (a file without a text layer still counts as indexed). */
  indexed: boolean;
  /** The stored text was extracted from the asset's current bytes. */
  current: boolean;
  /** Per-page boundaries were stored alongside flat text. */
  hasPages?: boolean;
  /** Embedded PDF table-of-contents outline items were stored. */
  hasOutline?: boolean;
  /** Semantic vector embedding progress when a local embedder is configured. */
  embeddingTotalChunks?: number;
  embeddingReadyChunks?: number;
  updatedAt?: string;
};

export function getNoteSourceText(noteId: string): Promise<NoteSourceText> {
  return request<NoteSourceText>(`/api/notes/${encodeURIComponent(noteId)}/source-text`);
}

export function putNoteSourceText(
  noteId: string,
  input: {
    assetId: string;
    pageCount: number;
    text: string;
    pages?: NoteSourceTextPage[];
    outline?: NoteSourceTextOutlineItem[];
  },
): Promise<NoteSourceText> {
  return request<NoteSourceText>(`/api/notes/${encodeURIComponent(noteId)}/source-text`, {
    method: "PUT",
    ...json(input),
  });
}
