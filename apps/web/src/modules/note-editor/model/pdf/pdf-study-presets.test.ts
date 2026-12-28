import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NOTE_HIGHLIGHT_TONES } from "../../../../entities/note.ts";
import {
  isPdfPaperTone,
  nextPdfPaperTone,
  PDF_PAPER_TONES,
  PDF_STUDY_COLOR_MEANINGS,
  popPdfJumpHistory,
  pushPdfJumpHistory,
} from "./pdf-study-presets.ts";

describe("PDF_STUDY_COLOR_MEANINGS", () => {
  it("defines a study meaning for all 7 highlight tones", () => {
    assert.deepEqual(Object.keys(PDF_STUDY_COLOR_MEANINGS).sort(), [...NOTE_HIGHLIGHT_TONES].sort());
    assert.deepEqual(PDF_STUDY_COLOR_MEANINGS, {
      yellow: "Core idea",
      red: "Important",
      orange: "Question",
      green: "Example",
      blue: "Concept",
      purple: "Formula / Code",
      pink: "Quote",
    });
  });
});

describe("PDF paper tones", () => {
  it("exposes default, warm, and soft tones with labels and descriptions", () => {
    assert.deepEqual(PDF_PAPER_TONES, [
      { value: "default", label: "Default", description: "Original white paper" },
      { value: "warm", label: "Warm", description: "Soft sepia reading tint" },
      { value: "soft", label: "Dim", description: "Low-glare soft paper" },
    ]);
  });

  it("cycles default -> warm -> soft -> default", () => {
    assert.equal(nextPdfPaperTone("default"), "warm");
    assert.equal(nextPdfPaperTone("warm"), "soft");
    assert.equal(nextPdfPaperTone("soft"), "default");
  });

  it("validates paper tone values with isPdfPaperTone", () => {
    assert.equal(isPdfPaperTone("default"), true);
    assert.equal(isPdfPaperTone("warm"), true);
    assert.equal(isPdfPaperTone("soft"), true);
    assert.equal(isPdfPaperTone("dark"), false);
    assert.equal(isPdfPaperTone(""), false);
    assert.equal(isPdfPaperTone(null), false);
    assert.equal(isPdfPaperTone(undefined), false);
    assert.equal(isPdfPaperTone(123), false);
  });
});

describe("PDF jump-back history", () => {
  it("records non-adjacent jumps and floors fractional page numbers", () => {
    const s1 = pushPdfJumpHistory([], 2, 10);
    assert.deepEqual(s1, [2]);
    const s2 = pushPdfJumpHistory(s1, 10.9, 25.2);
    assert.deepEqual(s2, [2, 10]);
  });

  it("ignores adjacent page turns (< 2 pages apart) and invalid page numbers", () => {
    const initial = [3];
    assert.deepEqual(pushPdfJumpHistory(initial, 5, 6), [3]);
    assert.deepEqual(pushPdfJumpHistory(initial, 5, 4), [3]);
    assert.deepEqual(pushPdfJumpHistory(initial, 5, 5), [3]);
    assert.deepEqual(pushPdfJumpHistory(initial, 0, 10), [3]);
    assert.deepEqual(pushPdfJumpHistory(initial, 2, 0), [3]);
    assert.deepEqual(pushPdfJumpHistory(initial, -1, 5), [3]);
    assert.deepEqual(pushPdfJumpHistory(initial, Number.NaN, 5), [3]);
    assert.deepEqual(pushPdfJumpHistory(initial, 2, Number.POSITIVE_INFINITY), [3]);
    // Returns a fresh array rather than mutating input
    assert.notEqual(pushPdfJumpHistory(initial, 5, 6), initial);
  });

  it("deduplicates consecutive pushes from the same origin page", () => {
    assert.deepEqual(pushPdfJumpHistory([1, 4], 4, 20), [1, 4]);
    // Non-consecutive revisit is allowed
    assert.deepEqual(pushPdfJumpHistory([1, 4], 1, 20), [1, 4, 1]);
  });

  it("caps history to maxEntries by dropping oldest entries", () => {
    let stack: number[] = [];
    for (let page = 1; page <= 25; page += 1) {
      stack = pushPdfJumpHistory(stack, page, page + 10);
    }
    assert.equal(stack.length, 20);
    assert.equal(stack[0], 6);
    assert.equal(stack[stack.length - 1], 25);

    assert.deepEqual(pushPdfJumpHistory([1, 2, 3], 4, 10, 3), [2, 3, 4]);
  });

  it("pops the most recent page and handles empty stacks", () => {
    assert.deepEqual(popPdfJumpHistory([]), { targetPage: null, nextStack: [] });

    const first = popPdfJumpHistory([2, 10, 18]);
    assert.deepEqual(first, { targetPage: 18, nextStack: [2, 10] });

    const second = popPdfJumpHistory(first.nextStack);
    assert.deepEqual(second, { targetPage: 10, nextStack: [2] });

    const third = popPdfJumpHistory(second.nextStack);
    assert.deepEqual(third, { targetPage: 2, nextStack: [] });
  });
});
