import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NOTE_HIGHLIGHT_TONES } from "../../../../entities/note.ts";
import {
  PDF_HIGHLIGHT_SWATCHES,
  clampRect01,
  createOptimisticHighlightId,
  findSubstringRanges,
  findTextMatchesInPageSpans,
  getHighlightRects,
  groupHighlightsByPageStable,
  isOptimisticHighlightId,
  mergeLineRects,
  normalizeClientRectsToPage,
  normalizeDragBoxToPage,
  normalizeRotation,
  rotateNormalizedRect,
  rotatedAspectRatio,
  unrotateNormalizedRect,
  type NoteHighlight,
} from "./pdf-geometry.ts";

describe("clampRect01", () => {
  it("clamps negative origins and overflowing edges to [0, 1]", () => {
    const clamped = clampRect01({ x: -0.2, y: -0.1, width: 0.6, height: 1.4 });
    assert.equal(clamped.x, 0);
    assert.equal(clamped.y, 0);
    assert.ok(Math.abs(clamped.width - 0.4) < 1e-5);
    assert.equal(clamped.height, 1);
  });

  it("handles non-finite values safely", () => {
    assert.deepEqual(clampRect01({ x: Number.NaN, y: 0.2, width: 0.3, height: 0.4 }), {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  });
});

describe("mergeLineRects", () => {
  it("merges adjacent rects on the same line and keeps distinct lines separate", () => {
    const merged = mergeLineRects([
      { x: 0.1, y: 0.2, width: 0.1, height: 0.03 },
      { x: 0.205, y: 0.202, width: 0.15, height: 0.028 },
      { x: 0.1, y: 0.28, width: 0.2, height: 0.03 },
    ]);
    assert.equal(merged.length, 2);
    assert.ok(Math.abs(merged[0].x - 0.1) < 1e-5);
    assert.ok(Math.abs(merged[0].width - 0.255) < 1e-5);
    assert.ok(Math.abs(merged[1].y - 0.28) < 1e-5);
  });
});

describe("normalizeClientRectsToPage", () => {
  const pageBox = { left: 100, top: 200, width: 500, height: 1000 };

  it("filters out tiny <2px rects and normalizes valid rects", () => {
    const result = normalizeClientRectsToPage(
      [
        { left: 150, top: 300, width: 1, height: 10 },
        { left: 150, top: 300, width: 50, height: 1.5 },
        { left: 150, top: 300, width: 100, height: 20 },
        { left: 252, top: 300, width: 100, height: 20 },
      ],
      pageBox,
    );
    assert.equal(result.length, 1);
    assert.ok(Math.abs(result[0].x - 0.1) < 1e-5);
    assert.ok(Math.abs(result[0].y - 0.1) < 1e-5);
    assert.ok(Math.abs(result[0].width - 0.404) < 1e-5);
    assert.ok(Math.abs(result[0].height - 0.02) < 1e-5);
  });

  it("returns empty array for zero-sized pageBox", () => {
    assert.deepEqual(
      normalizeClientRectsToPage([{ left: 10, top: 10, width: 50, height: 20 }], {
        left: 0,
        top: 0,
        width: 0,
        height: 100,
      }),
      [],
    );
  });

  it("drops tall container-box artifacts from PDF.js TextLayer multi-span selections", () => {
    const result = normalizeClientRectsToPage(
      [
        { left: 150, top: 300, width: 80, height: 18 },
        { left: 232, top: 300, width: 90, height: 18 },
        { left: 150, top: 324, width: 120, height: 18 },
        // Simulated .endOfContent / wrapper container rect spanning the rest of the page
        { left: 100, top: 300, width: 500, height: 600 },
        // Zero-area / non-finite artifacts
        { left: 150, top: 300, width: 0, height: 18 },
        { left: 150, top: 300, width: Number.NaN, height: 18 },
      ],
      pageBox,
    );
    assert.equal(result.length, 2);
    assert.ok(Math.abs(result[0].y - 0.1) < 1e-5);
    assert.ok(Math.abs(result[0].width - 0.344) < 1e-5);
    assert.ok(Math.abs(result[1].y - 0.124) < 1e-5);
    assert.ok(Math.abs(result[1].width - 0.24) < 1e-5);
  });

  it("unrotates rects back to canonical page coordinates when page is rotated", () => {
    // 90 deg rotated page box: width=1000, height=500
    const rotatedBox = { left: 0, top: 0, width: 1000, height: 500 };
    // Displayed rect at x:[0.7, 0.8], y:[0.1, 0.4] under 90deg CW corresponds to canonical x:[0.1, 0.4], y:[0.2, 0.3]
    const result = normalizeClientRectsToPage(
      [{ left: 700, top: 50, width: 100, height: 150 }],
      rotatedBox,
      90,
    );
    assert.equal(result.length, 1);
    assert.ok(Math.abs(result[0].x - 0.1) < 1e-5);
    assert.ok(Math.abs(result[0].y - 0.2) < 1e-5);
    assert.ok(Math.abs(result[0].width - 0.3) < 1e-5);
    assert.ok(Math.abs(result[0].height - 0.1) < 1e-5);
  });
});

describe("rotation geometry helpers", () => {
  it("normalizes arbitrary degree values to 0 | 90 | 180 | 270", () => {
    assert.equal(normalizeRotation(0), 0);
    assert.equal(normalizeRotation(90), 90);
    assert.equal(normalizeRotation(360), 0);
    assert.equal(normalizeRotation(-90), 270);
    assert.equal(normalizeRotation(450), 90);
    assert.equal(normalizeRotation(Number.NaN), 0);
  });

  it("round-trips rotateNormalizedRect and unrotateNormalizedRect for every quarter turn", () => {
    const original = { x: 0.15, y: 0.25, width: 0.3, height: 0.1 };
    for (const rot of [0, 90, 180, 270] as const) {
      const roundTripped = unrotateNormalizedRect(rotateNormalizedRect(original, rot), rot);
      assert.ok(Math.abs(roundTripped.x - original.x) < 1e-5);
      assert.ok(Math.abs(roundTripped.y - original.y) < 1e-5);
      assert.ok(Math.abs(roundTripped.width - original.width) < 1e-5);
      assert.ok(Math.abs(roundTripped.height - original.height) < 1e-5);
    }
  });

  it("inverts aspect ratio on 90 and 270 degree rotations", () => {
    assert.ok(Math.abs(rotatedAspectRatio(1.25, 0) - 1.25) < 1e-5);
    assert.ok(Math.abs(rotatedAspectRatio(1.25, 90) - 0.8) < 1e-5);
    assert.ok(Math.abs(rotatedAspectRatio(1.25, 180) - 1.25) < 1e-5);
    assert.ok(Math.abs(rotatedAspectRatio(1.25, 270) - 0.8) < 1e-5);
  });
});

describe("normalizeDragBoxToPage", () => {
  const pageBox = { left: 100, top: 50, width: 400, height: 800 };

  it("returns null for drag boxes smaller than 10x10 screen pixels", () => {
    assert.equal(normalizeDragBoxToPage({ x: 150, y: 100 }, { x: 159, y: 120 }, pageBox), null);
    assert.equal(normalizeDragBoxToPage({ x: 150, y: 100 }, { x: 180, y: 109 }, pageBox), null);
  });

  it("normalizes reverse-direction drags and clamps to page bounds", () => {
    const rect = normalizeDragBoxToPage({ x: 300, y: 450 }, { x: 80, y: 250 }, pageBox);
    assert.ok(rect !== null);
    assert.ok(Math.abs(rect.x - 0) < 1e-5);
    assert.ok(Math.abs(rect.y - 0.25) < 1e-5);
    assert.ok(Math.abs(rect.width - 0.5) < 1e-5);
    assert.ok(Math.abs(rect.height - 0.25) < 1e-5);
  });
});

describe("PDF_HIGHLIGHT_SWATCHES", () => {
  it("defines swatches for every NoteHighlightTone", () => {
    for (const tone of NOTE_HIGHLIGHT_TONES) {
      assert.ok(PDF_HIGHLIGHT_SWATCHES[tone]);
      assert.match(PDF_HIGHLIGHT_SWATCHES[tone].swatch, /^#[0-9a-f]{6}$/i);
    }
  });
});

describe("getHighlightRects", () => {
  it("returns rects array for text highlights and single rect for area highlights", () => {
    const textHighlight: NoteHighlight = {
      id: "h-1",
      highlightNoteId: "n-1",
      kind: "text",
      page: 2,
      color: "yellow",
      quote: "hello",
      rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.04 }],
    };
    const areaHighlight: NoteHighlight = {
      id: "h-2",
      highlightNoteId: "n-2",
      kind: "area",
      page: 3,
      color: "blue",
      cropAssetSrc: "/api/workspaces/w1/assets/a1",
      rect: { x: 0.2, y: 0.3, width: 0.4, height: 0.2 },
    };

    assert.equal(getHighlightRects(textHighlight).length, 1);
    assert.deepEqual(getHighlightRects(areaHighlight), [{ x: 0.2, y: 0.3, width: 0.4, height: 0.2 }]);
    assert.deepEqual(getHighlightRects({ rects: [], rect: undefined }), []);
  });
});

describe("findSubstringRanges", () => {
  it("finds all non-overlapping case-insensitive matches", () => {
    assert.deepEqual(findSubstringRanges("Notespace PDF notespace NOTEspace", "notespace"), [
      { start: 0, end: 9 },
      { start: 14, end: 23 },
      { start: 24, end: 33 },
    ]);
  });

  it("trims query whitespace and returns empty array for blank query", () => {
    assert.deepEqual(findSubstringRanges("Alpha beta", "   "), []);
    assert.deepEqual(findSubstringRanges("Alpha beta", " beta "), [{ start: 6, end: 10 }]);
  });

  it("does not return overlapping matches", () => {
    assert.deepEqual(findSubstringRanges("aaaa", "aa"), [
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });
});

describe("findTextMatchesInPageSpans", () => {
  it("computes proportional sub-rects for matches inside a single span", () => {
    const matches = findTextMatchesInPageSpans(
      [{ text: "Hello world, hello!", rect: { x: 0.1, y: 0.2, width: 0.5, height: 0.03 } }],
      "hello",
    );
    assert.equal(matches.length, 2);
    assert.equal(matches[0].matchIndex, 0);
    assert.equal(matches[0].matchedText, "Hello");
    assert.equal(matches[0].rects.length, 1);
    assert.ok(Math.abs(matches[0].rects[0].x - 0.1) < 1e-5);
    assert.ok(Math.abs(matches[0].rects[0].width - (0.5 * 5) / 19) < 1e-5);

    assert.equal(matches[1].matchIndex, 1);
    assert.equal(matches[1].matchedText, "hello");
    assert.ok(Math.abs(matches[1].rects[0].x - (0.1 + (0.5 * 13) / 19)) < 1e-5);
  });

  it("matches words split across adjacent spans without inserting a spurious space", () => {
    const matches = findTextMatchesInPageSpans(
      [
        { text: "Hepta", rect: { x: 0.1, y: 0.2, width: 0.08, height: 0.03 } },
        { text: "base", rect: { x: 0.18, y: 0.2, width: 0.07, height: 0.03 } },
      ],
      "heptabase",
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].matchedText, "Heptabase");
    assert.equal(matches[0].rects.length, 1);
    assert.ok(Math.abs(matches[0].rects[0].x - 0.1) < 1e-5);
    assert.ok(Math.abs(matches[0].rects[0].width - 0.15) < 1e-5);
  });

  it("matches multi-word phrases spanning separate lines and preserves separate line rects", () => {
    const matches = findTextMatchesInPageSpans(
      [
        { text: "Knowledge", rect: { x: 0.1, y: 0.2, width: 0.2, height: 0.03 }, hasEOL: true },
        { text: "Graph", rect: { x: 0.1, y: 0.26, width: 0.14, height: 0.03 } },
      ],
      "knowledge graph",
    );
    assert.equal(matches.length, 1);
    assert.equal(matches[0].matchedText, "Knowledge Graph");
    assert.equal(matches[0].rects.length, 2);
    assert.ok(Math.abs(matches[0].rects[0].y - 0.2) < 1e-5);
    assert.ok(Math.abs(matches[0].rects[1].y - 0.26) < 1e-5);
  });

  it("returns empty array when query is empty or absent", () => {
    assert.deepEqual(
      findTextMatchesInPageSpans(
        [{ text: "Only sample text", rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.03 } }],
        "missing",
      ),
      [],
    );
    assert.deepEqual(findTextMatchesInPageSpans([], "sample"), []);
  });
});

describe("groupHighlightsByPageStable and optimistic highlight ids", () => {
  it("generates unique optimistic ids recognized by isOptimisticHighlightId", () => {
    const a = createOptimisticHighlightId();
    const b = createOptimisticHighlightId();
    assert.notEqual(a, b);
    assert.equal(isOptimisticHighlightId(a), true);
    assert.equal(isOptimisticHighlightId(b), true);
    assert.equal(isOptimisticHighlightId("hl-server-123"), false);
  });

  it("reuses per-page array references for unaffected pages when one page changes", () => {
    const h1: NoteHighlight = { id: "h1", page: 1, color: "yellow", rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.03 }] };
    const h2: NoteHighlight = { id: "h2", page: 2, color: "blue", rects: [{ x: 0.1, y: 0.2, width: 0.2, height: 0.03 }] };
    const h3: NoteHighlight = { id: "h3", page: 2, color: "green", rects: [{ x: 0.1, y: 0.3, width: 0.2, height: 0.03 }] };

    const first = groupHighlightsByPageStable([h1, h2]);
    const second = groupHighlightsByPageStable([h1, h2, h3], first);

    assert.equal(second.get(1), first.get(1), "unaffected page 1 keeps exact array identity");
    assert.notEqual(second.get(2), first.get(2), "changed page 2 receives a fresh array");
    assert.equal(second.get(2)?.length, 2);

    const third = groupHighlightsByPageStable([h1, h2], second);
    assert.equal(third.get(1), second.get(1), "unaffected page 1 stays identical after page 2 deletion");
    assert.equal(third.get(2)?.length, 1);
  });
});
