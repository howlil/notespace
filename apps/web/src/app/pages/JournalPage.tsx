import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CalendarDays, CheckSquare, ChevronLeft, ChevronRight } from "lucide-react";
import { emptyNoteDocument, isEmptyNoteDocument, noteFirstLine, type NoteDocument } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import {
  CardDetailView,
  BlockNoteEditor,
  ensureNoteDocument,
  joinCardDocTitleAndBody,
  toggleTaskInDoc,
  useSharedNoteStore,
  type JournalDueTodo,
  type JournalOverview,
  type Note,
} from "../../modules/note-editor";
import {
  AnchoredPopover,
  AsyncStateView,
  Button,
  IconButton,
  Skeleton,
  cn,
} from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { openNoteInSideCards, selectDockNote } from "../shell/stores/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseLocalDate(dateStr: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return new Date();
  return new Date(
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10) - 1,
    Number.parseInt(match[3], 10),
  );
}

function stepLocalDate(dateStr: string, deltaDays: number): string {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + deltaDays);
  return formatLocalDate(d);
}

function startOfWeekMonday(dateStr: string): Date {
  const d = parseLocalDate(dateStr);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

function formatWeekday(dateStr: string): string {
  return parseLocalDate(dateStr).toLocaleDateString("en-US", { weekday: "long" });
}

function formatLongDate(dateStr: string): string {
  return parseLocalDate(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatShortBadgeDate(dateStr: string): string {
  return parseLocalDate(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
  });
}

export function JournalPage({
  initialDate,
  loadJournalOverview,
  ensureJournalCard,
  getCard,
  updateCard,
  loadWorkspaces,
}: {
  initialDate?: string;
  loadJournalOverview: () => Promise<JournalOverview>;
  ensureJournalCard: (date: string) => Promise<Note>;
  getCard: (noteId: string) => Promise<Note>;
  updateCard: (noteId: string, document: NoteDocument, expectedRevision: number) => Promise<Note>;
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const noteStore = useSharedNoteStore();
  const [today, setToday] = useState<string>(() => formatLocalDate(new Date()));
  const [selectedDate, setSelectedDate] = useState<string>(initialDate ?? today);
  const [overview, setOverview] = useState<JournalOverview>({ entries: [], dueTodos: [] });
  const [overviewLoaded, setOverviewLoaded] = useState(false);
  const [activeNote, setActiveNote] = useState<Note | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [placingNote, setPlacingNote] = useState<Note | null>(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => parseLocalDate(initialDate ?? today));
  const [todosOpen, setTodosOpen] = useState(false);
  const [draftDoc, setDraftDoc] = useState<NoteDocument>(() => emptyNoteDocument());
  const latestDraftRef = useRef<NoteDocument>(draftDoc);
  const createTimerRef = useRef<number | null>(null);
  const creatingRef = useRef(false);
  const calendarBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const syncToday = () => {
      const current = formatLocalDate(new Date());
      setToday((prev) => (prev === current ? prev : current));
    };
    const interval = window.setInterval(syncToday, 60_000);
    window.addEventListener("focus", syncToday);
    document.addEventListener("visibilitychange", syncToday);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", syncToday);
      document.removeEventListener("visibilitychange", syncToday);
    };
  }, []);

  useEffect(() => {
    if (initialDate) {
      setSelectedDate(initialDate);
      setCalendarMonth(parseLocalDate(initialDate));
    }
  }, [initialDate]);

  const refreshOverview = useCallback(async () => {
    try {
      const next = await loadJournalOverview();
      setOverview(next);
      setOverviewLoaded(true);
    } catch (error) {
      setOverviewLoaded(true);
      setStatus("error");
      setErrorMessage(error instanceof Error ? error.message : "Could not load journal.");
    }
  }, [loadJournalOverview]);

  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  const entryByDate = useMemo(() => {
    const map = new Map<string, { noteId: string; isEmpty: boolean }>();
    for (const item of overview.entries) {
      map.set(item.date, { noteId: item.noteId, isEmpty: item.isEmpty });
    }
    return map;
  }, [overview.entries]);

  const matchingEntry = entryByDate.get(selectedDate) ?? null;

  const dayTodos = useMemo(
    () => overview.dueTodos.filter((todo) => todo.dueDate === selectedDate),
    [overview.dueTodos, selectedDate],
  );

  useEffect(() => {
    selectDockNote(activeNote?.id ?? null);
    return () => {
      selectDockNote(null);
    };
  }, [activeNote?.id]);

  useEffect(() => {
    if (createTimerRef.current !== null) {
      window.clearTimeout(createTimerRef.current);
      createTimerRef.current = null;
    }
    const freshDraft = emptyNoteDocument();
    latestDraftRef.current = freshDraft;
    setDraftDoc(freshDraft);
    if (!overviewLoaded) return undefined;
    if (!matchingEntry) {
      setActiveNote(null);
      setStatus("ready");
      setErrorMessage(null);
      return undefined;
    }

    let mounted = true;
    setStatus("loading");
    setErrorMessage(null);
    void getCard(matchingEntry.noteId)
      .then((note) => {
        if (!mounted) return;
        setActiveNote(note);
        setStatus("ready");
      })
      .catch((error) => {
        if (!mounted) return;
        setStatus("error");
        setErrorMessage(error instanceof Error ? error.message : "Could not load journal entry.");
      });
    return () => {
      mounted = false;
    };
  }, [getCard, matchingEntry, overviewLoaded]);

  const commitLazyJournal = useCallback((targetDate: string) => {
    if (creatingRef.current || isEmptyNoteDocument(latestDraftRef.current)) return;
    creatingRef.current = true;
    void (async () => {
      try {
        const created = await ensureJournalCard(targetDate);
        const latestBody = latestDraftRef.current;
        const fullDoc = joinCardDocTitleAndBody(targetDate, latestBody, { titleKind: "heading" });
        const updated = await updateCard(created.id, fullDoc, created.revision);
        noteStore.seed(updated);
        // If the user kept typing while the create+save request was in flight, queue the delta immediately.
        if (latestDraftRef.current !== latestBody) {
          noteStore.queue(
            updated.id,
            joinCardDocTitleAndBody(targetDate, latestDraftRef.current, { titleKind: "heading" }),
          );
        }
        setActiveNote(updated);
        setOverview((prev) => ({
          ...prev,
          entries: [
            { date: targetDate, noteId: updated.id, isEmpty: false, updatedAt: updated.updatedAt },
            ...prev.entries.filter((e) => e.date !== targetDate),
          ],
        }));
      } catch (error) {
        showToast({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not save journal entry.",
        });
      } finally {
        creatingRef.current = false;
      }
    })();
  }, [ensureJournalCard, noteStore, showToast, updateCard]);

  const handleLazyJournalChange = useCallback((doc: NoteDocument) => {
    const normalized = ensureNoteDocument(doc);
    latestDraftRef.current = normalized;
    setDraftDoc(normalized);
    if (isEmptyNoteDocument(normalized)) return;
    if (createTimerRef.current !== null) {
      window.clearTimeout(createTimerRef.current);
    }
    const targetDate = selectedDate;
    createTimerRef.current = window.setTimeout(() => {
      createTimerRef.current = null;
      commitLazyJournal(targetDate);
    }, 350);
  }, [commitLazyJournal, selectedDate]);

  useEffect(() => () => {
    if (createTimerRef.current !== null) {
      window.clearTimeout(createTimerRef.current);
      createTimerRef.current = null;
    }
  }, []);

  const handleToggleDueTodo = useCallback(async (todo: JournalDueTodo) => {
    try {
      const cached = noteStore.getSnapshot().entries[todo.noteId];
      const source = cached?.status === "ready" ? cached.note : await getCard(todo.noteId);
      noteStore.seed(source);
      const currentDoc = ensureNoteDocument(source.document);
      let nextDoc = toggleTaskInDoc(
        currentDoc,
        { blockId: todo.blockId, taskIndex: todo.taskIndex },
        !todo.checked,
      );
      if (nextDoc === currentDoc && todo.blockId) {
        nextDoc = toggleTaskInDoc(currentDoc, { taskIndex: todo.taskIndex }, !todo.checked);
      }
      if (nextDoc === currentDoc) return;
      noteStore.queue(source.id, nextDoc);
      await noteStore.flush(source.id);
      await refreshOverview();
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not update task.",
      });
    }
  }, [getCard, noteStore, refreshOverview, showToast]);

  const weekDays = useMemo(() => {
    const monday = startOfWeekMonday(selectedDate);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const iso = formatLocalDate(d);
      return {
        iso,
        shortDay: d.toLocaleDateString("en-US", { weekday: "short" }),
        dayNum: d.getDate(),
      };
    });
  }, [selectedDate]);

  const monthCells = useMemo(() => {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();
    const first = new Date(year, month, 1);
    const firstDow = first.getDay();
    const offset = firstDow === 0 ? 6 : firstDow - 1;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ iso: string; day: number } | null> = [];
    for (let i = 0; i < offset; i += 1) cells.push(null);
    for (let d = 1; d <= daysInMonth; d += 1) {
      cells.push({
        iso: formatLocalDate(new Date(year, month, d)),
        day: d,
      });
    }
    return cells;
  }, [calendarMonth]);

  const dateControls = (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Button
        type="button"
        size="xs"
        variant={selectedDate === today ? "ghost" : "secondary"}
        className={selectedDate === today ? "shrink-0 text-accent" : "shrink-0"}
        onClick={() => {
          setSelectedDate(today);
          setCalendarMonth(parseLocalDate(today));
        }}
      >
        Today
      </Button>

      <div className="flex min-w-0 flex-1 items-center gap-1">
        <IconButton
          type="button"
          size="xs"
          variant="ghost"
          className="shrink-0"
          aria-label="Previous week"
          title="Previous week"
          onClick={() => setSelectedDate((prev) => stepLocalDate(prev, -7))}
        >
          <ChevronLeft size={13} aria-hidden="true" />
        </IconButton>

        <div className="grid min-w-0 flex-1 grid-cols-7 gap-1" role="group" aria-label="Week strip">
          {weekDays.map((day) => {
            const entry = entryByDate.get(day.iso);
            const hasContent = Boolean(entry && !entry.isEmpty);
            const isSelected = day.iso === selectedDate;
            const isToday = day.iso === today;
            return (
              <button
                key={day.iso}
                type="button"
                title={formatLongDate(day.iso)}
                onClick={() => setSelectedDate(day.iso)}
                className={cn(
                  "relative flex h-7 min-w-0 items-center justify-center rounded-md px-1.5 text-xs transition-colors",
                  isSelected
                    ? "bg-button text-button-text font-semibold"
                    : isToday
                      ? "bg-tint text-accent font-medium"
                      : "text-muted hover:bg-tint hover:text-ink",
                )}
              >
                <span className="truncate leading-none">{day.shortDay} {day.dayNum}</span>
                {hasContent && (
                  <span
                    className={cn(
                      "pointer-events-none absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full",
                      isSelected ? "bg-button-text" : "bg-accent",
                    )}
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>

        <IconButton
          type="button"
          size="xs"
          variant="ghost"
          className="shrink-0"
          aria-label="Next week"
          title="Next week"
          onClick={() => setSelectedDate((prev) => stepLocalDate(prev, 7))}
        >
          <ChevronRight size={13} aria-hidden="true" />
        </IconButton>
      </div>

      <IconButton
        ref={calendarBtnRef}
        type="button"
        size="xs"
        variant="ghost"
        className="shrink-0"
        active={calendarOpen}
        aria-label="Open month calendar"
        title="Month calendar"
        onClick={() => setCalendarOpen((prev) => !prev)}
      >
        <CalendarDays size={13} aria-hidden="true" />
      </IconButton>

      <AnchoredPopover
        open={calendarOpen}
        anchorRef={calendarBtnRef}
        onClose={() => setCalendarOpen(false)}
        width={244}
        height={240}
        preferredAxis="vertical"
        horizontalAlignment="end"
        aria-label="Month calendar"
        className="p-2"
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <IconButton
              type="button"
              size="xs"
              variant="ghost"
              aria-label="Previous month"
              onClick={() => setCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
            >
              <ChevronLeft size={13} aria-hidden="true" />
            </IconButton>
            <span className="text-xs font-semibold text-ink">
              {calendarMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
            </span>
            <IconButton
              type="button"
              size="xs"
              variant="ghost"
              aria-label="Next month"
              onClick={() => setCalendarMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
            >
              <ChevronRight size={13} aria-hidden="true" />
            </IconButton>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center text-2xs font-medium text-muted">
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {monthCells.map((cell, idx) => {
              if (!cell) return <span key={`empty-${idx}`} className="h-7" />;
              const entry = entryByDate.get(cell.iso);
              const hasContent = Boolean(entry && !entry.isEmpty);
              const isSelected = cell.iso === selectedDate;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  onClick={() => {
                    setSelectedDate(cell.iso);
                    setCalendarOpen(false);
                  }}
                  className={cn(
                    "relative flex h-7 flex-col items-center justify-center rounded-md text-xs transition-colors",
                    isSelected
                      ? "bg-button text-button-text font-semibold"
                      : "text-ink hover:bg-tint",
                  )}
                >
                  <span>{cell.day}</span>
                  {hasContent && (
                    <span
                      className={cn(
                        "size-1 rounded-full",
                        isSelected ? "bg-button-text" : "bg-accent",
                      )}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </AnchoredPopover>
    </div>
  );

  const dueTodosBadge = dayTodos.length > 0 ? (
    <Button
      type="button"
      size="xs"
      variant={todosOpen ? "primary" : "secondary"}
      onClick={() => setTodosOpen((prev) => !prev)}
    >
      <CheckSquare size={12} aria-hidden="true" />
      <span>{dayTodos.length} todo {formatShortBadgeDate(selectedDate)}</span>
    </Button>
  ) : undefined;

  const showingActiveNote = status === "ready" && Boolean(activeNote);

  const dueTodosPanel = todosOpen && dayTodos.length > 0 ? (
    <div className="mx-auto mt-3 w-full max-w-[740px] px-6">
      <div className="rounded-lg border border-line bg-canvas p-3">
        <div className="mb-2 text-xs font-semibold text-ink">
          Due on {formatLongDate(selectedDate)}
        </div>
        <div className="space-y-1.5">
          {dayTodos.map((todo) => (
            <div key={`${todo.noteId}-${todo.blockId ?? todo.taskIndex}`} className="flex items-start justify-between gap-2 text-xs">
              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={todo.checked}
                  onChange={() => void handleToggleDueTodo(todo)}
                  className="mt-0.5 cursor-pointer accent-accent"
                />
                <span className={cn("min-w-0 flex-1", todo.checked && "line-through text-muted")}>
                  {todo.text}
                </span>
              </label>
              <button
                type="button"
                onClick={() => void navigate({ to: "/cards/$noteId", params: { noteId: todo.noteId } })}
                className="max-w-[180px] shrink-0 truncate text-2xs text-accent hover:underline"
              >
                {todo.noteLabel}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface">
      {!showingActiveNote && (
        <header
          className="sticky top-0 z-[var(--z-sticky)] flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-surface px-3 max-[760px]:pl-11"
          style={{
            paddingLeft: "calc(12px + var(--desktop-top-left-inset, 0px))",
            paddingRight: "calc(12px + var(--desktop-top-right-inset, 0px))",
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted">
            <TabHistoryControls />
            <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
            {dateControls}
          </div>
          {dueTodosBadge && <div className="flex shrink-0 items-center gap-1">{dueTodosBadge}</div>}
        </header>
      )}

      {!showingActiveNote && dueTodosPanel}

      <AsyncStateView
        status={status}
        loadingFallback={(
          <div className="mx-auto w-full max-w-[740px] space-y-3 px-6 pt-8" role="status" aria-live="polite" aria-label="Loading journal">
            <Skeleton className="h-8 w-48" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        )}
        errorMessage={errorMessage ?? undefined}
        onRetry={() => void refreshOverview()}
      >
        {activeNote ? (
          <CardDetailView
            initialNote={activeNote}
            historyControls={<TabHistoryControls />}
            headerTitleSlot={dateControls}
            headerExtraRight={dueTodosBadge}
            belowHeaderSlot={dueTodosPanel}
            titleEyebrow={
              <div className="mb-1 text-xs font-semibold text-muted">{formatWeekday(selectedDate)}</div>
            }
            onOpenInSideCards={(id) => openNoteInSideCards(id, { focusDock: true })}
            onTrashCard={undefined}
            onPlaceOnWorkspace={(target) => setPlacingNote(target)}
            onOpenRelatedCard={(relatedNoteId) => {
              void navigate({ to: "/cards/$noteId", params: { noteId: relatedNoteId } });
            }}
            onNavigateToWorkspace={(workspaceId, noteId) => {
              void navigate({
                to: "/workspaces/$workspaceId",
                params: { workspaceId },
                search: { noteId },
              });
            }}
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex min-h-full w-full max-w-[740px] flex-col px-6 pt-8 pb-16">
              <div className="mb-1 text-xs font-semibold text-muted">{formatWeekday(selectedDate)}</div>
              <h1 className="m-0 mb-4 text-title leading-tight font-semibold tracking-tight text-ink">
                {formatLongDate(selectedDate)}
              </h1>
              <div className="flex flex-1 flex-col text-sm leading-relaxed">
                <BlockNoteEditor
                  noteId={`journal-draft-${selectedDate}`}
                  workspaceId=""
                  document={draftDoc}
                  minHeight={360}
                  fillContainer
                  autoFocus
                  placeholder={`Write your journal for ${formatLongDate(selectedDate)}…`}
                  onDocumentChange={handleLazyJournalChange}
                  readDocument={() => latestDraftRef.current}
                  onResize={() => undefined}
                  onError={(msg) => showToast({ kind: "error", message: msg })}
                  onEscape={() => undefined}
                />
              </div>
            </div>
          </div>
        )}
      </AsyncStateView>

      <PlaceCardInWorkspaceDialog
        note={placingNote ? { id: placingNote.id, title: noteFirstLine(placingNote.document).trim() || selectedDate } : null}
        loadWorkspaces={loadWorkspaces}
        onClose={() => setPlacingNote(null)}
      />
    </div>
  );
}
