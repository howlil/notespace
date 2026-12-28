import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, BookOpen, Eye, Plus, Sparkles, Trash2 } from "lucide-react";
import {
  createLearningItem,
  deleteLearningItem,
  listLearningItems,
  submitLearningReview,
  type LearningErrorKind,
  type LearningItem,
  type LearningItemKind,
  type LearningOverviewStats,
  type LearningPrerequisiteHint,
  type LearningRating,
} from "../../../platform/api/learning-api";
import { Button, IconButton, cn } from "../../../shared/ui";

type Props = {
  activeWorkspaceId?: string;
  activeNoteId?: string | null;
  activeNoteTitle?: string;
  onOpenNote: (noteId: string, blockId?: string) => void;
  onCoachWithMentor: (item: LearningItem, prereqs: LearningPrerequisiteHint[]) => void;
  onCheckWithAI?: (item: LearningItem, learnerAnswer: string) => void;
  onStatsChange?: (stats: LearningOverviewStats) => void;
};

const RATING_BUTTONS: readonly { rating: LearningRating; label: string; hint: string }[] = [
  { rating: 1, label: "Again", hint: "10m" },
  { rating: 2, label: "Hard", hint: "Soon" },
  { rating: 3, label: "Good", hint: "FSRS" },
  { rating: 4, label: "Easy", hint: "Longer" },
];

export function AILearningDrawer({
  activeWorkspaceId,
  activeNoteId,
  activeNoteTitle,
  onOpenNote,
  onCoachWithMentor,
  onCheckWithAI,
  onStatsChange,
}: Props) {
  const [items, setItems] = useState<LearningItem[]>([]);
  const [stats, setStats] = useState<LearningOverviewStats>({
    total: 0,
    due: 0,
    weak: 0,
    mastered: 0,
    lapsed: 0,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Active review state
  const [answerDraft, setAnswerDraft] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [errorKind, setErrorKind] = useState<LearningErrorKind>("");
  const [submittingRating, setSubmittingRating] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<{
    item: LearningItem;
    rating: LearningRating;
    prereqs: LearningPrerequisiteHint[];
  } | null>(null);

  // Create form state
  const [conceptTitle, setConceptTitle] = useState("");
  const [promptText, setPromptText] = useState("");
  const [keyPointsRaw, setKeyPointsRaw] = useState("");
  const [itemKind, setItemKind] = useState<LearningItemKind>("recall");
  const [deadlineAt, setDeadlineAt] = useState("");
  const [creating, setCreating] = useState(false);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listLearningItems({
        ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
        limit: 60,
      });
      setItems(data.items);
      setStats(data.stats);
      onStatsChange?.(data.stats);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load review queue.");
    } finally {
      setLoading(false);
    }
  }, [activeWorkspaceId, onStatsChange]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const dueItems = items.filter((item) => item.isDue);
  const activeItem = dueItems[0] ?? null;

  const handleCreate = async () => {
    if (!activeNoteId || !conceptTitle.trim() || !promptText.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      const points = keyPointsRaw
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      await createLearningItem({
        ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
        noteId: activeNoteId,
        conceptTitle: conceptTitle.trim(),
        promptText: promptText.trim(),
        expectedKeyPoints: points,
        itemKind,
        ...(deadlineAt ? { deadlineAt } : {}),
      });
      setConceptTitle("");
      setPromptText("");
      setKeyPointsRaw("");
      setDeadlineAt("");
      setShowCreate(false);
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create review card.");
    } finally {
      setCreating(false);
    }
  };

  const handleRate = async (rating: LearningRating) => {
    if (!activeItem || submittingRating) return;
    setSubmittingRating(true);
    setError(null);
    try {
      const res = await submitLearningReview(activeItem.id, {
        rating,
        ...(rating <= 2 && errorKind ? { errorKind } : {}),
        ...(answerDraft.trim() ? { learnerResponse: answerDraft.trim() } : {}),
      });
      setLastOutcome({
        item: res.item,
        rating,
        prereqs: res.recommendedPrereqs ?? [],
      });
      setAnswerDraft("");
      setRevealed(false);
      setErrorKind("");
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit review rating.");
    } finally {
      setSubmittingRating(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await deleteLearningItem(id);
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete review card.");
    }
  };

  return (
    <div className="flex max-h-96 shrink-0 flex-col gap-2 border-b border-line bg-surface px-3 py-2.5">
      {/* Header stats + Add toggle */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-2xs text-muted">
          <span className="font-medium text-ink">Study Queue</span>
          <span className="tabular-nums">
            {stats.due} due · {stats.weak} weak · {stats.mastered} mastered
          </span>
        </div>
        <Button
          type="button"
          size="xs"
          variant={showCreate ? "secondary" : "ghost"}
          onClick={() => setShowCreate((v) => !v)}
        >
          <Plus size={11} />
          <span>New card</span>
        </Button>
      </div>

      {error && <p className="text-2xs text-danger">{error}</p>}

      {/* Create form */}
      {showCreate && (
        <div className="flex flex-col gap-1.5 rounded-md border border-line bg-tint/25 p-2">
          {!activeNoteId ? (
            <p className="text-2xs text-muted">
              Select or open a Card first to link a new FSRS review item to it.
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-2xs text-muted">
                <span className="truncate">
                  Source Card: <strong className="text-ink">{activeNoteTitle || activeNoteId}</strong>
                </span>
                <select
                  aria-label="Review item kind"
                  value={itemKind}
                  onChange={(e) => setItemKind(e.target.value as LearningItemKind)}
                  className="rounded border border-line bg-surface px-1.5 py-0.5 text-2xs text-ink focus:outline-none"
                >
                  <option value="recall">Active Recall</option>
                  <option value="feynman">Feynman Check</option>
                  <option value="compare">Compare</option>
                  <option value="apply">Apply</option>
                </select>
              </div>
              <input
                type="text"
                value={conceptTitle}
                onChange={(e) => setConceptTitle(e.target.value)}
                placeholder="Concept title (e.g. SQLite WAL Single-Writer)…"
                className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-muted focus:outline-none"
              />
              <textarea
                rows={2}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                placeholder="Active-recall question or Feynman prompt…"
                className="resize-none rounded border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-muted focus:outline-none"
              />
              <textarea
                rows={2}
                value={keyPointsRaw}
                onChange={(e) => setKeyPointsRaw(e.target.value)}
                placeholder="Expected key points (one per line, optional)…"
                className="resize-none rounded border border-line bg-surface px-2 py-1 text-xs text-ink placeholder:text-muted focus:outline-none"
              />
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-2xs text-muted">
                  <span>Deadline:</span>
                  <input
                    type="date"
                    value={deadlineAt}
                    onChange={(e) => setDeadlineAt(e.target.value)}
                    className="rounded border border-line bg-surface px-1.5 py-0.5 text-2xs text-ink focus:outline-none"
                  />
                </label>
                <Button
                  type="button"
                  size="xs"
                  disabled={!conceptTitle.trim() || !promptText.trim() || creating}
                  onClick={() => void handleCreate()}
                >
                  <span>Save card</span>
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Post-Again Socratic coach / prerequisite banner */}
      {lastOutcome && lastOutcome.rating === 1 && (
        <div className="flex flex-col gap-1.5 rounded-md border border-warning/40 bg-tint/40 p-2 text-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink">
              Scheduled retry for &ldquo;{lastOutcome.item.conceptTitle}&rdquo;
            </span>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => onCoachWithMentor(lastOutcome.item, lastOutcome.prereqs)}
            >
              <Sparkles size={11} />
              <span>Coach me</span>
            </Button>
          </div>
          {lastOutcome.prereqs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-muted">
              <span>Prerequisites:</span>
              {lastOutcome.prereqs.map((p) => (
                <button
                  key={p.noteId}
                  type="button"
                  onClick={() => onOpenNote(p.noteId)}
                  className="inline-flex items-center gap-0.5 rounded border border-line bg-surface px-1.5 py-0.5 text-ink hover:border-accent/40"
                >
                  <span>{p.title}</span>
                  <ArrowUpRight size={10} />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main queue body */}
      <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar">
        {loading ? (
          <p className="px-1 py-2 text-2xs text-muted">Loading review queue…</p>
        ) : activeItem ? (
          <div className="flex flex-col gap-2 rounded-md border border-line bg-tint/20 p-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-ink">{activeItem.conceptTitle}</span>
                  <span className="rounded bg-tint px-1 py-0.5 text-2xs capitalize text-muted">
                    {activeItem.itemKind}
                  </span>
                  <span className="rounded bg-tint px-1 py-0.5 text-2xs capitalize text-muted">
                    {activeItem.state}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenNote(activeItem.noteId, activeItem.blockId || undefined)}
                  className="mt-0.5 inline-flex items-center gap-1 text-2xs text-accent hover:underline"
                >
                  <BookOpen size={10} />
                  <span className="truncate">{activeItem.noteTitle || "Open source Card"}</span>
                </button>
              </div>
              <IconButton
                type="button"
                size="xs"
                aria-label="Delete review card"
                onClick={() => void handleDelete(activeItem.id)}
              >
                <Trash2 size={11} />
              </IconButton>
            </div>

            <p className="text-xs text-ink">{activeItem.promptText}</p>

            <textarea
              rows={2}
              value={answerDraft}
              onChange={(e) => setAnswerDraft(e.target.value)}
              placeholder="Write your active recall answer from memory…"
              className="resize-none rounded border border-line bg-surface px-2 py-1.5 text-xs text-ink placeholder:text-muted focus:outline-none"
            />

            {!revealed ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => setRevealed(true)}
                  >
                    <Eye size={11} />
                    <span>Check & rate</span>
                  </Button>
                  {onCheckWithAI && answerDraft.trim().length > 0 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setRevealed(true);
                        onCheckWithAI(activeItem, answerDraft.trim());
                      }}
                    >
                      <Sparkles size={11} />
                      <span>Check with AI</span>
                    </Button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => onCoachWithMentor(activeItem, [])}
                  className="inline-flex items-center gap-1 text-2xs text-muted hover:text-accent"
                >
                  <Sparkles size={10} />
                  <span>Ask Mentor for hint</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 border-t border-line/70 pt-2">
                {activeItem.expectedKeyPoints.length > 0 && (
                  <div className="rounded bg-surface px-2 py-1.5 text-2xs text-ink">
                    <p className="mb-1 font-medium text-muted">Expected key points:</p>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {activeItem.expectedKeyPoints.map((pt, idx) => (
                        <li key={idx}>{pt}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 text-2xs">
                  <span className="text-muted">If missed, classify gap:</span>
                  <select
                    aria-label="Error classification"
                    value={errorKind}
                    onChange={(e) => setErrorKind(e.target.value as LearningErrorKind)}
                    className="rounded border border-line bg-surface px-1.5 py-0.5 text-2xs text-ink focus:outline-none"
                  >
                    <option value="">None / recalled</option>
                    <option value="retrieval_slip">Retrieval slip</option>
                    <option value="conceptual_gap">Conceptual gap</option>
                    <option value="application_gap">Application gap</option>
                    <option value="careless">Careless slip</option>
                  </select>
                </div>

                <div className="grid grid-cols-4 gap-1">
                  {RATING_BUTTONS.map((btn) => (
                    <button
                      key={btn.rating}
                      type="button"
                      disabled={submittingRating}
                      onClick={() => void handleRate(btn.rating)}
                      className={cn(
                        "flex flex-col items-center rounded border px-1.5 py-1 text-2xs font-medium transition-colors",
                        btn.rating === 1
                          ? "border-danger/40 bg-surface text-danger hover:bg-tint"
                          : btn.rating === 4
                            ? "border-success/40 bg-surface text-success hover:bg-tint"
                            : "border-line bg-surface text-ink hover:border-accent/40 hover:bg-tint",
                      )}
                    >
                      <span>{btn.label}</span>
                      <span className="font-normal text-muted">{btn.hint}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="px-1 py-2 text-2xs text-muted">
            {stats.total === 0
              ? "No study cards yet. Click \"New card\" to add an active-recall or Feynman prompt linked to a Card."
              : "All caught up! No cards are due for review right now."}
          </p>
        )}
      </div>
    </div>
  );
}
