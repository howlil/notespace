import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildQuestionWithQuotes,
  resolveRetrievalScope,
  type AIContextChip,
} from "./ai-context.ts";

describe("ai-context", () => {
  it("maps visible context chips + strictNotesOnly toggle to backend RetrievalScope", () => {
    const boardChip: AIContextChip = { kind: "whiteboard", id: "ws_1", title: "Raft" };
    const card1: AIContextChip = { kind: "card", id: "n_1", title: "Leader Election" };
    const card2: AIContextChip = { kind: "card", id: "n_2", title: "Log Replication" };

    // Default Smart Hybrid with active whiteboard
    assert.deepEqual(
      resolveRetrievalScope({ chips: [boardChip], strictNotesOnly: false, includeLibraryWhenEmpty: true }),
      { mode: "hybrid", workspaceId: "ws_1" },
    );

    // Strict Notes Only with active whiteboard
    assert.deepEqual(
      resolveRetrievalScope({ chips: [boardChip], strictNotesOnly: true, includeLibraryWhenEmpty: true }),
      { mode: "whiteboard", workspaceId: "ws_1" },
    );

    // Multi-card selection in Smart Hybrid vs Strict Notes Only
    assert.deepEqual(
      resolveRetrievalScope({ chips: [card1, card2], strictNotesOnly: false, includeLibraryWhenEmpty: true }),
      { mode: "hybrid", noteIds: ["n_1", "n_2"] },
    );
    assert.deepEqual(
      resolveRetrievalScope({ chips: [card1, card2], strictNotesOnly: true, includeLibraryWhenEmpty: true }),
      { mode: "selected", noteIds: ["n_1", "n_2"] },
    );

    // Single PDF card forwards activePage; multi-card omits it
    assert.deepEqual(
      resolveRetrievalScope({ chips: [card1], strictNotesOnly: true, includeLibraryWhenEmpty: true, activePage: 271 }),
      { mode: "selected", noteIds: ["n_1"], activePage: 271 },
    );
    assert.deepEqual(
      resolveRetrievalScope({ chips: [card1, card2], strictNotesOnly: true, includeLibraryWhenEmpty: true, activePage: 271 }),
      { mode: "selected", noteIds: ["n_1", "n_2"] },
    );

    // Empty context chips: Smart Hybrid library vs General
    assert.deepEqual(
      resolveRetrievalScope({ chips: [], strictNotesOnly: false, includeLibraryWhenEmpty: true }),
      { mode: "hybrid" },
    );
    assert.deepEqual(
      resolveRetrievalScope({ chips: [], strictNotesOnly: true, includeLibraryWhenEmpty: true }),
      { mode: "library" },
    );
    assert.deepEqual(
      resolveRetrievalScope({ chips: [], strictNotesOnly: false, includeLibraryWhenEmpty: false }),
      { mode: "general" },
    );
  });

  it("prepends staged quote chips cleanly to the outgoing prompt", () => {
    const out = buildQuestionWithQuotes("Explain this simply", [
      { kind: "quote", id: "q1", text: "Quorums must intersect.", sourceTitle: "Raft" },
    ]);
    assert.ok(out.includes('Excerpt from "Raft":'));
    assert.ok(out.includes("> Quorums must intersect."));
    assert.ok(out.endsWith("Explain this simply"));
  });
});
