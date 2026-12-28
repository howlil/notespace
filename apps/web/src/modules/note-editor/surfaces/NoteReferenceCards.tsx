import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { AlertTriangle, CalendarDays, Layers, PanelRight, Repeat2 } from "lucide-react";
import { isEmptyNoteDocument, noteFirstLine, type NoteDocument } from "../../../entities/note";
import { FloatingRectPortal, cn, type FloatingAnchorRect } from "../../../shared/ui";
import { findBlockById, findBlockPreviewInDoc, noteDocBodyExcerpt } from "../model/doc/note-doc-helpers";
import { ensureNoteDocument, parseInternalNoteHref } from "../model/doc/note-markdown-codec";
import { parseSourceLocationFromHref } from "../model/doc/note-media";
import { resolveUnresolvedReferenceKind } from "../model/doc/unresolved-reference";
import { NoteReadView } from "./NoteReadView";
import { useNoteSurfaceActions, type SideCardOpenOptions } from "./note-surface-actions";
import { UnresolvedReferencePopover } from "../editor/UnresolvedReferencePopover";
import { useReferencedCanvasNote } from "../store/use-note-store";

/**
 * Tracks ancestor embed keys (`noteId` or `noteId#blockId`) across nested read views and Tiptap
 * `EmbedBlockNode` views so cyclic embeds terminate deterministically without infinite recursion.
 */
export const EmbedCycleContext = createContext<ReadonlySet<string>>(new Set());

const MAX_EMBED_DEPTH = 6;

export function embedCycleKey(noteId: string, blockId?: string): string {
  return blockId ? `${noteId}#${blockId}` : noteId;
}

type ParsedCardRoute = {
  targetType: "note" | "block" | "workspace" | "date";
  noteId: string;
  workspaceId: string;
  blockId?: string;
  date?: string;
};

function parseCardRoute(href: string): ParsedCardRoute | null {
  const internal = parseInternalNoteHref(href);
  if (!internal) return null;
  let workspaceId = "";
  try {
    const parsed = new URL(href.trim(), "http://notespace.local");
    const wsMatch = /^\/workspaces\/([^/]+)$/i.exec(parsed.pathname);
    if (wsMatch) {
      workspaceId = decodeURIComponent(wsMatch[1]).trim();
    }
  } catch {
    workspaceId = "";
  }
  if (internal.kind === "workspace") {
    return {
      targetType: "workspace",
      noteId: "",
      workspaceId: internal.targetId,
    };
  }
  if (internal.kind === "date") {
    return {
      targetType: "date",
      noteId: internal.targetId,
      workspaceId,
      date: internal.date,
    };
  }
  if (internal.kind === "block") {
    return {
      targetType: "block",
      noteId: internal.targetId,
      workspaceId,
      blockId: internal.targetBlockId,
    };
  }
  return {
    targetType: "note",
    noteId: internal.targetId,
    workspaceId,
  };
}

function useReferencedNote(noteId: string) {
  const entry = useReferencedCanvasNote(noteId);
  return {
    note: entry.status === "ready" ? entry.note : null,
    state: entry.status === "ready"
      ? "ready"
      : entry.status === "loading"
        ? "loading"
        : entry.status === "trashed"
          ? "trashed"
          : "missing",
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

export function extractSideCardOpenOptions(href: string): SideCardOpenOptions {
  const route = parseCardRoute(href);
  const sourceLoc = parseSourceLocationFromHref(href);
  return {
    ...(route?.blockId ? { blockId: route.blockId } : {}),
    ...(sourceLoc?.page !== undefined ? { page: sourceLoc.page } : {}),
    ...(sourceLoc?.highlightId ? { highlightId: sourceLoc.highlightId } : {}),
    ...(sourceLoc?.timestampSeconds !== undefined ? { timestampSeconds: sourceLoc.timestampSeconds } : {}),
  };
}

function hasSideCardDeepLink(options: SideCardOpenOptions): boolean {
  return Boolean(
    options.blockId
    || options.page !== undefined
    || options.highlightId
    || options.timestampSeconds !== undefined,
  );
}

function resolveInternalCardHref(href: string, route: ParsedCardRoute | null): string {
  const trimmedHref = href.trim();
  if (!route) return trimmedHref;
  if (route.targetType === "workspace" || route.workspaceId !== "") {
    return trimmedHref;
  }
  if (trimmedHref.startsWith("/cards/")) {
    return trimmedHref;
  }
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
  return `/cards/${encodeURIComponent(route.noteId)}${qs ? `?${qs}` : ""}`;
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
  const normalizedDoc = useMemo(
    () => (state === "ready" && note ? ensureNoteDocument(note.document) : null),
    [note, state],
  );
  const targetBlock = useMemo(
    () => (normalizedDoc && blockId ? findBlockById(normalizedDoc, blockId) : null),
    [normalizedDoc, blockId],
  );
  const blockPreview = useMemo(
    () => (normalizedDoc && blockId ? findBlockPreviewInDoc(normalizedDoc, blockId, 140) : null),
    [normalizedDoc, blockId],
  );

  const isUnresolvedNote = state === "trashed" || state === "missing" || (state === "ready" && !normalizedDoc);
  const isUnresolvedBlock = Boolean(state === "ready" && normalizedDoc && blockId && !targetBlock);

  const title = state === "loading"
    ? "Loading…"
    : isUnresolvedNote
      ? "Unresolved reference"
      : (noteFirstLine(normalizedDoc) || "Untitled card");

  const body = state === "loading"
    ? "Loading preview…"
    : state === "trashed"
      ? "Unresolved reference — this card is in Trash."
      : state === "missing" || !normalizedDoc
        ? "Unresolved reference — target card was deleted or is unavailable."
        : isUnresolvedBlock
          ? "Unresolved reference — target block was deleted."
          : blockId
            ? (blockPreview || "Empty block")
            : (noteDocBodyExcerpt(normalizedDoc, 140) || "No additional content");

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
        <div
          className={cn(
            "flex items-center gap-1.5 truncate text-sm font-semibold",
            isUnresolvedNote || isUnresolvedBlock ? "text-danger" : "text-ink",
          )}
        >
          {(isUnresolvedNote || isUnresolvedBlock) && (
            <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{title}</span>
        </div>
        <p className="m-0 line-clamp-3 text-xs leading-snug text-muted">{body}</p>
        {!isUnresolvedNote && (
          <div className="pt-0.5 text-2xs text-muted/80">Alt+Click for Side Panel</div>
        )}
      </div>
    </FloatingRectPortal>
  );
}

export type InternalNoteLinkProps = {
  href: string;
  className?: string;
  children: ReactNode;
  /** When true, displays live target note title / block excerpt from the store and unresolved badges. */
  liveTitle?: boolean;
  targetType?: "note" | "block" | "workspace" | "date";
  noteId?: string;
  blockId?: string;
  date?: string;
};

/** Internal link using SPA navigation when inside TanStack Router so unsaved drafts flush cleanly. */
export function InternalNoteLink({
  href,
  className,
  children,
  liveTitle = false,
  targetType,
  noteId: explicitNoteId,
  blockId: explicitBlockId,
  date: explicitDate,
}: InternalNoteLinkProps) {
  const router = useRouter({ warn: false });
  const surfaceActions = useNoteSurfaceActions();
  const route = useMemo(() => parseCardRoute(href), [href]);
  const openOptions = useMemo(() => extractSideCardOpenOptions(href), [href]);
  const resolvedHref = useMemo(() => resolveInternalCardHref(href, route), [href, route]);
  const [previewRect, setPreviewRect] = useState<FloatingAnchorRect | null>(null);
  const [recoveryAnchor, setRecoveryAnchor] = useState<FloatingAnchorRect | null>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const resolvedType = targetType ?? route?.targetType ?? "note";
  const resolvedNoteId = explicitNoteId ?? (resolvedType !== "workspace" ? route?.noteId : undefined) ?? "";
  const resolvedBlockId = explicitBlockId ?? route?.blockId;
  const isDateChip = resolvedType === "date" || Boolean(explicitDate ?? route?.date);
  const isWorkspaceChip = resolvedType === "workspace";

  // Subscribe to live store updates whenever this link points to a note (for live title & unresolved detection).
  const { note, state } = useReferencedNote(liveTitle && resolvedNoteId ? resolvedNoteId : "");
  const normalizedDoc = useMemo(
    () => (liveTitle && state === "ready" && note ? ensureNoteDocument(note.document) : null),
    [liveTitle, note, state],
  );
  const blockMatch = useMemo(
    () => (normalizedDoc && resolvedBlockId ? findBlockById(normalizedDoc, resolvedBlockId) : null),
    [normalizedDoc, resolvedBlockId],
  );

  const isMissingBlock = Boolean(state === "ready" && resolvedBlockId && normalizedDoc && !blockMatch);
  const isUnresolved = Boolean(
    liveTitle
    && resolvedNoteId
    && (
      state === "missing"
      || state === "trashed"
      || isMissingBlock
    ),
  );
  const unresolvedKind = useMemo(
    () => (
      isUnresolved
        ? resolveUnresolvedReferenceKind({
            entryStatus: state,
            targetNoteId: resolvedNoteId,
            missingBlock: isMissingBlock,
          })
        : null
    ),
    [isMissingBlock, isUnresolved, resolvedNoteId, state],
  );

  useEffect(() => {
    if (!isUnresolved && recoveryAnchor) {
      setRecoveryAnchor(null);
    }
  }, [isUnresolved, recoveryAnchor]);

  const fallbackTextLabel = typeof children === "string" ? children : "";

  const displayContent: ReactNode = useMemo(() => {
    if (!liveTitle || !resolvedNoteId) return children;
    if (isUnresolved) return "Unresolved reference";
    if (state === "ready" && normalizedDoc) {
      if (resolvedBlockId) {
        return findBlockPreviewInDoc(normalizedDoc, resolvedBlockId, 72)
          || noteFirstLine(normalizedDoc)
          || children;
      }
      return noteFirstLine(normalizedDoc) || "Untitled card";
    }
    return children;
  }, [children, isUnresolved, liveTitle, normalizedDoc, resolvedBlockId, resolvedNoteId, state]);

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

  const classes = cn(
    "pointer-events-auto",
    isDateChip && "inline-flex items-center gap-1 rounded bg-tint/80 px-1.5 py-0.5 text-accent no-underline hover:bg-tint",
    isWorkspaceChip && "inline-flex items-center gap-1 rounded bg-canvas px-1.5 py-0.5 text-ink no-underline border border-line hover:bg-tint",
    isUnresolved && "inline-flex cursor-pointer items-center gap-1 rounded border border-danger/35 bg-danger/10 px-1.5 py-0.5 text-danger no-underline hover:bg-danger/15",
    className,
  );

  const unresolvedTitle = state === "trashed"
    ? "Unresolved reference: card is in Trash (click to recover)"
    : state === "missing"
      ? "Unresolved reference: card not found (click to recover)"
      : isUnresolved
        ? "Unresolved reference: target block was deleted (click to recover)"
        : undefined;

  return (
    <>
      <a
        href={resolvedHref}
        className={classes}
        data-unresolved-reference={isUnresolved ? "true" : undefined}
        data-note-ref-type={resolvedType}
        title={unresolvedTitle}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => {
          if (
            event.button === 1
            && resolvedNoteId
            && !isWorkspaceChip
            && !isUnresolved
            && surfaceActions.onOpenNoteInBackgroundTab
          ) {
            event.preventDefault();
          }
        }}
        onAuxClick={(event) => {
          if (
            event.button === 1
            && resolvedNoteId
            && !isWorkspaceChip
            && !isUnresolved
            && surfaceActions.onOpenNoteInBackgroundTab
          ) {
            cancelPreview();
            event.preventDefault();
            event.stopPropagation();
            surfaceActions.onOpenNoteInBackgroundTab(resolvedNoteId);
          }
        }}
        onMouseEnter={(event) => {
          if (!resolvedNoteId || recoveryAnchor) return;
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
          if (isUnresolved && unresolvedKind) {
            event.preventDefault();
            event.stopPropagation();
            const r = event.currentTarget.getBoundingClientRect();
            setRecoveryAnchor({ left: r.left, top: r.top, bottom: r.bottom });
            return;
          }
          if ((event.ctrlKey || event.metaKey) && event.button === 0 && !event.altKey) {
            if (resolvedNoteId && !isWorkspaceChip && surfaceActions.onOpenNoteInBackgroundTab) {
              event.preventDefault();
              event.stopPropagation();
              surfaceActions.onOpenNoteInBackgroundTab(resolvedNoteId);
              return;
            }
          }
          if (event.altKey && event.button === 0 && !event.ctrlKey && !event.metaKey) {
            if (resolvedNoteId && surfaceActions.openInSideCards) {
              event.preventDefault();
              event.stopPropagation();
              surfaceActions.openInSideCards(resolvedNoteId, openOptions);
              return;
            }
          }
          if (!isUnmodifiedPrimaryClick(event)) return;
          if (!router || event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          void router.navigate({ href: resolvedHref });
        }}
      >
        {isUnresolved && <AlertTriangle size={11} className="shrink-0" aria-hidden="true" />}
        {!isUnresolved && isDateChip && <CalendarDays size={12} className="shrink-0" aria-hidden="true" />}
        {!isUnresolved && isWorkspaceChip && <Layers size={12} className="shrink-0 text-muted" aria-hidden="true" />}
        <span>{displayContent}</span>
      </a>
      {previewRect && !recoveryAnchor && resolvedNoteId && (
        <InternalNoteLinkPreviewCard
          noteId={resolvedNoteId}
          blockId={resolvedBlockId || undefined}
          rect={previewRect}
        />
      )}
      {recoveryAnchor && unresolvedKind && (
        <UnresolvedReferencePopover
          anchor={recoveryAnchor}
          kind={unresolvedKind}
          targetNoteId={resolvedNoteId}
          label={fallbackTextLabel}
          onClose={() => setRecoveryAnchor(null)}
        />
      )}
    </>
  );
}

export type NoteEmbedCardProps = {
  noteId: string;
  workspaceId?: string;
  label?: string;
  blockId?: string;
  /** Target block ID inside `noteId` for single-block embeds; omit for full-note embeds. */
  targetBlockId?: string;
  targetHref?: string;
  renderLiveDocument?: (doc: NoteDocument, targetNoteId: string, isBlockEmbed: boolean) => ReactNode;
};

/** Live preview of an embedded Note or single block, guarded against cyclic recursion via `EmbedCycleContext`. */
export function NoteEmbedCard({
  noteId,
  workspaceId = "",
  label = "",
  blockId,
  targetBlockId,
  targetHref,
  renderLiveDocument,
}: NoteEmbedCardProps) {
  const ancestors = useContext(EmbedCycleContext);
  const surfaceActions = useNoteSurfaceActions();
  const { note, state } = useReferencedNote(noteId);
  const [recoveryAnchor, setRecoveryAnchor] = useState<FloatingAnchorRect | null>(null);

  const targetRoute = useMemo(() => (targetHref ? parseCardRoute(targetHref) : null), [targetHref]);
  const resolvedTargetBlockId = targetBlockId || targetRoute?.blockId || undefined;
  const cycleKey = embedCycleKey(noteId, resolvedTargetBlockId);
  const isCyclic = resolvedTargetBlockId ? ancestors.has(cycleKey) : ancestors.has(noteId);
  const isTooDeep = !isCyclic && ancestors.size >= MAX_EMBED_DEPTH;

  const nextAncestors = useMemo(() => {
    const next = new Set(ancestors);
    next.add(cycleKey);
    return next;
  }, [ancestors, cycleKey]);

  const openOptions = useMemo<SideCardOpenOptions>(() => ({
    ...(targetHref ? extractSideCardOpenOptions(targetHref) : {}),
    ...(resolvedTargetBlockId ? { blockId: resolvedTargetBlockId } : {}),
  }), [resolvedTargetBlockId, targetHref]);

  const href = useMemo(
    () => (
      targetHref
        ? resolveInternalCardHref(targetHref, targetRoute)
        : noteRouteHref(workspaceId, noteId, resolvedTargetBlockId)
    ),
    [noteId, resolvedTargetBlockId, targetHref, targetRoute, workspaceId],
  );

  const normalizedDoc = useMemo(
    () => (state === "ready" && note ? ensureNoteDocument(note.document) : null),
    [note, state],
  );
  const embeddedBlockMatch = useMemo(
    () => (normalizedDoc && resolvedTargetBlockId ? findBlockById(normalizedDoc, resolvedTargetBlockId) : null),
    [normalizedDoc, resolvedTargetBlockId],
  );
  const singleBlockDoc = useMemo<NoteDocument | null>(
    () => (embeddedBlockMatch ? { type: "doc", version: 2, content: [embeddedBlockMatch.node] } : null),
    [embeddedBlockMatch],
  );

  const isUnresolvedNote = state === "missing" || state === "trashed";
  const isUnresolvedBlock = Boolean(state === "ready" && normalizedDoc && resolvedTargetBlockId && !embeddedBlockMatch);
  const isUnresolved = isUnresolvedNote || isUnresolvedBlock;
  const unresolvedKind = useMemo(
    () => (
      !isCyclic && !isTooDeep && isUnresolved
        ? resolveUnresolvedReferenceKind({
            entryStatus: state,
            targetNoteId: noteId,
            missingBlock: isUnresolvedBlock,
          })
        : null
    ),
    [isCyclic, isTooDeep, isUnresolved, isUnresolvedBlock, noteId, state],
  );

  useEffect(() => {
    if (!isUnresolved && recoveryAnchor) {
      setRecoveryAnchor(null);
    }
  }, [isUnresolved, recoveryAnchor]);

  const title = (state === "ready" && normalizedDoc ? noteFirstLine(normalizedDoc) : "")
    || label.trim()
    || (isUnresolvedNote ? "Unresolved reference" : "Embedded Note");

  const docToRender = resolvedTargetBlockId ? singleBlockDoc : normalizedDoc;
  const canRenderLive = !isCyclic
    && !isTooDeep
    && !isUnresolved
    && state === "ready"
    && Boolean(note)
    && Boolean(docToRender)
    && !isEmptyNoteDocument(docToRender);

  const renderContent = (doc: NoteDocument, targetNoteId: string, isBlock: boolean): ReactNode => (
    renderLiveDocument
      ? renderLiveDocument(doc, targetNoteId, isBlock)
      : <NoteReadView noteId={targetNoteId} document={doc} isBlockEmbed={isBlock} />
  );

  const statusMessage = isCyclic
    ? "Cyclic embed prevented — this card is already embedded in this chain."
    : isTooDeep
      ? "Embed nesting limit reached."
      : state === "loading"
        ? "Loading embedded Note…"
        : state === "trashed"
          ? "Unresolved reference — this card is in Trash."
          : state === "missing"
            ? "Unresolved reference — target card not found."
            : isUnresolvedBlock
              ? "Unresolved reference — target block was deleted."
              : "Empty card";

  const openRecovery = (event: MouseEvent<HTMLElement>) => {
    if (!unresolvedKind) return;
    event.preventDefault();
    event.stopPropagation();
    const r = event.currentTarget.getBoundingClientRect();
    setRecoveryAnchor({ left: r.left, top: r.top, bottom: r.bottom });
  };

  return (
    <div
      className={cn(
        "my-2 rounded-lg border px-3 py-2 text-sm text-ink",
        isUnresolved ? "border-danger/35 bg-danger/5" : "border-line bg-canvas",
      )}
      data-node-type="embed"
      data-note-embed={noteId}
      data-note-embed-block={resolvedTargetBlockId}
      data-block-id={blockId}
      data-note-block-id={blockId}
      data-embed-cycle={isCyclic ? "true" : undefined}
      data-unresolved-reference={isUnresolved ? "true" : undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isCyclic && <Repeat2 size={13} className="shrink-0 text-warning" aria-hidden="true" />}
          {!isCyclic && isUnresolved && <AlertTriangle size={13} className="shrink-0 text-danger" aria-hidden="true" />}
          <strong className={cn("truncate font-semibold", isUnresolved && "text-danger")}>{title}</strong>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {unresolvedKind && (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={openRecovery}
              className="pointer-events-auto rounded border border-danger/35 bg-surface px-1.5 py-0.5 text-2xs font-medium text-danger transition-colors hover:bg-danger/10"
            >
              Recover
            </button>
          )}
          {surfaceActions.openInSideCards && !isUnresolvedNote && (
            <button
              type="button"
              title="Open in Side Panel"
              aria-label="Open in Side Panel"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                surfaceActions.openInSideCards?.(
                  noteId,
                  hasSideCardDeepLink(openOptions) ? openOptions : undefined,
                );
              }}
              className="pointer-events-auto rounded p-1 text-muted hover:bg-tint hover:text-ink"
            >
              <PanelRight size={12} aria-hidden="true" />
            </button>
          )}
          {href && !isUnresolvedNote && (
            <InternalNoteLink className="text-xs text-accent hover:underline" href={href}>
              Open
            </InternalNoteLink>
          )}
        </div>
      </div>

      {canRenderLive && docToRender && note ? (
        <EmbedCycleContext.Provider value={nextAncestors}>
          <div className="mt-1.5 border-t border-line/60 pt-1.5 text-xs">
            {renderContent(docToRender, note.id, Boolean(resolvedTargetBlockId))}
          </div>
        </EmbedCycleContext.Provider>
      ) : (
        <p
          className={cn(
            "m-0 mt-1 text-xs",
            isUnresolved ? "cursor-pointer text-danger hover:underline" : "text-muted",
          )}
          onClick={unresolvedKind ? openRecovery : undefined}
        >
          {statusMessage}
        </p>
      )}

      {recoveryAnchor && unresolvedKind && (
        <UnresolvedReferencePopover
          anchor={recoveryAnchor}
          kind={unresolvedKind}
          targetNoteId={noteId}
          label={label}
          onClose={() => setRecoveryAnchor(null)}
        />
      )}
    </div>
  );
}

export type NoteBlockReferenceCardProps = {
  noteId: string;
  workspaceId?: string;
  blockId: string;
  ownBlockId?: string;
  targetHref?: string;
  renderLiveDocument?: (doc: NoteDocument, targetNoteId: string, isBlockEmbed: boolean) => ReactNode;
};

/** Live preview of one block of another Note, guarded by `EmbedCycleContext`. */
export function NoteBlockReferenceCard({
  noteId,
  workspaceId = "",
  blockId,
  ownBlockId,
  targetHref,
  renderLiveDocument,
}: NoteBlockReferenceCardProps) {
  const ancestors = useContext(EmbedCycleContext);
  const surfaceActions = useNoteSurfaceActions();
  const { note, state } = useReferencedNote(noteId);
  const [recoveryAnchor, setRecoveryAnchor] = useState<FloatingAnchorRect | null>(null);

  const cycleKey = embedCycleKey(noteId, blockId);
  const isCyclic = ancestors.has(cycleKey);
  const isTooDeep = !isCyclic && ancestors.size >= MAX_EMBED_DEPTH;

  const nextAncestors = useMemo(() => {
    const next = new Set(ancestors);
    next.add(cycleKey);
    return next;
  }, [ancestors, cycleKey]);

  const normalizedDoc = useMemo(
    () => (state === "ready" && note ? ensureNoteDocument(note.document) : null),
    [note, state],
  );
  const blockMatch = useMemo(
    () => (normalizedDoc ? findBlockById(normalizedDoc, blockId) : null),
    [normalizedDoc, blockId],
  );
  const singleBlockDoc = useMemo<NoteDocument | null>(
    () => (blockMatch ? { type: "doc", version: 2, content: [blockMatch.node] } : null),
    [blockMatch],
  );

  const targetRoute = useMemo(() => (targetHref ? parseCardRoute(targetHref) : null), [targetHref]);
  const openOptions = useMemo<SideCardOpenOptions>(() => ({
    ...(targetHref ? extractSideCardOpenOptions(targetHref) : {}),
    blockId,
  }), [blockId, targetHref]);
  const href = useMemo(
    () => (targetHref ? resolveInternalCardHref(targetHref, targetRoute) : noteRouteHref(workspaceId, noteId, blockId)),
    [blockId, noteId, targetHref, targetRoute, workspaceId],
  );

  const isMissingBlock = state === "ready" && !blockMatch;
  const isUnresolved = state === "missing" || state === "trashed" || isMissingBlock;
  const unresolvedKind = useMemo(
    () => (
      !isCyclic && !isTooDeep && isUnresolved
        ? resolveUnresolvedReferenceKind({
            entryStatus: state,
            targetNoteId: noteId,
            missingBlock: isMissingBlock,
          })
        : null
    ),
    [isCyclic, isMissingBlock, isTooDeep, isUnresolved, noteId, state],
  );

  useEffect(() => {
    if (!isUnresolved && recoveryAnchor) {
      setRecoveryAnchor(null);
    }
  }, [isUnresolved, recoveryAnchor]);

  const canRenderLive = !isCyclic && !isTooDeep && !isUnresolved && Boolean(singleBlockDoc) && Boolean(note);

  const fallbackText = isCyclic
    ? "Cyclic embed prevented"
    : isTooDeep
      ? "Embed nesting limit reached"
      : state === "loading"
        ? "Loading block reference…"
        : state === "trashed"
          ? "Unresolved reference — card is in Trash"
          : state === "missing"
            ? "Unresolved reference — card not found"
            : "Unresolved reference — target block was deleted";

  const openRecovery = (event: MouseEvent<HTMLElement>) => {
    if (!unresolvedKind) return;
    event.preventDefault();
    event.stopPropagation();
    const r = event.currentTarget.getBoundingClientRect();
    setRecoveryAnchor({ left: r.left, top: r.top, bottom: r.bottom });
  };

  return (
    <div
      className={cn(
        "my-1.5 flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-sm text-ink",
        isUnresolved ? "border-danger/35 bg-danger/5" : "border-line bg-canvas/70",
      )}
      data-note-block-ref={cycleKey}
      data-block-id={ownBlockId}
      data-note-block-id={ownBlockId}
      data-embed-cycle={isCyclic ? "true" : undefined}
      data-unresolved-reference={isUnresolved ? "true" : undefined}
    >
      {isCyclic ? (
        <Repeat2 size={13} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
      ) : isUnresolved ? (
        <AlertTriangle size={13} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
      ) : (
        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent/70" aria-hidden="true" />
      )}
      <div className="min-w-0 flex-1">
        {canRenderLive && singleBlockDoc && note ? (
          <EmbedCycleContext.Provider value={nextAncestors}>
            {renderLiveDocument
              ? renderLiveDocument(singleBlockDoc, note.id, true)
              : <NoteReadView noteId={note.id} document={singleBlockDoc} isBlockEmbed className="p-0" />}
          </EmbedCycleContext.Provider>
        ) : (
          <span
            className={cn(
              "block truncate text-xs",
              isUnresolved ? "cursor-pointer text-danger hover:underline" : "text-muted",
            )}
            onClick={unresolvedKind ? openRecovery : undefined}
          >
            {fallbackText}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {unresolvedKind && (
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={openRecovery}
            className="pointer-events-auto rounded border border-danger/35 bg-surface px-1.5 py-0.5 text-2xs font-medium text-danger transition-colors hover:bg-danger/10"
          >
            Recover
          </button>
        )}
        {surfaceActions.openInSideCards && state !== "missing" && state !== "trashed" && (
          <button
            type="button"
            title="Open in Side Panel"
            aria-label="Open in Side Panel"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              surfaceActions.openInSideCards?.(noteId, openOptions);
            }}
            className="pointer-events-auto rounded p-1 text-muted hover:bg-tint hover:text-ink"
          >
            <PanelRight size={12} aria-hidden="true" />
          </button>
        )}
        {href && state !== "missing" && state !== "trashed" && (
          <InternalNoteLink
            className="shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-muted no-underline transition-colors hover:bg-tint hover:text-accent"
            href={href}
          >
            Open
          </InternalNoteLink>
        )}
      </div>
      {recoveryAnchor && unresolvedKind && (
        <UnresolvedReferencePopover
          anchor={recoveryAnchor}
          kind={unresolvedKind}
          targetNoteId={noteId}
          onClose={() => setRecoveryAnchor(null)}
        />
      )}
    </div>
  );
}
