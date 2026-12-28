import { useMemo, useState } from "react";
import {
  AlertCircle,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitFork,
  GraduationCap,
  LayoutGrid,
  RotateCcw,
} from "lucide-react";
import type {
  AICitation,
  AILearningMode,
  AIMessage,
  EvidenceChunk,
} from "../../../platform/api/ai-api";
import { cn } from "../../../shared/ui";
import { formatCitationTimestamp } from "../model/ai-card-doc";
import { LEARNING_FOLLOWUP_CHIPS } from "../model/ai-learning-modes";
import { extractQuizCardsFromText, type ExtractedQuizCard } from "../model/ai-quiz-extract";
import { formatUniqueSourceTitlesPreview, type AIRunTrace } from "../model/ai-activity";
import { AIActivityTrace, type AIRecoveryAction } from "./AIActivityTrace";
import { AIMarkdownContent } from "./AIMarkdownContent";

export type AIMessageTiming = {
  generateMs: number;
  ttftMs?: number;
};

type Props = {
  message: AIMessage;
  isLatest: boolean;
  retrievedList: EvidenceChunk[];
  timing?: AIMessageTiming;
  trace?: AIRunTrace;
  recoveryActions?: readonly AIRecoveryAction[];
  saving: boolean;
  savedFeedback?: "card" | "whiteboard" | null;
  fsrsAddedCount?: number;
  disabledActions: boolean;
  canRetry: boolean;
  canPlaceOnWhiteboard: boolean;
  onOpenCitation: (cit: AICitation) => void;
  onOpenMemory?: () => void;
  onOpenEvidenceChunk: (ev: EvidenceChunk) => void;
  onSaveAsCard: (placeOnWhiteboard: boolean) => void;
  onAddQuizToFSRS?: (cards: ExtractedQuizCard[]) => void;
  onRetry: () => void;
  onFork: () => void;
  onFollowupChip: (mode: AILearningMode, prompt: string) => void;
};

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function AIMessageCard({
  message,
  isLatest,
  retrievedList,
  timing,
  trace,
  recoveryActions,
  saving,
  savedFeedback,
  fsrsAddedCount,
  disabledActions,
  canRetry,
  canPlaceOnWhiteboard,
  onOpenCitation,
  onOpenMemory,
  onOpenEvidenceChunk,
  onSaveAsCard,
  onAddQuizToFSRS,
  onRetry,
  onFork,
  onFollowupChip,
}: Props) {
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const quizCards = useMemo(
    () => extractQuizCardsFromText(message.contentText ?? ""),
    [message.contentText],
  );

  const citationByLabel = new Map(
    message.citations.map((c) => [c.evidenceLabel.toUpperCase(), c]),
  );

  const handleCopy = () => {
    const text = message.contentText?.trim();
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const hasClaims = Boolean(message.structured?.claims && message.structured.claims.length > 0);
  const hasGeneral = Boolean(
    message.structured?.generalClaims && message.structured.generalClaims.length > 0,
  );
  const hasMissing = Boolean(
    message.structured?.missingInformation && message.structured.missingInformation.length > 0,
  );
  const hasSources = message.citations.length > 0 || retrievedList.length > 0;
  const sourceTitlesPreview = formatUniqueSourceTitlesPreview(message.citations, 2);

  return (
    <article className="group flex flex-col gap-2 py-1 text-nav text-ink">
      {/* Collapsed per-turn activity audit pill */}
      {trace && (
        <AIActivityTrace
          variant="settled"
          trace={trace}
          onOpenEvidenceChunk={onOpenEvidenceChunk}
          recoveryActions={recoveryActions}
        />
      )}

      {/* Grounded claims rendered as borderless flowing prose */}
      {hasClaims && (
        <div className="flex flex-col gap-2">
          {message.structured.claims.map((claim, cIdx) => {
            const isMultiline = claim.text.includes("\n") || claim.text.includes("```") || claim.text.includes("$$");
            return (
              <div key={cIdx} className="leading-[1.6] text-ink">
                <AIMarkdownContent text={claim.text} inline={!isMultiline} />
                {claim.evidence.length > 0 && (
                  <span className={cn(isMultiline ? "mt-1 inline-flex flex-wrap gap-1" : "ml-1 inline-flex flex-wrap gap-1 align-baseline")}>
                    {claim.evidence.map((label) => {
                      const cit = citationByLabel.get(label.toUpperCase());
                      const locParts = [
                        cit?.title || cit?.sourceKind || label,
                        cit?.pageNumber ? `p.${cit.pageNumber}` : "",
                        cit?.startSeconds ? formatCitationTimestamp(cit.startSeconds) : "",
                        cit?.isTrashed ? "(trashed)" : cit?.isStale ? "(edited)" : "",
                      ].filter(Boolean);
                      const isAttachment = cit?.sourceKind === "attachment" || /^IMG\d+$/i.test(label);
                      const isMemory = cit?.sourceKind === "memory" || /^M\d+$/i.test(label);
                      const shortNum = isAttachment || isMemory
                        ? label.toUpperCase()
                        : label.replace(/^E/i, "");
                      return (
                        <button
                          key={label}
                          type="button"
                          disabled={isAttachment}
                          onClick={() => {
                            if (isMemory) {
                              onOpenMemory?.();
                              return;
                            }
                            if (cit && !isAttachment) {
                              onOpenCitation(cit);
                            }
                          }}
                          title={isMemory ? `${locParts.join(" · ")} (open AI Memory)` : locParts.join(" · ")}
                          className={cn(
                            "inline-flex h-4 min-w-[18px] items-center justify-center rounded px-1 text-xs font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
                            isMemory
                              ? "border border-line bg-surface text-ink hover:border-accent/40 hover:bg-tint"
                              : cit?.isStale || isAttachment
                                ? "bg-tint text-muted"
                                : "bg-tint text-accent hover:bg-accent/15",
                          )}
                        >
                          {shortNum}
                        </button>
                      );
                    })}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* General / supplementary knowledge (labeled cleanly only when mixed with grounded claims) */}
      {hasGeneral && (
        <div
          className={cn(
            "flex flex-col gap-2",
            hasClaims && "mt-1 border-l-2 border-line pl-3",
          )}
        >
          {hasClaims && (
            <span className="text-xs font-medium text-muted">
              Additional context (beyond your notes)
            </span>
          )}
          {message.structured.generalClaims?.map((gc, gIdx) => (
            <AIMarkdownContent key={gIdx} text={gc.text} />
          ))}
        </div>
      )}

      {/* Missing information / abstention note */}
      {hasMissing && (
        <div className="flex items-start gap-2 rounded-lg border border-line bg-tint/70 px-2.5 py-2 text-xs text-muted">
          <AlertCircle size={14} className="mt-0.5 shrink-0 text-muted" />
          <div className="flex flex-col gap-1 leading-relaxed">
            {message.structured.missingInformation?.map((gap, mIdx) => (
              <p key={mIdx}>{gap}</p>
            ))}
          </div>
        </div>
      )}

      {/* Collapsible Sources pill */}
      {hasSources && (
        <div className="pt-0.5">
          <button
            type="button"
            onClick={() => setSourcesOpen((v) => !v)}
            className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1 text-xs text-muted transition-colors duration-100 hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            {sourcesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span className="font-medium text-ink">
              Sources ({message.citations.length > 0 ? message.citations.length : retrievedList.length})
            </span>
            {sourceTitlesPreview && (
              <span className="truncate text-muted">· {sourceTitlesPreview}</span>
            )}
          </button>

          {sourcesOpen && (
            <div className="mt-1.5 flex flex-col gap-1 rounded-lg border border-line bg-tint/50 p-2">
              {message.citations.map((cit) => {
                const isMem = cit.sourceKind === "memory" || /^M\d+$/i.test(cit.evidenceLabel);
                return (
                  <button
                    key={cit.id}
                    type="button"
                    onClick={() => (isMem ? onOpenMemory?.() : onOpenCitation(cit))}
                    className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs text-ink transition-colors hover:bg-surface"
                  >
                    <span className="truncate">
                      <span className={cn("font-medium", isMem ? "text-ink" : "text-accent")}>
                        [{isMem ? cit.evidenceLabel.toUpperCase() : cit.evidenceLabel.replace(/^E/i, "")}]
                      </span>{" "}
                      {cit.title || cit.sourceKind}
                      {cit.pageNumber ? ` · p.${cit.pageNumber}` : ""}
                      {cit.startSeconds ? ` · ${formatCitationTimestamp(cit.startSeconds)}` : ""}
                    </span>
                    {cit.isTrashed ? (
                      <span className="shrink-0 text-xs text-muted">Trashed</span>
                    ) : cit.isStale ? (
                      <span className="shrink-0 text-xs text-muted">Edited</span>
                    ) : isMem ? (
                      <span className="shrink-0 text-xs text-muted">Memory</span>
                    ) : null}
                  </button>
                );
              })}
              {message.citations.length === 0 && retrievedList.map((ev) => (
                <button
                  key={ev.chunkId}
                  type="button"
                  onClick={() => onOpenEvidenceChunk(ev)}
                  className="rounded-md px-2 py-1 text-left text-xs hover:bg-surface"
                >
                  <div className="font-medium text-ink">
                    {ev.title || ev.sourceKind}
                    {ev.pageNumber ? ` · p.${ev.pageNumber}` : ""}
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-muted">{ev.content}</p>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Lightweight bottom action bar (always visible on latest answer, hover-revealed on older turns) */}
      <div
        className={cn(
          "flex flex-wrap items-center gap-1 pt-0.5 text-xs text-muted transition-opacity duration-100",
          !isLatest && "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
        )}
      >
        <button
          type="button"
          onClick={handleCopy}
          title={copied ? "Copied" : "Copy answer"}
          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>

        {canRetry && (
          <button
            type="button"
            disabled={disabledActions}
            onClick={onRetry}
            title="Regenerate answer"
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-tint hover:text-ink disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent"
          >
            <RotateCcw size={12} />
            <span>Retry</span>
          </button>
        )}

        {canPlaceOnWhiteboard && (
          <button
            type="button"
            disabled={saving}
            onClick={() => onSaveAsCard(true)}
            title="Create Card from this answer and place it on the active Whiteboard"
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-tint hover:text-ink disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent"
          >
            {savedFeedback === "whiteboard" ? <Check size={12} className="text-success" /> : <LayoutGrid size={12} />}
            <span>{savedFeedback === "whiteboard" ? "Added" : "Add to Board"}</span>
          </button>
        )}

        {quizCards.length > 0 && onAddQuizToFSRS && (
          <button
            type="button"
            disabled={saving || Boolean(fsrsAddedCount)}
            onClick={() => onAddQuizToFSRS(quizCards)}
            title={`Save ${quizCards.length} quiz question${quizCards.length === 1 ? "" : "s"} to FSRS spaced-repetition queue`}
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-tint hover:text-ink disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-accent"
          >
            {fsrsAddedCount ? <Check size={12} className="text-success" /> : <GraduationCap size={12} />}
            <span>
              {fsrsAddedCount ? `Added ${fsrsAddedCount} to FSRS` : `Add ${quizCards.length} to FSRS`}
            </span>
          </button>
        )}

        <button
          type="button"
          disabled={saving}
          onClick={() => onSaveAsCard(false)}
          title="Save as a Card in your library"
          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-tint hover:text-ink disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent"
        >
          {savedFeedback === "card" ? <Check size={12} className="text-success" /> : <BookmarkPlus size={12} />}
          <span>{saving ? "Saving…" : savedFeedback === "card" ? "Saved" : "Save Card"}</span>
        </button>

        <button
          type="button"
          disabled={disabledActions}
          onClick={onFork}
          title="Fork conversation from here"
          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted hover:bg-tint hover:text-ink disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <GitFork size={12} />
        </button>

        {timing && timing.generateMs > 0 && (
          <span
            className="ml-auto tabular-nums text-xs text-muted"
            title={
              timing.ttftMs
                ? `First token: ${formatDurationMs(timing.ttftMs)} · Total: ${formatDurationMs(timing.generateMs)}`
                : `Total time: ${formatDurationMs(timing.generateMs)}`
            }
          >
            {formatDurationMs(timing.generateMs)}
          </span>
        )}
      </div>

      {/* One-click Learning Follow-up Chips on latest completed answer (matching Otto) */}
      {isLatest && !disabledActions && (hasClaims || hasGeneral) && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {LEARNING_FOLLOWUP_CHIPS.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => onFollowupChip(chip.mode, chip.prompt)}
              className="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-muted transition-colors duration-100 hover:border-accent/40 hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}
