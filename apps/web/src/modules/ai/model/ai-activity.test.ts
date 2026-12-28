import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EvidenceChunk } from "../../../platform/api/ai-api.ts";
import {
  MAX_TRACE_REASONING_CHARS,
  computeTraceProgressPercent,
  createInitialRunTrace,
  dedupeLiveEvidenceSources,
  extractRecentThoughtPreview,
  formatStrategyLabel,
  formatUniqueSourceTitlesPreview,
  getActiveStepLabel,
  normalizeSettledStepLabel,
  reduceRunTrace,
  summarizeRunTrace,
} from "./ai-activity.ts";

function makeEvidence(overrides: Partial<EvidenceChunk> = {}): EvidenceChunk {
  return {
    evidenceId: "E1",
    chunkId: "chunk-1",
    sourceKind: "card",
    noteId: "note-1",
    title: "Architecture Guide",
    headingPath: ["Architecture"],
    content: "SQLite WAL mode keeps reads fast.",
    contentHash: "hash-1",
    sourceRevision: 1,
    score: 0.9,
    signals: ["bm25"],
    ...overrides,
  };
}

describe("ai-activity run trace reducer", () => {
  it("tracks full grounded pipeline from preparing through retrieval, reasoning, drafting, and verification", () => {
    let trace = createInitialRunTrace({ scopeMode: "whiteboard", scopeDetail: "Scope: Active whiteboard", nowMs: 1000 });
    assert.equal(trace.status, "running");
    assert.equal(trace.currentPhase, "preparing");
    assert.equal(getActiveStepLabel(trace), "Understanding question…");

    trace = reduceRunTrace(trace, {
      type: "step",
      nowMs: 1010,
      step: { id: "preparing", phase: "preparing", status: "done", label: "Understood question", durationMs: 10 },
    });
    trace = reduceRunTrace(trace, {
      type: "step",
      nowMs: 1020,
      step: { id: "retrieving", phase: "retrieving", status: "active", label: "Searching your notes…" },
    });
    trace = reduceRunTrace(trace, {
      type: "evidence",
      nowMs: 1070,
      evidence: [
        makeEvidence({ evidenceId: "E1", chunkId: "c1", noteId: "n1", title: "Note A" }),
        makeEvidence({ evidenceId: "E2", chunkId: "c2", noteId: "n1", title: "Note A" }),
        makeEvidence({ evidenceId: "E3", chunkId: "c3", noteId: "n2", title: "PDF Spec", pageNumber: 12 }),
      ],
      stats: {
        latencyMs: 50,
        syncedNotes: 0,
        syncedWorkspaces: 0,
        candidateCount: 24,
        activeChannels: ["bm25", "semantic", "graph"],
        retrievalStrategy: "hybrid",
      },
      hasSufficientSignal: true,
    });
    assert.equal(trace.evidence.length, 3);
    assert.equal(dedupeLiveEvidenceSources(trace.evidence).length, 2);
    assert.match(trace.steps.find((s) => s.id === "retrieving")?.detail ?? "", /Hybrid \(Keyword \+ Semantic \+ Graph\)/);

    trace = reduceRunTrace(trace, { type: "thought", text: "Comparing Note A and PDF Spec p.12…", nowMs: 1500 });
    assert.equal(trace.currentPhase, "reasoning");
    assert.equal(trace.reasoningText, "Comparing Note A and PDF Spec p.12…");

    trace = reduceRunTrace(trace, { type: "delta", lengthDelta: 24, nowMs: 2200 });
    assert.equal(trace.currentPhase, "drafting");
    assert.equal(trace.ttftMs, 1200);
    assert.equal(trace.steps.find((s) => s.id === "reasoning")?.status, "done");

    trace = reduceRunTrace(trace, {
      type: "step",
      nowMs: 3000,
      step: {
        id: "verifying",
        phase: "verifying",
        status: "done",
        label: "Verified citations",
        detail: "Verified 4 grounded claims",
        durationMs: 45,
        meta: { verifiedClaims: 4, droppedClaims: 0 },
      },
    });
    trace = reduceRunTrace(trace, {
      type: "complete",
      nowMs: 3100,
      verifiedClaims: 4,
      droppedClaims: 0,
    });

    assert.equal(trace.status, "completed");
    assert.equal(trace.currentPhase, null);
    assert.equal(summarizeRunTrace(trace), "Read 2 sources · Verified 4 claims · 2.1s");
  });

  it("summarizes pre-LLM abstention clearly without waiting for model execution", () => {
    let trace = createInitialRunTrace({ scopeMode: "whiteboard", nowMs: 100 });
    trace = reduceRunTrace(trace, {
      type: "step",
      nowMs: 140,
      step: {
        id: "abstained_pre_llm",
        phase: "abstained_pre_llm",
        status: "warning",
        label: "No matching notes in scope",
        detail: "Skipped model call",
      },
    });
    trace = reduceRunTrace(trace, { type: "complete", nowMs: 145 });
    assert.equal(summarizeRunTrace(trace), "No matching notes in scope · 45ms");
  });

  it("caps long reasoning streams cleanly and formats compact preview text", () => {
    let trace = createInitialRunTrace({ scopeMode: "library", nowMs: 100 });
    const huge = "a".repeat(MAX_TRACE_REASONING_CHARS + 500) + " final insight";
    trace = reduceRunTrace(trace, { type: "thought", text: huge, nowMs: 200 });
    assert.equal(trace.reasoningText.length, MAX_TRACE_REASONING_CHARS);
    assert.equal(trace.reasoningTruncated, true);
    assert.ok(trace.reasoningText.endsWith("final insight"));

    const preview = extractRecentThoughtPreview("**Step 1:** Check `notes`\n\nStep 2: Compare sources", 120);
    assert.equal(preview, "Step 1: Check notes\nStep 2: Compare sources");
  });

  it("handles stop and error transitions by finalizing active steps", () => {
    let stopped = createInitialRunTrace({ scopeMode: "library", nowMs: 1000 });
    stopped = reduceRunTrace(stopped, { type: "stop", nowMs: 2500 });
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.steps[0].status, "warning");
    assert.equal(summarizeRunTrace(stopped), "Stopped · 1.5s");

    let failed = createInitialRunTrace({ scopeMode: "library", nowMs: 1000 });
    failed = reduceRunTrace(failed, { type: "fail", error: "Provider offline", nowMs: 1800 });
    assert.equal(failed.status, "failed");
    assert.equal(failed.error, "Provider offline");
    assert.equal(failed.steps[0].status, "error");
    assert.equal(summarizeRunTrace(failed), "Failed · 800ms");
  });

  it("formats retrieval strategy labels cleanly", () => {
    assert.equal(
      formatStrategyLabel({ latencyMs: 10, syncedNotes: 0, syncedWorkspaces: 0, candidateCount: 4, activeChannels: ["direct_scope"], retrievalStrategy: "direct_scope" }),
      "Direct context",
    );
    assert.equal(
      formatStrategyLabel({ latencyMs: 10, syncedNotes: 0, syncedWorkspaces: 0, candidateCount: 4, activeChannels: ["outline_scope"], retrievalStrategy: "outline_scope" }),
      "Structural outline",
    );
    assert.equal(
      formatStrategyLabel({ latencyMs: 10, syncedNotes: 0, syncedWorkspaces: 0, candidateCount: 3, activeChannels: ["active_page"], retrievalStrategy: "active_page" }),
      "Active page",
    );
    assert.equal(
      formatStrategyLabel({ latencyMs: 10, syncedNotes: 0, syncedWorkspaces: 0, candidateCount: 8, activeChannels: ["pdf_outline_rescue"], retrievalStrategy: "pdf_outline_rescue" }),
      "Book outline + chapters",
    );
    assert.equal(
      formatStrategyLabel({ latencyMs: 10, syncedNotes: 0, syncedWorkspaces: 0, candidateCount: 0, activeChannels: ["pdf_not_indexed"], retrievalStrategy: "pdf_not_indexed" }),
      "PDF not indexed",
    );
  });

  it("normalizes settled steps to past tense and marks 0-match retrieval honestly as warning", () => {
    assert.equal(normalizeSettledStepLabel("Thinking…", "connecting"), "Generated response");
    assert.equal(normalizeSettledStepLabel("Verifying citations…", "verifying"), "Verified citations");
    assert.equal(normalizeSettledStepLabel("Custom task…"), "Custom task");

    let trace = createInitialRunTrace({ scopeMode: "hybrid", nowMs: 1000 });
    trace = reduceRunTrace(trace, { type: "stage", stage: "retrieving", nowMs: 1005 });
    trace = reduceRunTrace(trace, {
      type: "evidence",
      nowMs: 1027,
      evidence: [],
      stats: {
        latencyMs: 22,
        syncedNotes: 0,
        syncedWorkspaces: 0,
        candidateCount: 0,
        activeChannels: ["bm25"],
        retrievalStrategy: "bm25",
      },
      hasSufficientSignal: false,
    });
    const retStep = trace.steps.find((s) => s.id === "retrieving");
    assert.equal(retStep?.status, "warning");
    assert.equal(retStep?.label, "Searched notes (no matches)");

    trace = reduceRunTrace(trace, { type: "stage", stage: "generating", nowMs: 1030 });
    trace = reduceRunTrace(trace, { type: "stage", stage: "verifying", nowMs: 11700 });
    trace = reduceRunTrace(trace, { type: "complete", nowMs: 11700 });

    // No trailing ellipsis on any settled step!
    for (const step of trace.steps) {
      assert.equal(step.label.endsWith("…"), false, `unexpected ellipsis on ${step.label}`);
    }
    assert.equal(trace.steps.find((s) => s.id === "connecting")?.label, "Generated response");
    assert.equal(trace.steps.find((s) => s.id === "verifying")?.label, "Verified citations");
    assert.equal(summarizeRunTrace(trace), "0 matches in scope · General answer · 10.7s");
  });

  it("summarizes PDF TOC and active-page traces with concrete outcomes and tracks progress", () => {
    let trace = createInitialRunTrace({ scopeMode: "selected", nowMs: 1000 });
    assert.equal(computeTraceProgressPercent(trace), 12);
    trace = reduceRunTrace(trace, { type: "stage", stage: "retrieving", nowMs: 1010 });
    assert.equal(computeTraceProgressPercent(trace), 38);
    trace = reduceRunTrace(trace, {
      type: "evidence",
      nowMs: 1050,
      evidence: [
        makeEvidence({ evidenceId: "E1", chunkId: "ov", sourceKind: "source_pdf", elementId: "pdf_overview", pageNumber: 1, title: "Spring Boot" }),
        makeEvidence({ evidenceId: "E2", chunkId: "p10", sourceKind: "source_pdf", pageNumber: 10, title: "Spring Boot" }),
        makeEvidence({ evidenceId: "E3", chunkId: "p271", sourceKind: "source_pdf", pageNumber: 271, title: "Spring Boot" }),
      ],
      stats: {
        latencyMs: 40,
        syncedNotes: 0,
        syncedWorkspaces: 0,
        candidateCount: 3,
        activeChannels: ["outline_scope"],
        retrievalStrategy: "outline_scope",
      },
      hasSufficientSignal: true,
    });
    trace = reduceRunTrace(trace, { type: "complete", nowMs: 4200, verifiedClaims: 6 });
    assert.equal(computeTraceProgressPercent(trace), 100);
    assert.equal(summarizeRunTrace(trace), "Read TOC + 2 sections · Verified 6 claims · 3.2s");
  });

  it("formats pdf_toc strategy cleanly and deduplicates repeated book titles in Sources preview", () => {
    assert.equal(
      formatStrategyLabel({
        latencyMs: 3,
        syncedNotes: 0,
        syncedWorkspaces: 0,
        candidateCount: 1,
        activeChannels: ["pdf_toc"],
        retrievalStrategy: "pdf_toc",
      }),
      "Table of Contents",
    );

    let tocTrace = createInitialRunTrace({ scopeMode: "selected", nowMs: 1000 });
    tocTrace = reduceRunTrace(tocTrace, {
      type: "evidence",
      nowMs: 1005,
      evidence: [makeEvidence({ chunkId: "ov", elementId: "pdf_overview", sourceKind: "source_pdf", pageNumber: 1 })],
      stats: {
        latencyMs: 5,
        syncedNotes: 0,
        syncedWorkspaces: 0,
        candidateCount: 1,
        activeChannels: ["pdf_toc"],
        retrievalStrategy: "pdf_toc",
      },
      hasSufficientSignal: true,
    });
    tocTrace = reduceRunTrace(tocTrace, { type: "complete", nowMs: 3500, verifiedClaims: 3 });
    assert.equal(summarizeRunTrace(tocTrace), "Read Table of Contents · Verified 3 claims · 2.5s");

    assert.equal(
      formatUniqueSourceTitlesPreview([
        { title: "Learning SQL", sourceKind: "source_pdf" },
        { title: "Learning SQL", sourceKind: "source_pdf" },
        { title: "learning sql ", sourceKind: "source_pdf" },
      ]),
      "Learning SQL",
    );
    assert.equal(
      formatUniqueSourceTitlesPreview([
        { title: "Learning SQL" },
        { title: "SQLite WAL" },
        { title: "Indexes" },
        { title: "Transactions" },
      ]),
      "Learning SQL, SQLite WAL +2",
    );
  });
});
