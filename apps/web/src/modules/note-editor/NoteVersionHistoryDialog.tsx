import { useCallback, useEffect, useMemo, useState } from "react";
import { History, RotateCcw } from "lucide-react";
import { notePlainText, type AnyNoteDocument } from "../../entities/note";
import { getNote, listNoteRevisions, restoreNoteRevision, type Note, type NoteRevision } from "../../platform/api/note-api";
import {
  AsyncStateView,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  EmptyState,
  SegmentedControl,
  Skeleton,
  cn,
} from "../../shared/ui";
import { ensureNoteDocument, noteDocumentToMarkdown } from "./model/note-markdown-codec";
import { NoteReadView } from "./NoteReadView";
import { getSharedNoteStore } from "./use-note-store";

export type NoteVersionHistoryDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  noteId: string | null;
  noteLabel?: string;
  currentDocument?: AnyNoteDocument | null;
  /** @deprecated Prefer `currentDocument`. Kept for backwards compatibility. */
  currentDocumentText?: string;
  onRestored?: (note: Note) => void;
};

type DiffLine = {
  kind: "same" | "added" | "removed";
  text: string;
};

const MAX_LCS_CELLS = 160_000;

function computeLineDiff(currentText: string, revisionText: string): DiffLine[] {
  const a = currentText.replace(/\r\n/g, "\n").split("\n");
  const b = revisionText.replace(/\r\n/g, "\n").split("\n");

  if (a.length === 1 && a[0] === "" && b.length === 1 && b[0] === "") {
    return [];
  }

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    out.push({ kind: "same", text: a[i] });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  if (midA.length * midB.length > MAX_LCS_CELLS) {
    for (const line of midA) out.push({ kind: "removed", text: line });
    for (const line of midB) out.push({ kind: "added", text: line });
  } else if (midA.length > 0 || midB.length > 0) {
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = midA[i] === midB[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        out.push({ kind: "same", text: midA[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ kind: "removed", text: midA[i] });
        i += 1;
      } else {
        out.push({ kind: "added", text: midB[j] });
        j += 1;
      }
    }
    while (i < m) {
      out.push({ kind: "removed", text: midA[i] });
      i += 1;
    }
    while (j < n) {
      out.push({ kind: "added", text: midB[j] });
      j += 1;
    }
  }

  for (let k = a.length - suffix; k < a.length; k += 1) {
    out.push({ kind: "same", text: a[k] });
  }

  return out;
}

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

const VIEW_MODE_OPTIONS = [
  { value: "diff" as const, label: "Diff" },
  { value: "preview" as const, label: "Preview" },
];

function documentToDiffMarkdown(doc: AnyNoteDocument): string {
  return noteDocumentToMarkdown(ensureNoteDocument(doc));
}

export function NoteVersionHistoryDialog({
  open,
  onOpenChange,
  noteId,
  noteLabel,
  currentDocument,
  currentDocumentText,
  onRestored,
}: NoteVersionHistoryDialogProps) {
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading");
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
  const [revisions, setRevisions] = useState<NoteRevision[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [fetchedCurrentText, setFetchedCurrentText] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"diff" | "preview">("diff");

  const loadRevisions = useCallback(async (targetNoteId: string, isCancelled?: () => boolean) => {
    setStatus("loading");
    setErrorMessage(undefined);
    setRestoreError(null);
    try {
      const storeDoc = getSharedNoteStore().readDocument(targetNoteId);
      const needsFetchCurrent = currentDocument === undefined && currentDocumentText === undefined && storeDoc === undefined;
      const [items, loadedNote] = await Promise.all([
        listNoteRevisions(targetNoteId),
        needsFetchCurrent
          ? getNote(targetNoteId).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (isCancelled?.()) return;
      setRevisions(items);
      const sourceDoc = storeDoc ?? loadedNote?.document ?? null;
      setFetchedCurrentText(sourceDoc ? documentToDiffMarkdown(sourceDoc) : null);
      setSelectedId((prev) => (prev !== null && items.some((item) => item.id === prev) ? prev : (items[0]?.id ?? null)));
      setStatus("ready");
    } catch (error) {
      if (isCancelled?.()) return;
      setErrorMessage(error instanceof Error ? error.message : "Could not load version history.");
      setStatus("error");
    }
  }, [currentDocument, currentDocumentText]);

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
    () => (selected ? countWords(notePlainText(ensureNoteDocument(selected.document))) : 0),
    [selected],
  );

  const resolvedCurrentText = useMemo(() => {
    if (currentDocument) return documentToDiffMarkdown(currentDocument);
    if (currentDocumentText !== undefined) return currentDocumentText;
    return fetchedCurrentText;
  }, [currentDocument, currentDocumentText, fetchedCurrentText]);

  const diffLines = useMemo(() => {
    if (!selected || resolvedCurrentText === null) return null;
    return computeLineDiff(resolvedCurrentText, documentToDiffMarkdown(selected.document));
  }, [resolvedCurrentText, selected]);

  const diffStats = useMemo(() => {
    if (!diffLines) return null;
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.kind === "added") added += 1;
      else if (line.kind === "removed") removed += 1;
    }
    return { added, removed };
  }, [diffLines]);

  const handleRestore = async () => {
    if (!noteId || !selected || restoring) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const restored = await restoreNoteRevision(noteId, selected.id);
      getSharedNoteStore().replaceFromServer(restored);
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
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <span>
                          Rev #{selected.revision} · {selectedWordCount} {selectedWordCount === 1 ? "word" : "words"}
                        </span>
                        {diffStats && (
                          <span className="inline-flex items-center gap-1.5 font-mono text-2xs">
                            <span className="rounded bg-success/10 px-1 py-0.5 text-success">+{diffStats.added}</span>
                            <span className="rounded bg-danger/10 px-1 py-0.5 text-danger">-{diffStats.removed}</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {diffLines !== null && (
                        <SegmentedControl
                          aria-label="Revision view mode"
                          options={VIEW_MODE_OPTIONS}
                          value={viewMode}
                          onChange={setViewMode}
                        />
                      )}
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
                  </div>

                  {restoreError && (
                    <div role="alert" className="mb-3 shrink-0 rounded-md border border-line bg-canvas px-3 py-2 text-xs text-danger">
                      {restoreError}
                    </div>
                  )}

                  <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-line bg-canvas p-4">
                    {viewMode === "diff" && diffLines !== null ? (
                      diffStats && diffStats.added === 0 && diffStats.removed === 0 ? (
                        <div className="space-y-3">
                          <div className="rounded-md border border-line bg-surface px-3 py-2 text-xs text-muted">
                            Identical to the current version.
                          </div>
                          <div className="notespace-note-prose text-sm leading-[1.65] text-ink">
                            <NoteReadView document={selected.document} />
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-0.5 font-mono text-xs leading-relaxed" data-version-diff="">
                          {diffLines.map((line, index) => (
                            <div
                              key={index}
                              className={cn(
                                "flex items-start gap-2 rounded px-2 py-0.5 whitespace-pre-wrap break-words",
                                line.kind === "added" && "bg-success/10 text-success",
                                line.kind === "removed" && "bg-danger/10 text-danger",
                                line.kind === "same" && "text-muted",
                              )}
                            >
                              <span className="w-3 shrink-0 select-none opacity-80" aria-hidden="true">
                                {line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}
                              </span>
                              <span className="min-w-0 flex-1">{line.text || " "}</span>
                            </div>
                          ))}
                        </div>
                      )
                    ) : (
                      <div className="notespace-note-prose text-sm leading-[1.65] text-ink">
                        <NoteReadView document={selected.document} />
                      </div>
                    )}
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
