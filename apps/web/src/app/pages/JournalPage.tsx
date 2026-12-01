import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { noteFirstLine, type NoteDocument } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import { CardDetailView, type Note, type NoteSummary } from "../../modules/note-editor";
import { AsyncStateView, Button, EmptyState, IconButton, SelectMenu, Skeleton } from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { pruneDeletedCard } from "../shell/browser-nav-store";
import { openNoteInSideCards, pruneDeletedCard as pruneDeletedDockCard } from "../shell/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function stepLocalDate(dateStr: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return formatLocalDate(new Date());
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10) - 1;
  const day = Number.parseInt(match[3], 10);
  const next = new Date(year, month, day + deltaDays);
  return formatLocalDate(next);
}

function extractEntryDatePrefix(label: string): string | null {
  const cleaned = label.replace(/^#+\s*/, "").trim();
  const match = /^(\d{4}-\d{2}-\d{2})\b/.exec(cleaned);
  return match ? match[1] : null;
}

export function JournalPage({
  listJournalEntries,
  getCard,
  createJournalCard,
  trashCard,
  loadWorkspaces,
}: {
  listJournalEntries: () => Promise<NoteSummary[]>;
  getCard: (noteId: string) => Promise<Note>;
  createJournalCard: (document: NoteDocument) => Promise<Note>;
  trashCard: (noteId: string) => Promise<void>;
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const today = useMemo(() => formatLocalDate(new Date()), []);
  const [selectedDate, setSelectedDate] = useState<string>(today);
  const [entries, setEntries] = useState<NoteSummary[]>([]);
  const [entriesLoaded, setEntriesLoaded] = useState(false);
  const [activeNote, setActiveNote] = useState<Note | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [placingNote, setPlacingNote] = useState<Note | null>(null);

  const refreshJournalEntries = useCallback(async () => {
    try {
      const items = await listJournalEntries();
      setEntries(items);
      setEntriesLoaded(true);
    } catch (error) {
      setEntries([]);
      setEntriesLoaded(true);
      setErrorMessage(error instanceof Error ? error.message : "Could not load journal entries.");
      setStatus("error");
    }
  }, [listJournalEntries]);

  useEffect(() => {
    void refreshJournalEntries();
  }, [refreshJournalEntries]);

  const matchingEntry = useMemo(
    () => entries.find((item) => extractEntryDatePrefix(item.label) === selectedDate) ?? null,
    [entries, selectedDate],
  );

  const recentDates = useMemo(() => {
    const seen = new Set<string>();
    const dates: string[] = [];
    for (const item of entries) {
      const dateStr = extractEntryDatePrefix(item.label);
      if (dateStr && !seen.has(dateStr)) {
        seen.add(dateStr);
        dates.push(dateStr);
      }
      if (dates.length >= 10) break;
    }
    return dates;
  }, [entries]);

  const recentDateOptions = useMemo(() => {
    const items = recentDates.map((dateStr) => ({ value: dateStr, label: dateStr }));
    if (recentDates.includes(selectedDate)) return items;
    return [{ value: "", label: "Recent" }, ...items];
  }, [recentDates, selectedDate]);

  useEffect(() => {
    if (!entriesLoaded) return undefined;
    if (!matchingEntry) {
      setActiveNote(null);
      setStatus("ready");
      setErrorMessage(null);
      return undefined;
    }

    let mounted = true;
    setStatus("loading");
    setErrorMessage(null);
    void getCard(matchingEntry.id)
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
  }, [entriesLoaded, getCard, matchingEntry]);

  const handleStartEntry = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    try {
      const created = await createJournalCard({ type: "markdown", text: `# ${selectedDate}\n\n` });
      setActiveNote(created);
      setEntries((prev) => [
        {
          id: created.id,
          kind: "journal",
          label: selectedDate,
          excerpt: "",
          placementCount: 0,
          workspaceIds: [],
          isEmpty: false,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
        },
        ...prev.filter((item) => item.id !== created.id),
      ]);
      setStatus("ready");
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not create journal entry.",
      });
    } finally {
      setCreating(false);
    }
  }, [createJournalCard, creating, selectedDate, showToast]);

  const handleTrashEntry = useCallback(async (noteId: string) => {
    try {
      await trashCard(noteId);
      pruneDeletedCard(noteId);
      pruneDeletedDockCard(noteId);
      setEntries((prev) => prev.filter((item) => item.id !== noteId));
      setActiveNote(null);
      showToast({ kind: "success", message: "Journal entry moved to Trash." });
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not move journal entry to Trash.",
      });
    }
  }, [showToast, trashCard]);

  const dateControls = (
    <div className="flex items-center gap-1.5">
      <Button
        type="button"
        size="xs"
        variant={selectedDate === today ? "primary" : "secondary"}
        onClick={() => setSelectedDate(today)}
      >
        Today
      </Button>
      <div className="flex items-center gap-0.5">
        <IconButton
          type="button"
          size="xs"
          variant="ghost"
          aria-label="Previous day"
          title="Previous day"
          onClick={() => setSelectedDate((prev) => stepLocalDate(prev, -1))}
        >
          <ChevronLeft size={14} aria-hidden="true" />
        </IconButton>
        <input
          type="date"
          aria-label="Journal date"
          value={selectedDate}
          onChange={(event) => {
            if (event.target.value) setSelectedDate(event.target.value);
          }}
          className="h-6 rounded-md border border-line bg-canvas px-2 text-xs font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        />
        <IconButton
          type="button"
          size="xs"
          variant="ghost"
          aria-label="Next day"
          title="Next day"
          onClick={() => setSelectedDate((prev) => stepLocalDate(prev, 1))}
        >
          <ChevronRight size={14} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );

  const selectedInRecent = recentDates.includes(selectedDate);
  const recentDatesControl = recentDates.length > 0 ? (
    <SelectMenu
      aria-label="Recent journal dates"
      size="xs"
      horizontalAlignment="end"
      menuWidth={168}
      prefix={selectedInRecent ? "Recent" : undefined}
      value={selectedInRecent ? selectedDate : ""}
      onChange={(nextDate) => {
        if (nextDate) setSelectedDate(nextDate);
      }}
      options={recentDateOptions}
    />
  ) : undefined;

  const showingActiveNote = status === "ready" && Boolean(activeNote);

  return (
    <div className="flex min-h-full w-full flex-col bg-surface">
      {!showingActiveNote && (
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
            {dateControls}
          </div>
          {recentDatesControl && (
            <div className="flex shrink-0 items-center gap-1">
              {recentDatesControl}
            </div>
          )}
        </header>
      )}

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
        onRetry={() => void refreshJournalEntries()}
      >
        {activeNote ? (
          <CardDetailView
            initialNote={activeNote}
            historyControls={<TabHistoryControls />}
            headerTitleSlot={dateControls}
            headerExtraRight={recentDatesControl}
            onOpenInSideCards={(id) => openNoteInSideCards(id, { focusDock: true })}
            onTrashCard={handleTrashEntry}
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
          <div className="mx-auto flex w-full max-w-[740px] flex-1 flex-col items-center justify-center px-6 py-16">
            <EmptyState
              className="w-full max-w-sm"
              icon={<CalendarDays size={22} aria-hidden="true" />}
              title={`No entry for ${selectedDate} yet`}
              message={`Capture daily notes, links, and reflections for ${selectedDate}.`}
              action={(
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={creating}
                  onClick={() => void handleStartEntry()}
                >
                  {creating ? "Starting…" : "Start today's journal"}
                </Button>
              )}
            />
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
