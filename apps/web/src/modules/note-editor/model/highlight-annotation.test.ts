import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractAnnotationFromHighlightSummary,
  formatHighlightsForNotes,
  updateHighlightNoteAnnotation,
} from "./highlight-annotation.ts";

describe("extractAnnotationFromHighlightSummary", () => {
  it("returns undefined for blank or quote-only excerpts", () => {
    assert.equal(extractAnnotationFromHighlightSummary({}), undefined);
    assert.equal(extractAnnotationFromHighlightSummary({ excerpt: "   \n  " }), undefined);
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "text",
        quote: "Attention is all you need.",
        excerpt: "Attention is all you need.\nSource: Transformer Paper · p. 1",
      }),
      undefined,
    );
  });

  it("extracts single-line and multiline annotations after a text quote", () => {
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "text",
        quote: "Memory consolidation happens during sleep.",
        excerpt:
          "Memory consolidation happens during sleep.\nKey thesis for chapter 2\n\nFollow up with citation [12]\n\nSource: Neuroscience · p. 14",
      }),
      "Key thesis for chapter 2\n\nFollow up with citation [12]",
    );
  });

  it("strips truncated ellipsis quote lines and blockquote prefixes", () => {
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "text",
        quote: "A long quoted sentence that gets truncated in the excerpt summary",
        excerpt: "> A long quoted sentence…\nImportant insight\nSource: Book · p. 5",
      }),
      "Important insight",
    );
  });

  it("strips multiline quotes whether kept multi-line or flattened", () => {
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "text",
        quote: "First line\nSecond line",
        excerpt: "> First line\n> Second line\n\nMy takeaway\nSource: Notes · p. 2",
      }),
      "My takeaway",
    );
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "text",
        quote: "First line\nSecond line",
        excerpt: "First line Second line\nMy takeaway\nSource: Notes · p. 2",
      }),
      "My takeaway",
    );
  });

  it("strips leading Area highlight label or markdown image for area highlights", () => {
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "area",
        excerpt: "Area highlight\nArchitecture diagram\nSource: Spec · p. 7",
      }),
      "Architecture diagram",
    );
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "area",
        excerpt: "![Area highlight](/api/workspaces/w1/assets/a1)\nCompare with v2\nSource: Spec · p. 7",
      }),
      "Compare with v2",
    );
    assert.equal(
      extractAnnotationFromHighlightSummary({
        kind: "area",
        excerpt: "Area highlight\nSource: Spec · p. 7",
      }),
      undefined,
    );
  });
});

describe("updateHighlightNoteAnnotation", () => {
  it("inserts an annotation between a multiline quote and Source link", () => {
    const initial = "> Line one\n> Line two\n\nSource: [Paper · p. 4](/cards/src-1?page=4&highlightId=hl-1)";
    const updated = updateHighlightNoteAnnotation(initial, "First note line\nSecond note line");
    assert.equal(
      updated,
      "> Line one\n> Line two\n\nFirst note line\nSecond note line\n\nSource: [Paper · p. 4](/cards/src-1?page=4&highlightId=hl-1)",
    );
  });

  it("replaces an existing multiline annotation while preserving area image and Source link", () => {
    const initial =
      "![Area highlight](/api/workspaces/w1/assets/a1)\n\nOld paragraph 1\n\nOld paragraph 2\n\nSource: [Paper (2025) · p. 9](/cards/src-1?page=9)";
    const updated = updateHighlightNoteAnnotation(
      initial,
      "Updated line 1  \r\n\r\n\r\nUpdated paragraph 2\r\n",
    );
    assert.equal(
      updated,
      "![Area highlight](/api/workspaces/w1/assets/a1)\n\nUpdated line 1\n\nUpdated paragraph 2\n\nSource: [Paper (2025) · p. 9](/cards/src-1?page=9)",
    );
  });

  it("removes the annotation cleanly when cleared to blank", () => {
    const initial =
      "> Quoted claim\n\nTemporary note\n\nSource: [Book · p. 12](/cards/src-2?page=12)";
    const updated = updateHighlightNoteAnnotation(initial, "   \n  ");
    assert.equal(updated, "> Quoted claim\n\nSource: [Book · p. 12](/cards/src-2?page=12)");
  });

  it("handles plain-paragraph highlight cards without blockquote prefix", () => {
    const initial =
      "Plain highlight claim\n\nOld note\n\nSource: [Book · p. 12](/cards/src-2?page=12)";
    assert.equal(
      updateHighlightNoteAnnotation(initial, "Updated note"),
      "Plain highlight claim\n\nUpdated note\n\nSource: [Book · p. 12](/cards/src-2?page=12)",
    );
    assert.equal(
      updateHighlightNoteAnnotation(initial, "  "),
      "Plain highlight claim\n\nSource: [Book · p. 12](/cards/src-2?page=12)",
    );
  });

  it("handles highlight markdown without a leading quote or trailing Source link", () => {
    assert.equal(updateHighlightNoteAnnotation("Old freeform text", "New note"), "New note");
    assert.equal(updateHighlightNoteAnnotation("> Just a quote", "Added note"), "> Just a quote\n\nAdded note");
  });
});

describe("formatHighlightsForNotes", () => {
  it("returns empty string when there are no meaningful highlights", () => {
    assert.equal(formatHighlightsForNotes([], "Paper"), "");
    assert.equal(formatHighlightsForNotes([{ kind: "text", quote: "   ", annotation: "" }], "Paper"), "");
  });

  it("orders highlights by page, preserves input order on ties, and formats text + area blocks", () => {
    const md = formatHighlightsForNotes(
      [
        {
          kind: "area",
          page: 5,
          cropAssetSrc: "/api/workspaces/w1/assets/fig2",
          annotation: "Figure 2 latency curve\nNote the knee at 10k",
          sourceNoteId: "src-1",
          highlightNoteId: "card-5",
          color: "blue",
        },
        {
          id: "hl-1",
          kind: "text",
          page: 2,
          quote: "First finding.\nSecond line.",
          annotation: "Check replication",
          sourceNoteId: "src-1",
          highlightNoteId: "card-2",
          color: "yellow",
        },
        {
          kind: "text",
          page: 2,
          quote: "Another page 2 quote",
          color: "green",
        },
      ],
      "Systems [v2]",
    );

    assert.equal(
      md,
      [
        "## Highlights from Systems [v2]",
        "> First finding.\n> Second line.\n\nCheck replication\n\nSource: [Systems \\[v2\\] · p. 2](/cards/src-1?page=2&highlightId=hl-1) · [Card](/cards/card-2)",
        "> Another page 2 quote\n\n— p. 2",
        "![Area highlight](/api/workspaces/w1/assets/fig2)\n\nFigure 2 latency curve\nNote the knee at 10k\n\nSource: [Systems \\[v2\\] · p. 5](/cards/src-1?page=5) · [Card](/cards/card-5)",
      ].join("\n\n") + "\n",
    );
  });

  it("falls back to highlightNoteId link when sourceNoteId is omitted", () => {
    const md = formatHighlightsForNotes(
      [{ kind: "text", page: 3, quote: "Standalone quote", highlightNoteId: "card-3" }],
      "   ",
    );
    assert.equal(
      md,
      "## Highlights from Source\n\n> Standalone quote\n\nSource: [Source · p. 3](/cards/card-3)\n",
    );
  });
});
