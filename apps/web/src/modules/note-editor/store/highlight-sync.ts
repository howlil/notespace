import type { NoteHighlightTone } from "../../../entities/note";

/**
 * Lightweight browser-side event bus for live cross-surface highlight sync
 * (PDF reader, Source panel, Highlights page, Canvas note cards, Side cards).
 *
 * Events are keyed by `sourceNoteId` and, when known, the highlight row id
 * (`highlightId`) and the highlight card note id (`highlightNoteId`). A small
 * in-memory tone cache lets card surfaces render a highlight card's color
 * immediately without an extra network round-trip.
 */

export type HighlightSyncEventType = "created" | "updated" | "deleted" | "annotation-updated";

export type HighlightSyncEvent = {
  type: HighlightSyncEventType;
  sourceNoteId: string;
  /** Highlight row id within the source (e.g. `PdfInteractiveReader` highlight id). */
  highlightId?: string;
  /** Highlight card note id, when known. */
  highlightNoteId?: string;
  color?: NoteHighlightTone;
  annotation?: string;
  page?: number;
  /** Optional emitter tag so a surface can ignore its own echoes. */
  origin?: string;
};

export type HighlightSyncFilter = {
  sourceNoteId?: string;
  highlightNoteId?: string;
  types?: readonly HighlightSyncEventType[];
};

type Listener = (event: HighlightSyncEvent) => void;

type Subscription = {
  listener: Listener;
  filter?: HighlightSyncFilter;
};

const subscriptions = new Set<Subscription>();
const toneCache = new Map<string, NoteHighlightTone>();
const MAX_TONE_CACHE_ENTRIES = 2000;

function matchesFilter(event: HighlightSyncEvent, filter: HighlightSyncFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.sourceNoteId && filter.sourceNoteId !== event.sourceNoteId) return false;
  if (filter.highlightNoteId && filter.highlightNoteId !== event.highlightNoteId) return false;
  if (filter.types && filter.types.length > 0 && !filter.types.includes(event.type)) return false;
  return true;
}

/** Records the latest known tone for a highlight card note. */
export function rememberHighlightTone(highlightNoteId: string | undefined | null, tone: NoteHighlightTone): void {
  if (!highlightNoteId) return;
  if (toneCache.has(highlightNoteId)) {
    toneCache.delete(highlightNoteId);
  } else if (toneCache.size >= MAX_TONE_CACHE_ENTRIES) {
    const oldest = toneCache.keys().next().value;
    if (oldest !== undefined) toneCache.delete(oldest);
  }
  toneCache.set(highlightNoteId, tone);
}

/** Returns the cached tone of a highlight card note, if any surface has seen it. */
export function readCachedHighlightTone(highlightNoteId: string | undefined | null): NoteHighlightTone | undefined {
  if (!highlightNoteId) return undefined;
  return toneCache.get(highlightNoteId);
}

/** Bulk-records tones from a loaded highlight list (entries without a card id or color are skipped). */
export function hydrateHighlightTones(
  highlights: Iterable<{ highlightNoteId?: string | null; color?: NoteHighlightTone | null }>,
): void {
  for (const highlight of highlights) {
    if (highlight.highlightNoteId && highlight.color) {
      rememberHighlightTone(highlight.highlightNoteId, highlight.color);
    }
  }
}

/** Forgets a highlight card's cached tone (e.g. after deletion). */
export function forgetHighlightTone(highlightNoteId: string | undefined | null): void {
  if (!highlightNoteId) return;
  toneCache.delete(highlightNoteId);
}

/**
 * Broadcasts a highlight change to every subscribed surface. Tone cache is
 * updated first so listeners reading `readCachedHighlightTone` see fresh data.
 */
export function emitHighlightSyncEvent(event: HighlightSyncEvent): void {
  if (!event.sourceNoteId) return;
  if (event.type === "deleted") {
    forgetHighlightTone(event.highlightNoteId);
  } else if (event.color) {
    rememberHighlightTone(event.highlightNoteId, event.color);
  }
  for (const subscription of Array.from(subscriptions)) {
    if (!subscriptions.has(subscription)) continue;
    if (!matchesFilter(event, subscription.filter)) continue;
    try {
      subscription.listener(event);
    } catch (error) {
      // A faulty surface must not break sync for the others.
      console.error("[highlight-sync] listener failed", error);
    }
  }
}

/** Subscribes to highlight sync events; returns an unsubscribe function. */
export function subscribeHighlightSync(listener: Listener, filter?: HighlightSyncFilter): () => void {
  const subscription: Subscription = { listener, filter };
  subscriptions.add(subscription);
  return () => {
    subscriptions.delete(subscription);
  };
}
