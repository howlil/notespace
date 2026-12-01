import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { noteFirstLine } from "../../entities/note";
import { FloatingRectPortal, type FloatingAnchorRect } from "../../shared/ui";
import { findBlockPreview, noteBodyExcerpt, parseNoteRoute } from "./model/note-markdown";
import { parseSourceLocationFromHref } from "./model/note-media";
import { useNoteSurfaceActions } from "./note-surface-actions";
import { useReferencedCanvasNote } from "./use-note-store";

function useReferencedNote(noteId: string) {
  const entry = useReferencedCanvasNote(noteId);
  return {
    note: entry.status === "ready" ? entry.note : null,
    state: entry.status === "ready" ? "ready" : entry.status === "loading" ? "loading" : entry.status === "trashed" ? "trashed" : "missing",
  } as const;
}

export function noteRouteHref(workspaceId: string, noteId: string, blockId?: string) {
  if (workspaceId && workspaceId !== "_") {
    const blockQuery = blockId ? `&blockId=${encodeURIComponent(blockId)}` : "";
    return `/workspaces/${encodeURIComponent(workspaceId)}?noteId=${encodeURIComponent(noteId)}${blockQuery}`;
  }
  const blockQuery = blockId ? `?blockId=${encodeURIComponent(blockId)}` : "";
  return `/cards/${encodeURIComponent(noteId)}${blockQuery}`;
}

function isUnmodifiedPrimaryClick(event: MouseEvent<HTMLAnchorElement>) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

const HOVER_PREVIEW_DELAY_MS = 350;

function InternalNoteLinkPreviewCard({
  noteId,
  blockId,
  rect,
}: {
  noteId: string;
  blockId?: string;
  rect: FloatingAnchorRect;
}) {
  const { note, state } = useReferencedNote(noteId);
  const title = (state === "ready" && note ? noteFirstLine(note.document) : "")
    || (state === "loading" ? "Loading…" : state === "trashed" ? "Trashed card" : "Missing card");
  const body = state === "loading"
    ? "Loading preview…"
    : state === "trashed"
      ? "This card is in Trash."
      : state === "missing" || !note
        ? `Missing Note: ${noteId}`
        : blockId
          ? (findBlockPreview(note.document, blockId) ?? (noteBodyExcerpt(note.document, 140) || "Empty card"))
          : (noteBodyExcerpt(note.document, 140) || "No additional content");

  return (
    <FloatingRectPortal
      rect={rect}
      width={272}
      height={128}
      placement="below"
      gap={6}
      role="tooltip"
      ariaLabel={title}
      className="pointer-events-none p-2.5"
    >
      <div className="space-y-1">
        <div className="truncate text-sm font-semibold text-ink">{title}</div>
        <p className="m-0 line-clamp-3 text-xs leading-snug text-muted">{body}</p>
        <div className="pt-0.5 text-2xs text-muted/80">Alt+Click for Side Panel</div>
      </div>
    </FloatingRectPortal>
  );
}

/** Internal link using SPA navigation when inside TanStack Router so unsaved drafts flush cleanly. */
export function InternalNoteLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const router = useRouter({ warn: false });
  const surfaceActions = useNoteSurfaceActions();
  const route = useMemo(() => parseNoteRoute(href), [href]);
  const [previewRect, setPreviewRect] = useState<FloatingAnchorRect | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const cancelPreview = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setPreviewRect(null);
  };

  useEffect(() => () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
    }
  }, []);

  const classes = className ? `pointer-events-auto ${className}` : "pointer-events-auto";
  return (
    <>
      <a
        href={href}
        className={classes}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseEnter={(event) => {
          if (!route?.noteId) return;
          const r = event.currentTarget.getBoundingClientRect();
          const rect: FloatingAnchorRect = { left: r.left, top: r.top, bottom: r.bottom };
          if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
          hoverTimerRef.current = window.setTimeout(() => {
            hoverTimerRef.current = null;
            setPreviewRect(rect);
          }, HOVER_PREVIEW_DELAY_MS);
        }}
        onMouseLeave={cancelPreview}
        onClick={(event) => {
          cancelPreview();
          if (event.altKey && event.button === 0 && !event.ctrlKey && !event.metaKey) {
            if (route?.noteId && surfaceActions.openInSideCards) {
              event.preventDefault();
              event.stopPropagation();
              const sourceLoc = parseSourceLocationFromHref(href);
              surfaceActions.openInSideCards(route.noteId, {
                blockId: route.blockId || undefined,
                page: sourceLoc?.page,
                highlightId: sourceLoc?.highlightId,
                timestampSeconds: sourceLoc?.timestampSeconds,
              });
              return;
            }
          }
          if (!router || event.defaultPrevented || !isUnmodifiedPrimaryClick(event)) return;
          event.preventDefault();
          event.stopPropagation();
          let targetHref = href;
          if (route && route.workspaceId === "") {
            const trimmedHref = href.trim();
            if (trimmedHref.startsWith("/cards/")) {
              targetHref = trimmedHref;
            } else {
              const query = new URLSearchParams();
              try {
                const parsed = new URL(trimmedHref, "http://notespace.local");
                for (const [key, value] of parsed.searchParams.entries()) {
                  if (key !== "noteId") query.append(key, value);
                }
              } catch {
                if (route.blockId) query.set("blockId", route.blockId);
              }
              const qs = query.toString();
              targetHref = `/cards/${encodeURIComponent(route.noteId)}${qs ? `?${qs}` : ""}`;
            }
          }
          void router.navigate({ href: targetHref });
        }}
      >
        {children}
      </a>
      {previewRect && route?.noteId && (
        <InternalNoteLinkPreviewCard
          noteId={route.noteId}
          blockId={route.blockId || undefined}
          rect={previewRect}
        />
      )}
    </>
  );
}

/** Live preview of an embedded Note: `![label](/workspaces/<w>?noteId=<id>)`. */
export function NoteEmbedCard({ noteId, workspaceId, label, blockId }: { noteId: string; workspaceId: string; label: string; blockId?: string }) {
  const { note, state } = useReferencedNote(noteId);
  const href = noteRouteHref(workspaceId, noteId);
  const title = (state === "ready" && note ? noteFirstLine(note.document) : "") || label.trim() || "Embedded Note";
  const excerpt = state === "ready" && note ? noteBodyExcerpt(note.document) : "";
  const bodyText = state === "loading"
    ? "Loading embedded Note…"
    : state === "trashed"
      ? "This Note is in Trash."
      : state === "missing"
        ? `Missing Note: ${noteId}`
        : note?.document.text.trim() === ""
          ? "Empty card"
          : excerpt || "No additional content";
  return (
    <div className="my-2 rounded-lg border border-line bg-canvas px-2.5 py-2 text-sm text-ink" data-note-embed={noteId} data-note-block-id={blockId}>
      <div className="flex items-center justify-between gap-2">
        <strong className="font-semibold">{title}</strong>
        {href && <InternalNoteLink className="text-accent hover:underline" href={href}>Open</InternalNoteLink>}
      </div>
      <p className="m-0 mt-1 text-muted">
        {bodyText}
      </p>
    </div>
  );
}

/** Live preview of one block of another Note: `[…](/workspaces/<w>?noteId=<id>&blockId=<b>)`. */
export function NoteBlockReferenceCard({ noteId, workspaceId, blockId, ownBlockId }: { noteId: string; workspaceId: string; blockId: string; ownBlockId?: string }) {
  const { note, state } = useReferencedNote(noteId);
  const preview = findBlockPreview(note?.document ?? null, blockId);
  const href = noteRouteHref(workspaceId, noteId, blockId);
  return (
    <div
      className="my-1.5 flex items-center gap-2 rounded-md border border-line bg-canvas/70 px-2.5 py-1.5 text-sm text-ink"
      data-note-block-ref={`${noteId}#${blockId}`}
      data-note-block-id={ownBlockId}
    >
      <span className="size-1.5 shrink-0 rounded-full bg-accent/70" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-ink/90">
        {state === "loading" ? "Loading block reference…" : preview ?? `Missing block: ${blockId}`}
      </span>
      {href && (
        <InternalNoteLink
          className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-muted no-underline transition-colors hover:bg-tint hover:text-accent"
          href={href}
        >
          Open
        </InternalNoteLink>
      )}
    </div>
  );
}
