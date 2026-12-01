import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { BookOpen, Check, ChevronRight, Copy, Download, ExternalLink, History, MapPin, MoreHorizontal, PanelRight, Plus, Trash2 } from "lucide-react";
import { noteFirstLine, type NoteDocument, type NoteKind } from "../../entities/note";
import {
  getNote,
  getNoteInfo,
  type Note,
  type NoteBacklinkInfo,
  type NoteBacklinkKind,
  type NoteOutgoingRefInfo,
  type NotePlacementInfo,
} from "../../platform/api/note-api";
import { assignNoteTag, removeNoteTag, type Tag } from "../../platform/api/tag-api";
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
} from "../../shared/ui";
import { MarkdownNoteEditor } from "./MarkdownNoteEditor";
import { NoteReadView } from "./NoteReadView";
import { NoteSourcePanel } from "./NoteSourcePanel";
import { NoteVersionHistoryDialog } from "./NoteVersionHistoryDialog";
import { TagPickerChips } from "./TagPickerChips";
import { joinCardDocument, splitCardDocument } from "./model/card-document-sections";
import { ensureBlockIdInMarkdown } from "./model/note-markdown";
import {
  extractPrimaryMediaFromMarkdown,
  extractSourceLocationFromMarkdown,
  restorePrimaryMediaDirectiveInMarkdown,
  stripPrimaryMediaDirectiveFromMarkdown,
} from "./model/note-media";
import type { SideCardOpenOptions } from "./note-surface-actions";
import { useCanvasNoteSnapshot, useSharedNoteStore } from "./use-note-store";

export type CardDetailViewProps = {
  initialNote: Note;
  highlightBlockId?: string | null;
  initialPage?: number;
  initialHighlightId?: string | null;
  initialTimestamp?: number;
  historyControls?: ReactNode;
  parentLink?: ReactNode;
  headerTitleSlot?: ReactNode;
  headerExtraRight?: ReactNode;
  onOpenInSideCards?: (noteId: string, options?: SideCardOpenOptions) => void;
  onTrashCard?: (noteId: string) => void | Promise<void>;
  onPlaceOnWorkspace: (note: Note) => void;
  onOpenRelatedCard: (noteId: string) => void;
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

function clickedCharacterOffset(clientX: number, clientY: number): number | null {
  if (typeof document === "undefined") return null;
  const docWithCaret = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof docWithCaret.caretPositionFromPoint === "function") {
    return docWithCaret.caretPositionFromPoint(clientX, clientY)?.offset ?? null;
  }
  if (typeof docWithCaret.caretRangeFromPoint === "function") {
    return docWithCaret.caretRangeFromPoint(clientX, clientY)?.startOffset ?? null;
  }
  return null;
}

/**
 * Full-page Heptabase-inspired Card editor inside the main shell surface:
 * calm top utility bar, top tags above direct editable headline, flowing
 * Markdown body without dividing cages, full-bleed split PDF reader workspace
 * for PDF source cards, bottom Workspaces & Backlinks context, and top-right
 * triggers connected to the unified Right Panel.
 */
export function CardDetailView({
  initialNote,
  highlightBlockId = null,
  initialPage,
  initialHighlightId = null,
  initialTimestamp,
  historyControls,
  parentLink,
  headerTitleSlot,
  headerExtraRight,
  onOpenInSideCards,
  onTrashCard,
  onPlaceOnWorkspace,
  onOpenRelatedCard,
  onNavigateToWorkspace,
}: CardDetailViewProps) {
  const router = useRouter({ warn: false });
  const store = useSharedNoteStore();
  const snapshot = useCanvasNoteSnapshot(store);
  const entry = snapshot.entries[initialNote.id];
  const liveNote = entry?.status === "ready" || entry?.status === "trashed" ? entry.note : initialNote;
  const isTrashed = entry?.status === "trashed" || Boolean(liveNote.deletedAt);
  const saveState = snapshot.saves[initialNote.id] ?? "saved";

  const initialSections = useMemo(
    () => splitCardDocument(initialNote.document.text),
    [initialNote.document.text],
  );
  const initialStripped = useMemo(
    () => stripPrimaryMediaDirectiveFromMarkdown(initialSections.body),
    [initialSections.body],
  );
  const [headline, setHeadline] = useState<string>(initialSections.headline);
  const [bodyText, setBodyText] = useState<string>(initialSections.body);
  const [editingTitle, setEditingTitle] = useState<boolean>(
    () => initialNote.document.text.trim() === "",
  );
  const [tags, setTags] = useState<Tag[]>([]);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [placements, setPlacements] = useState<NotePlacementInfo[]>([]);
  const [backlinks, setBacklinks] = useState<NoteBacklinkInfo[]>([]);
  const [outgoing, setOutgoing] = useState<NoteOutgoingRefInfo[]>([]);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const noteIdRef = useRef<string>(initialNote.id);
  const prefixRef = useRef<"# " | "">(initialSections.prefix);
  const blockIdSuffixRef = useRef<string>(initialSections.blockIdSuffix);
  const headlineRef = useRef<string>(initialSections.headline);
  const bodyRef = useRef<string>(initialSections.body);
  const latestDocRef = useRef<NoteDocument>(initialNote.document);
  const bodyDocRef = useRef<NoteDocument>({ type: "markdown", text: initialSections.body });
  const pdfDirectiveLineRef = useRef<string | null>(initialStripped.directiveLine);
  const cleanBodyDocRef = useRef<NoteDocument>({ type: "markdown", text: initialStripped.notesText });
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleHeadingRef = useRef<HTMLHeadingElement>(null);
  const editorRegionRef = useRef<HTMLDivElement>(null);
  const readViewRegionRef = useRef<HTMLDivElement>(null);
  const menuAnchorRef = useRef<HTMLButtonElement>(null);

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

      const hasTopH1 = prefixRef.current === "# " && Boolean(headlineRef.current.trim());
      if (detail.headingIndex === 0 && hasTopH1) {
        const titleEl = titleHeadingRef.current ?? titleInputRef.current;
        titleEl?.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }

      const cmContent = editorRegionRef.current?.querySelector(".cm-content");
      if (!cmContent) return;
      const lines = Array.from(cmContent.querySelectorAll<HTMLElement>(".cm-line"));

      if (detail.blockId) {
        const blockToken = `^${detail.blockId}`;
        const matchedLine = lines.find((line) => (line.textContent ?? "").includes(blockToken));
        if (matchedLine) {
          matchedLine.scrollIntoView({ behavior: "smooth", block: "center" });
          return;
        }
      }

      if (typeof detail.headingIndex === "number") {
        let currentHeadingIndex = hasTopH1 ? 1 : 0;
        for (const line of lines) {
          if (/^#{1,3}\s+\S/.test((line.textContent ?? "").trim())) {
            if (currentHeadingIndex === detail.headingIndex) {
              line.scrollIntoView({ behavior: "smooth", block: "center" });
              return;
            }
            currentHeadingIndex += 1;
          }
        }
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

    const sections = splitCardDocument(initialNote.document.text);
    const stripped = stripPrimaryMediaDirectiveFromMarkdown(sections.body);
    const isBlankCard = initialNote.document.text.trim() === "" && !initialNote.deletedAt;
    noteIdRef.current = initialNote.id;
    prefixRef.current = sections.prefix;
    blockIdSuffixRef.current = sections.blockIdSuffix;
    headlineRef.current = sections.headline;
    bodyRef.current = sections.body;
    latestDocRef.current = initialNote.document;
    bodyDocRef.current = { type: "markdown", text: sections.body };
    pdfDirectiveLineRef.current = stripped.directiveLine;
    cleanBodyDocRef.current = { type: "markdown", text: stripped.notesText };

    setHeadline(sections.headline);
    setBodyText(sections.body);
    setEditingTitle(isBlankCard);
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
    if (liveNote.document.text === latestDocRef.current.text) return;
    const sections = splitCardDocument(liveNote.document.text);
    const stripped = stripPrimaryMediaDirectiveFromMarkdown(sections.body);
    prefixRef.current = sections.prefix;
    blockIdSuffixRef.current = sections.blockIdSuffix;
    headlineRef.current = sections.headline;
    bodyRef.current = sections.body;
    latestDocRef.current = liveNote.document;
    bodyDocRef.current = { type: "markdown", text: sections.body };
    pdfDirectiveLineRef.current = stripped.directiveLine;
    cleanBodyDocRef.current = { type: "markdown", text: stripped.notesText };
    setHeadline(sections.headline);
    setBodyText(sections.body);
  }, [liveNote.document, liveNote.id]);

  useEffect(() => () => {
    void store.flush(noteIdRef.current).catch(() => undefined);
  }, [store]);

  const scheduleDocumentSave = useCallback((doc: NoteDocument) => {
    latestDocRef.current = doc;
    setEditorError(null);
    store.queue(noteIdRef.current, doc);
  }, [store]);

  const handleHeadlineChange = useCallback((nextHeadline: string) => {
    headlineRef.current = nextHeadline;
    setHeadline(nextHeadline);
    const fullText = joinCardDocument(
      nextHeadline,
      bodyRef.current,
      prefixRef.current,
      blockIdSuffixRef.current,
    );
    scheduleDocumentSave({ type: "markdown", text: fullText });
  }, [scheduleDocumentSave]);

  const handleBodyChange = useCallback((doc: NoteDocument) => {
    bodyRef.current = doc.text;
    bodyDocRef.current = doc;
    setBodyText(doc.text);
    const fullText = joinCardDocument(
      headlineRef.current,
      doc.text,
      prefixRef.current,
      blockIdSuffixRef.current,
    );
    scheduleDocumentSave({ type: "markdown", text: fullText });
  }, [scheduleDocumentSave]);

  const handlePdfNotesBodyChange = useCallback((doc: NoteDocument) => {
    cleanBodyDocRef.current = doc;
    const mergedBody = restorePrimaryMediaDirectiveInMarkdown(pdfDirectiveLineRef.current, doc.text);
    handleBodyChange({ type: "markdown", text: mergedBody });
  }, [handleBodyChange]);

  const focusEditor = useCallback(() => {
    const contentDom = editorRegionRef.current?.querySelector<HTMLElement>(".cm-content");
    contentDom?.focus();
  }, []);

  const beginTitleEdit = useCallback((event?: MouseEvent<HTMLHeadingElement>) => {
    const offset = event ? clickedCharacterOffset(event.clientX, event.clientY) : null;
    setEditingTitle(true);
    requestAnimationFrame(() => {
      const input = titleInputRef.current;
      if (!input) return;
      input.focus();
      const targetPos = headlineRef.current
        ? Math.min(headlineRef.current.length, Math.max(0, offset ?? headlineRef.current.length))
        : 0;
      input.setSelectionRange(targetPos, targetPos);
    });
  }, []);

  const derivedTitle = headline.trim() || noteFirstLine(liveNote.document).trim() || "Untitled card";
  const hasNamedTitle = Boolean(headline.trim() || noteFirstLine(liveNote.document).trim());
  const effectiveSaveState = editorError && saveState === "saved" ? "error" : saveState;
  const bodyDocument = useMemo<NoteDocument>(
    () => ({ type: "markdown", text: bodyText }),
    [bodyText],
  );
  const wordCount = useMemo(() => countWords(liveNote.document.text), [liveNote.document.text]);
  const updatedLabel = useMemo(() => formatUpdatedDate(liveNote.updatedAt), [liveNote.updatedAt]);
  const sourceMedia = useMemo(
    () => extractPrimaryMediaFromMarkdown(liveNote.document.text),
    [liveNote.document.text],
  );
  const isPdfSourceWorkspace = !isTrashed && sourceMedia?.mediaType === "pdf";

  const { directiveLine: pdfDirectiveLine, notesText: cleanNotesBody } = useMemo(
    () => (isPdfSourceWorkspace
      ? stripPrimaryMediaDirectiveFromMarkdown(bodyText)
      : { directiveLine: null, notesText: bodyText }),
    [bodyText, isPdfSourceWorkspace],
  );

  useEffect(() => {
    if (!isPdfSourceWorkspace) return;
    pdfDirectiveLineRef.current = pdfDirectiveLine;
    if (cleanBodyDocRef.current.text !== cleanNotesBody) {
      cleanBodyDocRef.current = { type: "markdown", text: cleanNotesBody };
    }
  }, [cleanNotesBody, isPdfSourceWorkspace, pdfDirectiveLine]);

  const cleanBodyDocument = useMemo<NoteDocument>(
    () => ({ type: "markdown", text: cleanNotesBody }),
    [cleanNotesBody],
  );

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
      .catch(() => {
        onPlaceOnWorkspace(liveNote);
      });
  }, [liveNote, onPlaceOnWorkspace, store]);

  const handleCopyMarkdown = () => {
    void navigator.clipboard?.writeText(liveNote.document.text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  };

  const handleCopyBlockLink = useCallback((blockIndex: number) => {
    const result = ensureBlockIdInMarkdown(liveNote.document.text, blockIndex);
    if (!result) return;
    if (result.text !== liveNote.document.text) {
      store.queue(liveNote.id, { type: "markdown", text: result.text });
    }
    const label = (result.excerpt || derivedTitle).replace(/[[\]\r\n]+/g, " ").trim() || "Block";
    const link = `[${label}](/cards/${encodeURIComponent(liveNote.id)}?blockId=${encodeURIComponent(result.blockId)})`;
    void navigator.clipboard?.writeText(link).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => undefined);
  }, [derivedTitle, liveNote.document.text, liveNote.id, store]);

  const handleDownloadMarkdown = () => {
    const blob = new Blob([liveNote.document.text], { type: "text/markdown;charset=utf-8" });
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
              {placements.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {placements.map((placement) => (
                    <button
                      key={placement.instanceId}
                      type="button"
                      onClick={() => onNavigateToWorkspace?.(placement.workspaceId, liveNote.id)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-canvas px-2.5 text-sm font-medium text-ink transition-colors hover:border-accent hover:bg-tint"
                    >
                      <WorkspaceEntityIcon size={13} className="shrink-0 text-muted" />
                      <span className="max-w-[220px] truncate">
                        {placement.workspaceTitle.trim() || "Untitled workspace"}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {backlinks.length > 0 && (
              <div>
                <h2 className="m-0 mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Backlinks ({backlinks.length})
                </h2>
                <div className="grid gap-2">
                  {backlinks.map((backlink) => (
                    <button
                      key={`${backlink.noteId}-${backlink.kind}`}
                      type="button"
                      onClick={() => onOpenRelatedCard(backlink.noteId)}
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
                  {outgoing.map((ref) => (
                    <button
                      key={`${ref.noteId}-${ref.kind}`}
                      type="button"
                      disabled={Boolean(ref.unresolved)}
                      onClick={() => onOpenRelatedCard(ref.noteId)}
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

  const renderEditableTitle = () => (
    editingTitle ? (
      <input
        ref={titleInputRef}
        type="text"
        value={headline}
        aria-label="Card title"
        placeholder="Untitled card"
        onChange={(event) => handleHeadlineChange(event.target.value)}
        onBlur={() => setEditingTitle(false)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "ArrowDown") {
            event.preventDefault();
            setEditingTitle(false);
            focusEditor();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setEditingTitle(false);
          }
        }}
        className="w-full border-0 bg-transparent p-0 text-title leading-tight font-semibold tracking-tight text-ink placeholder:text-muted/45 focus:outline-none"
      />
    ) : (
      <h1
        ref={titleHeadingRef}
        tabIndex={0}
        onClick={beginTitleEdit}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            beginTitleEdit();
          }
        }}
        className={cn(
          "m-0 -mx-1.5 cursor-text rounded-md px-1.5 py-0.5 text-title leading-tight font-semibold tracking-tight transition-colors hover:bg-tint/45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
          hasNamedTitle ? "text-ink" : "text-muted/50",
        )}
      >
        {derivedTitle}
      </h1>
    )
  );

  const renderActionsMenu = () => (
    <AnchoredPopover
      open={menuOpen}
      anchorRef={menuAnchorRef}
      onClose={() => setMenuOpen(false)}
      width={204}
      height={isPdfSourceWorkspace ? 268 : 196}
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

  const pdfNotesSlot = isPdfSourceWorkspace ? (
    <div className="flex min-h-full flex-col">
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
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
        className="flex min-h-[260px] flex-1 flex-col text-sm leading-relaxed"
      >
        <MarkdownNoteEditor
          key={`${liveNote.id}-pdf-notes`}
          noteId={liveNote.id}
          workspaceId=""
          document={cleanBodyDocument}
          minHeight={260}
          fillContainer
          autoFocus={false}
          placeholder="Write notes about this PDF, or type @ to link a card…"
          onDocumentChange={handlePdfNotesBodyChange}
          readDocument={() => cleanBodyDocRef.current}
          onResize={() => undefined}
          onError={(message) => setEditorError(message)}
          onEscape={() => undefined}
        />
      </div>

      {renderConnectionsFooter(true)}
    </div>
  ) : undefined;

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
        {editingTitle ? (
          <input
            ref={titleInputRef}
            type="text"
            value={headline}
            aria-label="Card title"
            placeholder="Untitled card"
            onChange={(event) => handleHeadlineChange(event.target.value)}
            onBlur={() => setEditingTitle(false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                setEditingTitle(false);
              }
            }}
            className="h-6 min-w-[120px] max-w-[280px] flex-1 rounded border border-accent/60 bg-canvas px-1.5 text-sm font-medium text-ink placeholder:text-muted/50 focus:border-accent focus:outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setEditingTitle(true);
              requestAnimationFrame(() => {
                titleInputRef.current?.focus();
                titleInputRef.current?.select();
              });
            }}
            title="Click to rename"
            aria-label={`Rename ${derivedTitle}`}
            className={cn(
              "min-w-0 truncate rounded px-1.5 py-0.5 text-left text-sm font-medium transition-colors hover:bg-tint/60 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
              hasNamedTitle ? "text-ink" : "text-muted/60",
            )}
          >
            {derivedTitle}
          </button>
        )}
      </nav>
    </div>
  ) : undefined;

  const pdfHeaderRightSlot = isPdfSourceWorkspace ? (
    <div className="flex shrink-0 items-center gap-0.5">
      <SaveStatusBadge
        state={effectiveSaveState}
        message={effectiveSaveState === "error" ? (editorError ?? snapshot.save.message ?? undefined) : undefined}
        hideWhenSaved
        onRecover={snapshot.save.recover ? () => void snapshot.save.recover?.() : undefined}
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
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <NoteSourcePanel
            layout="split"
            headerLeftSlot={pdfHeaderLeftSlot}
            headerRightSlot={pdfHeaderRightSlot}
            sourceNoteId={liveNote.id}
            sourceTitle={derivedTitle}
            media={sourceMedia}
            initialPage={initialPage}
            initialHighlightId={initialHighlightId}
            initialTimestamp={initialTimestamp}
            notesSlot={pdfNotesSlot}
            highlights={backlinks}
            onHighlightCreated={refreshNoteInfo}
            onHighlightDeleted={refreshNoteInfo}
            onOpenCard={onOpenRelatedCard}
            onOpenInSideCards={onOpenInSideCards}
            onPlaceOnWorkspace={handlePlaceNoteById}
          />
        </div>

        <NoteVersionHistoryDialog
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          noteId={liveNote.id}
          noteLabel={derivedTitle}
          onRestored={(restored) => {
            store.seed(restored);
          }}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-full w-full flex-1 flex-col bg-surface">
      <header
        className="sticky top-0 z-[var(--z-sticky)] flex h-10 shrink-0 items-center justify-between gap-2 bg-surface px-3 max-[760px]:pl-11"
        style={{
          paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
          paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))",
        }}
      >
        <div className="flex min-w-0 items-center gap-1 text-sm text-muted">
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
            onRecover={snapshot.save.recover ? () => void snapshot.save.recover?.() : undefined}
            className="px-2 font-medium"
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
      </header>

      <div className="flex min-h-0 flex-1">
        <div
          className="flex min-h-0 min-w-0 flex-1 cursor-text flex-col"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              event.preventDefault();
              focusEditor();
            }
          }}
        >
          <div className="mx-auto flex min-h-full w-full max-w-[740px] flex-1 flex-col px-6 pt-6 pb-10 max-[600px]:px-4 max-[600px]:pt-5">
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
                      <span className="inline-flex items-center gap-1 rounded-full border border-line bg-canvas px-2 py-0.5 text-xs font-medium text-muted">
                        <CardKindIcon kind={liveNote.kind} size={12} />
                        <span>{NOTE_KIND_LABEL[liveNote.kind]}</span>
                      </span>
                    )}
                    {liveNote.kind === "highlight" && (() => {
                      const sourceLoc = extractSourceLocationFromMarkdown(liveNote.document.text);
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

                  {renderEditableTitle()}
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
                      onHighlightCreated={refreshNoteInfo}
                      onHighlightDeleted={refreshNoteInfo}
                      onOpenCard={onOpenRelatedCard}
                      onOpenInSideCards={onOpenInSideCards}
                      onPlaceOnWorkspace={handlePlaceNoteById}
                    />
                  </div>
                )}

                <div
                  ref={editorRegionRef}
                  className="mt-3.5 flex min-h-[340px] flex-1 flex-col text-base leading-[1.65]"
                >
                  <MarkdownNoteEditor
                    key={liveNote.id}
                    noteId={liveNote.id}
                    workspaceId=""
                    document={bodyDocument}
                    minHeight={340}
                    fillContainer
                    autoFocus={false}
                    placeholder="Start writing, or type @ to link a card…"
                    onDocumentChange={handleBodyChange}
                    readDocument={() => bodyDocRef.current}
                    onResize={() => undefined}
                    onError={(message) => setEditorError(message)}
                    onEscape={() => undefined}
                  />
                </div>
              </>
            )}

            {renderConnectionsFooter(false)}
          </div>
        </div>
      </div>

      <NoteVersionHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        noteId={liveNote.id}
        noteLabel={derivedTitle}
        onRestored={(restored) => {
          store.seed(restored);
        }}
      />
    </div>
  );
}
