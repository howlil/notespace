import { useCallback, useEffect, useMemo, useState } from "react";
import { History, RotateCcw } from "lucide-react";
import { listNoteRevisions, restoreNoteRevision, type Note, type NoteRevision } from "../../platform/api/note-api";
import {
  AsyncStateView,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  EmptyState,
  Skeleton,
  cn,
} from "../../shared/ui";
import { NoteReadView } from "./NoteReadView";
import { getSharedNoteStore } from "./use-note-store";

export type NoteVersionHistoryDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  noteId: string | null;
  noteLabel?: string;
  onRestored?: (note: Note) => void;
};

function formatRevisionTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function NoteVersionHistoryDialog({
  open,
  onOpenChange,
  noteId,
  noteLabel,
  onRestored,
}: NoteVersionHistoryDialogProps) {
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading");
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
  const [revisions, setRevisions] = useState<NoteRevision[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const loadRevisions = useCallback(async (targetNoteId: string, isCancelled?: () => boolean) => {
    setStatus("loading");
    setErrorMessage(undefined);
    setRestoreError(null);
    try {
      const items = await listNoteRevisions(targetNoteId);
      if (isCancelled?.()) return;
      setRevisions(items);
      setSelectedId((prev) => (prev !== null && items.some((item) => item.id === prev) ? prev : (items[0]?.id ?? null)));
      setStatus("ready");
    } catch (error) {
      if (isCancelled?.()) return;
      setErrorMessage(error instanceof Error ? error.message : "Could not load version history.");
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    if (!open || !noteId) return;
    let cancelled = false;
    void loadRevisions(noteId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [open, noteId, loadRevisions]);

  const selected = useMemo(
    () => revisions.find((item) => item.id === selectedId) ?? revisions[0] ?? null,
    [revisions, selectedId],
  );

  const selectedWordCount = useMemo(
    () => (selected ? countWords(selected.document.text) : 0),
    [selected],
  );

  const handleRestore = async () => {
    if (!noteId || !selected || restoring) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const restored = await restoreNoteRevision(noteId, selected.id);
      getSharedNoteStore().seed(restored);
      onRestored?.(restored);
      onOpenChange(false);
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : "Could not restore this version.");
    } finally {
      setRestoring(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!restoring) onOpenChange(nextOpen); }}>
      <DialogContent size="xl" padded={false} className="flex h-[min(82dvh,640px)] flex-col">
        <DialogHeader
          title="Version history"
          subtitle={noteLabel?.trim() || "Untitled card"}
          onClose={() => onOpenChange(false)}
          closeDisabled={restoring}
        />
        <DialogDescription className="sr-only">
          Browse and restore previous saved revisions of this card.
        </DialogDescription>

        <div className="flex min-h-0 flex-1 flex-col p-4">
          <AsyncStateView
            status={status}
            errorMessage={errorMessage}
            onRetry={noteId ? () => void loadRevisions(noteId) : undefined}
            empty={revisions.length === 0}
            loadingFallback={(
              <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 md:grid-cols-[240px_minmax(0,1fr)]" role="status" aria-live="polite" aria-label="Loading version history">
                <div className="space-y-2 border-b border-line pb-3 md:border-r md:border-b-0 md:pr-3 md:pb-0">
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </div>
                <div className="space-y-3">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-32 w-full" />
                </div>
              </div>
            )}
            emptyFallback={(
              <EmptyState
                icon={<History size={20} aria-hidden="true" />}
                title="No saved revisions yet"
                message="Revisions are recorded automatically as you edit this card."
                className="my-auto"
              />
            )}
          >
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
              <div
                role="listbox"
                aria-label="Saved revisions"
                className="flex min-h-0 flex-col gap-1 overflow-y-auto border-b border-line pb-3 md:border-r md:border-b-0 md:pr-3 md:pb-0"
              >
                {revisions.map((r) => {
                  const isSelected = selected?.id === r.id;
                  const title = r.label.trim() || "Untitled card";
                  return (
                    <button
                      key={r.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        setSelectedId(r.id);
                        setRestoreError(null);
                      }}
                      className={cn(
                        "flex w-full flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-accent",
                        isSelected
                          ? "border-accent bg-tint text-ink"
                          : "border-transparent bg-transparent text-ink hover:border-line hover:bg-canvas",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted">
                        <span className={cn(isSelected && "text-accent")}>Rev #{r.revision}</span>
                        <span className="truncate">{formatRevisionTimestamp(r.createdAt)}</span>
                      </div>
                      <div className="truncate text-xs font-medium text-ink">{title}</div>
                    </button>
                  );
                })}
              </div>

              {selected && (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-ink">
                        {formatRevisionTimestamp(selected.createdAt)}
                      </div>
                      <div className="text-xs text-muted">
                        Rev #{selected.revision} · {selectedWordCount} {selectedWordCount === 1 ? "word" : "words"}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={restoring}
                      onClick={() => void handleRestore()}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      <span>{restoring ? "Restoring…" : "Restore this version"}</span>
                    </Button>
                  </div>

                  {restoreError && (
                    <div role="alert" className="mb-3 shrink-0 rounded-md border border-line bg-canvas px-3 py-2 text-xs text-danger">
                      {restoreError}
                    </div>
                  )}

                  <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-line bg-canvas p-4">
                    <div className="notespace-note-prose text-sm leading-[1.65] text-ink">
                      <NoteReadView document={selected.document} />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </AsyncStateView>
        </div>
      </DialogContent>
    </Dialog>
  );
}
