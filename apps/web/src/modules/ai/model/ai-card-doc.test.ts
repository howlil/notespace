import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCardDocumentFromAIMessage, formatCitationTimestamp } from "./ai-card-doc.ts";
import type { AIMessage } from "../../../platform/api/ai-api.ts";

describe("ai-card-doc", () => {
  it("formats citation timestamps cleanly", () => {
    assert.equal(formatCitationTimestamp(0), "");
    assert.equal(formatCitationTimestamp(65), "01:05");
    assert.equal(formatCitationTimestamp(3661), "1:01:01");
  });

  it("converts a verified AI message into canonical Doc v2 with clickable card links", () => {
    const msg: AIMessage = {
      id: "msg_1",
      conversationId: "conv_1",
      role: "assistant",
      status: "supported",
      contentText: "Idempotency prevents double charges [E1]",
      structured: {
        status: "supported",
        claims: [
          { text: "Idempotency prevents double charges.", evidence: ["E1"] },
        ],
        generalClaims: [
          { text: "Client sends a UUID per payment attempt." },
        ],
      },
      scope: { mode: "hybrid" },
      citations: [
        {
          id: "cit_1",
          messageId: "msg_1",
          evidenceLabel: "E1",
          chunkId: "chk_1",
          sourceKind: "card",
          noteId: "note_idem",
          blockIds: ["b_123"],
          title: "Idempotency",
          sourceRevision: 2,
        },
      ],
      createdAt: "2026-12-17T00:00:00Z",
    };

    const doc = buildCardDocumentFromAIMessage("How to prevent double payment?", msg);
    assert.equal(doc.type, "doc");
    assert.equal(doc.version, 2);
    assert.ok(doc.content.length >= 5);

    const blockIds = new Set(doc.content.map((node) => node.attrs.blockId));
    assert.equal(blockIds.size, doc.content.length, "every block must have a unique blockId");

    const serialized = JSON.stringify(doc);
    assert.ok(serialized.includes("/cards/note_idem#b_123"), "citation link must target card + blockId");
    assert.ok(serialized.includes("General Knowledge"), "hybrid general claims must be separated");
  });
});
