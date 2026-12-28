import { ArrowLeft, CalendarDays, ChevronRight, Hash, Highlighter, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AnyNoteDocument } from "../../../entities/note";
import type { WorkspaceSummary } from "../../../entities/workspace";
import type { NoteSummary } from "../../../platform/api/note-api";
import {
  Badge,
  CardEntityIcon,
  FloatingRectPortal,
  MenuSection,
  Skeleton,
  WorkspaceEntityIcon,
  cn,
  type FloatingAnchorRect,
} from "../../../shared/ui";
import { NoteReadView } from "../surfaces/NoteReadView";

export type NoteMentionAnchorRect = FloatingAnchorRect;

export type NoteMentionMode = "link" | "embed";

export type NoteBlockCandidate = {
  blockId: string;
  blockType?: string;
  excerpt: string;
};

export type NoteMentionPopoverProps = {
  open: boolean;
  anchorRect: NoteMentionAnchorRect | null;
  query: string;
  triggerKind?: "wikilink" | "at";
  notes: NoteSummary[];
  workspaces?: WorkspaceSummary[];
  loading: boolean;
  selectedIndex: number;
  onSelectedIndexChange: (index: number) => void;
  onSelectNote: (note: NoteSummary, mode?: NoteMentionMode) => void;
  onSelectWorkspace?: (workspace: WorkspaceSummary) => void;
  onSelectDate?: (dateStr: string) => void;
  drilledNote?: NoteSummary | null;
  blocks?: readonly NoteBlockCandidate[];
  blocksLoading?: boolean;
  onDrillIntoNote?: (note: NoteSummary) => void;
  onLoadNoteBlocks?: (note: NoteSummary) => Promise<readonly NoteBlockCandidate[]>;
  /** Heptabase shows the highlighted card beside the list; omit to keep the list-only popover. */
  onLoadNotePreview?: (note: NoteSummary) => Promise<AnyNoteDocument | null>;
  onExitBlockDrill?: () => void;
  onSelectBlock?: (note: NoteSummary, block: NoteBlockCandidate, mode: NoteMentionMode) => void;
  mode?: NoteMentionMode;
  onModeChange?: (mode: NoteMentionMode) => void;
  onCreateNote?: (title: string) => void;
  creating?: boolean;
  onClose?: () => void;
};

function offsetLocalDate(deltaDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + deltaDays);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function getDateSuggestions(trimmedQuery: string): Array<{ label: string; date: string }> {
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedQuery)) {
    return [{ label: trimmedQuery, date: trimmedQuery }];
  }
  const presets = [
    { label: "Today", date: offsetLocalDate(0) },
    { label: "Tomorrow", date: offsetLocalDate(1) },
    { label: "Yesterday", date: offsetLocalDate(-1) },
  ];
  if (!trimmedQuery) return presets;
  const lower = trimmedQuery.toLowerCase();
  return presets.filter(
    (item) => item.label.toLowerCase().includes(lower) || item.date.includes(lower),
  );
}

function formatBlockTypeLabel(blockType?: string): string | null {
  if (!blockType) return null;
  const map: Record<string, string> = {
    paragraph: "P",
    heading: "H",
    h1: "H1",
    h2: "H2",
    h3: "H3",
    h4: "H4",
    h5: "H5",
    h6: "H6",
    blockquote: "Quote",
    callout: "Callout",
    codeBlock: "Code",
    table: "Table",
    toggle: "Toggle",
    bulletList: "List",
    orderedList: "List",
    taskList: "To-do",
    mathBlock: "Math",
    mermaid: "Mermaid",
  };
  return map[blockType] ?? blockType;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim().toLowerCase();
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-accent/15 px-px text-accent">{text.slice(at, at + needle.length)}</mark>
      {text.slice(at + needle.length)}
    </>
  );
}

const PREVIEW_DELAY_MS = 120;

function MentionPreviewPane({
  note,
  load,
}: {
  note: NoteSummary | null;
  load: (note: NoteSummary) => Promise<AnyNoteDocument | null>;
}) {
  const [loaded, setLoaded] = useState<{ id: string; document: AnyNoteDocument } | null>(null);
  const noteId = note?.id ?? null;

  useEffect(() => {
    if (!note) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void load(note)
        .then((document) => {
          if (!cancelled && document) setLoaded({ id: note.id, document });
        })
        .catch(() => undefined);
    }, PREVIEW_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Keyed on the id: the same card re-listed after a keystroke must not refetch.
  }, [noteId]); // eslint-disable-line react-hooks/exhaustive-deps

  const document = loaded && loaded.id === noteId ? loaded.document : null;
  return (
    <aside
      aria-label="Card preview"
      className="relative hidden min-h-[220px] w-[240px] shrink-0 self-stretch overflow-hidden border-l border-line/70 bg-canvas min-[640px]:block"
    >
      {document ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden p-3 text-xs">
          <NoteReadView document={document} noteId={noteId ?? undefined} className="text-xs" />
        </div>
      ) : null}
    </aside>
  );
}

export function NoteMentionPopover({
  open,
  anchorRect,
  query,
  triggerKind = "at",
  notes,
  workspaces = [],
  loading,
  selectedIndex,
  onSelectedIndexChange,
  onSelectNote,
  onSelectWorkspace,
  onSelectDate,
  drilledNote,
  blocks,
  blocksLoading = false,
  onDrillIntoNote,
  onLoadNoteBlocks,
  onLoadNotePreview,
  onExitBlockDrill,
  onSelectBlock,
  mode = "link",
  onModeChange,
  onCreateNote,
  creating = false,
  onClose,
}: NoteMentionPopoverProps) {
  const [internalDrilledNote, setInternalDrilledNote] = useState<NoteSummary | null>(null);
  const [internalBlocks, setInternalBlocks] = useState<readonly NoteBlockCandidate[]>([]);
  const [internalBlocksLoading, setInternalBlocksLoading] = useState(false);
  const [blockIndex, setBlockIndex] = useState(0);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const blockRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const loadSeqRef = useRef(0);

  const activeDrilledNote = drilledNote !== undefined ? drilledNote : internalDrilledNote;
  const activeBlocks = blocks !== undefined ? blocks : internalBlocks;
  const activeBlocksLoading = blocks !== undefined ? blocksLoading : internalBlocksLoading;
  const canDrillBlocks = Boolean(onSelectBlock || onDrillIntoNote || onLoadNoteBlocks);

  const trimmedQuery = query.trim();
  const dateSuggestions = useMemo(
    () => (onSelectDate ? getDateSuggestions(trimmedQuery) : []),
    [onSelectDate, trimmedQuery],
  );

  const cardNotes = useMemo(() => notes.filter((n) => n.kind !== "highlight"), [notes]);
  const highlightNotes = useMemo(() => notes.filter((n) => n.kind === "highlight"), [notes]);
  const orderedNotes = useMemo(() => [...cardNotes, ...highlightNotes], [cardNotes, highlightNotes]);
  const visibleWorkspaces = onSelectWorkspace ? workspaces : [];

  const hasExactMatch =
    trimmedQuery.length > 0 &&
    orderedNotes.some((note) => note.label.trim().toLowerCase() === trimmedQuery.toLowerCase());
  const showCreateOption = Boolean(onCreateNote) && trimmedQuery.length > 0 && !hasExactMatch;
  const createIndex = orderedNotes.length + visibleWorkspaces.length;
  const dateBaseIndex = createIndex + (showCreateOption ? 1 : 0);
  const hasAnyResults =
    orderedNotes.length > 0 || visibleWorkspaces.length > 0 || dateSuggestions.length > 0;

  const handleDrillIntoNote = useCallback(
    (note: NoteSummary) => {
      if (!canDrillBlocks) return;
      setBlockIndex(0);
      if (onDrillIntoNote) {
        onDrillIntoNote(note);
      }
      if (drilledNote === undefined) {
        setInternalDrilledNote(note);
      }
      if (onLoadNoteBlocks) {
        const seq = ++loadSeqRef.current;
        setInternalBlocksLoading(true);
        setInternalBlocks([]);
        void onLoadNoteBlocks(note)
          .then((loaded) => {
            if (loadSeqRef.current !== seq) return;
            setInternalBlocks(loaded);
            setInternalBlocksLoading(false);
          })
          .catch(() => {
            if (loadSeqRef.current !== seq) return;
            setInternalBlocks([]);
            setInternalBlocksLoading(false);
          });
      }
    },
    [canDrillBlocks, drilledNote, onDrillIntoNote, onLoadNoteBlocks],
  );

  const handleExitBlockDrill = useCallback(() => {
    loadSeqRef.current += 1;
    setBlockIndex(0);
    if (drilledNote === undefined) {
      setInternalDrilledNote(null);
      setInternalBlocks([]);
      setInternalBlocksLoading(false);
    }
    onExitBlockDrill?.();
  }, [drilledNote, onExitBlockDrill]);

  useEffect(() => {
    if (!open || !anchorRect) {
      loadSeqRef.current += 1;
      setInternalDrilledNote(null);
      setInternalBlocks([]);
      setInternalBlocksLoading(false);
      setBlockIndex(0);
    }
  }, [anchorRect, open]);

  useEffect(() => {
    if (!open) return;
    if (activeDrilledNote) {
      blockRefs.current.get(blockIndex)?.scrollIntoView({ block: "nearest" });
    } else {
      itemRefs.current.get(selectedIndex)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeDrilledNote, blockIndex, open, selectedIndex]);

  useEffect(() => {
    if (!open || !anchorRect) return undefined;
    if (!canDrillBlocks && !activeDrilledNote) return undefined;

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (activeDrilledNote) {
        if (event.key === "Escape" || event.key === "ArrowLeft") {
          event.preventDefault();
          event.stopPropagation();
          handleExitBlockDrill();
          return;
        }
        if (event.key === "ArrowDown" && activeBlocks.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setBlockIndex((prev) => (prev + 1) % activeBlocks.length);
          return;
        }
        if (event.key === "ArrowUp" && activeBlocks.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setBlockIndex((prev) => (prev - 1 + activeBlocks.length) % activeBlocks.length);
          return;
        }
        if (event.key === "Enter" && activeBlocks.length > 0) {
          const chosenBlock = activeBlocks[Math.min(blockIndex, activeBlocks.length - 1)];
          if (!chosenBlock) return;
          event.preventDefault();
          event.stopPropagation();
          const chosenMode: NoteMentionMode = event.shiftKey ? "embed" : mode;
          onSelectBlock?.(activeDrilledNote, chosenBlock, chosenMode);
          return;
        }
        return;
      }

      if (event.key === "ArrowRight" && selectedIndex >= 0 && selectedIndex < cardNotes.length) {
        const targetNote = cardNotes[selectedIndex];
        if (!targetNote) return;
        event.preventDefault();
        event.stopPropagation();
        handleDrillIntoNote(targetNote);
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [
    activeBlocks,
    activeDrilledNote,
    anchorRect,
    blockIndex,
    canDrillBlocks,
    cardNotes,
    handleDrillIntoNote,
    handleExitBlockDrill,
    mode,
    onSelectBlock,
    open,
    selectedIndex,
  ]);

  if (!open || !anchorRect) {
    return null;
  }

  itemRefs.current.clear();
  blockRefs.current.clear();

  const showPreview = Boolean(onLoadNotePreview) && !activeDrilledNote;
  const previewNote = showPreview && selectedIndex >= 0 && selectedIndex < orderedNotes.length
    ? orderedNotes[selectedIndex] ?? null
    : null;

  const effectiveBlockIndex =
    activeBlocks.length > 0 ? Math.min(blockIndex, activeBlocks.length - 1) : -1;

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={showPreview ? 560 : 320}
      height={300}
      placement="below"
      role="listbox"
      ariaLabel={activeDrilledNote ? "Link to block" : "Link to Note, Highlight, Canvas, or Date"}
      onMouseDown={(event) => event.preventDefault()}
      dataAttr={{ "data-note-mention-popover": "" }}
      className={cn(
        "max-h-[300px] overflow-hidden",
        showPreview ? "w-[560px]" : "w-[320px]",
      )}
    >
      <div className={showPreview ? "flex max-h-[300px] items-stretch" : "max-h-[300px]"}>
      <div className={cn(
        "min-w-0 max-h-[300px] overflow-x-hidden overflow-y-auto overscroll-contain no-scrollbar",
        showPreview ? "w-[320px] shrink-0" : "w-full",
      )}>
      <div className="flex items-center justify-between gap-2 px-2 py-1 text-2xs font-medium text-muted">
        {activeDrilledNote ? (
          <button
            type="button"
            className="inline-flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
            onClick={handleExitBlockDrill}
          >
            <ArrowLeft size={11} className="shrink-0" aria-hidden="true" />
            <span className="truncate text-ink">{activeDrilledNote.label.trim() || "Untitled note"}</span>
          </button>
        ) : (
          <span />
        )}
        {onModeChange ? (
          <div
            className="inline-flex shrink-0 items-center rounded-md border border-line bg-canvas p-0.5"
            role="group"
            aria-label="Insertion mode"
          >
            {(["link", "embed"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={mode === option}
                className={cn(
                  "rounded px-1.5 py-0.5 text-2xs font-medium capitalize transition-colors",
                  mode === option ? "bg-tint text-ink" : "text-muted hover:text-ink",
                )}
                onClick={() => onModeChange(option)}
              >
                {option}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {activeDrilledNote ? (
        <div className="space-y-1">
          <div className="px-2 pt-0.5 text-2xs font-medium text-muted">Addressable blocks</div>
          {activeBlocksLoading && activeBlocks.length === 0 ? (
            <div className="grid gap-1 p-1" role="status" aria-live="polite" aria-label="Loading blocks">
              <Skeleton className="h-7 w-full" />
              <Skeleton className="h-7 w-full" />
            </div>
          ) : activeBlocks.length === 0 ? (
            <p className="m-0 px-2.5 py-3 text-center text-xs text-muted">
              No addressable blocks in this note
            </p>
          ) : (
            <div className="grid gap-0.5">
              {activeBlocks.map((block, idx) => {
                const isSelected = idx === effectiveBlockIndex;
                const typeBadge = formatBlockTypeLabel(block.blockType);
                return (
                  <button
                    key={block.blockId}
                    ref={(el) => {
                      if (el) blockRefs.current.set(idx, el);
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                      isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                    )}
                    onMouseEnter={() => setBlockIndex(idx)}
                    onClick={(event) => {
                      const chosenMode: NoteMentionMode = event.shiftKey ? "embed" : mode;
                      onSelectBlock?.(activeDrilledNote, block, chosenMode);
                    }}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Hash size={11} className="shrink-0 text-muted" aria-hidden="true" />
                      <span className="truncate text-xs font-medium">
                        {block.excerpt.trim() || "Empty block"}
                      </span>
                    </span>
                    {typeBadge && (
                      <Badge variant="neutral" className="shrink-0">
                        {typeBadge}
                      </Badge>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-1 flex items-center justify-between border-t border-line/70 px-2 pt-1 text-2xs text-muted">
            <span>← Back · Block ref ⏎ · Embed Shift ⏎</span>
          </div>
        </div>
      ) : loading && !hasAnyResults ? (
        <div className="grid gap-1 p-1" role="status" aria-live="polite" aria-label="Searching Notes">
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-full" />
        </div>
      ) : !hasAnyResults && !showCreateOption ? (
        <p className="m-0 px-2.5 py-3 text-center text-xs text-muted">
          No matching Notes, Highlights, or Canvases
        </p>
      ) : (
        <div className="space-y-1">
          {cardNotes.length > 0 && (
            <MenuSection label="Cards">
              {cardNotes.map((note, index) => {
                const title = note.label.trim() || "Untitled note";
                const isSelected = index === selectedIndex;
                return (
                  <div
                    key={note.id}
                    className={cn(
                      "flex w-full items-center gap-1 rounded-md transition-colors duration-75",
                      isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                    )}
                    onMouseEnter={() => onSelectedIndexChange(index)}
                  >
                    <button
                      ref={(el) => {
                        if (el) itemRefs.current.set(index, el);
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2 py-1.5 text-left focus-visible:outline-none"
                      onClick={(event) =>
                        onSelectNote(note, event.shiftKey ? "embed" : mode)
                      }
                    >
                      <span className="flex min-w-0 flex-1 items-start gap-1.5">
                        <CardEntityIcon size={12} className="mt-0.5 shrink-0 text-muted" />
                        <span className="line-clamp-2 min-w-0 flex-1 text-xs" title={note.excerpt?.trim() || undefined}>
                          <HighlightedText text={title} query={trimmedQuery} />
                        </span>
                      </span>
                    </button>

                    {canDrillBlocks && isSelected && (
                      <button
                        type="button"
                        aria-label={`Browse blocks in ${title}`}
                        title="Browse blocks (→)"
                        className="mr-1 inline-flex h-6 shrink-0 items-center gap-0.5 rounded px-1.5 text-2xs font-medium text-muted transition-colors hover:bg-canvas hover:text-ink"
                        onClick={(event) => {
                          event.stopPropagation();
                          handleDrillIntoNote(note);
                        }}
                      >
                        <span>Blocks</span>
                        <ChevronRight size={11} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </MenuSection>
          )}

          {highlightNotes.length > 0 && (
            <MenuSection label="Highlights">
              {highlightNotes.map((note, offset) => {
                const index = cardNotes.length + offset;
                const title = note.label.trim() || "Highlight";
                const excerpt = note.excerpt?.trim() || "";
                const titlePrefix = title.replace(/…$/, "").trim();
                const excerptPrefix = excerpt.replace(/…$/, "").trim();
                const showExcerpt = excerpt.length > 0
                  && excerpt !== title
                  && (!titlePrefix || !excerpt.startsWith(titlePrefix))
                  && (!excerptPrefix || !title.startsWith(excerptPrefix));
                const isSelected = index === selectedIndex;
                return (
                  <button
                    key={note.id}
                    ref={(el) => {
                      if (el) itemRefs.current.set(index, el);
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    title={excerpt || title}
                    className={cn(
                      "flex w-full min-w-0 items-start gap-2 overflow-hidden rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                      isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                    )}
                    onMouseEnter={() => onSelectedIndexChange(index)}
                    onClick={(event) => onSelectNote(note, event.shiftKey ? "embed" : mode)}
                  >
                    <Highlighter size={12} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1 overflow-hidden">
                      <span className="block truncate text-xs font-medium">{title}</span>
                      {showExcerpt && (
                        <span className="block truncate text-2xs text-muted">{excerpt}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </MenuSection>
          )}

          {visibleWorkspaces.length > 0 && (
            <MenuSection label="Canvases">
              {visibleWorkspaces.map((ws, offset) => {
                const index = orderedNotes.length + offset;
                const title = ws.title.trim() || "Untitled canvas";
                const isSelected = index === selectedIndex;
                return (
                  <button
                    key={ws.id}
                    ref={(el) => {
                      if (el) itemRefs.current.set(index, el);
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                      isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                    )}
                    onMouseEnter={() => onSelectedIndexChange(index)}
                    onClick={() => onSelectWorkspace?.(ws)}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <WorkspaceEntityIcon size={12} className="text-success" />
                      <span className="truncate text-xs font-medium">{title}</span>
                    </span>
                    <Badge variant="neutral">Canvas</Badge>
                  </button>
                );
              })}
            </MenuSection>
          )}

          {dateSuggestions.length > 0 && (
            <MenuSection label="Dates">
              {dateSuggestions.map((item, offset) => {
                const index = dateBaseIndex + offset;
                const isSelected = index === selectedIndex;
                return (
                  <button
                    key={item.date}
                    ref={(el) => {
                      if (el) itemRefs.current.set(index, el);
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-ink transition-colors duration-75",
                      isSelected ? "bg-tint text-ink" : "hover:bg-tint/60",
                    )}
                    onMouseEnter={() => onSelectedIndexChange(index)}
                    onClick={() => onSelectDate?.(item.date)}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <CalendarDays size={12} className="shrink-0 text-accent" aria-hidden="true" />
                      <span className="truncate text-xs font-medium">{item.label}</span>
                    </span>
                    <span className="text-2xs tabular-nums text-muted">{item.date}</span>
                  </button>
                );
              })}
            </MenuSection>
          )}

          {showCreateOption && (
            <div className="border-t border-line/80 pt-1">
              <button
                ref={(el) => {
                  if (el) itemRefs.current.set(createIndex, el);
                }}
                type="button"
                role="option"
                aria-selected={selectedIndex === createIndex}
                disabled={creating}
                className={cn(
                  "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors duration-75 disabled:opacity-60",
                  selectedIndex === createIndex ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                )}
                onMouseEnter={() => onSelectedIndexChange(createIndex)}
                onClick={() => onCreateNote?.(trimmedQuery)}
              >
                <Plus size={12} className="shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate text-xs font-medium">
                  {creating ? `Creating “${trimmedQuery}”…` : `Create new card “${trimmedQuery}”`}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {!activeDrilledNote && (
        <div className="mt-1 flex items-center justify-between border-t border-line/70 px-2 pt-1 text-2xs text-muted">
          <span>
            {canDrillBlocks
              ? "Insert ⏎ · Embed Shift ⏎ · Blocks →"
              : triggerKind === "wikilink"
                ? "Insert ⏎ · Embed Shift ⏎"
                : "Mention ⏎ · Embed Shift ⏎"}
          </span>
          {onClose && (
            <button
              type="button"
              className="rounded px-1 text-2xs text-muted hover:bg-tint hover:text-ink"
              onClick={onClose}
            >
              Esc
            </button>
          )}
        </div>
      )}
      </div>
      {showPreview && onLoadNotePreview ? (
        <MentionPreviewPane note={previewNote} load={onLoadNotePreview} />
      ) : null}
      </div>
    </FloatingRectPortal>
  );
}
