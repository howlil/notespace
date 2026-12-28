import type {
  AIActivityStepEvent,
  AIActivityStepMeta,
  AIAskStage,
  AIRunPhase,
  AIStepStatus,
  AIUsageSnapshot,
  EvidenceChunk,
  RetrievalScopeMode,
  RetrieveStats,
} from "../../../platform/api/ai-api";

export const MAX_TRACE_REASONING_CHARS = 12_000;

export type AIActivityStep = {
  id: string;
  phase: AIRunPhase;
  label: string;
  detail?: string;
  status: AIStepStatus;
  startedAtMs: number;
  finishedAtMs?: number;
  durationMs?: number;
  meta?: AIActivityStepMeta;
};

export type AIRunTrace = {
  runId: string;
  scopeMode: RetrievalScopeMode;
  status: "running" | "completed" | "stopped" | "failed";
  currentPhase: AIRunPhase | null;
  startedAtMs: number;
  finishedAtMs?: number;
  ttftMs?: number;
  steps: AIActivityStep[];
  reasoningText: string;
  reasoningTruncated?: boolean;
  evidence: EvidenceChunk[];
  retrievalStats?: RetrieveStats;
  hasSufficientSignal?: boolean;
  usage?: AIUsageSnapshot;
  verifiedClaims?: number;
  droppedClaims?: number;
  error?: string;
};

export type AIRunTraceAction =
  | { type: "step"; step: AIActivityStepEvent; nowMs: number }
  | { type: "stage"; stage: AIAskStage; nowMs: number }
  | {
      type: "evidence";
      evidence: EvidenceChunk[];
      stats?: RetrieveStats;
      hasSufficientSignal?: boolean;
      nowMs: number;
    }
  | { type: "thought"; text: string; nowMs: number }
  | { type: "activity"; label: string; nowMs: number }
  | { type: "delta"; lengthDelta: number; nowMs: number }
  | { type: "usage"; usage: AIUsageSnapshot }
  | {
      type: "complete";
      nowMs: number;
      evidence?: EvidenceChunk[];
      retrievalStats?: RetrieveStats;
      ttftMs?: number;
      usage?: AIUsageSnapshot;
      verifiedClaims?: number;
      droppedClaims?: number;
      answerStatus?: string;
    }
  | { type: "stop"; nowMs: number }
  | { type: "fail"; error: string; nowMs: number };

let traceSeq = 0;

export function createInitialRunTrace(options: {
  scopeMode: RetrievalScopeMode;
  scopeDetail?: string;
  nowMs?: number;
}): AIRunTrace {
  const nowMs = options.nowMs ?? Date.now();
  traceSeq += 1;
  return {
    runId: `run-${nowMs}-${traceSeq}`,
    scopeMode: options.scopeMode,
    status: "running",
    currentPhase: "preparing",
    startedAtMs: nowMs,
    steps: [
      {
        id: "preparing",
        phase: "preparing",
        label: "Understanding question…",
        detail: options.scopeDetail,
        status: "active",
        startedAtMs: nowMs,
      },
    ],
    reasoningText: "",
    evidence: [],
  };
}

const SETTLED_LABEL_BY_PHASE: Partial<Record<AIRunPhase, string>> = {
  preparing: "Understood question",
  syncing: "Updated note index",
  retrieving: "Searched notes",
  reranking: "Selected top passages",
  connecting: "Generated response",
  reasoning: "Reasoned",
  drafting: "Drafted answer",
  verifying: "Verified citations",
  repairing: "Repaired format",
  critiquing: "Checked factual support",
};

const PRESENT_TO_PAST_LABELS: Record<string, string> = {
  "understanding question": "Understood question",
  "updating note index": "Updated note index",
  "searching your notes": "Searched notes",
  "ranking best passages": "Selected top passages",
  "thinking": "Generated response",
  "connecting to ai": "Connected to AI",
  "reasoning": "Reasoned",
  "writing grounded answer": "Drafted grounded answer",
  "writing response": "Drafted response",
  "verifying citations": "Verified citations",
  "fixing structured format": "Repaired format",
  "double-checking factual support": "Checked factual support",
};

export function normalizeSettledStepLabel(label: string, phase?: AIRunPhase): string {
  const trimmed = label.trim();
  if (!trimmed) {
    return (phase && SETTLED_LABEL_BY_PHASE[phase]) || "Completed";
  }
  const withoutEllipsis = trimmed.replace(/(?:\.\.\.|…)+$/g, "").trim();
  const mapped = PRESENT_TO_PAST_LABELS[withoutEllipsis.toLowerCase()];
  if (mapped) return mapped;
  return withoutEllipsis || (phase && SETTLED_LABEL_BY_PHASE[phase]) || trimmed;
}

function upsertStep(
  steps: readonly AIActivityStep[],
  incoming: {
    id: string;
    phase: AIRunPhase;
    status: AIStepStatus;
    label: string;
    detail?: string;
    durationMs?: number;
    meta?: AIActivityStepMeta;
  },
  nowMs: number,
): AIActivityStep[] {
  const idx = steps.findIndex((s) => s.id === incoming.id);
  const next = steps.map((s) => {
    // When a new active step arrives, automatically settle any earlier active step unless it's the same id.
    if (incoming.status === "active" && s.status === "active" && s.id !== incoming.id) {
      return {
        ...s,
        status: "done" as const,
        label: normalizeSettledStepLabel(s.label, s.phase),
        finishedAtMs: s.finishedAtMs ?? nowMs,
        durationMs: s.durationMs ?? Math.max(0, nowMs - s.startedAtMs),
      };
    }
    return s;
  });

  const resolvedLabel =
    incoming.status === "active"
      ? incoming.label
      : normalizeSettledStepLabel(incoming.label, incoming.phase);

  if (idx >= 0) {
    const prev = next[idx];
    const finishedAtMs = incoming.status === "active" ? undefined : (prev.finishedAtMs ?? nowMs);
    const computedDuration =
      incoming.durationMs !== undefined
        ? incoming.durationMs
        : finishedAtMs !== undefined
          ? Math.max(0, finishedAtMs - prev.startedAtMs)
          : prev.durationMs;
    next[idx] = {
      ...prev,
      phase: incoming.phase,
      status: incoming.status,
      label: resolvedLabel || prev.label,
      detail: incoming.detail !== undefined ? incoming.detail : prev.detail,
      finishedAtMs,
      durationMs: computedDuration,
      meta: incoming.meta ? { ...prev.meta, ...incoming.meta } : prev.meta,
    };
    return next;
  }

  const finishedAtMs = incoming.status === "active" ? undefined : nowMs;
  next.push({
    id: incoming.id,
    phase: incoming.phase,
    status: incoming.status,
    label: resolvedLabel,
    detail: incoming.detail,
    startedAtMs: incoming.durationMs ? Math.max(0, nowMs - incoming.durationMs) : nowMs,
    finishedAtMs,
    durationMs: incoming.durationMs,
    meta: incoming.meta,
  });
  return next;
}

function finalizeActiveSteps(
  steps: readonly AIActivityStep[],
  finalStatus: AIStepStatus,
  nowMs: number,
): AIActivityStep[] {
  return steps.map((s) => {
    if (s.status !== "active") {
      return {
        ...s,
        label: normalizeSettledStepLabel(s.label, s.phase),
      };
    }
    return {
      ...s,
      status: finalStatus,
      label: normalizeSettledStepLabel(s.label, s.phase),
      finishedAtMs: nowMs,
      durationMs: s.durationMs ?? Math.max(0, nowMs - s.startedAtMs),
    };
  });
}

export function reduceRunTrace(trace: AIRunTrace, action: AIRunTraceAction): AIRunTrace {
  switch (action.type) {
    case "step": {
      const steps = upsertStep(trace.steps, action.step, action.nowMs);
      const nextPhase = action.step.status === "active" ? action.step.phase : trace.currentPhase;
      const verifiedClaims =
        typeof action.step.meta?.verifiedClaims === "number"
          ? action.step.meta.verifiedClaims
          : trace.verifiedClaims;
      const droppedClaims =
        typeof action.step.meta?.droppedClaims === "number"
          ? action.step.meta.droppedClaims
          : trace.droppedClaims;
      return {
        ...trace,
        currentPhase: nextPhase,
        steps,
        verifiedClaims,
        droppedClaims,
      };
    }

    case "stage": {
      // Backwards-compatible fallback when a server only sends coarse stage events.
      if (action.stage === "retrieving" && !trace.steps.some((s) => s.phase === "retrieving")) {
        return {
          ...trace,
          currentPhase: "retrieving",
          steps: upsertStep(
            trace.steps,
            { id: "retrieving", phase: "retrieving", status: "active", label: "Searching your notes…" },
            action.nowMs,
          ),
        };
      }
      if (
        action.stage === "generating"
        && !trace.steps.some((s) => s.phase === "connecting" || s.phase === "reasoning" || s.phase === "drafting")
      ) {
        return {
          ...trace,
          currentPhase: "connecting",
          steps: upsertStep(
            trace.steps,
            { id: "connecting", phase: "connecting", status: "active", label: "Thinking…" },
            action.nowMs,
          ),
        };
      }
      if (action.stage === "verifying" && !trace.steps.some((s) => s.phase === "verifying" || s.phase === "abstained_pre_llm")) {
        return {
          ...trace,
          currentPhase: "verifying",
          steps: upsertStep(
            trace.steps,
            { id: "verifying", phase: "verifying", status: "active", label: "Verifying citations…" },
            action.nowMs,
          ),
        };
      }
      return trace;
    }

    case "evidence": {
      const strategy = action.stats?.retrievalStrategy;
      const strategyLabel = formatStrategyLabel(action.stats);
      const sourceCount = dedupeLiveEvidenceSources(action.evidence).length;
      const passageCount = action.evidence.length;
      const hasPdfOverview = action.evidence.some((ev) => ev.elementId === "pdf_overview");
      const detailParts: string[] = [];
      if (strategyLabel) detailParts.push(strategyLabel);
      if (passageCount > 0) {
        detailParts.push(
          sourceCount > 0
            ? `${passageCount} ${passageCount === 1 ? "passage" : "passages"} · ${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`
            : `${passageCount} ${passageCount === 1 ? "passage" : "passages"}`,
        );
      } else if (trace.scopeMode !== "general") {
        detailParts.push(
          strategy === "pdf_not_indexed"
            ? "PDF text is not indexed yet"
            : "0 matching passages",
        );
      }

      let steps = trace.steps;
      if (trace.scopeMode !== "general") {
        const retIdx = steps.findIndex((s) => s.id === "retrieving");
        if (retIdx >= 0) {
          let label: string;
          let status: AIStepStatus = "done";
          if (passageCount === 0) {
            status = "warning";
            label = strategy === "pdf_not_indexed"
              ? "PDF text not indexed yet"
              : "Searched notes (no matches)";
          } else if (strategy === "active_page") {
            const pg = action.evidence[0]?.pageNumber;
            label = pg && pg > 0 ? `Read page ${pg}` : "Read active page";
          } else if (hasPdfOverview) {
            const sectionCount = Math.max(0, passageCount - 1);
            label = sectionCount > 0
              ? `Read TOC + ${sectionCount} ${sectionCount === 1 ? "section" : "sections"}`
              : "Read document TOC";
          } else {
            label = `Read ${sourceCount || passageCount} ${(sourceCount || passageCount) === 1 ? "source" : "sources"}`;
          }

          steps = upsertStep(
            steps,
            {
              id: "retrieving",
              phase: "retrieving",
              status,
              label,
              detail: detailParts.join(" · "),
              durationMs: action.stats?.latencyMs ?? steps[retIdx].durationMs,
              meta: {
                strategy: action.stats?.retrievalStrategy,
                channels: action.stats?.activeChannels,
                candidateCount: action.stats?.candidateCount,
                effectiveQuery: action.stats?.effectiveQuery,
              },
            },
            action.nowMs,
          );
        }
      }

      return {
        ...trace,
        steps,
        evidence: action.evidence,
        retrievalStats: action.stats ?? trace.retrievalStats,
        hasSufficientSignal: action.hasSufficientSignal ?? trace.hasSufficientSignal,
      };
    }

    case "thought": {
      if (!action.text) return trace;
      let nextText = trace.reasoningText + action.text;
      let truncated = trace.reasoningTruncated;
      if (nextText.length > MAX_TRACE_REASONING_CHARS) {
        nextText = nextText.slice(nextText.length - MAX_TRACE_REASONING_CHARS);
        truncated = true;
      }
      const hasReasoningStep = trace.steps.some((s) => s.id === "reasoning");
      const steps = hasReasoningStep
        ? trace.steps
        : upsertStep(
            trace.steps,
            { id: "reasoning", phase: "reasoning", status: "active", label: "Reasoning…" },
            action.nowMs,
          );
      return {
        ...trace,
        currentPhase: "reasoning",
        steps,
        reasoningText: nextText,
        reasoningTruncated: truncated,
      };
    }

    case "activity": {
      const label = action.label.trim();
      if (!label) return trace;
      const lower = label.toLowerCase();
      if (lower.includes("repair")) {
        return {
          ...trace,
          currentPhase: "repairing",
          steps: upsertStep(
            trace.steps,
            { id: "repairing", phase: "repairing", status: "active", label },
            action.nowMs,
          ),
        };
      }
      if (lower.includes("entailment")) {
        return {
          ...trace,
          currentPhase: "critiquing",
          steps: upsertStep(
            trace.steps,
            { id: "critiquing", phase: "critiquing", status: "active", label },
            action.nowMs,
          ),
        };
      }
      return trace;
    }

    case "delta": {
      if (action.lengthDelta <= 0) return trace;
      const ttftMs = trace.ttftMs ?? Math.max(1, action.nowMs - trace.startedAtMs);
      const hasDrafting = trace.steps.some((s) => s.id === "drafting");
      const steps = hasDrafting
        ? trace.steps
        : upsertStep(
            trace.steps,
            {
              id: "drafting",
              phase: "drafting",
              status: "active",
              label:
                trace.scopeMode === "general"
                  ? "Writing response…"
                  : "Writing grounded answer…",
            },
            action.nowMs,
          );
      return {
        ...trace,
        currentPhase: "drafting",
        ttftMs,
        steps,
      };
    }

    case "usage":
      return {
        ...trace,
        usage: action.usage,
        ttftMs: action.usage.ttftMs ?? trace.ttftMs,
      };

    case "complete": {
      const settledSteps = finalizeActiveSteps(trace.steps, "done", action.nowMs);
      return {
        ...trace,
        status: "completed",
        currentPhase: null,
        finishedAtMs: action.nowMs,
        steps: settledSteps,
        evidence: action.evidence && action.evidence.length > 0 ? action.evidence : trace.evidence,
        retrievalStats: action.retrievalStats ?? trace.retrievalStats,
        ttftMs: action.ttftMs ?? trace.ttftMs,
        usage: action.usage ?? trace.usage,
        verifiedClaims: action.verifiedClaims ?? trace.verifiedClaims,
        droppedClaims: action.droppedClaims ?? trace.droppedClaims,
      };
    }

    case "stop": {
      return {
        ...trace,
        status: "stopped",
        currentPhase: null,
        finishedAtMs: action.nowMs,
        steps: finalizeActiveSteps(trace.steps, "warning", action.nowMs),
      };
    }

    case "fail": {
      return {
        ...trace,
        status: "failed",
        currentPhase: null,
        finishedAtMs: action.nowMs,
        error: action.error,
        steps: finalizeActiveSteps(trace.steps, "error", action.nowMs),
      };
    }
  }
}

export function formatPhaseDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatStrategyLabel(stats?: RetrieveStats): string {
  if (!stats) return "";
  switch (stats.retrievalStrategy) {
    case "direct_scope":
      return "Direct context";
    case "active_page":
      return "Active page";
    case "pdf_toc":
      return "Table of Contents";
    case "outline_scope":
      return "Structural outline";
    case "pdf_outline_rescue":
      return "Book outline + chapters";
    case "pdf_not_indexed":
      return "PDF not indexed";
    case "hybrid": {
      const labels: string[] = [];
      for (const ch of stats.activeChannels ?? []) {
        if (ch === "bm25") labels.push("Keyword");
        else if (ch === "semantic") labels.push("Semantic");
        else if (ch === "graph") labels.push("Graph");
        else if (ch === "rerank") labels.push("Reranked");
      }
      return labels.length > 0 ? `Hybrid (${labels.join(" + ")})` : "Hybrid search";
    }
    case "bm25":
      return "Keyword search";
    default:
      return "";
  }
}

export function computeTraceProgressPercent(trace: AIRunTrace): number {
  if (trace.status !== "running") return 100;
  switch (trace.currentPhase) {
    case "preparing":
      return 12;
    case "syncing":
      return 24;
    case "retrieving":
      return 38;
    case "reranking":
      return 50;
    case "connecting":
      return 58;
    case "reasoning":
      return 70;
    case "drafting":
      return 84;
    case "verifying":
      return 92;
    case "repairing":
    case "critiquing":
      return 96;
    default:
      return 15;
  }
}

export type LiveEvidenceSourceChip = {
  key: string;
  label: string;
  chunk: EvidenceChunk;
};

/** Deduplicates retrieved evidence chunks into clean source chips (note / whiteboard / PDF page). */
export function dedupeLiveEvidenceSources(evidence: readonly EvidenceChunk[]): LiveEvidenceSourceChip[] {
  const seen = new Set<string>();
  const chips: LiveEvidenceSourceChip[] = [];
  for (const ev of evidence) {
    const baseTitle = (ev.title || ev.sourceKind || ev.evidenceId).trim();
    const key = ev.noteId
      ? `${ev.noteId}:${ev.pageNumber ?? 0}`
      : ev.workspaceId && ev.elementId
        ? `${ev.workspaceId}:${ev.elementId}`
        : ev.chunkId;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = ev.pageNumber && ev.pageNumber > 0 ? `${baseTitle} p.${ev.pageNumber}` : baseTitle;
    chips.push({ key, label, chunk: ev });
  }
  return chips;
}

/** Extracts a calm, bounded tail preview from live reasoning text for the 2-3 line live box. */
export function extractRecentThoughtPreview(thoughtText: string, maxChars = 220): string {
  const cleaned = thoughtText
    .replace(/\r\n/g, "\n")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>]+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  const tail = cleaned.slice(cleaned.length - maxChars);
  const firstBreak = tail.search(/[\s\n]/);
  const trimmedTail = firstBreak > 0 && firstBreak < 28 ? tail.slice(firstBreak + 1).trimStart() : tail.trimStart();
  return `…${trimmedTail}`;
}

export function getActiveStepLabel(trace: AIRunTrace): string {
  const active = [...trace.steps].reverse().find((s) => s.status === "active");
  if (active) return active.label;
  switch (trace.currentPhase) {
    case "syncing":
      return "Updating note index…";
    case "retrieving":
      return "Searching your notes…";
    case "reranking":
      return "Ranking best passages…";
    case "connecting":
      return "Connecting to AI…";
    case "reasoning":
      return "Reasoning…";
    case "drafting":
      return trace.scopeMode === "general" ? "Writing response…" : "Writing grounded answer…";
    case "verifying":
      return "Verifying citations…";
    case "repairing":
      return "Fixing structured format…";
    case "critiquing":
      return "Double-checking factual support…";
    default:
      return "Working…";
  }
}

/** Builds a calm 1-line summary for the collapsed trace pill on completed/settled messages. */
export function summarizeRunTrace(trace: AIRunTrace): string {
  const totalMs =
    trace.finishedAtMs !== undefined
      ? Math.max(0, trace.finishedAtMs - trace.startedAtMs)
      : 0;
  const durationPart = totalMs > 0 ? formatPhaseDurationMs(totalMs) : "";

  if (trace.status === "stopped") {
    return ["Stopped", durationPart].filter(Boolean).join(" · ");
  }
  if (trace.status === "failed") {
    return ["Failed", durationPart].filter(Boolean).join(" · ");
  }

  const abstained = trace.steps.some((s) => s.phase === "abstained_pre_llm");
  const strategy = trace.retrievalStats?.retrievalStrategy;
  if (abstained) {
    const label = strategy === "pdf_not_indexed"
      ? "PDF text not indexed yet"
      : "No matching notes in scope";
    return [label, durationPart].filter(Boolean).join(" · ");
  }

  const parts: string[] = [];
  const sourceCount = dedupeLiveEvidenceSources(trace.evidence).length;
  const hasPdfOverview = trace.evidence.some((ev) => ev.elementId === "pdf_overview");

  if (trace.evidence.length > 0) {
    if (strategy === "active_page") {
      const pg = trace.evidence[0]?.pageNumber;
      parts.push(pg && pg > 0 ? `Read p.${pg}` : "Read active page");
    } else if (strategy === "pdf_toc") {
      parts.push("Read Table of Contents");
    } else if (hasPdfOverview) {
      const sectionCount = Math.max(0, trace.evidence.length - 1);
      parts.push(
        sectionCount > 0
          ? `Read TOC + ${sectionCount} ${sectionCount === 1 ? "section" : "sections"}`
          : "Read TOC",
      );
    } else if (sourceCount > 0) {
      parts.push(`Read ${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`);
    }
  } else if (trace.scopeMode !== "general") {
    parts.push(
      strategy === "pdf_not_indexed"
        ? "PDF not indexed"
        : "0 matches in scope",
    );
  }

  const reasoningStep = trace.steps.find((s) => s.phase === "reasoning");
  if (reasoningStep && reasoningStep.durationMs && reasoningStep.durationMs >= 200 && sourceCount === 0) {
    parts.push(`Reasoned ${formatPhaseDurationMs(reasoningStep.durationMs)}`);
  }

  if (typeof trace.verifiedClaims === "number" && trace.verifiedClaims > 0) {
    if (trace.droppedClaims && trace.droppedClaims > 0) {
      parts.push(`Verified ${trace.verifiedClaims} (${trace.droppedClaims} dropped)`);
    } else {
      parts.push(`Verified ${trace.verifiedClaims} ${trace.verifiedClaims === 1 ? "claim" : "claims"}`);
    }
  } else if (trace.droppedClaims && trace.droppedClaims > 0) {
    parts.push(`${trace.droppedClaims} unsupported dropped`);
  } else if (trace.evidence.length === 0 && trace.scopeMode === "hybrid") {
    parts.push("General answer");
  }

  if (parts.length === 0) {
    parts.push(trace.scopeMode === "general" ? "Answered" : "Completed");
  }
  if (durationPart) {
    parts.push(durationPart);
  }
  return parts.join(" · ");
}

/** Deduplicates citation source titles for the collapsed Sources pill (avoids repeating the same PDF title). */
export function formatUniqueSourceTitlesPreview(
  citations: readonly { title?: string; sourceKind?: string }[],
  maxTitles = 2,
): string {
  if (citations.length === 0 || maxTitles <= 0) return "";
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const c of citations) {
    const label = (c.title || c.sourceKind || "").trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(label);
  }
  if (unique.length === 0) return "";
  if (unique.length <= maxTitles) return unique.join(", ");
  return `${unique.slice(0, maxTitles).join(", ")} +${unique.length - maxTitles}`;
}
