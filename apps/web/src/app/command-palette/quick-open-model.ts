import type { SearchResult } from "../../platform/api/workspace-api";

export type QuickOpenSearchResult = SearchResult & {
  placementCount?: number;
};

export type QuickOpenEntityFilter = "all" | "cards" | "workspaces" | "canvas";

export type QuickOpenDestination = {
  key: string;
  title: string;
  context: string;
  href: string;
  kind: "workspace" | "note" | "canvas";
  workspaceId?: string;
  noteId?: string;
  elementId?: string;
  placementCount?: number;
  /** Bounded text around the match, as the server windowed it; shown only when the match is not in the title. */
  snippet?: string;
};

export type QuickOpenAction =
  | { type: "navigate-workspace"; workspaceId: string; noteId?: string }
  | { type: "navigate-card"; noteId: string }
  | { type: "place-note"; noteId: string }
  | { type: "focus-canvas-element"; elementId: string }
  | { type: "toast-unplaced-note"; message: string };

export type HighlightSegment = {
  text: string;
  match: boolean;
};

export const UNPLACED_NOTE_TOAST_MESSAGE = "Open a Workspace to place this unplaced Note.";

export function searchResultHref(result: QuickOpenSearchResult) {
  if (result.type === "workspace") {
    return `/workspaces/${encodeURIComponent(result.workspaceId)}`;
  }
  if (result.type === "note" && result.noteId) {
    if (!result.workspaceId) return `/cards/${encodeURIComponent(result.noteId)}`;
    return `/workspaces/${encodeURIComponent(result.workspaceId)}?noteId=${encodeURIComponent(result.noteId)}`;
  }
  return `/workspaces/${encodeURIComponent(result.workspaceId)}`;
}

function noteTitleFromExcerpt(excerpt: string): string {
  const firstLine = excerpt
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .find(Boolean);
  if (!firstLine) return "Canvas Note";
  return firstLine.length > 120 ? `${firstLine.slice(0, 117).trimEnd()}...` : firstLine;
}

function normalizedPlacementCount(result: QuickOpenSearchResult): number | undefined {
  if (result.type !== "note") return undefined;
  const explicit = typeof result.placementCount === "number" && Number.isFinite(result.placementCount) && result.placementCount >= 0
    ? Math.floor(result.placementCount)
    : 0;
  const implied = result.workspaceId ? 1 : 0;
  const count = Math.max(explicit, implied);
  return count > 0 ? count : 0;
}

export function destinationFromSearchResult(result: QuickOpenSearchResult): QuickOpenDestination {
  const key = result.type === "note"
    ? `note-${result.workspaceId}-${result.noteId ?? ""}-${result.instanceId ?? ""}`
    : `${result.type}-${result.workspaceId}`;
  return {
    key,
    title: result.type === "note" ? result.title?.trim() || noteTitleFromExcerpt(result.excerpt) : result.workspaceTitle,
    snippet: result.type === "note" ? result.excerpt.replace(/\s+/g, " ").trim() || undefined : undefined,
    context: result.type === "note"
      ? result.workspaceTitle || "Unplaced Canvas Note"
      : result.parentTitle || "Root workspace",
    href: searchResultHref(result),
    kind: result.type,
    workspaceId: result.workspaceId || undefined,
    noteId: result.noteId,
    placementCount: normalizedPlacementCount(result),
  };
}

/**
 * Client-side safety deduplication by `noteId` (and `workspaceId` for workspaces).
 * Preserves first-occurrence ranking order and aggregates distinct board placements into `placementCount`.
 */
export function dedupeQuickOpenSearchResults(results: readonly QuickOpenSearchResult[]): QuickOpenDestination[] {
  const output: QuickOpenDestination[] = [];
  const seenWorkspaces = new Set<string>();
  const noteEntries = new Map<string, {
    index: number;
    workspaceIds: Set<string>;
    maxExplicitCount: number;
  }>();

  for (const item of results) {
    if (item.type === "workspace") {
      if (item.workspaceId && seenWorkspaces.has(item.workspaceId)) continue;
      if (item.workspaceId) seenWorkspaces.add(item.workspaceId);
      output.push(destinationFromSearchResult(item));
      continue;
    }

    if (!item.noteId) {
      output.push(destinationFromSearchResult(item));
      continue;
    }

    const explicitCount = typeof item.placementCount === "number" && Number.isFinite(item.placementCount) && item.placementCount > 0
      ? Math.floor(item.placementCount)
      : 0;
    const existing = noteEntries.get(item.noteId);
    if (!existing) {
      const dest = destinationFromSearchResult(item);
      const workspaceIds = new Set<string>();
      if (item.workspaceId) workspaceIds.add(item.workspaceId);
      const count = Math.max(explicitCount, workspaceIds.size);
      dest.placementCount = count;
      dest.key = `note-${item.noteId}`;
      const index = output.length;
      output.push(dest);
      noteEntries.set(item.noteId, {
        index,
        workspaceIds,
        maxExplicitCount: explicitCount,
      });
      continue;
    }

    if (item.workspaceId) {
      existing.workspaceIds.add(item.workspaceId);
    }
    if (explicitCount > existing.maxExplicitCount) {
      existing.maxExplicitCount = explicitCount;
    }
    const target = output[existing.index];
    if (target) {
      if (!target.workspaceId && item.workspaceId) {
        target.workspaceId = item.workspaceId;
        target.context = item.workspaceTitle || target.context;
        target.href = searchResultHref(item);
      }
      target.placementCount = Math.max(existing.maxExplicitCount, existing.workspaceIds.size);
    }
  }

  return output;
}

export function filterQuickOpenDestinations(
  destinations: readonly QuickOpenDestination[],
  filter: QuickOpenEntityFilter,
): QuickOpenDestination[] {
  if (filter === "all") return destinations.slice();
  if (filter === "cards") return destinations.filter((dest) => dest.kind === "note");
  if (filter === "workspaces") return destinations.filter((dest) => dest.kind === "workspace");
  return destinations.filter(
    (dest) => dest.kind === "canvas" || (dest.kind === "note" && (Boolean(dest.workspaceId) || (dest.placementCount ?? 0) > 0)),
  );
}

export function filterLocalQuickOpenDestinations(
  destinations: readonly QuickOpenDestination[],
  query: string,
): QuickOpenDestination[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return destinations.slice();
  return destinations.filter((dest) => {
    const haystack = `${dest.title} ${dest.context}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/** The body text to show under a result: only when the query matches it and the title alone would not explain the hit. */
export function matchSnippet(destination: Pick<QuickOpenDestination, "title" | "snippet">, query: string): string | null {
  const snippet = destination.snippet;
  if (!snippet || !query.trim()) return null;
  const hasMatch = (text: string) => splitHighlightSegments(text, query).some((segment) => segment.match);
  return hasMatch(snippet) && !hasMatch(destination.title) ? snippet : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return [];
  const tokens = Array.from(
    new Set(
      query
        .trim()
        .split(/\s+/)
        .filter(Boolean),
    ),
  ).sort((a, b) => b.length - a.length);

  if (tokens.length === 0) {
    return [{ text, match: false }];
  }

  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
  const segments: HighlightSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const matchedText = match[0];
    if (!matchedText) continue;
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), match: false });
    }
    segments.push({ text: matchedText, match: true });
    lastIndex = start + matchedText.length;
  }

  if (lastIndex === 0) {
    return [{ text, match: false }];
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), match: false });
  }
  return segments;
}

export function resolveQuickOpenAction(
  destination: QuickOpenDestination | undefined,
  options: { canPlaceOnCanvas: boolean; placeRequested?: boolean },
): QuickOpenAction | null {
  if (!destination) return null;
  if (destination.kind === "canvas" && destination.elementId) {
    return { type: "focus-canvas-element", elementId: destination.elementId };
  }
  if (options.placeRequested && options.canPlaceOnCanvas && destination.kind === "note" && destination.noteId) {
    return { type: "place-note", noteId: destination.noteId };
  }
  if (destination.kind === "note" && !destination.workspaceId) {
    if (destination.noteId) {
      return { type: "navigate-card", noteId: destination.noteId };
    }
    return { type: "toast-unplaced-note", message: UNPLACED_NOTE_TOAST_MESSAGE };
  }
  if (destination.workspaceId) {
    return {
      type: "navigate-workspace",
      workspaceId: destination.workspaceId,
      noteId: destination.kind === "note" ? destination.noteId : undefined,
    };
  }
  return null;
}
