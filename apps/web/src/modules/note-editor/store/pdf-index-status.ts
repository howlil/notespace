import { useSyncExternalStore } from "react";

export type PdfIndexStatusKind = "idle" | "checking" | "indexing" | "indexed" | "error";

export type PdfIndexState = {
  status: PdfIndexStatusKind;
  indexedPages: number;
  totalPages: number;
  hasOutline: boolean;
  error?: string;
};

const DEFAULT_STATE: PdfIndexState = {
  status: "idle",
  indexedPages: 0,
  totalPages: 0,
  hasOutline: false,
};

const states = new Map<string, PdfIndexState>();
const triggers = new Map<string, () => void>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getPdfIndexState(sourceNoteId: string | undefined): PdfIndexState {
  if (!sourceNoteId) return DEFAULT_STATE;
  return states.get(sourceNoteId) ?? DEFAULT_STATE;
}

export function setPdfIndexState(sourceNoteId: string, patch: Partial<PdfIndexState>): void {
  if (!sourceNoteId) return;
  const prev = states.get(sourceNoteId) ?? DEFAULT_STATE;
  const next: PdfIndexState = { ...prev, ...patch };
  if (
    prev.status === next.status
    && prev.indexedPages === next.indexedPages
    && prev.totalPages === next.totalPages
    && prev.hasOutline === next.hasOutline
    && prev.error === next.error
  ) {
    return;
  }
  states.set(sourceNoteId, next);
  notify();
}

export function registerPdfReindexTrigger(sourceNoteId: string, trigger: () => void): () => void {
  if (!sourceNoteId) return () => {};
  triggers.set(sourceNoteId, trigger);
  return () => {
    if (triggers.get(sourceNoteId) === trigger) {
      triggers.delete(sourceNoteId);
    }
  };
}

export function triggerPdfReindex(sourceNoteId: string): boolean {
  const fn = triggers.get(sourceNoteId);
  if (!fn) return false;
  fn();
  return true;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePdfIndexStatus(sourceNoteId: string | undefined): PdfIndexState {
  return useSyncExternalStore(
    subscribe,
    () => getPdfIndexState(sourceNoteId),
    () => DEFAULT_STATE,
  );
}
