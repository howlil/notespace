import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Sparkles,
  Square,
} from "lucide-react";
import type { EvidenceChunk } from "../../../platform/api/ai-api";
import { Button, cn } from "../../../shared/ui";
import {
  computeTraceProgressPercent,
  dedupeLiveEvidenceSources,
  extractRecentThoughtPreview,
  formatPhaseDurationMs,
  getActiveStepLabel,
  summarizeRunTrace,
  type AIActivityStep,
  type AIRunTrace,
} from "../model/ai-activity";

export type AIRecoveryAction = {
  id: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
};

type Props = {
  trace: AIRunTrace;
  variant: "live" | "settled";
  onStop?: () => void;
  onOpenEvidenceChunk?: (ev: EvidenceChunk) => void;
  recoveryActions?: readonly AIRecoveryAction[];
};

/**
 * Isolated 100ms elapsed timer leaf so ticking never re-renders DockedAIPanelView or message cards.
 */
function LiveElapsedTimer({ startedAtMs }: { startedAtMs: number }) {
  const [elapsedMs, setElapsedMs] = useState(() => Math.max(0, Date.now() - startedAtMs));

  useEffect(() => {
    const tick = () => setElapsedMs(Math.max(0, Date.now() - startedAtMs));
    tick();
    const id = window.setInterval(tick, 100);
    return () => window.clearInterval(id);
  }, [startedAtMs]);

  return (
    <span className="shrink-0 tabular-nums text-xs text-muted">
      {formatPhaseDurationMs(elapsedMs)}
    </span>
  );
}

function StepNodeIcon({ status }: { status: AIActivityStep["status"] }) {
  if (status === "active") {
    return (
      <span className="flex size-3.5 items-center justify-center rounded-full border border-accent/40 bg-accent/15">
        <span
          className="size-1.5 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
          aria-hidden="true"
        />
      </span>
    );
  }
  if (status === "done") {
    return (
      <span className="flex size-3.5 items-center justify-center rounded-full bg-success/15 text-success">
        <Check size={9} strokeWidth={2.5} aria-hidden="true" />
      </span>
    );
  }
  if (status === "warning") {
    return (
      <span className="flex size-3.5 items-center justify-center rounded-full bg-warning/15 text-warning">
        <AlertCircle size={10} aria-hidden="true" />
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="flex size-3.5 items-center justify-center rounded-full bg-danger/15 text-danger">
        <AlertCircle size={10} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="flex size-3.5 items-center justify-center">
      <span className="size-1.5 rounded-full bg-line" aria-hidden="true" />
    </span>
  );
}

function formatTokenCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function shouldAutoExpandSettled(trace: AIRunTrace): boolean {
  if (trace.status === "failed") return true;
  if (trace.retrievalStats?.retrievalStrategy === "pdf_not_indexed") return true;
  if (trace.scopeMode !== "general" && trace.evidence.length === 0) return true;
  return false;
}

export function AIActivityTrace({
  trace,
  variant,
  onStop,
  onOpenEvidenceChunk,
  recoveryActions,
}: Props) {
  const [expanded, setExpanded] = useState(() =>
    variant === "settled" ? shouldAutoExpandSettled(trace) : false,
  );
  const [reasoningExpanded, setReasoningExpanded] = useState(false);
  const [showAllSources, setShowAllSources] = useState(false);

  const sourceChips = useMemo(
    () => dedupeLiveEvidenceSources(trace.evidence),
    [trace.evidence],
  );
  const visibleSteps = useMemo(() => {
    // Keep trace clean: omit trivial "preparing" step once later steps exist unless it rewrote the query.
    if (trace.steps.length <= 1) return trace.steps;
    return trace.steps.filter(
      (s) => s.id !== "preparing" || Boolean(s.meta?.effectiveQuery) || s.status === "active",
    );
  }, [trace.steps]);

  const thoughtPreview = useMemo(
    () => (trace.reasoningText ? extractRecentThoughtPreview(trace.reasoningText, 240) : ""),
    [trace.reasoningText],
  );

  const visibleChips = showAllSources ? sourceChips : sourceChips.slice(0, 4);
  const hiddenChipCount = Math.max(0, sourceChips.length - visibleChips.length);

  const renderSourceChips = () => {
    if (sourceChips.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {visibleChips.map((chip) => {
          const isAttachment = chip.chunk.sourceKind === "attachment";
          return (
            <button
              key={chip.key}
              type="button"
              disabled={isAttachment || !onOpenEvidenceChunk}
              onClick={() => !isAttachment && onOpenEvidenceChunk?.(chip.chunk)}
              title={chip.label}
              className={cn(
                "inline-flex max-w-[170px] items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-2xs text-ink transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-accent",
                !isAttachment && onOpenEvidenceChunk
                  ? "hover:border-accent/40 hover:bg-tint"
                  : "cursor-default text-muted",
              )}
            >
              <FileText size={10} className="shrink-0 text-muted" aria-hidden="true" />
              <span className="truncate">{chip.label}</span>
            </button>
          );
        })}
        {hiddenChipCount > 0 && (
          <button
            type="button"
            onClick={() => setShowAllSources(true)}
            className="rounded border border-line bg-surface px-1.5 py-0.5 text-2xs font-medium text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            +{hiddenChipCount}
          </button>
        )}
      </div>
    );
  };

  const renderStepTimeline = (steps: readonly AIActivityStep[]) => (
    <div className="flex flex-col">
      {steps.map((step, index) => {
        const isLast = index === steps.length - 1;
        return (
          <div key={step.id} className="flex items-stretch gap-2 text-xs leading-snug">
            <div className="flex w-3.5 shrink-0 flex-col items-center">
              <div className="pt-0.5">
                <StepNodeIcon status={step.status} />
              </div>
              {!isLast && (
                <span className="my-0.5 w-px flex-1 bg-line" aria-hidden="true" />
              )}
            </div>
            <div className={cn("flex min-w-0 flex-1 items-start justify-between gap-2", !isLast && "pb-1.5")}>
              <div className="min-w-0">
                <div
                  className={cn(
                    "truncate",
                    step.status === "active"
                      ? "font-medium text-ink"
                      : step.status === "warning"
                        ? "font-medium text-warning"
                        : step.status === "error"
                          ? "font-medium text-danger"
                          : "text-ink/85",
                  )}
                >
                  {step.label}
                </div>
                {step.detail && (
                  <div className="truncate text-2xs text-muted">{step.detail}</div>
                )}
              </div>
              {step.status === "active" ? (
                <LiveElapsedTimer startedAtMs={step.startedAtMs} />
              ) : step.durationMs !== undefined && step.durationMs > 0 ? (
                <span className="shrink-0 tabular-nums text-2xs text-muted">
                  {formatPhaseDurationMs(step.durationMs)}
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderUsageFooter = () => {
    const parts: string[] = [];
    if (trace.ttftMs && trace.ttftMs > 0) {
      parts.push(`TTFT ${formatPhaseDurationMs(trace.ttftMs)}`);
    }
    if (trace.usage?.inputTokens) {
      const cached =
        trace.usage.cachedInputTokens && trace.usage.cachedInputTokens > 0
          ? ` (${formatTokenCount(trace.usage.cachedInputTokens)} cached)`
          : "";
      parts.push(`${formatTokenCount(trace.usage.inputTokens)} in${cached}`);
    }
    if (trace.usage?.outputTokens) {
      parts.push(`${formatTokenCount(trace.usage.outputTokens)} out`);
    }
    if (parts.length === 0) return null;
    return (
      <div className="border-t border-line/70 pt-1.5 text-2xs tabular-nums text-muted">
        {parts.join(" · ")}
      </div>
    );
  };

  if (variant === "live") {
    const activeLabel = getActiveStepLabel(trace);
    const progressPct = computeTraceProgressPercent(trace);
    return (
      <section
        aria-label="AI activity"
        aria-live="polite"
        className="flex flex-col gap-2 rounded-lg border border-line bg-tint/45 px-2.5 py-2 text-xs"
      >
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span className="truncate font-medium text-ink">{activeLabel}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <LiveElapsedTimer startedAtMs={trace.startedAtMs} />
              {onStop && (
                <Button type="button" size="xs" variant="ghost" onClick={onStop}>
                  <Square size={10} aria-hidden="true" />
                  <span>Stop</span>
                </Button>
              )}
            </div>
          </div>
          <div className="h-0.5 w-full overflow-hidden rounded-full bg-line/70" aria-hidden="true">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {visibleSteps.length > 0 && (
          <div className="pt-0.5">
            {renderStepTimeline(visibleSteps)}
          </div>
        )}

        {renderSourceChips()}

        {thoughtPreview && (
          <div className="flex flex-col gap-1 rounded-md border border-line bg-surface px-2 py-1.5">
            <div className="flex items-center justify-between gap-2 text-2xs text-muted">
              <span className="inline-flex items-center gap-1 font-medium text-ink">
                <Sparkles size={10} className="text-accent" aria-hidden="true" />
                <span>Thinking</span>
              </span>
              {trace.reasoningText.length > 240 && (
                <button
                  type="button"
                  onClick={() => setReasoningExpanded((v) => !v)}
                  className="text-2xs text-muted transition-colors hover:text-ink"
                >
                  {reasoningExpanded ? "Compact" : "Expand"}
                </button>
              )}
            </div>
            <p
              className={cn(
                "m-0 whitespace-pre-wrap break-words text-2xs leading-relaxed text-muted",
                reasoningExpanded ? "max-h-40 overflow-y-auto no-scrollbar" : "line-clamp-3",
              )}
            >
              {reasoningExpanded ? trace.reasoningText : thoughtPreview}
            </p>
          </div>
        )}
      </section>
    );
  }

  // Settled (completed / stopped / failed) — outcome-first collapsed audit pill (auto-expanded on warnings/0-match)
  const summary = summarizeRunTrace(trace);
  const hasWarning =
    trace.status === "stopped"
    || trace.status === "failed"
    || trace.steps.some((s) => s.status === "warning" || s.status === "error")
    || Boolean(trace.droppedClaims && trace.droppedClaims > 0)
    || (trace.scopeMode !== "general" && trace.evidence.length === 0);

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className={cn(
          "inline-flex max-w-full items-center gap-1 self-start rounded-md px-1.5 py-0.5 text-xs transition-colors duration-100 hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-accent",
          hasWarning ? "text-ink" : "text-muted",
        )}
      >
        {expanded ? (
          <ChevronDown size={12} className="shrink-0 text-muted" aria-hidden="true" />
        ) : (
          <ChevronRight size={12} className="shrink-0 text-muted" aria-hidden="true" />
        )}
        {hasWarning ? (
          <AlertCircle
            size={11}
            className={cn("shrink-0", trace.status === "failed" ? "text-danger" : "text-warning")}
            aria-hidden="true"
          />
        ) : (
          <Check size={11} className="shrink-0 text-success" aria-hidden="true" />
        )}
        <span className="truncate tabular-nums">{summary}</span>
      </button>

      {expanded && (
        <div
          className={cn(
            "flex flex-col gap-2 rounded-lg border px-2.5 py-2 text-xs",
            trace.status === "failed"
              ? "border-danger/35 bg-danger/5"
              : hasWarning
                ? "border-warning/35 bg-warning/5"
                : "border-line bg-tint/45",
          )}
        >
          {renderStepTimeline(visibleSteps)}
          {renderSourceChips()}

          {recoveryActions && recoveryActions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-line/70 pt-1.5">
              {recoveryActions.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  disabled={act.disabled}
                  onClick={act.onClick}
                  className="inline-flex items-center rounded-md border border-line bg-surface px-2 py-0.5 text-2xs font-medium text-ink transition-colors hover:border-accent/40 hover:bg-tint disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}

          {trace.reasoningText && (
            <div className="flex flex-col gap-1 border-t border-line/70 pt-1.5">
              <button
                type="button"
                aria-expanded={reasoningExpanded}
                onClick={() => setReasoningExpanded((v) => !v)}
                className="inline-flex items-center gap-1 self-start text-2xs font-medium text-muted transition-colors hover:text-ink"
              >
                {reasoningExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>
                  Reasoning notes ({trace.reasoningText.length} chars
                  {trace.reasoningTruncated ? ", truncated" : ""})
                </span>
              </button>
              {reasoningExpanded && (
                <p className="m-0 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface px-2 py-1.5 text-2xs leading-relaxed text-muted no-scrollbar">
                  {trace.reasoningText}
                </p>
              )}
            </div>
          )}

          {renderUsageFooter()}
        </div>
      )}
    </div>
  );
}
