import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpDown, LayoutGrid, List, Plus, Trash2, Upload } from "lucide-react";
import type { NoteDocument, NoteKind } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import {
  NoteCardPreview,
  formatSourceMediaMarkdown,
  useNoteCollection,
  type Note,
  type NotePlacedFilter,
  type NoteSortMode,
  type NoteSummary,
  type Tag,
} from "../../modules/note-editor";
import {
  AsyncStateView,
  Button,
  CardEntityIcon,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  EmptyState,
  IconButton,
  Input,
  SearchInput,
  SegmentedControl,
  SelectMenu,
  Skeleton,
} from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { openAppSettings } from "../shell/app-shell-store";
import { openBackgroundTab, pruneDeletedCard } from "../shell/browser-nav-store";
import { pruneDeletedCard as pruneDeletedDockCard } from "../shell/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";

const PLACED_OPTIONS: ReadonlyArray<{ value: NotePlacedFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "placed", label: "Placed" },
  { value: "unplaced", label: "Unplaced" },
];

const CARD_SORT_OPTIONS: ReadonlyArray<{ value: NoteSortMode; label: string }> = [
  { value: "updated", label: "Updated" },
  { value: "created", label: "Created" },
  { value: "title", label: "Title" },
];

const KIND_OPTIONS: ReadonlyArray<{ value: NoteKind | "all"; label: string }> = [
  { value: "all", label: "All types" },
  { value: "note", label: "Notes" },
  { value: "journal", label: "Journal" },
  { value: "source", label: "Sources" },
  { value: "highlight", label: "Highlights" },
];

function inferMediaTypeFromFile(file: File): "pdf" | "video" | "audio" {
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("audio/")) return "audio";
  return "video";
}

export function CardsPage({
  loadWorkspaces,
  loadTags,
  createCard,
  trashCard,
  getCard,
  updateCard,
  uploadMediaAsset,
  mediaAccept,
}: {
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
  loadTags: () => Promise<Tag[]>;
  createCard: (document?: NoteDocument, options?: { kind?: NoteKind }) => Promise<Note>;
  trashCard: (noteId: string) => Promise<void>;
  getCard: (noteId: string) => Promise<Note>;
  updateCard: (noteId: string, document: NoteDocument, expectedRevision: number) => Promise<Note>;
  uploadMediaAsset: (noteId: string, file: File) => Promise<{ src: string; mimeType: string; assetId: string }>;
  mediaAccept: string;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const collection = useNoteCollection({
    workspaceId: selectedWorkspaceId || undefined,
    pageSize: 40,
  });
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [placingNote, setPlacingNote] = useState<NoteSummary | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [availableTags, setAvailableTags] = useState<Tag[]>([]);
  const [creatingCard, setCreatingCard] = useState(false);
  const [mediaDialogOpen, setMediaDialogOpen] = useState(false);
  const [mediaTab, setMediaTab] = useState<"upload" | "url">("upload");
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaUrl, setMediaUrl] = useState("");
  const [mediaTitle, setMediaTitle] = useState("");
  const [creatingMedia, setCreatingMedia] = useState(false);

  useEffect(() => {
    let mounted = true;
    void loadTags()
      .then((items) => { if (mounted) setAvailableTags(items); })
      .catch(() => { if (mounted) setAvailableTags([]); });
    return () => { mounted = false; };
  }, [loadTags]);

  useEffect(() => {
    let mounted = true;
    void loadWorkspaces()
      .then((items) => {
        if (mounted) setWorkspaces(items);
      })
      .catch(() => {
        if (mounted) setWorkspaces([]);
      });
    return () => {
      mounted = false;
    };
  }, [loadWorkspaces]);

  const handleCreateCard = useCallback(async () => {
    if (creatingCard) return;
    setCreatingCard(true);
    try {
      const created = await createCard({ type: "markdown", text: "" });
      void navigate({ to: "/cards/$noteId", params: { noteId: created.id } });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not create card.",
      });
    } finally {
      setCreatingCard(false);
    }
  }, [createCard, creatingCard, navigate, showToast]);

  const handleOpenNewTab = useCallback((note: NoteSummary) => {
    const title = note.label.trim() || "Untitled card";
    openBackgroundTab({ kind: "card", noteId: note.id }, title);
    showToast({ kind: "success", message: `Opened “${title}” in a background tab.` });
  }, [showToast]);

  const handleCopyMarkdown = useCallback(async (note: NoteSummary) => {
    try {
      const full = await getCard(note.id);
      await navigator.clipboard.writeText(full.document.text);
      showToast({ kind: "success", message: "Markdown copied to clipboard." });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not copy Markdown.",
      });
    }
  }, [getCard, showToast]);

  const handleTrash = useCallback(async (note: NoteSummary) => {
    try {
      await trashCard(note.id);
      pruneDeletedCard(note.id);
      pruneDeletedDockCard(note.id);
      collection.refresh();
      showToast({ kind: "success", message: "Card moved to Trash." });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not move card to Trash.",
      });
    }
  }, [collection, showToast, trashCard]);

  const handleClearFilters = useCallback(() => {
    setSelectedWorkspaceId("");
    collection.resetFilters();
  }, [collection]);

  const resetMediaDialog = useCallback(() => {
    setMediaDialogOpen(false);
    setMediaFile(null);
    setMediaUrl("");
    setMediaTitle("");
  }, []);

  const handleSubmitMedia = useCallback(async () => {
    if (creatingMedia) return;
    if (mediaTab === "upload") {
      if (!mediaFile) {
        showToast({ kind: "error", message: "Select a PDF, video, or audio file first." });
        return;
      }
      setCreatingMedia(true);
      try {
        const created = await createCard({ type: "markdown", text: "" }, { kind: "source" });
        const uploaded = await uploadMediaAsset(created.id, mediaFile);
        const mediaType = inferMediaTypeFromFile(mediaFile);
        const fallbackTitle = mediaFile.name.replace(/\.[^/.]+$/, "").trim() || "Untitled Source";
        const title = mediaTitle.trim() || fallbackTitle;
        const markdown = formatSourceMediaMarkdown({ title, mediaType, src: uploaded.src });
        await updateCard(created.id, { type: "markdown", text: markdown }, created.revision);
        resetMediaDialog();
        void navigate({ to: "/cards/$noteId", params: { noteId: created.id } });
      } catch (error) {
        showToast({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not upload media.",
        });
      } finally {
        setCreatingMedia(false);
      }
      return;
    }

    const trimmedUrl = mediaUrl.trim();
    if (!trimmedUrl) {
      showToast({ kind: "error", message: "Enter a media URL first." });
      return;
    }
    setCreatingMedia(true);
    try {
      const title = mediaTitle.trim() || "Untitled Source";
      const markdown = formatSourceMediaMarkdown({ title, mediaType: "video", src: trimmedUrl });
      const created = await createCard({ type: "markdown", text: markdown }, { kind: "source" });
      resetMediaDialog();
      void navigate({ to: "/cards/$noteId", params: { noteId: created.id } });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not create media card.",
      });
    } finally {
      setCreatingMedia(false);
    }
  }, [createCard, creatingMedia, mediaFile, mediaTab, mediaTitle, mediaUrl, navigate, resetMediaDialog, showToast, updateCard, uploadMediaAsset]);

  const hasActiveFilters = Boolean(collection.query.trim())
    || collection.placed !== "all"
    || collection.kind !== "all"
    || collection.tagIds.length > 0
    || Boolean(selectedWorkspaceId);

  return (
    <div className="flex min-h-full w-full flex-col bg-surface">
      <header
        className="sticky top-0 z-[var(--z-sticky)] flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-surface px-3 max-[760px]:pl-11"
        style={{
          paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
          paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))",
        }}
      >
        <div className="flex min-w-0 items-center gap-1 text-sm text-muted">
          <TabHistoryControls />
          <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
          <h1 className="m-0 px-1 text-sm font-medium text-ink">Cards</h1>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            className="shrink-0"
            disabled={creatingCard}
            onClick={() => void handleCreateCard()}
          >
            <Plus size={13} aria-hidden="true" />
            <span>{creatingCard ? "Creating…" : "Card"}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            className="shrink-0"
            onClick={() => setMediaDialogOpen(true)}
          >
            <Plus size={13} aria-hidden="true" />
            <span>Media</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="shrink-0 text-muted hover:text-ink"
            onClick={() => openAppSettings("data")}
          >
            <Trash2 size={13} aria-hidden="true" />
            <span>Trash</span>
          </Button>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[1240px] px-6 pt-5 pb-8 max-[560px]:p-4">
        <div className="space-y-4">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <SearchInput
                value={collection.query}
                onChange={(v) => collection.setQuery(v)}
                onClear={() => collection.setQuery("")}
                placeholder="Find a card…"
                aria-label="Search cards"
                clearable
                containerClassName="min-w-[200px] flex-1 max-w-[420px]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <SelectMenu
                  aria-label="Filter cards by placement"
                  size="xs"
                  active={collection.placed !== "all"}
                  value={collection.placed}
                  onChange={(value) => collection.setPlaced(value as NotePlacedFilter)}
                  options={PLACED_OPTIONS}
                />
                <SelectMenu
                  aria-label="Filter cards by type"
                  size="xs"
                  active={collection.kind !== "all"}
                  value={collection.kind}
                  onChange={(value) => collection.setKind(value as NoteKind | "all")}
                  options={KIND_OPTIONS}
                />
                {workspaces.length > 0 && (
                  <SelectMenu
                    aria-label="Filter cards by workspace"
                    size="xs"
                    active={Boolean(selectedWorkspaceId)}
                    className="max-w-[210px]"
                    value={selectedWorkspaceId}
                    onChange={setSelectedWorkspaceId}
                    options={[
                      { value: "", label: "All workspaces" },
                      ...workspaces.map((ws) => ({ value: ws.id, label: ws.title })),
                    ]}
                  />
                )}
                {availableTags.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter cards by tag">
                    {availableTags.map((tag) => {
                      const active = collection.tagIds.includes(tag.id);
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => collection.toggleTagId(tag.id)}
                          className={active
                            ? "rounded-full border border-accent bg-tint px-2.5 py-0.5 text-xs font-medium text-accent"
                            : "rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-medium text-muted hover:text-ink"}
                        >
                          #{tag.name}
                        </button>
                      );
                    })}
                  </div>
                )}
                {hasActiveFilters && (
                  <Button type="button" size="xs" variant="ghost" onClick={handleClearFilters}>
                    Reset
                  </Button>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <SelectMenu
                  aria-label="Sort cards"
                  title="Sort cards"
                  size="xs"
                  iconOnly
                  triggerIcon={<ArrowUpDown size={13} aria-hidden="true" />}
                  horizontalAlignment="end"
                  value={collection.sort}
                  onChange={(value) => collection.setSort(value as NoteSortMode)}
                  options={CARD_SORT_OPTIONS}
                  className="border-transparent bg-transparent text-muted hover:border-transparent hover:bg-tint hover:text-ink"
                />
                <div className="flex items-center gap-0.5">
                  <IconButton
                    type="button"
                    size="xs"
                    variant="ghost"
                    active={layout === "grid"}
                    aria-label="Grid"
                    aria-pressed={layout === "grid"}
                    title="Grid view"
                    onClick={() => setLayout("grid")}
                  >
                    <LayoutGrid size={13} aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    type="button"
                    size="xs"
                    variant="ghost"
                    active={layout === "list"}
                    aria-label="List"
                    aria-pressed={layout === "list"}
                    title="List view"
                    onClick={() => setLayout("list")}
                  >
                    <List size={13} aria-hidden="true" />
                  </IconButton>
                </div>
              </div>
            </div>
          </div>

          <AsyncStateView
            status={collection.status}
            loadingFallback={(
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-live="polite" aria-label="Loading cards">
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-28 w-full" />
              </div>
            )}
            errorMessage={collection.errorMessage ?? undefined}
            onRetry={collection.refresh}
          >
            {collection.notes.length === 0 ? (
              <EmptyState
                icon={<CardEntityIcon size={22} />}
                title={hasActiveFilters ? "No cards match your filters" : "No cards yet"}
                message={
                  hasActiveFilters
                    ? "Try clearing your search or placement filter."
                    : "Create your first card using + Card above, or inside any workspace."
                }
                action={hasActiveFilters ? (
                  <Button type="button" size="sm" variant="secondary" onClick={handleClearFilters}>
                    Clear filters
                  </Button>
                ) : undefined}
              />
            ) : (
              <div className="space-y-4">
                {layout === "grid" ? (
                  <div
                    className="grid gap-2.5 grid-cols-[repeat(auto-fill,minmax(220px,1fr))]"
                    role="group"
                    aria-label="Cards grid"
                  >
                    {collection.notes.map((note) => (
                      <NoteCardPreview
                        key={note.id}
                        note={note}
                        layout="grid"
                        placeLabel="Place"
                        onSelect={(item) => void navigate({ to: "/cards/$noteId", params: { noteId: item.id } })}
                        onOpenNewTab={handleOpenNewTab}
                        onCopyMarkdown={(item) => void handleCopyMarkdown(item)}
                        onPlace={(item) => setPlacingNote(item)}
                        onTrash={(item) => void handleTrash(item)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="grid gap-1" role="group" aria-label="Cards list">
                    {collection.notes.map((note) => (
                      <NoteCardPreview
                        key={note.id}
                        note={note}
                        layout="list"
                        placeLabel="Place"
                        onSelect={(item) => void navigate({ to: "/cards/$noteId", params: { noteId: item.id } })}
                        onOpenNewTab={handleOpenNewTab}
                        onCopyMarkdown={(item) => void handleCopyMarkdown(item)}
                        onPlace={(item) => setPlacingNote(item)}
                        onTrash={(item) => void handleTrash(item)}
                      />
                    ))}
                  </div>
                )}

                {collection.hasMore && (
                  <div className="flex justify-center pt-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={collection.loadingMore}
                      onClick={() => void collection.loadMore()}
                    >
                      {collection.loadingMore ? "Loading…" : "Load more cards"}
                    </Button>
                  </div>
                )}

                <p className="m-0 pt-1 text-xs text-muted tabular-nums">
                  Count {collection.total}
                </p>
              </div>
            )}
          </AsyncStateView>
        </div>
      </div>

      <Dialog open={mediaDialogOpen} onOpenChange={(open) => { if (!open && !creatingMedia) resetMediaDialog(); }}>
        <DialogContent size="sm" padded={false}>
          <DialogDescription className="sr-only">
            Add a PDF, video, audio file, or media URL as a new source card.
          </DialogDescription>
          <DialogHeader
            title="Add Media Source"
            closeLabel="Close media dialog"
            onClose={() => { if (!creatingMedia) resetMediaDialog(); }}
          />
          <div className="space-y-4 p-4">
            <SegmentedControl
              aria-label="Media source type"
              variant="tabs"
              options={[
                { value: "upload" as const, label: "Upload File" },
                { value: "url" as const, label: "Media URL" },
              ]}
              value={mediaTab}
              onChange={setMediaTab}
            />

            {mediaTab === "upload" ? (
              <div className="space-y-3">
                <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-line bg-canvas px-4 py-6 text-center transition-colors hover:border-accent/60 hover:bg-tint/20">
                  <Upload size={18} className="text-muted" aria-hidden="true" />
                  <span className="text-xs font-medium text-ink">
                    {mediaFile ? mediaFile.name : "Choose a PDF, video, or audio file"}
                  </span>
                  <span className="text-xs text-muted">
                    PDF, MP4, WebM, MP3, WAV, M4A
                  </span>
                  <input
                    type="file"
                    accept={mediaAccept}
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      setMediaFile(file);
                    }}
                  />
                </label>
                <div className="space-y-1">
                  <label htmlFor="media-upload-title" className="block text-xs font-medium text-muted">
                    Title (optional)
                  </label>
                  <Input
                    id="media-upload-title"
                    value={mediaTitle}
                    onChange={(event) => setMediaTitle(event.target.value)}
                    placeholder={mediaFile ? mediaFile.name.replace(/\.[^/.]+$/, "") : "Source title"}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label htmlFor="media-url-input" className="block text-xs font-medium text-muted">
                    Media URL
                  </label>
                  <Input
                    id="media-url-input"
                    type="url"
                    value={mediaUrl}
                    onChange={(event) => setMediaUrl(event.target.value)}
                    placeholder="https://www.youtube.com/watch?v=…"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="media-url-title" className="block text-xs font-medium text-muted">
                    Title (optional)
                  </label>
                  <Input
                    id="media-url-title"
                    value={mediaTitle}
                    onChange={(event) => setMediaTitle(event.target.value)}
                    placeholder="Source title"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={creatingMedia}
                onClick={resetMediaDialog}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={creatingMedia}
                onClick={() => void handleSubmitMedia()}
              >
                {creatingMedia ? "Adding…" : "Create Source Card"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <PlaceCardInWorkspaceDialog
        note={placingNote ? { id: placingNote.id, title: placingNote.label } : null}
        loadWorkspaces={loadWorkspaces}
        onClose={() => setPlacingNote(null)}
      />
    </div>
  );
}
