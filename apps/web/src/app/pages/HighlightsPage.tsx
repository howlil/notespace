import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Check, ExternalLink, FileText, Film, Highlighter, MapPin, MoreHorizontal, Music, Pencil, Trash2, X } from "lucide-react";
import { NOTE_HIGHLIGHT_TONES, type NoteHighlightTone } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import { useLibraryRevision } from "../../modules/library";
import {
  PDF_HIGHLIGHT_SWATCHES,
  emitHighlightSyncEvent,
  extractAnnotationFromHighlightSummary,
  formatTimestamp,
  hydrateHighlightTones,
  markdownToNoteDocument,
  noteDocumentToMarkdown,
  subscribeHighlightSync,
  updateHighlightNoteAnnotation,
  useSharedNoteStore,
  type CanvasNoteStore,
  type HighlightSourceSummary,
  type HighlightsOverview,
  type NoteHighlight,
} from "../../modules/note-editor";
import {
  AnchoredPopover,
  AsyncStateView,
  ConfirmDialog,
  EmptyState,
  IconButton,
  MenuDivider,
  MenuItem,
  SearchInput,
  cn,
} from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { pruneDeletedCard } from "../shell/stores/browser-nav-store";
import { pruneDeletedCard as pruneDeletedDockCard } from "../shell/stores/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";

function HighlightCardActionsMenu({
  item,
  canChangeColor,
  updatingColor,
  canDelete,
  deleting,
  onChangeColor,
  onEditAnnotation,
  onPlace,
  onOpenCard,
  onDelete,
}: {
  item: NoteHighlight;
  canChangeColor: boolean;
  updatingColor: boolean;
  canDelete: boolean;
  deleting: boolean;
  onChangeColor: (tone: NoteHighlightTone) => void;
  onEditAnnotation: () => void;
  onPlace: () => void;
  onOpenCard: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      <IconButton
        ref={triggerRef}
        type="button"
        size="xs"
        variant="ghost"
        active={open}
        aria-label="Highlight actions"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Actions"
        className={cn(
          "transition-opacity",
          open ? "opacity-100" : "opacity-60 hover:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
        )}
        onClick={() => setOpen((prev) => !prev)}
      >
        <MoreHorizontal className="size-3.5" aria-hidden="true" />
      </IconButton>
      <AnchoredPopover
        open={open}
        anchorRef={triggerRef}
        onClose={() => setOpen(false)}
        width={192}
        height={canChangeColor ? (canDelete ? 196 : 156) : (canDelete ? 152 : 112)}
        horizontalAlignment="end"
        role="menu"
        aria-label="Highlight actions"
        className="p-1"
      >
        {canChangeColor && (
          <>
            <div className="flex items-center justify-between gap-1 px-2 py-1.5" role="group" aria-label="Highlight color">
              {NOTE_HIGHLIGHT_TONES.map((tone) => {
                const toneSwatch = PDF_HIGHLIGHT_SWATCHES[tone];
                const selected = item.color === tone;
                return (
                  <button
                    key={tone}
                    type="button"
                    aria-label={`Set highlight color ${toneSwatch.label}`}
                    aria-pressed={selected}
                    disabled={updatingColor}
                    onClick={() => {
                      onChangeColor(tone);
                      setOpen(false);
                    }}
                    className={cn(
                      "size-4 rounded-full border transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                      selected && "ring-1 ring-accent ring-offset-1",
                    )}
                    style={{ backgroundColor: toneSwatch.swatch, borderColor: toneSwatch.border }}
                    title={toneSwatch.label}
                  />
                );
              })}
            </div>
            <MenuDivider />
          </>
        )}
        <MenuItem
          icon={<Pencil size={13} aria-hidden="true" />}
          label="Edit annotation"
          onClick={() => {
            setOpen(false);
            onEditAnnotation();
          }}
        />
        <MenuItem
          icon={<MapPin size={13} aria-hidden="true" />}
          label="Place in workspace"
          onClick={() => {
            setOpen(false);
            onPlace();
          }}
        />
        <MenuItem
          icon={<ExternalLink size={13} aria-hidden="true" />}
          label="Open as card"
          onClick={() => {
            setOpen(false);
            onOpenCard();
          }}
        />
        {canDelete && (
          <>
            <MenuDivider />
            <MenuItem
              icon={<Trash2 size={13} aria-hidden="true" />}
              label="Delete highlight"
              danger
              disabled={deleting}
              onClick={() => {
                setOpen(false);
                onDelete();
              }}
            />
          </>
        )}
      </AnchoredPopover>
    </>
  );
}

function applyAnnotationToHighlightExcerpt(item: NoteHighlight, nextAnnotation: string): string {
  const trimmed = nextAnnotation.trim();
  const leading = item.kind === "area" ? "Area highlight" : item.quote.trim();
  return [leading, trimmed].filter(Boolean).join("\n\n");
}

function loadReadyNoteText(store: CanvasNoteStore, noteId: string): Promise<string> {
  const current = store.getSnapshot().entries[noteId];
  if (current?.status === "ready") return Promise.resolve(noteDocumentToMarkdown(current.note.document));
  if (current?.status === "trashed") return Promise.reject(new Error("Cannot edit a trashed highlight card."));
  if (current?.status === "missing") return Promise.reject(new Error("Highlight card not found."));

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const check = () => {
      const entry = store.getSnapshot().entries[noteId];
      if (!entry || entry.status === "loading") return false;
      settled = true;
      unsub();
      if (entry.status === "ready") resolve(noteDocumentToMarkdown(entry.note.document));
      else if (entry.status === "trashed") reject(new Error("Cannot edit a trashed highlight card."));
      else if (entry.status === "failed") reject(new Error(entry.message));
      else reject(new Error("Highlight card not found."));
      return true;
    };
    const unsub = store.subscribe(() => {
      if (!settled) check();
    });
    if (current?.status === "failed") store.retry(noteId);
    else store.ensure([noteId]);
    check();
  });
}

function sourceIcon(mediaType: string) {
  if (mediaType === "pdf") return <FileText className="size-3.5 shrink-0 text-muted" aria-hidden="true" />;
  if (mediaType === "audio") return <Music className="size-3.5 shrink-0 text-muted" aria-hidden="true" />;
  if (mediaType === "video" || mediaType === "youtube") return <Film className="size-3.5 shrink-0 text-muted" aria-hidden="true" />;
  return <Highlighter className="size-3.5 shrink-0 text-muted" aria-hidden="true" />;
}

export function HighlightsPage({
  loadWorkspaces,
  loadHighlightsOverview,
  updateHighlight,
  deleteHighlight,
}: {
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
  loadHighlightsOverview: (sourceNoteId?: string) => Promise<HighlightsOverview>;
  updateHighlight?: (
    sourceNoteId: string,
    highlightId: string,
    input: { color: NoteHighlightTone },
  ) => Promise<NoteHighlight>;
  deleteHighlight?: (sourceNoteId: string, highlightId: string) => Promise<void>;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const noteStore = useSharedNoteStore();
  const libraryRevision = useLibraryRevision();
  const syncOrigin = `highlights-page:${useId()}`;

  const [sources, setSources] = useState<HighlightSourceSummary[]>([]);
  const [highlights, setHighlights] = useState<NoteHighlight[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [colorFilter, setColorFilter] = useState<NoteHighlightTone | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [placingItem, setPlacingItem] = useState<NoteHighlight | null>(null);
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [annotationDraft, setAnnotationDraft] = useState("");
  const [savingAnnotationId, setSavingAnnotationId] = useState<string | null>(null);
  const [updatingColorId, setUpdatingColorId] = useState<string | null>(null);
  const [deletingTarget, setDeletingTarget] = useState<NoteHighlight | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const hasLoadedRef = useRef(false);
  const loadingInFlightRef = useRef(false);
  const annotationTextareaRef = useRef<HTMLTextAreaElement>(null);

  const loadData = useCallback(async () => {
    if (!hasLoadedRef.current) setLoading(true);
    setError(null);
    loadingInFlightRef.current = true;
    try {
      const overview = await loadHighlightsOverview(selectedSourceId ?? undefined);
      const nextHighlights = overview.highlights ?? [];
      hydrateHighlightTones(nextHighlights);
      hasLoadedRef.current = true;
      setSources(overview.sources ?? []);
      setHighlights(nextHighlights);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load highlights.");
    } finally {
      loadingInFlightRef.current = false;
      setLoading(false);
    }
  }, [loadHighlightsOverview, selectedSourceId]);

  useEffect(() => {
    hasLoadedRef.current = false;
  }, [selectedSourceId]);

  useEffect(() => {
    void loadData();
  }, [loadData, libraryRevision]);

  useEffect(() => {
    if (!editingAnnotationId) return;
    const el = annotationTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [annotationDraft, editingAnnotationId]);

  useEffect(() => {
    return subscribeHighlightSync((event) => {
      if (event.origin === syncOrigin) return;

      if (event.type === "updated" && event.color) {
        const nextColor = event.color;
        setHighlights((prev) => {
          let changed = false;
          const next = prev.map((item) => {
            const matches = (event.highlightId && item.id === event.highlightId)
              || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId);
            if (!matches || item.color === nextColor) return item;
            changed = true;
            return { ...item, color: nextColor };
          });
          return changed ? next : prev;
        });
        return;
      }

      if (event.type === "annotation-updated" && event.annotation !== undefined) {
        const nextAnnotation = event.annotation;
        setHighlights((prev) => {
          let changed = false;
          const next = prev.map((item) => {
            const matches = (event.highlightId && item.id === event.highlightId)
              || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId);
            if (!matches) return item;
            const nextExcerpt = applyAnnotationToHighlightExcerpt(item, nextAnnotation);
            if (item.excerpt === nextExcerpt) return item;
            changed = true;
            return { ...item, excerpt: nextExcerpt };
          });
          return changed ? next : prev;
        });
        return;
      }

      if (event.type === "deleted") {
        setHighlights((prev) => {
          const next = prev.filter((item) => !(
            (event.highlightId && item.id === event.highlightId)
            || (event.highlightNoteId && item.highlightNoteId === event.highlightNoteId)
          ));
          return next.length === prev.length ? prev : next;
        });
        if (event.sourceNoteId) {
          setSources((prev) => prev
            .map((src) => (
              src.sourceNoteId === event.sourceNoteId
                ? { ...src, highlightCount: Math.max(0, src.highlightCount - 1) }
                : src
            ))
            .filter((src) => src.highlightCount > 0));
        }
        return;
      }

      if (event.type === "created" && !loadingInFlightRef.current) {
        void loadData();
      }
    });
  }, [loadData, syncOrigin]);

  const handleChangeColor = useCallback(async (item: NoteHighlight, color: NoteHighlightTone) => {
    if (!updateHighlight || item.color === color || updatingColorId === item.id) return;
    const previous = highlights;
    setUpdatingColorId(item.id);
    setHighlights((prev) => prev.map((h) => (h.id === item.id ? { ...h, color } : h)));
    try {
      const updated = await updateHighlight(item.sourceNoteId, item.id, { color });
      setHighlights((prev) => prev.map((h) => (h.id === updated.id ? updated : h)));
      emitHighlightSyncEvent({
        type: "updated",
        sourceNoteId: item.sourceNoteId,
        highlightId: updated.id,
        highlightNoteId: updated.highlightNoteId,
        color: updated.color,
        page: updated.page > 0 ? updated.page : undefined,
        origin: syncOrigin,
      });
    } catch (err) {
      setHighlights(previous);
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not update highlight color.",
      });
    } finally {
      setUpdatingColorId((prev) => (prev === item.id ? null : prev));
    }
  }, [highlights, showToast, syncOrigin, updateHighlight, updatingColorId]);

  const handleStartEditAnnotation = useCallback((item: NoteHighlight) => {
    setEditingAnnotationId(item.id);
    setAnnotationDraft(extractAnnotationFromHighlightSummary(item) ?? "");
    noteStore.ensure([item.highlightNoteId]);
  }, [noteStore]);

  const handleSaveAnnotation = useCallback(async (item: NoteHighlight) => {
    if (savingAnnotationId === item.id) return;
    const normalizedAnnotation = annotationDraft.trim();
    const previous = highlights;
    setSavingAnnotationId(item.id);
    setHighlights((prev) => prev.map((h) => (
      h.id === item.id
        ? { ...h, excerpt: applyAnnotationToHighlightExcerpt(h, normalizedAnnotation) }
        : h
    )));
    try {
      const currentText = await loadReadyNoteText(noteStore, item.highlightNoteId);
      const nextText = updateHighlightNoteAnnotation(currentText, normalizedAnnotation);
      noteStore.queue(item.highlightNoteId, markdownToNoteDocument(nextText));
      await noteStore.flush(item.highlightNoteId);
      setEditingAnnotationId((prev) => (prev === item.id ? null : prev));
      emitHighlightSyncEvent({
        type: "annotation-updated",
        sourceNoteId: item.sourceNoteId,
        highlightId: item.id,
        highlightNoteId: item.highlightNoteId,
        color: item.color,
        annotation: normalizedAnnotation,
        page: item.page > 0 ? item.page : undefined,
        origin: syncOrigin,
      });
      showToast({ kind: "success", message: "Highlight note updated." });
    } catch (err) {
      setHighlights(previous);
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not save highlight note.",
      });
    } finally {
      setSavingAnnotationId((prev) => (prev === item.id ? null : prev));
    }
  }, [annotationDraft, highlights, noteStore, savingAnnotationId, showToast, syncOrigin]);

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteHighlight || !deletingTarget || deletingId) return;
    const target = deletingTarget;
    const previousHighlights = highlights;
    setDeletingTarget(null);
    setDeletingId(target.id);
    // Remove optimistically so deletion feels immediate without stacking a redundant success toast.
    setHighlights((prev) => prev.filter((h) => h.id !== target.id));
    try {
      await deleteHighlight(target.sourceNoteId, target.id);
      pruneDeletedCard(target.highlightNoteId);
      pruneDeletedDockCard(target.highlightNoteId);
      emitHighlightSyncEvent({
        type: "deleted",
        sourceNoteId: target.sourceNoteId,
        highlightId: target.id,
        highlightNoteId: target.highlightNoteId,
        page: target.page > 0 ? target.page : undefined,
        origin: syncOrigin,
      });
      void loadData();
    } catch (err) {
      setHighlights(previousHighlights);
      showToast({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not delete highlight.",
      });
    } finally {
      setDeletingId((prev) => (prev === target.id ? null : prev));
    }
  }, [deleteHighlight, deletingId, deletingTarget, highlights, loadData, showToast, syncOrigin]);

  const filteredHighlights = useMemo(() => {
    const q = query.trim().toLowerCase();
    return highlights.filter((item) => {
      if (colorFilter && item.color !== colorFilter) return false;
      if (!q) return true;
      return (
        item.quote.toLowerCase().includes(q)
        || item.excerpt.toLowerCase().includes(q)
        || item.label.toLowerCase().includes(q)
      );
    });
  }, [colorFilter, highlights, query]);

  const sourceTitleMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const src of sources) map.set(src.sourceNoteId, src.label);
    return map;
  }, [sources]);

  const hasAnyHighlights = sources.length > 0 || highlights.length > 0;
  const isInitialEmpty = !loading && !error && !hasAnyHighlights && !selectedSourceId && !colorFilter && !query.trim();

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-surface">
      <header
        className="sticky top-0 z-[var(--z-sticky)] flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-3 max-[760px]:pl-11"
        style={{
          paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
          paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))",
        }}
      >
        <div className="flex min-w-0 items-center gap-1 text-sm text-muted">
          <TabHistoryControls />
          <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
          <h1 className="m-0 px-1 text-sm font-medium text-ink">Highlights</h1>
        </div>
        {hasAnyHighlights && (
          <div className="w-56 max-[560px]:w-40">
            <SearchInput
              value={query}
              onChange={setQuery}
              clearable
              placeholder="Filter highlights…"
              aria-label="Filter highlights"
            />
          </div>
        )}
      </header>

      {isInitialEmpty ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<Highlighter className="size-6" aria-hidden="true" />}
            title="No highlights yet"
            message="Highlights you create in PDF or video sources will appear here."
          />
        </div>
      ) : (
      <div className="grid min-h-0 flex-1 grid-cols-[240px_minmax(0,1fr)] max-[700px]:grid-cols-1">
        <aside className="min-h-0 overflow-y-auto border-r border-line bg-sidebar/40 p-2 no-scrollbar max-[700px]:max-h-48 max-[700px]:border-r-0 max-[700px]:border-b">
          <button
            type="button"
            onClick={() => setSelectedSourceId(null)}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium transition-colors",
              selectedSourceId === null ? "bg-tint text-accent" : "text-ink hover:bg-tint/60",
            )}
          >
            <span>All sources</span>
            <span className="tabular-nums text-muted">{sources.reduce((acc, s) => acc + s.highlightCount, 0)}</span>
          </button>
          <div className="mt-1 space-y-0.5">
            {sources.map((src) => (
              <button
                key={src.sourceNoteId}
                type="button"
                title={src.state === "trashed" ? `${src.label} (in Trash)` : src.label}
                onClick={() => setSelectedSourceId(src.sourceNoteId)}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                  selectedSourceId === src.sourceNoteId ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint/60",
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {sourceIcon(src.mediaType)}
                  <span className={cn("truncate", src.state === "trashed" && "text-muted line-through")}>{src.label}</span>
                  {src.state === "trashed" && (
                    <span className="shrink-0 text-2xs font-medium text-warning">Trash</span>
                  )}
                </span>
                <span className="shrink-0 tabular-nums text-2xs text-muted">{src.highlightCount}</span>
              </button>
            ))}
          </div>
        </aside>

        <div className="min-h-0 overflow-y-auto p-4 no-scrollbar">
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setColorFilter(null)}
              className={cn(
                "h-6 rounded-full border px-2.5 text-xs font-medium transition-colors",
                colorFilter === null ? "border-accent bg-tint text-accent" : "border-line bg-canvas text-muted hover:text-ink",
              )}
            >
              All colors
            </button>
            {NOTE_HIGHLIGHT_TONES.map((tone) => {
              const swatch = PDF_HIGHLIGHT_SWATCHES[tone];
              const active = colorFilter === tone;
              return (
                <button
                  key={tone}
                  type="button"
                  aria-label={`Filter ${swatch.label}`}
                  onClick={() => setColorFilter((prev) => (prev === tone ? null : tone))}
                  className={cn(
                    "inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-xs transition-colors",
                    active ? "border-accent bg-tint text-accent" : "border-line bg-canvas text-muted hover:text-ink",
                  )}
                >
                  <span
                    className="size-2.5 rounded-full border"
                    style={{ backgroundColor: swatch.swatch, borderColor: swatch.border }}
                    aria-hidden="true"
                  />
                  <span>{swatch.label}</span>
                </button>
              );
            })}
          </div>

          <AsyncStateView
            status={loading ? "loading" : error ? "error" : "ready"}
            errorMessage={error ?? undefined}
            onRetry={() => void loadData()}
          >
            {filteredHighlights.length === 0 ? (
              <EmptyState message="No highlights match the current filter." />
            ) : (
              <div className="grid gap-2.5">
                {filteredHighlights.map((item) => {
                  const sourceLabel = sourceTitleMap.get(item.sourceNoteId) ?? "Source";
                  const annotationText = extractAnnotationFromHighlightSummary(item) ?? "";
                  const isEditing = editingAnnotationId === item.id;
                  const isSaving = savingAnnotationId === item.id;
                  const isDeleting = deletingId === item.id;

                  return (
                    <article
                      key={item.id}
                      data-highlight-card-tone={item.color}
                      className="group relative rounded-lg border border-line/80 bg-surface p-3.5"
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        {item.sourceState === "missing" ? (
                          <span
                            data-testid="highlight-source-unavailable"
                            title="The source was deleted. The excerpt and annotation are kept."
                            className="inline-flex min-w-0 items-center gap-1 text-xs font-medium text-muted"
                          >
                            <MapPin className="size-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">Source unavailable</span>
                          </span>
                        ) : (
                        <button
                          type="button"
                          onClick={() => {
                            void navigate({
                              to: "/cards/$noteId",
                              params: { noteId: item.sourceNoteId },
                              search: {
                                page: item.page > 0 ? item.page : undefined,
                                highlightId: item.id,
                                t: item.kind === "timestamp" ? item.timestampSeconds : undefined,
                              },
                            });
                          }}
                          className="inline-flex min-w-0 items-center gap-1 text-xs font-medium text-accent hover:underline"
                        >
                          <MapPin className="size-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{sourceLabel}</span>
                          {item.sourceState === "trashed" && <span className="shrink-0 text-warning">· in Trash</span>}
                          {item.sourceRevision === "changed" && (
                            <span
                              title="The source file was updated after this highlight was created."
                              className="shrink-0 rounded border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-2xs font-medium text-warning"
                            >
                              Source changed
                            </span>
                          )}
                          {item.page > 0 && <span className="shrink-0 text-muted">· p. {item.page}</span>}
                          {item.kind === "timestamp" && (
                            <span className="shrink-0 tabular-nums text-muted">
                              · {formatTimestamp(item.timestampSeconds)}
                            </span>
                          )}
                        </button>
                        )}

                        {Boolean(deleteHighlight && item.sourceState !== "missing") && (
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={isDeleting}
                            aria-label="Delete highlight"
                            title="Delete highlight"
                            className="hover:text-danger"
                            onClick={() => setDeletingTarget(item)}
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </IconButton>
                        )}

                        <HighlightCardActionsMenu
                          item={item}
                          canChangeColor={Boolean(updateHighlight && item.sourceState !== "missing")}
                          updatingColor={updatingColorId === item.id}
                          canDelete={Boolean(deleteHighlight && item.sourceState !== "missing")}
                          deleting={isDeleting}
                          onChangeColor={(tone) => void handleChangeColor(item, tone)}
                          onEditAnnotation={() => handleStartEditAnnotation(item)}
                          onPlace={() => setPlacingItem(item)}
                          onOpenCard={() => {
                            void navigate({
                              to: "/cards/$noteId",
                              params: { noteId: item.highlightNoteId },
                            });
                          }}
                          onDelete={() => setDeletingTarget(item)}
                        />
                      </div>

                      {item.cropAssetSrc ? (
                        <img
                          src={item.cropAssetSrc}
                          alt={item.label}
                          className="max-h-40 rounded-md border border-line object-contain"
                        />
                      ) : (
                        <p className="m-0 line-clamp-6 text-sm leading-relaxed text-ink">{item.quote || item.label}</p>
                      )}

                      {isEditing ? (
                        <form
                          className="mt-2 flex items-start gap-1.5"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void handleSaveAnnotation(item);
                          }}
                        >
                          <textarea
                            ref={annotationTextareaRef}
                            rows={2}
                            autoFocus
                            value={annotationDraft}
                            onChange={(event) => setAnnotationDraft(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                void handleSaveAnnotation(item);
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                setEditingAnnotationId(null);
                              }
                            }}
                            placeholder="Add annotation note… (Enter to save, Shift+Enter for newline)"
                            disabled={isSaving}
                            aria-label="Highlight annotation"
                            className="flex-1 resize-none rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs leading-relaxed text-ink placeholder:text-muted focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
                          />
                          <div className="flex shrink-0 items-center gap-1 pt-0.5">
                            <IconButton
                              type="submit"
                              size="xs"
                              variant="secondary"
                              disabled={isSaving}
                              aria-label="Save annotation"
                              title="Save annotation"
                            >
                              <Check className="size-3.5" aria-hidden="true" />
                            </IconButton>
                            <IconButton
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={isSaving}
                              aria-label="Cancel annotation edit"
                              title="Cancel"
                              onClick={() => setEditingAnnotationId(null)}
                            >
                              <X className="size-3.5" aria-hidden="true" />
                            </IconButton>
                          </div>
                        </form>
                      ) : annotationText ? (
                        <p className="mt-1.5 mb-0 whitespace-pre-line text-xs leading-relaxed text-muted">{annotationText}</p>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </AsyncStateView>
        </div>
      </div>
      )}

      <PlaceCardInWorkspaceDialog
        note={placingItem
          ? {
              id: placingItem.highlightNoteId,
              title: placingItem.quote.trim() || placingItem.label.trim() || "Untitled highlight",
            }
          : null}
        loadWorkspaces={loadWorkspaces}
        onClose={() => setPlacingItem(null)}
      />

      <ConfirmDialog
        open={Boolean(deletingTarget)}
        title="Delete highlight?"
        description="This removes the highlight from the source and moves its highlight card to Trash."
        confirmLabel="Delete highlight"
        onOpenChange={(open) => { if (!open) setDeletingTarget(null); }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
