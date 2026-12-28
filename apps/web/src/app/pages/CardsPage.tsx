import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, CheckSquare, Copy, Film, LayoutGrid, List, MapPin, MoreHorizontal, Plus, Tag as TagIcon, Trash2, Upload, X } from "lucide-react";
import { emptyNoteDocument, noteFirstLine, type NoteDocument, type NoteKind } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import {
  CardFilterMenu,
  NoteCardPreview,
  enqueuePdfBackgroundIndex,
  ensureNoteDocument,
  formatSourceMediaMarkdown,
  markdownToNoteDocument,
  noteDocumentToMarkdown,
  parseYouTubeVideoId,
  useNoteCollection,
  useSharedNoteStore,
  type Note,
  type NotePlacedFilter,
  type NoteSortMode,
  type NoteSummary,
  type Tag,
} from "../../modules/note-editor";
import {
  AnchoredPopover,
  AsyncStateView,
  Button,
  CardEntityIcon,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  EmptyState,
  IconButton,
  Input,
  MenuDivider,
  MenuItem,
  SearchInput,
  SegmentedControl,
  SelectMenu,
  Skeleton,
} from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { openAppSettings } from "../shell/stores/app-shell-store";
import { openCardPopup } from "../shell/stores/card-popup-store";
import { openBackgroundTab, pruneDeletedCard } from "../shell/stores/browser-nav-store";
import { openNoteInSideCards, pruneDeletedCard as pruneDeletedDockCard } from "../shell/stores/right-dock-store";
import { hasActiveOverlay, isTextInputTarget } from "../../shared/browser/keyboard-guards";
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

function inferMediaTypeFromFile(file: File): "pdf" | "video" {
  if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) return "pdf";
  return "video";
}

function inferMediaTypeFromUrl(rawUrl: string): "pdf" | "video" {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "video";
  let path = trimmed;
  try {
    path = new URL(trimmed).pathname;
  } catch {
    path = trimmed.split(/[?#]/)[0] ?? trimmed;
  }
  const lower = path.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  return "video";
}

const URL_MEDIA_TYPE_OPTIONS: ReadonlyArray<{ value: "pdf" | "video"; label: string }> = [
  { value: "video", label: "Video" },
  { value: "pdf", label: "PDF" },
];

export function CardsPage({
  loadWorkspaces,
  loadTags,
  createCard,
  trashCard,
  deleteEmptyCard,
  getCard,
  updateCard,
  uploadMediaAsset,
  mediaAccept,
  resolveMediaTitle,
  duplicateCard,
  batchTrashCards,
  batchUpdateCardTags,
}: {
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
  loadTags: () => Promise<Tag[]>;
  createCard: (document?: NoteDocument, options?: { kind?: NoteKind }) => Promise<Note>;
  trashCard: (noteId: string) => Promise<void>;
  deleteEmptyCard?: (noteId: string) => Promise<void>;
  getCard: (noteId: string) => Promise<Note>;
  updateCard: (noteId: string, document: NoteDocument, expectedRevision: number) => Promise<Note>;
  uploadMediaAsset: (noteId: string, file: File) => Promise<{ src: string; mimeType: string; assetId: string }>;
  mediaAccept: string;
  resolveMediaTitle?: (url: string) => Promise<string | undefined>;
  duplicateCard?: (noteId: string) => Promise<Note>;
  batchTrashCards?: (noteIds: string[]) => Promise<void>;
  batchUpdateCardTags?: (noteIds: string[], addTagIds: string[], removeTagIds: string[]) => Promise<void>;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const noteStore = useSharedNoteStore();
  const markdownImportInputRef = useRef<HTMLInputElement>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState("");
  const collection = useNoteCollection({
    workspaceId: selectedWorkspaceId || undefined,
    pageSize: 40,
  });
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [placingNotes, setPlacingNotes] = useState<readonly NoteSummary[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [availableTags, setAvailableTags] = useState<Tag[]>([]);
  const [creatingCard, setCreatingCard] = useState(false);
  const [importingMarkdown, setImportingMarkdown] = useState(false);
  const [mediaDialogOpen, setMediaDialogOpen] = useState(false);
  const [mediaTab, setMediaTab] = useState<"upload" | "url">("upload");
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaUrl, setMediaUrl] = useState("");
  const [mediaUrlType, setMediaUrlType] = useState<"pdf" | "video">("video");
  const [mediaUrlTypeOverride, setMediaUrlTypeOverride] = useState(false);
  const [mediaTitle, setMediaTitle] = useState("");
  const [creatingMedia, setCreatingMedia] = useState(false);
  const [cleaningEmpty, setCleaningEmpty] = useState(false);
  const [trashingNote, setTrashingNote] = useState<NoteSummary | null>(null);
  const [confirmDeleteEmptyOpen, setConfirmDeleteEmptyOpen] = useState(false);
  const [reversed, setReversed] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [tagFilterOpen, setTagFilterOpen] = useState(false);
  const [tagFilterQuery, setTagFilterQuery] = useState("");
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [confirmBulkTrashOpen, setConfirmBulkTrashOpen] = useState(false);
  const moreMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const tagFilterTriggerRef = useRef<HTMLButtonElement>(null);
  const tagMenuTriggerRef = useRef<HTMLButtonElement>(null);

  // Server order is newest-first for dates and A→Z for titles; the toggle flips the loaded rows.
  const naturalDescending = collection.sort !== "title";
  const descending = naturalDescending !== reversed;
  const displayNotes = useMemo(
    () => (reversed ? [...collection.notes].reverse() : collection.notes),
    [collection.notes, reversed],
  );
  const selectedNotes = useMemo(
    () => collection.notes.filter((note) => selectedIds.has(note.id)),
    [collection.notes, selectedIds],
  );
  const selectedCount = selectedNotes.length;

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(collection.notes.map((note) => note.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [collection.notes]);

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
      const created = await createCard(emptyNoteDocument());
      noteStore.seed(created);
      // Like Heptabase's new card: edit it in the popup and stay in the library.
      openCardPopup(created.id);
      collection.refresh();
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not create card.",
      });
    } finally {
      setCreatingCard(false);
    }
  }, [collection, createCard, creatingCard, noteStore, showToast]);

  const handleImportMarkdownFiles = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0 || importingMarkdown) return;
    setImportingMarkdown(true);
    const imported: Note[] = [];
    const failedFiles: string[] = [];
    let firstError: string | null = null;
    try {
      for (const file of files) {
        try {
          const rawText = await file.text();
          const document = markdownToNoteDocument(rawText);
          const created = await createCard(document);
          noteStore.seed(created);
          imported.push(created);
        } catch (error) {
          failedFiles.push(file.name);
          if (!firstError && error instanceof Error && error.message) {
            firstError = error.message;
          }
        }
      }
      if (imported.length > 0) {
        collection.refresh();
      }
      if (failedFiles.length === 0) {
        if (imported.length === 1) {
          const title = noteFirstLine(imported[0]!.document).trim() || files[0]!.name;
          showToast({ kind: "success", message: `Imported “${title}”.` });
        } else {
          showToast({ kind: "success", message: `Imported ${imported.length} Markdown cards.` });
        }
      } else if (imported.length > 0) {
        showToast({
          kind: "error",
          message: `Imported ${imported.length} of ${files.length} files. Failed: ${failedFiles.join(", ")}`,
        });
      } else {
        showToast({
          kind: "error",
          message: firstError ?? `Could not import ${failedFiles.join(", ")}.`,
        });
      }
    } finally {
      setImportingMarkdown(false);
    }
  }, [collection, createCard, importingMarkdown, noteStore, showToast]);

  const handleOpenNewTab = useCallback((note: NoteSummary) => {
    const title = note.label.trim() || "Untitled card";
    openBackgroundTab({ kind: "card", noteId: note.id }, title);
    showToast({ kind: "success", message: `Opened “${title}” in a background tab.` });
  }, [showToast]);

  const handleCopyMarkdown = useCallback(async (note: NoteSummary) => {
    try {
      const full = await getCard(note.id);
      await navigator.clipboard.writeText(noteDocumentToMarkdown(ensureNoteDocument(full.document)));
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
    setReversed(false);
    collection.resetFilters();
  }, [collection]);

  const handleSortChange = useCallback((value: string) => {
    setReversed(false);
    collection.setSort(value as NoteSortMode);
  }, [collection]);

  const toggleSelected = useCallback((noteId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(noteId)) next.delete(noteId);
      else next.add(noteId);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedIds(new Set(collection.notes.map((note) => note.id)));
  }, [collection.notes]);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setTagMenuOpen(false);
  }, []);

  const duplicateCards = useCallback(async (items: readonly NoteSummary[]) => {
    if (!duplicateCard || bulkBusy || items.length === 0) return;
    setBulkBusy(true);
    const created: Note[] = [];
    try {
      for (const item of items) {
        created.push(await duplicateCard(item.id));
      }
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not duplicate card.",
      });
    } finally {
      setBulkBusy(false);
    }
    if (created.length === 0) return;
    for (const note of created) noteStore.seed(note);
    collection.refresh();
    setSelectedIds(new Set());
    const first = created[0]!;
    const firstTitle = noteFirstLine(first.document).trim() || "Untitled card";
    showToast({
      kind: "success",
      message: created.length === 1 ? `Duplicated as “${firstTitle}”.` : `Duplicated ${created.length} cards.`,
      action: {
        label: created.length === 1 ? "Open" : "Open first",
        onClick: () => void navigate({ to: "/cards/$noteId", params: { noteId: first.id } }),
      },
    });
  }, [bulkBusy, collection, duplicateCard, navigate, noteStore, showToast]);

  const handleBulkTag = useCallback(async (tagId: string, mode: "add" | "remove") => {
    if (!batchUpdateCardTags || bulkBusy || selectedNotes.length === 0) return;
    setBulkBusy(true);
    try {
      const ids = selectedNotes.map((note) => note.id);
      await batchUpdateCardTags(ids, mode === "add" ? [tagId] : [], mode === "remove" ? [tagId] : []);
      collection.refresh();
      const tagName = availableTags.find((tag) => tag.id === tagId)?.name ?? "tag";
      showToast({
        kind: "success",
        message: `${mode === "add" ? "Added" : "Removed"} #${tagName} ${mode === "add" ? "to" : "from"} ${ids.length} card${ids.length === 1 ? "" : "s"}.`,
      });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not update tags.",
      });
    } finally {
      setBulkBusy(false);
    }
  }, [availableTags, batchUpdateCardTags, bulkBusy, collection, selectedNotes, showToast]);

  const handleBulkTrash = useCallback(async () => {
    if (bulkBusy || selectedNotes.length === 0) return;
    setBulkBusy(true);
    const ids = selectedNotes.map((note) => note.id);
    try {
      if (batchTrashCards) {
        await batchTrashCards(ids);
      } else {
        for (const id of ids) await trashCard(id);
      }
      for (const id of ids) {
        pruneDeletedCard(id);
        pruneDeletedDockCard(id);
      }
      collection.refresh();
      setSelectedIds(new Set());
      showToast({ kind: "success", message: `Moved ${ids.length} card${ids.length === 1 ? "" : "s"} to Trash.` });
    } catch (error) {
      collection.refresh();
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not move cards to Trash.",
      });
    } finally {
      setBulkBusy(false);
    }
  }, [batchTrashCards, bulkBusy, collection, selectedNotes, showToast, trashCard]);

  // Heptabase Card Library keyboard model: shortcuts act on the selected cards, in on-screen order.
  const selectionKeysRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  selectionKeysRef.current = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || hasActiveOverlay() || isTextInputTarget(event.target)) return;
    const selection = displayNotes.filter((note) => selectedIds.has(note.id));
    if (selection.length === 0) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const consume = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const single = (action: string) => {
      if (selection.length === 1) return selection[0]!;
      showToast({ kind: "info", message: `Select one card to ${action}.` });
      return null;
    };

    if (event.key === "Enter" && !event.shiftKey) {
      if (!mod && !event.altKey) {
        consume();
        const note = single("open it");
        if (note) openCardPopup(note.id);
      } else if (mod && !event.altKey) {
        consume();
        const [first, ...rest] = selection;
        // The first card opens as the tab; the others wait in its side panel, first on top.
        for (const note of [...rest].reverse()) openNoteInSideCards(note.id, { focusDock: true });
        void navigate({ to: "/cards/$noteId", params: { noteId: first!.id } });
      } else if (event.altKey && !mod) {
        consume();
        for (const note of [...selection].reverse()) openNoteInSideCards(note.id, { focusDock: true });
      }
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && (event.key === "Backspace" || event.key === "Delete")) {
      consume();
      setConfirmBulkTrashOpen(true);
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === "m") {
      consume();
      setPlacingNotes(selection);
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === "t") {
      consume();
      if (!batchUpdateCardTags || availableTags.length === 0) {
        showToast({ kind: "info", message: "No tags yet. Create one in Tags first." });
      } else {
        setTagMenuOpen(true);
      }
      return;
    }
    if (mod && !event.altKey && !event.shiftKey && key === "l") {
      consume();
      const note = single("copy its link");
      if (!note) return;
      void navigator.clipboard?.writeText(`${window.location.origin}/cards/${encodeURIComponent(note.id)}`)
        .then(() => showToast({ kind: "success", message: "Card link copied." }))
        .catch(() => showToast({ kind: "error", message: "Could not copy link." }));
      return;
    }
    if (event.altKey && event.shiftKey && !mod && (key === "i" || event.code === "KeyI")) {
      consume();
      const note = single("show its info");
      if (note) openNoteInSideCards(note.id, { focusDock: true, expandInfo: true });
    }
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => selectionKeysRef.current(event);
    // Capture phase so a card selection wins over the shell's Ctrl/Cmd+T (new tab) and Alt+Shift+I.
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const renderCard = (note: NoteSummary, cardLayout: "grid" | "list") => {
    const checked = selectedIds.has(note.id);
    return (
      <NoteCardPreview
        key={note.id}
        note={note}
        layout={cardLayout}
        selected={checked}
        selectionVisible={selectedCount > 0}
        placeLabel="Place"
        onSelect={(item) => void navigate({ to: "/cards/$noteId", params: { noteId: item.id } })}
        onToggleSelection={(item) => toggleSelected(item.id)}
        onOpenNewTab={handleOpenNewTab}
        onCopyMarkdown={(item) => void handleCopyMarkdown(item)}
        onDuplicate={duplicateCard ? (item) => void duplicateCards([item]) : undefined}
        onPlace={(item) => setPlacingNotes([item])}
        onTrash={(item) => setTrashingNote(item)}
      />
    );
  };

  const resetMediaDialog = useCallback(() => {
    setMediaDialogOpen(false);
    setMediaFile(null);
    setMediaUrl("");
    setMediaUrlType("video");
    setMediaUrlTypeOverride(false);
    setMediaTitle("");
  }, []);

  const handleSubmitMedia = useCallback(async () => {
    if (creatingMedia) return;
    if (mediaTab === "upload") {
      if (!mediaFile) {
        showToast({ kind: "error", message: "Select a PDF or video file first." });
        return;
      }
      setCreatingMedia(true);
      let createdCardId: string | null = null;
      try {
        const mediaType = inferMediaTypeFromFile(mediaFile);
        const title = mediaFile.name.replace(/\.[^/.]+$/, "").trim() || "Untitled Source";
        const created = await createCard(emptyNoteDocument(), { kind: "source" });
        createdCardId = created.id;
        const uploaded = await uploadMediaAsset(created.id, mediaFile);
        const markdown = formatSourceMediaMarkdown({ title, mediaType, src: uploaded.src, includeHeading: false });
        await updateCard(created.id, markdownToNoteDocument(markdown), created.revision);
        if (mediaType === "pdf") {
          enqueuePdfBackgroundIndex({
            sourceNoteId: created.id,
            assetId: uploaded.assetId,
            assetUrl: uploaded.src,
          });
        }
        resetMediaDialog();
        void navigate({ to: "/cards/$noteId", params: { noteId: created.id } });
      } catch (error) {
        if (createdCardId && deleteEmptyCard) {
          try {
            await deleteEmptyCard(createdCardId);
          } catch {
            // Best-effort cleanup of orphan empty source card.
          }
        }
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
      let title = mediaTitle.trim();
      if (!title && parseYouTubeVideoId(trimmedUrl) && resolveMediaTitle) {
        try {
          const resolved = await resolveMediaTitle(trimmedUrl);
          if (resolved) title = resolved;
        } catch {
          // fallback
        }
      }
      if (!title) title = "Untitled Source";
      const markdown = formatSourceMediaMarkdown({ title, mediaType: mediaUrlType, src: trimmedUrl });
      const created = await createCard(markdownToNoteDocument(markdown), { kind: "source" });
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
  }, [createCard, creatingMedia, deleteEmptyCard, mediaFile, mediaTab, mediaTitle, mediaUrl, mediaUrlType, navigate, resetMediaDialog, resolveMediaTitle, showToast, updateCard, uploadMediaAsset]);

  const emptyUnplacedTargets = useMemo(
    () => collection.notes.filter((n) => n.isEmpty && n.placementCount === 0),
    [collection.notes],
  );

  const handleDeleteEmptyCards = useCallback(async () => {
    if (!deleteEmptyCard || cleaningEmpty) return;
    const targets = emptyUnplacedTargets;
    if (targets.length === 0) {
      showToast({ kind: "info", message: "No empty unplaced cards in the current list." });
      return;
    }
    setCleaningEmpty(true);
    let deleted = 0;
    try {
      for (const item of targets) {
        await deleteEmptyCard(item.id);
        pruneDeletedCard(item.id);
        pruneDeletedDockCard(item.id);
        deleted += 1;
      }
      collection.refresh();
      showToast({ kind: "success", message: `Deleted ${deleted} empty card${deleted === 1 ? "" : "s"}.` });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not delete empty cards.",
      });
    } finally {
      setCleaningEmpty(false);
    }
  }, [cleaningEmpty, collection, deleteEmptyCard, emptyUnplacedTargets, showToast]);

  const hasActiveFilters = Boolean(collection.query.trim())
    || collection.placed !== "all"
    || collection.kind !== "all"
    || collection.tagIds.length > 0
    || collection.activeRuleCount > 0
    || Boolean(selectedWorkspaceId);

  const activeTags = useMemo(
    () => availableTags.filter((tag) => collection.tagIds.includes(tag.id)),
    [availableTags, collection.tagIds],
  );

  const filteredTagsForPopover = useMemo(() => {
    const q = tagFilterQuery.trim().toLowerCase();
    if (!q) return availableTags;
    return availableTags.filter((tag) => tag.name.toLowerCase().includes(q));
  }, [availableTags, tagFilterQuery]);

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
          {collection.status === "ready" && (
            <span className="text-xs text-muted tabular-nums" aria-label={`${collection.total} cards`}>
              {collection.total}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <input
            ref={markdownImportInputRef}
            type="file"
            accept=".md,.markdown,text/markdown"
            multiple
            className="sr-only"
            aria-label="Import Markdown files"
            onChange={(event) => void handleImportMarkdownFiles(event)}
          />
          <Button
            type="button"
            size="xs"
            variant="primary"
            className="shrink-0"
            disabled={creatingCard}
            onClick={() => void handleCreateCard()}
          >
            <Plus size={13} aria-hidden="true" />
            <span>{creatingCard ? "Creating…" : "Card"}</span>
          </Button>
          <IconButton
            ref={moreMenuTriggerRef}
            type="button"
            size="xs"
            variant="ghost"
            aria-label="More card actions"
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            title="More actions"
            onClick={() => setMoreMenuOpen((prev) => !prev)}
          >
            <MoreHorizontal size={14} aria-hidden="true" />
          </IconButton>
          <AnchoredPopover
            open={moreMenuOpen}
            anchorRef={moreMenuTriggerRef}
            onClose={() => setMoreMenuOpen(false)}
            width={208}
            height={224}
            preferredAxis="vertical"
            horizontalAlignment="end"
            role="menu"
            aria-label="More card actions"
            className="w-52 p-1"
          >
            <MenuItem
              icon={<Film size={13} aria-hidden="true" />}
              label="Add media…"
              onClick={() => {
                setMoreMenuOpen(false);
                setMediaDialogOpen(true);
              }}
            />
            <MenuItem
              icon={<Upload size={13} aria-hidden="true" />}
              label={importingMarkdown ? "Importing Markdown…" : "Import Markdown…"}
              disabled={importingMarkdown}
              onClick={() => {
                setMoreMenuOpen(false);
                markdownImportInputRef.current?.click();
              }}
            />
            <MenuDivider />
            {collection.notes.length > 0 && (
              <MenuItem
                icon={<CheckSquare size={13} aria-hidden="true" />}
                label="Select all"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleSelectAll();
                }}
              />
            )}
            {deleteEmptyCard && (
              <MenuItem
                icon={<Trash2 size={13} aria-hidden="true" />}
                label={cleaningEmpty ? "Cleaning empty cards…" : "Delete empty cards"}
                disabled={cleaningEmpty}
                onClick={() => {
                  setMoreMenuOpen(false);
                  if (emptyUnplacedTargets.length === 0) {
                    showToast({ kind: "info", message: "No empty unplaced cards in the current list." });
                    return;
                  }
                  setConfirmDeleteEmptyOpen(true);
                }}
              />
            )}
            <MenuDivider />
            <MenuItem
              icon={<Trash2 size={13} aria-hidden="true" />}
              label="Open Trash"
              onClick={() => {
                setMoreMenuOpen(false);
                openAppSettings("data");
              }}
            />
          </AnchoredPopover>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[1240px] px-6 pt-4 pb-8 max-[560px]:p-4">
        <div className="space-y-3.5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <SearchInput
                  value={collection.query}
                  onChange={(v) => collection.setQuery(v)}
                  onClear={() => collection.setQuery("")}
                  placeholder="Find a card…"
                  aria-label="Search cards"
                  clearable
                  containerClassName="w-full max-w-[240px] min-w-[170px] sm:w-[220px]"
                />
                <SelectMenu
                  aria-label="Filter cards by placement"
                  size="sm"
                  active={collection.placed !== "all"}
                  value={collection.placed}
                  onChange={(value) => collection.setPlaced(value as NotePlacedFilter)}
                  options={PLACED_OPTIONS}
                />
                <SelectMenu
                  aria-label="Filter cards by type"
                  size="sm"
                  active={collection.kind !== "all"}
                  value={collection.kind}
                  onChange={(value) => collection.setKind(value as NoteKind | "all")}
                  options={KIND_OPTIONS}
                />
                {workspaces.length > 0 && (
                  <SelectMenu
                    aria-label="Filter cards by workspace"
                    size="sm"
                    active={Boolean(selectedWorkspaceId)}
                    className="max-w-[190px]"
                    value={selectedWorkspaceId}
                    onChange={setSelectedWorkspaceId}
                    options={[
                      { value: "", label: "All workspaces" },
                      ...workspaces.map((ws) => ({ value: ws.id, label: ws.title })),
                    ]}
                  />
                )}
                {availableTags.length > 0 && (
                  <>
                    <Button
                      ref={tagFilterTriggerRef}
                      type="button"
                      size="sm"
                      variant={collection.tagIds.length > 0 ? "secondary" : "ghost"}
                      aria-label="Filter cards by tag"
                      aria-haspopup="menu"
                      aria-expanded={tagFilterOpen}
                      className={collection.tagIds.length > 0 ? "border-accent/50 bg-tint text-accent" : undefined}
                      onClick={() => {
                        setTagFilterQuery("");
                        setTagFilterOpen((prev) => !prev);
                      }}
                    >
                      <TagIcon size={13} aria-hidden="true" />
                      <span>{collection.tagIds.length > 0 ? `Tags (${collection.tagIds.length})` : "Tags"}</span>
                    </Button>
                    <AnchoredPopover
                      open={tagFilterOpen}
                      anchorRef={tagFilterTriggerRef}
                      onClose={() => setTagFilterOpen(false)}
                      width={224}
                      height={Math.min(340, 72 + availableTags.length * 30)}
                      preferredAxis="vertical"
                      horizontalAlignment="start"
                      role="menu"
                      aria-label="Filter cards by tag"
                      className="w-56 p-1.5"
                    >
                      {availableTags.length > 6 && (
                        <div className="mb-1.5 px-0.5">
                          <Input
                            value={tagFilterQuery}
                            onChange={(event) => setTagFilterQuery(event.target.value)}
                            placeholder="Find tag…"
                            aria-label="Find tag"
                            className="h-7 text-xs"
                          />
                        </div>
                      )}
                      <div className="max-h-[248px] overflow-y-auto no-scrollbar">
                        {filteredTagsForPopover.length === 0 ? (
                          <p className="m-0 px-2 py-2 text-xs text-muted">No matching tags</p>
                        ) : (
                          filteredTagsForPopover.map((tag) => {
                            const active = collection.tagIds.includes(tag.id);
                            return (
                              <MenuItem
                                key={tag.id}
                                label={`#${tag.name}`}
                                checked={active}
                                onClick={() => collection.toggleTagId(tag.id)}
                              />
                            );
                          })
                        )}
                      </div>
                      {collection.tagIds.length > 0 && (
                        <>
                          <MenuDivider />
                          <MenuItem
                            label="Clear tag filter"
                            onClick={() => {
                              for (const id of collection.tagIds) collection.toggleTagId(id);
                            }}
                          />
                        </>
                      )}
                    </AnchoredPopover>
                  </>
                )}
                <CardFilterMenu
                  value={collection.ruleFilter}
                  onChange={collection.setRuleFilter}
                  activeCount={collection.activeRuleCount}
                  filteredTagIds={collection.tagIds}
                  tags={availableTags}
                />
                {hasActiveFilters && (
                  <Button type="button" size="xs" variant="ghost" onClick={handleClearFilters}>
                    Reset
                  </Button>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <div className="flex items-center gap-0.5">
                  <SelectMenu
                    aria-label="Sort cards"
                    title="Sort cards"
                    size="xs"
                    horizontalAlignment="end"
                    value={collection.sort}
                    onChange={handleSortChange}
                    options={CARD_SORT_OPTIONS}
                    className="border-transparent bg-transparent text-muted hover:border-transparent hover:bg-tint hover:text-ink"
                  />
                  <IconButton
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-muted hover:text-ink"
                    aria-label={descending ? "Sort descending" : "Sort ascending"}
                    title={descending ? "Descending — click for ascending" : "Ascending — click for descending"}
                    onClick={() => setReversed((prev) => !prev)}
                  >
                    {descending ? <ArrowDown size={13} aria-hidden="true" /> : <ArrowUp size={13} aria-hidden="true" />}
                  </IconButton>
                </div>
                <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
                <div className="flex items-center gap-0.5 rounded-md border border-line/70 bg-canvas/60 p-0.5">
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

            {activeTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Active tag filters">
                {activeTags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => collection.toggleTagId(tag.id)}
                    aria-label={`Remove #${tag.name} filter`}
                    className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-tint px-2 py-0.5 text-xs font-medium text-accent transition-colors hover:border-accent"
                  >
                    <span>#{tag.name}</span>
                    <X size={11} aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedCount > 0 && (
            <div
              className="sticky top-12 z-[var(--z-sticky)] flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/40 bg-tint/45 px-3 py-1.5"
              role="toolbar"
              aria-label="Bulk card actions"
            >
              <div className="flex items-center gap-1.5">
                <span className="px-1 text-xs font-semibold text-ink tabular-nums" aria-live="polite">
                  {selectedCount} selected
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={bulkBusy || selectedCount === collection.notes.length}
                  onClick={handleSelectAll}
                >
                  Select all
                </Button>
                <Button type="button" size="xs" variant="ghost" disabled={bulkBusy} onClick={handleClearSelection}>
                  Clear
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  disabled={bulkBusy}
                  onClick={() => setPlacingNotes(selectedNotes)}
                >
                  <MapPin size={13} aria-hidden="true" />
                  <span>Place</span>
                </Button>
                {batchUpdateCardTags && (
                  <>
                    <Button
                      ref={tagMenuTriggerRef}
                      type="button"
                      size="xs"
                      variant="secondary"
                      disabled={bulkBusy || availableTags.length === 0}
                      aria-haspopup="menu"
                      aria-expanded={tagMenuOpen}
                      title={availableTags.length === 0 ? "No tags yet" : "Add or remove a tag"}
                      onClick={() => setTagMenuOpen((prev) => !prev)}
                    >
                      <TagIcon size={13} aria-hidden="true" />
                      <span>Tag</span>
                    </Button>
                    <AnchoredPopover
                      open={tagMenuOpen}
                      anchorRef={tagMenuTriggerRef}
                      onClose={() => setTagMenuOpen(false)}
                      width={224}
                      height={Math.min(280, 16 + availableTags.length * 28)}
                      preferredAxis="vertical"
                      horizontalAlignment="end"
                      role="menu"
                      aria-label="Tag selected cards"
                      className="w-56 overflow-y-auto p-1 no-scrollbar"
                    >
                      {availableTags.map((tag) => {
                        const withTag = selectedNotes.filter((note) => note.tags?.some((t) => t.id === tag.id)).length;
                        const all = withTag === selectedCount;
                        return (
                          <MenuItem
                            key={tag.id}
                            label={withTag > 0 && !all ? `#${tag.name} · ${withTag}/${selectedCount}` : `#${tag.name}`}
                            checked={all}
                            title={all ? "Remove from selected cards" : "Add to selected cards"}
                            onClick={() => {
                              setTagMenuOpen(false);
                              void handleBulkTag(tag.id, all ? "remove" : "add");
                            }}
                          />
                        );
                      })}
                    </AnchoredPopover>
                  </>
                )}
                {duplicateCard && (
                  <Button type="button" size="xs" variant="secondary" disabled={bulkBusy} onClick={() => void duplicateCards(selectedNotes)}>
                    <Copy size={13} aria-hidden="true" />
                    <span>Duplicate</span>
                  </Button>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={bulkBusy}
                  className="text-danger hover:text-danger"
                  onClick={() => setConfirmBulkTrashOpen(true)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>Move to Trash</span>
                </Button>
              </div>
            </div>
          )}

          <AsyncStateView
            status={collection.status}
            loadingFallback={(
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" role="status" aria-live="polite" aria-label="Loading cards">
                <Skeleton className="h-28 w-full" />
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
                    ? "Try clearing your search or filters."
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
                    className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
                    role="group"
                    aria-label="Cards grid"
                  >
                    {displayNotes.map((note) => renderCard(note, "grid"))}
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-col gap-1.5" role="group" aria-label="Cards list">
                    {displayNotes.map((note) => renderCard(note, "list"))}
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
              </div>
            )}
          </AsyncStateView>
        </div>
      </div>

      <Dialog open={mediaDialogOpen} onOpenChange={(open) => { if (!open && !creatingMedia) resetMediaDialog(); }}>
        <DialogContent size="sm" padded={false}>
          <DialogDescription className="sr-only">
            Add a PDF, video file, or media URL as a new card.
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
                    {mediaFile ? mediaFile.name : "Choose a PDF or video file"}
                  </span>
                  <span className="text-xs text-muted">
                    PDF, MP4, WebM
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
                    onChange={(event) => {
                      const nextUrl = event.target.value;
                      setMediaUrl(nextUrl);
                      if (!mediaUrlTypeOverride) {
                        setMediaUrlType(inferMediaTypeFromUrl(nextUrl));
                      }
                    }}
                    placeholder="https://www.youtube.com/watch?v=…"
                  />
                </div>
                <div className="space-y-1">
                  <span className="block text-xs font-medium text-muted">
                    Media Type
                  </span>
                  <SelectMenu
                    aria-label="Media type"
                    size="sm"
                    value={mediaUrlType}
                    onChange={(value) => {
                      setMediaUrlType(value as "pdf" | "video");
                      setMediaUrlTypeOverride(true);
                    }}
                    options={URL_MEDIA_TYPE_OPTIONS}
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
                variant="secondary"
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
        notes={placingNotes.map((item) => ({ id: item.id, title: item.label }))}
        loadWorkspaces={loadWorkspaces}
        onClose={() => setPlacingNotes([])}
      />

      <ConfirmDialog
        open={Boolean(trashingNote)}
        title="Move card to Trash?"
        description={`“${trashingNote?.label.trim() || "Untitled card"}” will be moved to Trash. You can restore it later from Settings → Data & backup.`}
        confirmLabel="Move to Trash"
        onOpenChange={(open) => { if (!open) setTrashingNote(null); }}
        onConfirm={() => {
          const target = trashingNote;
          setTrashingNote(null);
          if (target) void handleTrash(target);
        }}
      />

      <ConfirmDialog
        open={confirmBulkTrashOpen}
        title={`Move ${selectedCount} card${selectedCount === 1 ? "" : "s"} to Trash?`}
        description="Selected cards will be moved to Trash. You can restore them later from Settings → Data & backup."
        confirmLabel="Move to Trash"
        onOpenChange={setConfirmBulkTrashOpen}
        onConfirm={() => {
          setConfirmBulkTrashOpen(false);
          void handleBulkTrash();
        }}
      />

      <ConfirmDialog
        open={confirmDeleteEmptyOpen}
        title="Delete empty unplaced cards?"
        description={`Permanently delete ${emptyUnplacedTargets.length} empty unplaced card${emptyUnplacedTargets.length === 1 ? "" : "s"} in the current list? This cannot be undone.`}
        confirmLabel="Delete empty cards"
        onOpenChange={setConfirmDeleteEmptyOpen}
        onConfirm={() => {
          setConfirmDeleteEmptyOpen(false);
          void handleDeleteEmptyCards();
        }}
      />
    </div>
  );
}
