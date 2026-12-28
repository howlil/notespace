import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBlocker, useRouter } from "@tanstack/react-router";
import { BookOpen, Check, ChevronRight, Copy, CopyPlus, Download, ExternalLink, History, MapPin, MoreHorizontal, MoveHorizontal, PanelRight, Plus, Trash2, Type, Upload } from "lucide-react";
import {
  areNoteDocumentsEqual,
  ensureUniqueBlockIds,
  isEmptyNoteDocument,
  noteFirstLine,
  notePlainText,
  type NoteDocument,
  type NoteHighlightTone,
  type NoteKind,
  type NoteMediaBlockNode,
} from "../../../entities/note";
import { registerDesktopFlush } from "../../../platform/runtime/durability-barrier";
import { useToast } from "../../../shared/ui/feedback/toast-provider";
import {
  subscribeEntityEvents,
  subscribeLibraryChanges,
} from "../../../platform/api/library-invalidation";
import {
  duplicateNote,
  getNote,
  getNoteInfo,
  type Note,
  type NoteBacklinkInfo,
  type NoteBacklinkKind,
  type NoteOutgoingRefInfo,
  type NotePlacementInfo,
} from "../../../platform/api/note-api";
import { assignNoteTag, removeNoteTag, type Tag } from "../../../platform/api/tag-api";
import {
  AnchoredPopover,
  Badge,
  Button,
  CardEntityIcon,
  CardKindIcon,
  Collapsible,
  IconButton,
  MenuDivider,
  MenuItem,
  SaveStatusBadge,
  WorkspaceEntityIcon,
  cn,
  menuRowClass,
} from "../../../shared/ui";
import {
  readCachedHighlightTone,
  subscribeHighlightSync,
} from "../store/highlight-sync";
import { BlockNoteEditor } from "../editor/BlockNoteEditor";
import { NoteConflictBanner } from "./NoteConflictBanner";
import { NoteReadView } from "./NoteReadView";
import { NoteSourcePanel } from "../pdf/NoteSourcePanel";
import { NoteVersionHistoryDialog } from "./NoteVersionHistoryDialog";
import { TagPickerChips } from "../blocks/TagPickerChips";
import { CardTagPropertiesSection } from "../blocks/TagPropertyEditors";
import {
  extractPrimaryMediaFromDoc,
  findBlockPreviewInDoc,
  joinCardDocTitleAndBody,
  restorePrimaryMediaInDoc,
  splitCardDocTitleAndBody,
  stripPrimaryMediaFromDoc,
} from "../model/doc/note-doc-helpers";
import {
  ensureNoteDocument,
  markdownToNoteDocument,
  noteDocumentToMarkdown,
} from "../model/doc/note-markdown-codec";
import { extractSourceLocationFromMarkdown } from "../model/doc/note-media";
import { PDF_HIGHLIGHT_SWATCHES } from "../model/pdf/pdf-geometry";
import type { SideCardOpenOptions } from "./note-surface-actions";
import { useCanvasNoteSnapshot, useSharedNoteStore } from "../store/use-note-store";

export type CardDetailViewProps = {
  initialNote: Note;
  highlightBlockId?: string | null;
  initialPage?: number;
  initialHighlightId?: string | null;
  initialTimestamp?: number;
  pdfLocateToken?: number;
  pdfAiSlot?: ReactNode;
  onAskPdfAI?: (quote: string, page: number) => void;
  onPdfPageChange?: (page: number) => void;
  historyControls?: ReactNode;
  parentLink?: ReactNode;
  headerTitleSlot?: ReactNode;
  headerExtraRight?: ReactNode;
  belowHeaderSlot?: ReactNode;
  titleEyebrow?: ReactNode;
  onOpenInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onTrashCard?: (noteId: string) => void | Promise<void>;
  onPlaceOnWorkspace: (note: Note) => void;
  onOpenRelatedCard: (noteId: string, options?: { blockId?: string }) => void;
  onNavigateToWorkspace?: (workspaceId: string, noteId: string) => void;
};

const REF_KIND_LABEL: Record<NoteBacklinkKind, string> = {
  link: "Link",
  embed: "Embed",
  blockRef: "Block",
};

const NOTE_KIND_LABEL: Record<NoteKind, string> = {
  note: "Note",
  journal: "Journal",
  source: "Source",
  highlight: "Highlight",
};

function formatUpdatedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function sanitizeFilename(title: string): string {
  const withoutControls = Array.from(title)
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join("");
  const cleaned = withoutControls.replace(/[<>:"/\\|?*]/g, "").trim();
  return cleaned || "card";
}

/**
 * Full-page Heptabase-inspired Card editor inside the main shell surface:
 * calm top utility bar, top tags above direct editable headline, flowing
 * rich-text block body without dividing cages, full-bleed split PDF reader workspace
 * for PDF source cards, bottom Workspaces & Backlinks context, and top-right
 * triggers connected to the unified Right Panel.
 */
export function CardDetailView({
  initialNote,
  highlightBlockId = null,
  initialPage,
  initialHighlightId = null,
  initialTimestamp,
  pdfLocateToken,
  pdfAiSlot,
  onAskPdfAI,
  onPdfPageChange,
  historyControls,
  parentLink,
  headerTitleSlot,
  headerExtraRight,
  belowHeaderSlot,
  titleEyebrow,
  onOpenInSideCards,
  onTrashCard,
  onPlaceOnWorkspace,
  onOpenRelatedCard,
  onNavigateToWorkspace,
}: CardDetailViewProps) {
  const router = useRouter({ warn: false });
  const { showToast } = useToast();
  const store = useSharedNoteStore();
  const snapshot = useCanvasNoteSnapshot(store);
  const entry = snapshot.entries[initialNote.id];
  const liveNote = entry?.status === "ready" || entry?.status === "trashed" ? entry.note : initialNote;
  const isTrashed = entry?.status === "trashed" || Boolean(liveNote.deletedAt);
  const saveState = snapshot.saves[initialNote.id] ?? "saved";
  const conflictServerNote = snapshot.conflicts[initialNote.id] ?? null;

  const initialSections = useMemo(
    () => splitCardDocTitleAndBody(initialNote.document),
    [initialNote.document],
  );
  const initialStripped = useMemo(
    () => stripPrimaryMediaFromDoc(initialSections.bodyDoc),
    [initialSections.bodyDoc],
  );
  const [headline, setHeadline] = useState<string>(initialSections.title);
  const [bodyDoc, setBodyDoc] = useState<NoteDocument>(initialSections.bodyDoc);
  const [highlightTone, setHighlightTone] = useState<NoteHighlightTone | undefined>(() => (
    initialNote.kind === "highlight" ? readCachedHighlightTone(initialNote.id) : undefined
  ));
  const [tags, setTags] = useState<Tag[]>([]);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [placements, setPlacements] = useState<NotePlacementInfo[]>([]);
  const [backlinks, setBacklinks] = useState<NoteBacklinkInfo[]>([]);
  const [outgoing, setOutgoing] = useState<NoteOutgoingRefInfo[]>([]);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isFullWidth, setIsFullWidth] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem("notespace:card-full-width") === "1";
    } catch {
      return false;
    }
  });

  const [showFormattingToolbar, setShowFormattingToolbar] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem("notespace:card-rich-toolbar") === "1";
    } catch {
      return false;
    }
  });

  const toggleFullWidth = useCallback(() => {
    setIsFullWidth((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("notespace:card-full-width", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const toggleFormattingToolbar = useCallback(() => {
    setShowFormattingToolbar((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("notespace:card-rich-toolbar", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const noteIdRef = useRef<string>(initialNote.id);
  const titleBlockIdRef = useRef<string | null>(initialSections.titleBlockId);
  const titleKindRef = useRef<"heading" | "paragraph">(initialSections.titleKind);
  const headlineRef = useRef<string>(initialSections.title);
  const latestDocRef = useRef<NoteDocument>(initialNote.document);
  const bodyDocRef = useRef<NoteDocument>(initialSections.bodyDoc);
  const primaryMediaRef = useRef<NoteMediaBlockNode | null>(initialStripped.primaryMedia);
  const cleanBodyDocRef = useRef<NoteDocument>(initialStripped.notesDoc);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const editorRegionRef = useRef<HTMLDivElement>(null);
  const readViewRegionRef = useRef<HTMLDivElement>(null);
  const menuAnchorRef = useRef<HTMLButtonElement>(null);
  const importMarkdownInputRef = useRef<HTMLInputElement>(null);

  const refreshNoteInfo = useCallback(() => {
    void getNoteInfo(liveNote.id)
      .then((info) => {
        setTags(info.tags ?? []);
        setPlacements(info.placements ?? []);
        setBacklinks(info.backlinks ?? []);
        setOutgoing(info.outgoing ?? []);
      })
      .catch(() => undefined);
  }, [liveNote.id]);

  // Highlight APIs already call notifyLibraryChanged(), which triggers the debounced refreshNoteInfo below.
  const handleHighlightMutated = useCallback(() => {}, []);

  useEffect(() => {
    let timer: number | null = null;
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        refreshNoteInfo();
      }, 150);
    };
    const unsubLibrary = subscribeLibraryChanges(schedule);
    const unsubEntity = subscribeEntityEvents(schedule);
    const unsubExternal = store.onExternalUpdate((event) => {
      if (event.reason !== "queue") schedule();
    });
    return () => {
      unsubLibrary();
      unsubEntity();
      unsubExternal();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [refreshNoteInfo, store]);

  useEffect(() => {
    if (liveNote.kind !== "highlight") {
      setHighlightTone(undefined);
      return undefined;
    }
    setHighlightTone(readCachedHighlightTone(liveNote.id));
    return subscribeHighlightSync(
      (event) => {
        if (event.type === "deleted") {
          setHighlightTone(undefined);
        } else if (event.color) {
          setHighlightTone(event.color);
        }
      },
      { highlightNoteId: liveNote.id },
    );
  }, [liveNote.id, liveNote.kind]);

  useEffect(() => {
    const handleScrollHeading = (event: Event) => {
      const detail = (event as CustomEvent<{ noteId?: string; blockId?: string; headingIndex?: number }>).detail;
      if (!detail || detail.noteId !== liveNote.id) return;

      const readRoot = readViewRegionRef.current;
      if (readRoot) {
        let target: Element | null = null;
        if (typeof detail.headingIndex === "number") {
          target = readRoot.querySelector(`[data-note-heading-index="${detail.headingIndex}"]`);
        }
        if (!target && detail.blockId) {
          target = Array.from(readRoot.querySelectorAll("[data-note-block-id]"))
            .find((el) => el.getAttribute("data-note-block-id") === detail.blockId) ?? null;
        }
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
      }

      const hasTopH1 = titleKindRef.current === "heading" && Boolean(headlineRef.current.trim());
      if (
        (detail.blockId && detail.blockId === titleBlockIdRef.current)
        || (detail.headingIndex === 0 && hasTopH1)
      ) {
        const titleEl = titleInputRef.current;
        titleEl?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };

    window.addEventListener("notespace:scroll-heading", handleScrollHeading);
    return () => {
      window.removeEventListener("notespace:scroll-heading", handleScrollHeading);
    };
  }, [liveNote.id]);

  useEffect(() => {
    const previousId = noteIdRef.current;
    if (previousId && previousId !== initialNote.id) {
      void store.flush(previousId).catch(() => undefined);
    }
    store.seed(initialNote);

    const sections = splitCardDocTitleAndBody(initialNote.document);
    const stripped = stripPrimaryMediaFromDoc(sections.bodyDoc);
    const isBlankCard = isEmptyNoteDocument(initialNote.document) && !initialNote.deletedAt;
    noteIdRef.current = initialNote.id;
    titleBlockIdRef.current = sections.titleBlockId;
    titleKindRef.current = sections.titleKind;
    headlineRef.current = sections.title;
    latestDocRef.current = initialNote.document;
    bodyDocRef.current = sections.bodyDoc;
    primaryMediaRef.current = stripped.primaryMedia;
    cleanBodyDocRef.current = stripped.notesDoc;

    setHeadline(sections.title);
    setBodyDoc(sections.bodyDoc);
    setEditorError(null);

    if (isBlankCard) {
      requestAnimationFrame(() => {
        titleInputRef.current?.focus();
      });
    }

    let mounted = true;
    void getNoteInfo(initialNote.id)
      .then((info) => {
        if (!mounted) return;
        setTags(info.tags ?? []);
        setPlacements(info.placements ?? []);
        setBacklinks(info.backlinks ?? []);
        setOutgoing(info.outgoing ?? []);
      })
      .catch(() => {
        if (!mounted) return;
        setTags([]);
        setPlacements([]);
        setBacklinks([]);
        setOutgoing([]);
      });
    return () => {
      mounted = false;
    };
  }, [initialNote, store]);

  useEffect(() => {
    if (liveNote.id !== noteIdRef.current) return;
    if (areNoteDocumentsEqual(liveNote.document, latestDocRef.current)) return;
    const sections = splitCardDocTitleAndBody(liveNote.document);
    const stripped = stripPrimaryMediaFromDoc(sections.bodyDoc);
    titleBlockIdRef.current = sections.titleBlockId;
    titleKindRef.current = sections.titleKind;
    headlineRef.current = sections.title;
    latestDocRef.current = liveNote.document;
    bodyDocRef.current = sections.bodyDoc;
    primaryMediaRef.current = stripped.primaryMedia;
    cleanBodyDocRef.current = stripped.notesDoc;
    setHeadline(sections.title);
    setBodyDoc(sections.bodyDoc);
  }, [liveNote.document, liveNote.id]);

  useEffect(() => registerDesktopFlush(() => store.flush(noteIdRef.current)), [store]);

  useBlocker({
    shouldBlockFn: async () => {
      const currentState = store.getSnapshot().saves[noteIdRef.current];
      if (currentState !== "pending" && currentState !== "saving") return false;
      try {
        await store.flush(noteIdRef.current);
        return false;
      } catch {
        showToast({ kind: "error", message: "Could not save your card before leaving." });
        return true;
      }
    },
    enableBeforeUnload: saveState === "pending" || saveState === "saving" || saveState === "conflict",
  });

  useEffect(() => () => {
    void store.flush(noteIdRef.current).catch(() => undefined);
  }, [store]);

  const scheduleDocumentSave = useCallback((doc: NoteDocument, meta?: { sourceId?: string }) => {
    latestDocRef.current = doc;
    setEditorError(null);
    store.queue(noteIdRef.current, doc, meta?.sourceId ? { sourceId: meta.sourceId } : undefined);
  }, [store]);

  const handleHeadlineChange = useCallback((nextHeadline: string) => {
    headlineRef.current = nextHeadline;
    setHeadline(nextHeadline);
    const fullDoc = joinCardDocTitleAndBody(nextHeadline, bodyDocRef.current, {
      titleBlockId: titleBlockIdRef.current,
      titleKind: titleKindRef.current,
    });
    scheduleDocumentSave(fullDoc);
  }, [scheduleDocumentSave]);

  const handleBodyChange = useCallback((doc: NoteDocument, meta?: { sourceId?: string }) => {
    bodyDocRef.current = doc;
    setBodyDoc(doc);
    const fullDoc = joinCardDocTitleAndBody(headlineRef.current, doc, {
      titleBlockId: titleBlockIdRef.current,
      titleKind: titleKindRef.current,
    });
    scheduleDocumentSave(fullDoc, meta);
  }, [scheduleDocumentSave]);

  const handlePdfNotesBodyChange = useCallback((doc: NoteDocument, meta?: { sourceId?: string }) => {
    cleanBodyDocRef.current = doc;
    const mergedBody = restorePrimaryMediaInDoc(doc, primaryMediaRef.current);
    handleBodyChange(mergedBody, meta);
  }, [handleBodyChange]);

  const focusEditor = useCallback(() => {
    const contentDom = editorRegionRef.current?.querySelector<HTMLElement>(".ProseMirror");
    contentDom?.focus();
  }, []);

  const derivedTitle = headline.trim() || noteFirstLine(liveNote.document).trim() || "Untitled card";
  const hasNamedTitle = Boolean(headline.trim() || noteFirstLine(liveNote.document).trim());
  const effectiveSaveState = editorError && saveState === "saved" ? "error" : saveState;
  const liveDocumentMarkdown = useMemo(
    () => noteDocumentToMarkdown(liveNote.document),
    [liveNote.document],
  );
  const wordCount = useMemo(
    () => countWords(notePlainText(liveNote.kind === "journal" ? bodyDoc : liveNote.document)),
    [bodyDoc, liveNote.document, liveNote.kind],
  );
  const updatedLabel = useMemo(() => formatUpdatedDate(liveNote.updatedAt), [liveNote.updatedAt]);
  const sourceMedia = useMemo(
    () => extractPrimaryMediaFromDoc(liveNote.document),
    [liveNote.document],
  );
  const isPdfSourceWorkspace = !isTrashed && sourceMedia?.mediaType === "pdf";

  const { primaryMedia: pdfPrimaryMedia, notesDoc: cleanBodyDocument } = useMemo(
    () => (isPdfSourceWorkspace
      ? stripPrimaryMediaFromDoc(bodyDoc)
      : { primaryMedia: null, notesDoc: bodyDoc }),
    [bodyDoc, isPdfSourceWorkspace],
  );

  useEffect(() => {
    if (!isPdfSourceWorkspace) return;
    primaryMediaRef.current = pdfPrimaryMedia;
    if (!areNoteDocumentsEqual(cleanBodyDocRef.current, cleanBodyDocument)) {
      cleanBodyDocRef.current = cleanBodyDocument;
    }
  }, [cleanBodyDocument, isPdfSourceWorkspace, pdfPrimaryMedia]);

  const handleInsertHighlightsToNotes = useCallback((markdown: string) => {
    const trimmedInsert = markdown.trim();
    if (!trimmedInsert) return;
    const insertedDoc = markdownToNoteDocument(trimmedInsert);
    if (isPdfSourceWorkspace) {
      const existing = cleanBodyDocRef.current;
      const merged: NoteDocument = isEmptyNoteDocument(existing)
        ? insertedDoc
        : ensureUniqueBlockIds({ type: "doc", version: 2, content: [...existing.content, ...insertedDoc.content] });
      handlePdfNotesBodyChange(merged);
    } else {
      const existing = bodyDocRef.current;
      const merged: NoteDocument = isEmptyNoteDocument(existing)
        ? insertedDoc
        : ensureUniqueBlockIds({ type: "doc", version: 2, content: [...existing.content, ...insertedDoc.content] });
      handleBodyChange(merged);
    }
    showToast({ kind: "success", message: "Highlights inserted into Notes." });
  }, [handleBodyChange, handlePdfNotesBodyChange, isPdfSourceWorkspace, showToast]);

  const handlePlaceNoteById = useCallback((targetNoteId: string) => {
    if (targetNoteId === liveNote.id) {
      onPlaceOnWorkspace(liveNote);
      return;
    }
    const cached = store.getSnapshot().entries[targetNoteId];
    if (cached?.status === "ready") {
      onPlaceOnWorkspace(cached.note);
      return;
    }
    void getNote(targetNoteId)
      .then((targetNote) => {
        store.seed(targetNote);
        onPlaceOnWorkspace(targetNote);
      })
      .catch((error) => {
        showToast({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not load related card to place.",
        });
      });
  }, [liveNote, onPlaceOnWorkspace, showToast, store]);

  const handleCopyMarkdown = () => {
    void navigator.clipboard?.writeText(liveDocumentMarkdown).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  };

  const handleCopyBlockLink = useCallback((blockIndex: number, existingBlockId?: string) => {
    const normalizedDoc = ensureNoteDocument(liveNote.document);
    const blockId = existingBlockId ?? normalizedDoc.content[blockIndex]?.attrs.blockId;
    if (!blockId) return;
    const excerpt = findBlockPreviewInDoc(normalizedDoc, blockId, 80) ?? derivedTitle;
    const label = excerpt.replace(/[[\]\r\n]+/g, " ").trim() || "Block";
    const link = `[${label}](/cards/${encodeURIComponent(liveNote.id)}?blockId=${encodeURIComponent(blockId)})`;
    void navigator.clipboard?.writeText(link).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  }, [derivedTitle, liveNote.document, liveNote.id]);

  const handleImportMarkdownFile = useCallback((file: File) => {
    void file
      .text()
      .then((rawMarkdown) => {
        const importedDoc = markdownToNoteDocument(rawMarkdown);
        if (isEmptyNoteDocument(importedDoc)) {
          showToast({ kind: "error", message: "Selected Markdown file is empty." });
          return;
        }
        const currentDoc = ensureNoteDocument(latestDocRef.current);
        if (isPdfSourceWorkspace) {
          const existingNotes = cleanBodyDocRef.current;
          const nextNotes = isEmptyNoteDocument(existingNotes)
            ? importedDoc
            : ensureUniqueBlockIds({
                type: "doc",
                version: 2,
                content: [...existingNotes.content, ...importedDoc.content],
              });
          handlePdfNotesBodyChange(nextNotes);
        } else if (isEmptyNoteDocument(currentDoc)) {
          const sections = splitCardDocTitleAndBody(importedDoc);
          titleBlockIdRef.current = sections.titleBlockId;
          titleKindRef.current = sections.titleKind;
          headlineRef.current = sections.title;
          bodyDocRef.current = sections.bodyDoc;
          setHeadline(sections.title);
          setBodyDoc(sections.bodyDoc);
          scheduleDocumentSave(importedDoc);
        } else {
          const mergedBody = isEmptyNoteDocument(bodyDocRef.current)
            ? importedDoc
            : ensureUniqueBlockIds({
                type: "doc",
                version: 2,
                content: [...bodyDocRef.current.content, ...importedDoc.content],
              });
          handleBodyChange(mergedBody);
        }
        showToast({ kind: "success", message: `Imported ${file.name}` });
      })
      .catch((error) => {
        showToast({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not import Markdown file.",
        });
      });
  }, [handleBodyChange, handlePdfNotesBodyChange, isPdfSourceWorkspace, scheduleDocumentSave, showToast]);

  const handleEditorNavigateNote = useCallback(
    (
      targetNoteId: string,
      options?: { blockId?: string; openInSidePanel?: boolean; workspaceId?: string },
    ) => {
      if (options?.openInSidePanel && onOpenInSideCards) {
        onOpenInSideCards(targetNoteId, options.blockId ? { blockId: options.blockId } : undefined);
        return;
      }
      if (options?.blockId && router) {
        void router.navigate({
          href: `/cards/${encodeURIComponent(targetNoteId)}?blockId=${encodeURIComponent(options.blockId)}`,
        });
        return;
      }
      onOpenRelatedCard(targetNoteId, options?.blockId ? { blockId: options.blockId } : undefined);
    },
    [onOpenInSideCards, onOpenRelatedCard, router],
  );

  const handleDuplicateCard = useCallback(async () => {
    setMenuOpen(false);
    try {
      await store.flush(liveNote.id).catch(() => undefined);
      const duplicated = await duplicateNote(liveNote.id);
      store.seed(duplicated);
      showToast({ kind: "success", message: "Card duplicated." });
      onOpenRelatedCard(duplicated.id);
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not duplicate card.",
      });
    }
  }, [liveNote.id, onOpenRelatedCard, showToast, store]);

  const handleEditorOpenWorkspace = useCallback(
    (targetWorkspaceId: string) => {
      if (onNavigateToWorkspace) {
        onNavigateToWorkspace(targetWorkspaceId, liveNote.id);
        return;
      }
      if (router) {
        void router.navigate({ href: `/workspaces/${encodeURIComponent(targetWorkspaceId)}` });
      }
    },
    [liveNote.id, onNavigateToWorkspace, router],
  );

  const handleDownloadMarkdown = () => {
    const blob = new Blob([liveDocumentMarkdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${sanitizeFilename(derivedTitle)}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setMenuOpen(false);
  };

  const renderConnectionsFooter = (compactLayout = false) => (
    <div className={compactLayout ? "mt-6 pt-4" : "mt-auto pt-16"}>
      <section
        aria-label="Card connections"
        className="border-t border-line/70 pt-3"
      >
        <button
          type="button"
          aria-expanded={connectionsOpen}
          aria-controls="card-connections-panel"
          onClick={() => setConnectionsOpen((open) => !open)}
          className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left text-xs text-muted transition-colors hover:bg-tint/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <ChevronRight
              size={13}
              aria-hidden="true"
              className={cn(
                "shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]",
                connectionsOpen && "rotate-90 text-ink",
              )}
            />
            <span>{wordCount} {wordCount === 1 ? "word" : "words"}</span>
            {!compactLayout && updatedLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>Updated {updatedLabel}</span>
              </>
            )}
            {placements.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{placements.length} {placements.length === 1 ? "workspace" : "workspaces"}</span>
              </>
            )}
            {backlinks.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{backlinks.length} {backlinks.length === 1 ? "backlink" : "backlinks"}</span>
              </>
            )}
          </span>
          <span className="shrink-0 text-xs font-medium">
            {connectionsOpen ? "Hide details" : "Details"}
          </span>
        </button>

        <Collapsible open={connectionsOpen}>
          <div id="card-connections-panel" className="space-y-5 pt-4">
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="m-0 text-xs font-semibold uppercase tracking-wider text-muted">
                  Placed in Workspaces ({placements.length})
                </h2>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="text-muted hover:text-ink"
                  onClick={() => onPlaceOnWorkspace(liveNote)}
                >
                  <Plus size={11} aria-hidden="true" />
                  <span>Place in workspace</span>
                </Button>
              </div>
              {placements.length > 0 && (() => {
                const grouped = new Map<string, { workspaceId: string; workspaceTitle: string; count: number }>();
                for (const placement of placements) {
                  const existing = grouped.get(placement.workspaceId);
                  if (existing) {
                    existing.count += 1;
                  } else {
                    grouped.set(placement.workspaceId, {
                      workspaceId: placement.workspaceId,
                      workspaceTitle: placement.workspaceTitle.trim() || "Untitled workspace",
                      count: 1,
                    });
                  }
                }
                return (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Array.from(grouped.values()).map((item) => (
                      <button
                        key={item.workspaceId}
                        type="button"
                        title={item.count > 1 ? `${item.workspaceTitle} (${item.count} placements)` : item.workspaceTitle}
                        onClick={() => onNavigateToWorkspace?.(item.workspaceId, liveNote.id)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-canvas px-2.5 text-sm font-medium text-ink transition-colors hover:border-accent hover:bg-tint"
                      >
                        <WorkspaceEntityIcon size={13} className="shrink-0 text-muted" />
                        <span className="max-w-[220px] truncate">{item.workspaceTitle}</span>
                        {item.count > 1 && (
                          <span className="shrink-0 rounded bg-tint px-1 text-2xs font-medium tabular-nums text-muted">
                            ×{item.count}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                );
              })()}
            </div>

            {backlinks.length > 0 && (
              <div>
                <h2 className="m-0 mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Backlinks ({backlinks.length})
                </h2>
                <div className="grid gap-2">
                  {backlinks.map((backlink, index) => (
                    <button
                      key={`${backlink.noteId}:${backlink.kind}:${backlink.sourceBlockId ?? ""}:${backlink.targetBlockId ?? ""}:${index}`}
                      type="button"
                      onClick={() =>
                        handleEditorNavigateNote(
                          backlink.noteId,
                          backlink.sourceBlockId ? { blockId: backlink.sourceBlockId } : undefined,
                        )
                      }
                      className="flex flex-col gap-0.5 rounded-lg border border-line bg-canvas px-3 py-2 text-left transition-colors hover:border-accent hover:bg-tint"
                    >
                      <div className="flex items-center justify-between gap-2 text-nav font-medium text-ink">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <CardEntityIcon size={13} className="shrink-0 text-muted" />
                          <span className="truncate">{backlink.label.trim() || "Untitled card"}</span>
                        </span>
                        <Badge variant="outline">{REF_KIND_LABEL[backlink.kind]}</Badge>
                      </div>
                      {backlink.excerpt && (
                        <div className="line-clamp-2 pl-[19px] text-xs text-muted">
                          {backlink.excerpt}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {outgoing.length > 0 && (
              <div>
                <h2 className="m-0 mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Outgoing Links ({outgoing.length})
                </h2>
                <div className="grid gap-2">
                  {outgoing.map((ref, index) => (
                    <button
                      key={`${ref.noteId}:${ref.kind}:${ref.sourceBlockId ?? ""}:${ref.targetBlockId ?? ""}:${index}`}
                      type="button"
                      disabled={Boolean(ref.unresolved)}
                      onClick={() =>
                        handleEditorNavigateNote(
                          ref.noteId,
                          ref.targetBlockId ? { blockId: ref.targetBlockId } : undefined,
                        )
                      }
                      className="flex flex-col gap-0.5 rounded-lg border border-line bg-canvas px-3 py-2 text-left transition-colors hover:border-accent hover:bg-tint disabled:cursor-default disabled:opacity-65 disabled:hover:border-line disabled:hover:bg-canvas"
                    >
                      <div className="flex items-center justify-between gap-2 text-nav font-medium text-ink">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <CardEntityIcon size={13} className="shrink-0 text-muted" />
                          <span className="truncate">{ref.label.trim() || "Untitled card"}</span>
                        </span>
                        <Badge variant="outline">{REF_KIND_LABEL[ref.kind]}</Badge>
                      </div>
                      {ref.excerpt && (
                        <div className="line-clamp-2 pl-[19px] text-xs text-muted">
                          {ref.excerpt}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Collapsible>
      </section>
    </div>
  );

  const renderActionsMenu = () => (
    <AnchoredPopover
      open={menuOpen}
      anchorRef={menuAnchorRef}
      onClose={() => setMenuOpen(false)}
      width={216}
      height={isPdfSourceWorkspace ? 362 : 290}
      horizontalAlignment="end"
      role="menu"
      aria-label="Card actions"
      className="p-1"
    >
      <div className="grid gap-0.5">
        {isPdfSourceWorkspace && sourceMedia && (
          <a
            href={sourceMedia.src}
            target="_blank"
            rel="noreferrer"
            role="menuitem"
            className={menuRowClass}
            onClick={() => setMenuOpen(false)}
          >
            <span className="grid size-3.5 shrink-0 place-items-center text-muted transition-colors group-hover:text-accent [&_svg]:size-3.5">
              <ExternalLink size={13} aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1 truncate">Open raw PDF</span>
          </a>
        )}
        {isPdfSourceWorkspace && !isTrashed && (
          <MenuItem
            icon={<Plus size={13} aria-hidden="true" />}
            label="Place in workspace"
            onClick={() => {
              setMenuOpen(false);
              onPlaceOnWorkspace(liveNote);
            }}
          />
        )}
        {onOpenInSideCards && (
          <MenuItem
            icon={<BookOpen size={13} aria-hidden="true" />}
            label="Open in Side Panel"
            onClick={() => {
              setMenuOpen(false);
              onOpenInSideCards(liveNote.id);
            }}
          />
        )}
        {!isTrashed && (
          <MenuItem
            icon={<Type size={13} aria-hidden="true" />}
            label={showFormattingToolbar ? "Hide formatting toolbar" : "Show formatting toolbar"}
            onClick={() => {
              setMenuOpen(false);
              toggleFormattingToolbar();
            }}
          />
        )}
        {!isTrashed && (
          <MenuItem
            icon={<CopyPlus size={13} aria-hidden="true" />}
            label="Duplicate card"
            onClick={() => void handleDuplicateCard()}
          />
        )}
        <MenuItem
          icon={copied
            ? <Check size={13} className="text-success" aria-hidden="true" />
            : <Copy size={13} aria-hidden="true" />}
          label={copied ? "Copied" : "Copy Markdown"}
          onClick={handleCopyMarkdown}
        />
        <MenuItem
          icon={<Download size={13} aria-hidden="true" />}
          label="Download .md"
          onClick={handleDownloadMarkdown}
        />
        {!isTrashed && (
          <MenuItem
            icon={<Upload size={13} aria-hidden="true" />}
            label="Import Markdown (.md)"
            onClick={() => {
              setMenuOpen(false);
              importMarkdownInputRef.current?.click();
            }}
          />
        )}
        <MenuItem
          icon={<History size={13} aria-hidden="true" />}
          label="Version history"
          onClick={() => {
            setMenuOpen(false);
            setHistoryOpen(true);
          }}
        />
        {onTrashCard && !isTrashed && (
          <>
            <MenuDivider />
            <MenuItem
              danger
              icon={<Trash2 size={13} aria-hidden="true" />}
              label="Move to Trash"
              onClick={() => {
                setMenuOpen(false);
                void onTrashCard(liveNote.id);
              }}
            />
          </>
        )}
      </div>
    </AnchoredPopover>
  );

  const pdfHeaderLeftSlot = isPdfSourceWorkspace ? (
    <div
      className="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted max-[760px]:ml-8"
      style={{ paddingLeft: "var(--desktop-top-left-inset, 0px)" }}
    >
      {historyControls}
      {historyControls && parentLink && (
        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-line" aria-hidden="true" />
      )}
      <nav aria-label="Card breadcrumb" className="flex min-w-0 flex-1 items-center gap-0.5">
        {parentLink}
        {parentLink && <ChevronRight size={11} className="shrink-0 opacity-60" aria-hidden="true" />}
        <span
          className={cn(
            "min-w-0 truncate px-1.5 py-0.5 text-sm font-medium",
            hasNamedTitle ? "text-ink" : "text-muted/60",
          )}
        >
          {derivedTitle}
        </span>
      </nav>
    </div>
  ) : undefined;

  const pdfHeaderRightSlot = isPdfSourceWorkspace ? (
    <div className="flex shrink-0 items-center gap-0.5">
      <SaveStatusBadge
        state={effectiveSaveState}
        message={effectiveSaveState === "error" ? (editorError ?? snapshot.save.message ?? undefined) : undefined}
        hideWhenSaved
        onRecover={effectiveSaveState === "error" ? () => void store.flush(liveNote.id).catch(() => undefined) : undefined}
        className="px-1.5 font-medium"
      />
      <IconButton
        ref={menuAnchorRef}
        type="button"
        variant="ghost"
        size="sm"
        active={menuOpen}
        title="Card actions"
        aria-label="Card actions"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((prev) => !prev)}
      >
        <MoreHorizontal size={14} aria-hidden="true" />
      </IconButton>
      {renderActionsMenu()}
    </div>
  ) : undefined;

  if (isPdfSourceWorkspace && sourceMedia) {
    return (
      <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-surface">
        {saveState === "conflict" && (
          <NoteConflictBanner
            variant="full"
            serverNote={conflictServerNote}
            onKeepServer={() => store.resolveConflictKeepServer(liveNote.id)}
            onKeepLocal={() => store.resolveConflictKeepLocal(liveNote.id).catch((err) => {
              showToast({
                kind: "error",
                message: err instanceof Error ? err.message : "Could not overwrite server version.",
              });
            })}
          />
        )}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <NoteSourcePanel
            layout="split"
            headerLeftSlot={pdfHeaderLeftSlot}
            headerRightSlot={pdfHeaderRightSlot}
            notesSlot={(
              <div className="flex min-h-full flex-col">
                <div className="mb-2.5">
                  <TagPickerChips
                    tags={tags}
                    compact
                    onAssignTag={async (tag) => {
                      await assignNoteTag(liveNote.id, tag.id);
                      setTags((prev) => (prev.some((t) => t.id === tag.id) ? prev : [...prev, tag]));
                    }}
                    onRemoveTag={async (tagId) => {
                      await removeNoteTag(liveNote.id, tagId);
                      setTags((prev) => prev.filter((t) => t.id !== tagId));
                    }}
                  />
                </div>
                <div
                  ref={editorRegionRef}
                  className="flex min-h-[240px] flex-1 flex-col text-base leading-relaxed"
                >
                  <input
                    ref={titleInputRef}
                    type="text"
                    value={headline}
                    aria-label="Card title"
                    placeholder="Untitled PDF"
                    onChange={(event) => handleHeadlineChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === "ArrowDown") {
                        event.preventDefault();
                        focusEditor();
                      }
                    }}
                    className="mb-2.5 w-full border-0 bg-transparent p-0 text-title font-semibold text-ink placeholder:text-muted/45 focus:outline-none"
                  />
                  <BlockNoteEditor
                    key={liveNote.id}
                    noteId={liveNote.id}
                    workspaceId=""
                    document={cleanBodyDocument}
                    minHeight={220}
                    fillContainer
                    compactGutter
                    autoFocus={false}
                    highlightBlockId={highlightBlockId}
                    placeholder="Take study notes, paraphrase key ideas, or type / for commands…"
                    transformExternalDocument={(doc) => stripPrimaryMediaFromDoc(splitCardDocTitleAndBody(doc).bodyDoc).notesDoc}
                    onDocumentChange={handlePdfNotesBodyChange}
                    readDocument={() => cleanBodyDocRef.current}
                    onResize={() => undefined}
                    onError={(message) => setEditorError(message)}
                    onEscape={() => undefined}
                    onNavigateNote={handleEditorNavigateNote}
                    onOpenWorkspace={handleEditorOpenWorkspace}
                  />
                </div>
                {renderConnectionsFooter(true)}
              </div>
            )}
            sourceNoteId={liveNote.id}
            sourceTitle={derivedTitle}
            media={sourceMedia}
            initialPage={initialPage}
            initialHighlightId={initialHighlightId}
            initialTimestamp={initialTimestamp}
            locateToken={pdfLocateToken}
            aiSlot={pdfAiSlot}
            onAskAIFromSelection={onAskPdfAI}
            onActivePageChange={onPdfPageChange}
            highlights={backlinks}
            onHighlightCreated={handleHighlightMutated}
            onHighlightDeleted={handleHighlightMutated}
            onOpenCard={onOpenRelatedCard}
            onOpenInSideCards={onOpenInSideCards}
            onPlaceOnWorkspace={handlePlaceNoteById}
            onInsertHighlightsToNotes={handleInsertHighlightsToNotes}
          />
        </div>

        <input
          ref={importMarkdownInputRef}
          type="file"
          accept=".md,.markdown,text/markdown,text/plain"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) handleImportMarkdownFile(file);
          }}
        />
        <NoteVersionHistoryDialog
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          noteId={liveNote.id}
          noteLabel={derivedTitle}
          currentDocument={liveNote.document}
          onRestored={(restored) => {
            store.replaceFromServer(restored);
          }}
        />
      </div>
    );
  }

  const highlightSwatch = liveNote.kind === "highlight" && highlightTone
    ? PDF_HIGHLIGHT_SWATCHES[highlightTone]
    : null;

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-surface">
      <header
        className="z-[var(--z-sticky)] flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/60 bg-surface px-3 max-[760px]:pl-11"
        style={{
          paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
          paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))",
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted">
          {historyControls}
          {historyControls && (headerTitleSlot || parentLink) && (
            <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
          )}
          {headerTitleSlot ?? (
            (parentLink || derivedTitle) && (
              <nav aria-label="Card breadcrumb" className="flex min-w-0 items-center gap-0.5">
                {parentLink}
                {parentLink && <ChevronRight size={11} className="shrink-0 opacity-60" aria-hidden="true" />}
                <span className="truncate px-1 font-medium text-ink">{derivedTitle}</span>
              </nav>
            )
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {headerExtraRight}
          <SaveStatusBadge
            state={effectiveSaveState}
            message={effectiveSaveState === "error" ? (editorError ?? snapshot.save.message ?? undefined) : undefined}
            hideWhenSaved
            onRecover={effectiveSaveState === "error" ? () => void store.flush(liveNote.id).catch(() => undefined) : undefined}
            className="px-2 font-medium"
          />
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            active={isFullWidth}
            title={isFullWidth ? "Switch to standard width" : "Switch to full width"}
            aria-label={isFullWidth ? "Switch to standard width" : "Switch to full width"}
            aria-pressed={isFullWidth}
            onClick={toggleFullWidth}
          >
            <MoveHorizontal size={14} aria-hidden="true" />
          </IconButton>
          <IconButton
            ref={menuAnchorRef}
            type="button"
            variant="ghost"
            size="sm"
            active={menuOpen}
            title="Card actions"
            aria-label="Card actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <MoreHorizontal size={14} aria-hidden="true" />
          </IconButton>
          {renderActionsMenu()}
        </div>
      </header>

      {saveState === "conflict" && (
        <NoteConflictBanner
          variant="full"
          serverNote={conflictServerNote}
          onKeepServer={() => store.resolveConflictKeepServer(liveNote.id)}
          onKeepLocal={() => store.resolveConflictKeepLocal(liveNote.id).catch((err) => {
            showToast({
              kind: "error",
              message: err instanceof Error ? err.message : "Could not overwrite server version.",
            });
          })}
        />
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface">
        {belowHeaderSlot}
        <div
          className="flex min-w-0 flex-1 cursor-text flex-col"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              event.preventDefault();
              focusEditor();
            }
          }}
        >
          <div
            className={cn(
              "mx-auto flex w-full flex-1 flex-col pt-8 pb-14 max-[600px]:px-4 max-[600px]:pt-5",
              isFullWidth ? "max-w-none px-12" : "max-w-[680px] px-6",
            )}
          >
            {isTrashed ? (
              <div className="space-y-4">
                <div
                  role="status"
                  className="flex items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3.5 py-2.5 text-sm text-muted"
                >
                  <span>This card is in Trash.</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => void store.restore(liveNote.id)}
                  >
                    Restore
                  </Button>
                </div>
                <div ref={readViewRegionRef} className="notespace-note-prose text-base leading-[1.65] text-ink" data-note-scroll="">
                  <NoteReadView
                    document={liveNote.document}
                    highlightBlockId={highlightBlockId}
                    onCopyBlockLink={handleCopyBlockLink}
                  />
                </div>
              </div>
            ) : (
              <>
                <div>
                  <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
                    {liveNote.kind && liveNote.kind !== "note" && (
                      <span
                        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2 py-0.5 text-xs font-medium text-muted"
                        style={highlightSwatch ? { borderColor: highlightSwatch.border } : undefined}
                      >
                        {highlightSwatch ? (
                          <span
                            className="size-2 shrink-0 rounded-full border"
                            style={{ backgroundColor: highlightSwatch.swatch, borderColor: highlightSwatch.border }}
                            aria-hidden="true"
                          />
                        ) : (
                          <CardKindIcon kind={liveNote.kind} size={12} />
                        )}
                        <span>
                          {highlightSwatch
                            ? `${NOTE_KIND_LABEL[liveNote.kind]} · ${highlightSwatch.label}`
                            : NOTE_KIND_LABEL[liveNote.kind]}
                        </span>
                      </span>
                    )}
                    {liveNote.kind === "highlight" && (() => {
                      const sourceLoc = extractSourceLocationFromMarkdown(liveDocumentMarkdown);
                      if (!sourceLoc) return null;
                      const params = new URLSearchParams();
                      if (sourceLoc.page !== undefined) {
                        params.set("page", String(sourceLoc.page));
                      } else if (sourceLoc.timestampSeconds !== undefined) {
                        params.set("t", String(sourceLoc.timestampSeconds));
                      }
                      if (sourceLoc.highlightId) {
                        params.set("highlightId", sourceLoc.highlightId);
                      }
                      const query = params.toString();
                      const sourceHref = `/cards/${encodeURIComponent(sourceLoc.noteId)}${query ? `?${query}` : ""}`;
                      return (
                        <>
                          <a
                            href={sourceHref}
                            onClick={(event) => {
                              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                              event.preventDefault();
                              if (router) {
                                void router.navigate({ href: sourceHref });
                              } else {
                                onOpenRelatedCard(sourceLoc.noteId);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-xs font-medium text-muted transition-colors hover:border-accent hover:text-ink"
                          >
                            <MapPin size={11} aria-hidden="true" />
                            <span>Locate in source</span>
                          </a>
                          {onOpenInSideCards && (
                            <button
                              type="button"
                              onClick={() => onOpenInSideCards(sourceLoc.noteId, {
                                page: sourceLoc.page,
                                highlightId: sourceLoc.highlightId,
                                timestampSeconds: sourceLoc.timestampSeconds,
                              })}
                              className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-xs font-medium text-muted transition-colors hover:border-accent hover:text-ink"
                            >
                              <PanelRight size={11} aria-hidden="true" />
                              <span>Locate in Side Panel</span>
                            </button>
                          )}
                        </>
                      );
                    })()}
                    <TagPickerChips
                      tags={tags}
                      compact
                      onAssignTag={async (tag) => {
                        await assignNoteTag(liveNote.id, tag.id);
                        setTags((prev) => (prev.some((t) => t.id === tag.id) ? prev : [...prev, tag]));
                      }}
                      onRemoveTag={async (tagId) => {
                        await removeNoteTag(liveNote.id, tagId);
                        setTags((prev) => prev.filter((t) => t.id !== tagId));
                      }}
                    />
                  </div>

                  <CardTagPropertiesSection
                    noteId={liveNote.id}
                    tagIdsKey={tags.map((t) => t.id).join(",")}
                    firstTagId={tags[0]?.id}
                    onOpenCard={onOpenRelatedCard}
                  />
                </div>

                {(liveNote.kind === "source" || sourceMedia) && sourceMedia && (
                  <div className="mt-4">
                    <NoteSourcePanel
                      sourceNoteId={liveNote.id}
                      sourceTitle={derivedTitle}
                      media={sourceMedia}
                      initialPage={initialPage}
                      initialHighlightId={initialHighlightId}
                      initialTimestamp={initialTimestamp}
                      highlights={backlinks}
                      onHighlightCreated={handleHighlightMutated}
                      onHighlightDeleted={handleHighlightMutated}
                      onOpenCard={onOpenRelatedCard}
                      onOpenInSideCards={onOpenInSideCards}
                      onPlaceOnWorkspace={handlePlaceNoteById}
                      onInsertHighlightsToNotes={handleInsertHighlightsToNotes}
                    />
                  </div>
                )}

                <div
                  ref={editorRegionRef}
                  className="mt-3.5 flex min-h-[340px] flex-1 flex-col text-base leading-[1.68]"
                >
                  {titleEyebrow}
                  <input
                    ref={titleInputRef}
                    type="text"
                    value={headline}
                    aria-label="Card title"
                    placeholder="Untitled card"
                    onChange={(event) => handleHeadlineChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === "ArrowDown") {
                        event.preventDefault();
                        focusEditor();
                      }
                    }}
                    className="mb-3 w-full border-0 bg-transparent p-0 text-[1.6em] leading-[1.24] tracking-[-0.018em] font-semibold text-ink placeholder:text-muted/45 focus:outline-none"
                  />
                  <BlockNoteEditor
                    key={liveNote.id}
                    noteId={liveNote.id}
                    workspaceId=""
                    document={bodyDoc}
                    minHeight={340}
                    fillContainer
                    fullWidth={isFullWidth}
                    showToolbar={showFormattingToolbar}
                    autoFocus={false}
                    highlightBlockId={highlightBlockId}
                    placeholder="Start writing, or type / for commands…"
                    transformExternalDocument={(doc) => splitCardDocTitleAndBody(doc).bodyDoc}
                    onDocumentChange={handleBodyChange}
                    readDocument={() => bodyDocRef.current}
                    onResize={() => undefined}
                    onError={(message) => setEditorError(message)}
                    onEscape={() => undefined}
                    onNavigateNote={handleEditorNavigateNote}
                    onOpenWorkspace={handleEditorOpenWorkspace}
                  />
                </div>
              </>
            )}

            {renderConnectionsFooter(false)}
          </div>
        </div>
      </div>

      <input
        ref={importMarkdownInputRef}
        type="file"
        accept=".md,.markdown,text/markdown,text/plain"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) handleImportMarkdownFile(file);
        }}
      />

      <NoteVersionHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        noteId={liveNote.id}
        noteLabel={derivedTitle}
        currentDocument={liveNote.document}
        onRestored={(restored) => {
          store.replaceFromServer(restored);
        }}
      />
    </div>
  );
}
