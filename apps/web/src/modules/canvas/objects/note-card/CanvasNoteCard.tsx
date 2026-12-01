import { MapPin } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Note } from "../../../../platform/api/note-api";
import type { Tag } from "../../../../platform/api/tag-api";
import { noteFirstLine, type CanvasNoteReference, type NoteDocument } from "../../../../entities/note";
import {
  ensureBlockIdInMarkdown,
  formatTimestamp,
  MarkdownNoteEditor,
  NoteReadView,
  parseSourceLocationFromHref,
  toggleNoteDetails,
  toggleNoteTask,
  useNoteSurfaceActions,
  type CanvasNoteEntry,
  type NoteActivationPoint,
  type NoteSaveState,
} from "../../../note-editor";
import {
  NOTE_CARD_MIN_HEIGHT,
  noteCardBodyMaxHeight,
  noteCardDetail,
  noteCardFrame,
  noteCardLabelFontSize,
  type NoteCardDetail,
} from "./model/note-card-layout";

export type CanvasViewport = { zoom: number; scrollX: number; scrollY: number };

const MARKDOWN_LINK_RE = /\[[^\]]+\]\(([^)\s]+)\)/g;

function findFirstSourceLocation(text: string) {
  let fallback: ReturnType<typeof parseSourceLocationFromHref> = null;
  MARKDOWN_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_LINK_RE.exec(text)) !== null) {
    if (match.index > 0 && text[match.index - 1] === "!") continue;
    const parsed = parseSourceLocationFromHref(match[1]);
    if (!parsed) continue;
    if (
      parsed.page !== undefined
      || parsed.highlightId !== undefined
      || parsed.timestampSeconds !== undefined
    ) {
      return parsed;
    }
    if (!fallback) fallback = parsed;
  }
  return fallback;
}

export function NoteCardStatus({
  entry,
  onRetry,
  onRemoveMissing,
  onRestore,
}: {
  entry: Exclude<CanvasNoteEntry, { status: "ready" }>;
  onRetry: () => void;
  onRemoveMissing?: () => void;
  onRestore?: () => void;
}) {
  if (entry.status === "trashed") {
    return (
      <div className="flex flex-col items-start gap-1.5 px-3.5 py-2.5 text-nav leading-5 text-muted" role="status">
        <span>This Note is in Trash.</span>
        <div className="flex flex-wrap gap-1.5">
          {onRestore && (
            <button type="button" className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-accent hover:bg-tint" onClick={onRestore}>
              Restore
            </button>
          )}
          {onRemoveMissing && (
            <button type="button" className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-danger hover:bg-tint" onClick={onRemoveMissing}>
              Remove from canvas
            </button>
          )}
        </div>
      </div>
    );
  }
  if (entry.status === "loading") {
    return (
      <div className="grid content-start gap-2 px-3.5 py-3" aria-busy="true" aria-label="Loading Note">
        <span className="h-2.5 w-3/5 rounded bg-tint" />
        <span className="h-2.5 w-4/5 rounded bg-tint" />
        <span className="h-2.5 w-2/5 rounded bg-tint" />
      </div>
    );
  }
  if (entry.status === "missing") {
    return (
      <div className="flex flex-col items-start gap-1.5 px-3.5 py-2.5 text-nav leading-5 text-muted" role="status">
        <span>This Note is no longer available.</span>
        {onRemoveMissing && (
          <button
            type="button"
            className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-danger hover:bg-tint"
            onClick={onRemoveMissing}
          >
            Remove from canvas
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1.5 px-3.5 py-2.5 text-nav leading-5 text-muted" role="alert">
      <span>{entry.message}</span>
      <button type="button" className="pointer-events-auto rounded-md border border-line px-2 py-0.5 text-sm text-accent hover:bg-tint" onClick={onRetry}>Retry</button>
    </div>
  );
}

const saveIndicatorLabel: Partial<Record<NoteSaveState, string>> = {
  pending: "Unsaved changes",
  saving: "Saving",
  error: "Save failed",
  conflict: "Save conflict",
};

function NoteSaveIndicator({ state }: { state: NoteSaveState | undefined }) {
  const label = state ? saveIndicatorLabel[state] : undefined;
  if (!state || !label) return null;
  const failed = state === "error" || state === "conflict";
  return <span className={"notespace-note-ui pointer-events-none absolute right-2 top-2 size-1.5 rounded-full " + (failed ? "bg-danger" : "bg-muted/50")} data-note-save={state} title={label} {...(failed ? { role: "img", "aria-label": label } : { "aria-hidden": true })} />;
}

function NoteLabel({ document, zoom, lines }: { document: NoteDocument; zoom: number; lines: 1 | 2 | "full" }) {
  const label = noteFirstLine(document);
  const clampClass = lines === 1 ? "truncate" : lines === 2 ? "line-clamp-2" : "line-clamp-3 break-words";
  return <p className={"m-0 px-3.5 py-2.5 font-semibold leading-tight text-ink " + clampClass} style={{ fontSize: noteCardLabelFontSize(zoom, lines === 1) }} data-note-label="">{label}</p>;
}

export type CanvasNoteCardProps = {
  element: OrderedExcalidrawElement;
  reference: CanvasNoteReference;
  entry: CanvasNoteEntry;
  saveState: NoteSaveState | undefined;
  workspaceId: string;
  viewport: CanvasViewport;
  selected: boolean;
  editing: boolean;
  fullFoldedTitle?: boolean;
  activationPoint?: NoteActivationPoint | null;
  highlightBlockId?: string | null;
  tags?: readonly Tag[];
  onEditingChange: (elementId: string | null) => void;
  onDocumentChange: (noteId: string, document: NoteDocument) => void;
  readDocument: (noteId: string) => NoteDocument | undefined;
  onRetry: (noteId: string) => void;
  onRestore?: (noteId: string) => void;
  onRemoveMissing?: (elementId: string) => void;
  onAutoResize: (elementId: string, height: number) => void;
  onNotifySuccess?: (message: string) => void;
  onError: (message: string) => void;
};

function NoteCardBody({
  elementId,
  workspaceId,
  entry,
  editable,
  folded,
  fullFoldedTitle,
  detail,
  zoom,
  bodyMaxHeight,
  highlightBlockId,
  tags,
  onDocumentChange,
  onAutoResize,
  onNotifySuccess,
  onRetry,
  onRemoveMissing,
  onRestore,
  renderEditor,
}: {
  elementId: string;
  workspaceId: string;
  entry: CanvasNoteEntry;
  editable: boolean;
  folded: boolean;
  fullFoldedTitle?: boolean;
  detail: NoteCardDetail;
  zoom: number;
  bodyMaxHeight?: number;
  highlightBlockId?: string | null;
  tags?: readonly Tag[];
  onDocumentChange: (noteId: string, document: NoteDocument) => void;
  onAutoResize: (elementId: string, height: number) => void;
  onNotifySuccess?: (message: string) => void;
  onRetry: () => void;
  onRemoveMissing?: () => void;
  onRestore?: () => void;
  renderEditor: (note: Note) => ReactNode;
}) {
  const readScrollRef = useRef<HTMLDivElement>(null);
  const surfaceActions = useNoteSurfaceActions();
  const noteId = entry.status === "ready" ? entry.note.id : "";
  const noteText = entry.status === "ready" ? entry.note.document.text : "";
  const readyDocument = entry.status === "ready" ? entry.note.document : null;
  const noteKind = entry.status === "ready" ? entry.note.kind : undefined;
  const highlightSourceLoc = useMemo(
    () => (noteKind === "highlight" ? findFirstSourceLocation(noteText) : null),
    [noteKind, noteText],
  );
  // Clicks write straight back to the Markdown source; callbacks stay stable so reads do not re-render.
  const onToggleTask = useCallback((index: number, checked: boolean) => {
    const text = toggleNoteTask(noteText, index, checked);
    if (text !== noteText) onDocumentChange(noteId, { type: "markdown", text });
  }, [noteId, noteText, onDocumentChange]);
  const onToggleDetails = useCallback((index: number, open: boolean) => {
    const text = toggleNoteDetails(noteText, index, open);
    if (text !== noteText) onDocumentChange(noteId, { type: "markdown", text });
  }, [noteId, noteText, onDocumentChange]);
  const onCopyBlockLink = useCallback((blockIndex: number) => {
    const result = ensureBlockIdInMarkdown(noteText, blockIndex);
    if (!result) return;
    if (result.text !== noteText) {
      onDocumentChange(noteId, { type: "markdown", text: result.text });
    }
    const href = workspaceId
      ? `/workspaces/${encodeURIComponent(workspaceId)}?noteId=${encodeURIComponent(noteId)}&blockId=${encodeURIComponent(result.blockId)}`
      : `/cards/${encodeURIComponent(noteId)}?blockId=${encodeURIComponent(result.blockId)}`;
    const label = result.excerpt || (readyDocument ? noteFirstLine(readyDocument) : "") || "Block";
    void navigator.clipboard?.writeText(`[${label}](${href})`).then(() => {
      onNotifySuccess?.("Block link copied.");
    }).catch(() => undefined);
  }, [noteId, noteText, workspaceId, readyDocument, onDocumentChange, onNotifySuccess]);
  const readAutoFitActive = !editable && !folded && detail !== "label" && entry.status === "ready";

  useEffect(() => {
    if (!readAutoFitActive || typeof ResizeObserver === "undefined") return;
    const contentNode = readScrollRef.current?.querySelector<HTMLElement>("[data-note-card-content]")
      ?? readScrollRef.current?.querySelector<HTMLElement>(".notespace-note-content");
    if (!contentNode) return;
    const reportSize = () => {
      onAutoResize(elementId, Math.max(NOTE_CARD_MIN_HEIGHT, Math.ceil(contentNode.scrollHeight + 24)));
    };
    reportSize();
    const observer = new ResizeObserver(reportSize);
    observer.observe(contentNode);
    return () => observer.disconnect();
  }, [readAutoFitActive, elementId, onAutoResize, readyDocument, tags, highlightSourceLoc]);

  if (entry.status !== "ready") return <NoteCardStatus entry={entry} onRetry={onRetry} onRemoveMissing={onRemoveMissing} onRestore={onRestore} />;
  if (editable) return renderEditor(entry.note);
  if (folded) return <NoteLabel document={entry.note.document} zoom={zoom} lines={fullFoldedTitle ? "full" : 1} />;
  if (detail === "label") return <NoteLabel document={entry.note.document} zoom={zoom} lines={2} />;
  const visibleTags = tags?.slice(0, 3) ?? [];
  const hiddenTagCount = tags && tags.length > 3 ? tags.length - 3 : 0;
  const openInSideCards = surfaceActions.openInSideCards;
  return (
    <div
      ref={readScrollRef}
      data-note-scroll=""
      className="no-scrollbar overflow-y-auto overscroll-contain"
      style={bodyMaxHeight ? { maxHeight: bodyMaxHeight } : undefined}
    >
      <div data-note-card-content="">
        <NoteReadView
          noteId={entry.note.id}
          document={entry.note.document}
          highlightBlockId={highlightBlockId}
          onToggleTask={onToggleTask}
          onToggleDetails={onToggleDetails}
          onCopyBlockLink={onCopyBlockLink}
        />
        {highlightSourceLoc && openInSideCards && (
          <div className={"pointer-events-none flex flex-wrap items-center gap-1 px-3.5 pt-0.5 " + (visibleTags.length > 0 ? "pb-1" : "pb-2.5")}>
            <button
              type="button"
              data-highlight-locate=""
              className="pointer-events-auto inline-flex items-center gap-1 rounded-full border border-line bg-canvas/80 px-2 py-0.5 text-xs font-medium text-muted transition-colors hover:border-accent hover:bg-tint hover:text-ink"
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openInSideCards(highlightSourceLoc.noteId, {
                  page: highlightSourceLoc.page,
                  highlightId: highlightSourceLoc.highlightId,
                  timestampSeconds: highlightSourceLoc.timestampSeconds,
                });
              }}
            >
              <MapPin className="size-3 shrink-0" aria-hidden="true" />
              <span>
                {highlightSourceLoc.page
                  ? `Locate in PDF · p. ${highlightSourceLoc.page}`
                  : highlightSourceLoc.timestampSeconds !== undefined
                    ? `Locate · ${formatTimestamp(highlightSourceLoc.timestampSeconds)}`
                    : "Locate in source"}
              </span>
            </button>
          </div>
        )}
        {visibleTags.length > 0 && (
          <div className="pointer-events-none flex flex-wrap items-center gap-1 px-3.5 pb-2.5 pt-0.5" data-note-card-tags="">
            {visibleTags.map((tag) => (
              <span
                key={tag.id}
                className="pointer-events-none rounded-full border border-line/70 bg-canvas/70 px-1.5 py-0.5 text-2xs leading-tight text-muted"
              >
                #{tag.name}
              </span>
            ))}
            {hiddenTagCount > 0 && (
              <span className="pointer-events-none rounded-full border border-line/70 bg-canvas/70 px-1.5 py-0.5 text-2xs leading-tight text-muted">
                +{hiddenTagCount}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function CanvasNoteCard({
  element,
  reference,
  entry,
  saveState,
  workspaceId,
  viewport,
  selected,
  editing,
  fullFoldedTitle = false,
  activationPoint,
  highlightBlockId,
  tags,
  onEditingChange,
  onDocumentChange,
  readDocument,
  onRetry,
  onRestore,
  onRemoveMissing,
  onAutoResize,
  onNotifySuccess,
  onError,
}: CanvasNoteCardProps) {
  const folded = reference.compact === true;
  const editable = editing && entry.status === "ready";
  const detail = noteCardDetail(viewport.zoom, editable);
  const zoomCollapsed = detail === "label" && !editable;
  const collapsed = (folded || zoomCollapsed) && !editable;
  const frame = noteCardFrame(element, viewport, collapsed);
  const bodyMaxHeight = noteCardBodyMaxHeight(element.height, collapsed, reference.heightMode);
  const style = {
    ...frame,
    ...(!collapsed && (reference.heightMode === "fixed" || !editable) ? { height: element.height } : {}),
  } as CSSProperties;
  const frameClass = "absolute border bg-surface text-ink transition-[height,min-height] duration-200 ease-out motion-reduce:transition-none "
    + (reference.shape === "square" ? "rounded-none " : "rounded-lg ")
    + (collapsed ? "overflow-hidden " : "overflow-visible ")
    + (selected || editable ? "border-accent/70 ring-2 ring-accent/15" : "border-line")
    + (editable ? " pointer-events-auto" : " pointer-events-none");

  return (
    <article
      className={frameClass}
      style={style}
      data-note-element={element.id}
      data-note-compact={folded || undefined}
      data-note-height-mode={reference.heightMode ?? "auto"}
      data-note-color={reference.color && reference.color !== "default" ? reference.color : undefined}
      data-note-shape={reference.shape === "square" ? "square" : undefined}
      data-note-selected={selected ? "true" : undefined}
      data-note-editing={editable ? "true" : undefined}
      data-note-state={entry.status}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => { if (event.key === "Escape") onEditingChange(null); }}
    >
      <NoteCardBody
        elementId={element.id}
        workspaceId={workspaceId}
        entry={entry}
        editable={editable}
        folded={collapsed}
        fullFoldedTitle={fullFoldedTitle && folded}
        detail={detail}
        zoom={viewport.zoom}
        bodyMaxHeight={bodyMaxHeight}
        highlightBlockId={highlightBlockId}
        tags={tags}
        onDocumentChange={onDocumentChange}
        onAutoResize={onAutoResize}
        onNotifySuccess={onNotifySuccess}
        onRetry={() => onRetry(reference.noteId)}
        onRemoveMissing={onRemoveMissing ? () => onRemoveMissing(element.id) : undefined}
        onRestore={onRestore ? () => onRestore(reference.noteId) : undefined}
        renderEditor={(note) => (
          <MarkdownNoteEditor
            noteId={note.id}
            workspaceId={workspaceId}
            document={note.document}
            minHeight={NOTE_CARD_MIN_HEIGHT}
            activationPoint={activationPoint}
            bodyMaxHeight={bodyMaxHeight}
            onDocumentChange={(document) => onDocumentChange(note.id, document)}
            readDocument={readDocument}
            onResize={(height) => onAutoResize(element.id, height)}
            onError={onError}
            onEscape={() => onEditingChange(null)}
          />
        )}
      />
      <NoteSaveIndicator state={saveState} />
    </article>
  );
}
