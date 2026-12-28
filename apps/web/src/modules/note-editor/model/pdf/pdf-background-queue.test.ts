import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createPdfBackgroundIndexer,
  type PdfSourceTextStatusLike,
} from "./pdf-background-queue.ts";

function makeStatus(overrides: Partial<PdfSourceTextStatusLike> = {}): PdfSourceTextStatusLike {
  return {
    assetId: "a1",
    pageCount: 10,
    indexed: false,
    current: false,
    hasPages: false,
    hasOutline: false,
    ...overrides,
  };
}

describe("createPdfBackgroundIndexer", () => {
  it("deduplicates queued and in-flight jobs and processes FIFO with concurrency 1", async () => {
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const inFlight = new Set<string>();

    const indexer = createPdfBackgroundIndexer({
      isInFlight: (key) => inFlight.has(key),
      loadStatus: async () => makeStatus(),
      indexFromUrl: async (job) => {
        const key = `${job.sourceNoteId}:${job.assetId}`;
        inFlight.add(key);
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(`start:${job.sourceNoteId}`);
        await new Promise((resolve) => setTimeout(resolve, 15));
        order.push(`end:${job.sourceNoteId}`);
        active -= 1;
        inFlight.delete(key);
      },
    });

    assert.equal(indexer.enqueue({ sourceNoteId: "n1", assetId: "a1", assetUrl: "/api/a1" }), true);
    assert.equal(indexer.enqueue({ sourceNoteId: "n1", assetId: "a1", assetUrl: "/api/a1" }), false);
    assert.equal(indexer.enqueue({ sourceNoteId: "n2", assetId: "a2", assetUrl: "/api/a2" }), true);
    assert.equal(indexer.enqueue({ sourceNoteId: "n2", assetId: "a2", assetUrl: "/api/a2" }), false);

    await indexer.drainForTesting();
    assert.equal(maxActive, 1);
    assert.deepEqual(order, ["start:n1", "end:n1", "start:n2", "end:n2"]);
  });

  it("skips extraction when server reports source text is already fresh", async () => {
    let extracted = 0;
    const states: Array<{ noteId: string; status?: string }> = [];

    const indexer = createPdfBackgroundIndexer({
      isInFlight: () => false,
      loadStatus: async () => makeStatus({
        assetId: "a1",
        indexed: true,
        current: true,
        hasPages: true,
        pageCount: 42,
      }),
      indexFromUrl: async () => {
        extracted += 1;
      },
      updateState: (noteId, patch) => {
        states.push({ noteId, status: patch.status });
      },
    });

    indexer.enqueue({ sourceNoteId: "n1", assetId: "a1", assetUrl: "/api/a1" });
    await indexer.drainForTesting();

    assert.equal(extracted, 0);
    assert.deepEqual(states, [{ noteId: "n1", status: "indexed" }]);
  });

  it("isolates extraction failures so subsequent PDFs continue indexing", async () => {
    const succeeded: string[] = [];
    const errors: string[] = [];

    const indexer = createPdfBackgroundIndexer({
      isInFlight: () => false,
      loadStatus: async () => makeStatus(),
      indexFromUrl: async (job) => {
        if (job.sourceNoteId === "bad") {
          throw new Error("corrupt pdf");
        }
        succeeded.push(job.sourceNoteId);
      },
      updateState: (noteId, patch) => {
        if (patch.status === "error") {
          errors.push(`${noteId}:${patch.error}`);
        }
      },
    });

    indexer.enqueue({ sourceNoteId: "bad", assetId: "a1", assetUrl: "/api/a1" });
    indexer.enqueue({ sourceNoteId: "good", assetId: "a2", assetUrl: "/api/a2" });
    await indexer.drainForTesting();

    assert.deepEqual(errors, ["bad:corrupt pdf"]);
    assert.deepEqual(succeeded, ["good"]);
  });
});
