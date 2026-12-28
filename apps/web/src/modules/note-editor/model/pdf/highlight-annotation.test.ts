import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractAnnotationFromHighlightSummary,
  formatHighlightsAsRecallToggles,
  formatHighlightsForNotes,
  updateHighlightNoteAnnotation,
} from "./highlight-annotation.ts";
import { markdownToNoteDocument } from "../doc/note-markdown-codec.ts";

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

describe("formatHighlightsAsRecallToggles", () => {
  it("returns empty string when there are no meaningful highlights", () => {
    assert.equal(formatHighlightsAsRecallToggles([], "Paper"), "");
    assert.equal(formatHighlightsAsRecallToggles([{ kind: "text", quote: "  ", annotation: "\n" }], "Paper"), "");
  });

  it("uses annotation first line as cue, study meaning + 6-word hint when unannotated, and orders by page", () => {
    const md = formatHighlightsAsRecallToggles(
      [
        {
          id: "hl-area",
          kind: "area",
          page: 9,
          cropAssetSrc: "/api/workspaces/w1/assets/fig3",
          color: "blue",
          sourceNoteId: "src-1",
        },
        {
          id: "hl-1",
          kind: "text",
          page: 2,
          quote: "Memory consolidation happens primarily during slow-wave sleep cycles in mammals.",
          annotation: "When does memory consolidation occur?",
          color: "yellow",
          sourceNoteId: "src-1",
          highlightNoteId: "card-1",
        },
        {
          id: "hl-2",
          kind: "text",
          page: 2,
          quote: "Scaled dot-product attention divides the dot product by the square root of dimension.",
          color: "purple",
          sourceNoteId: "src-1",
        },
        {
          id: "hl-3",
          kind: "text",
          page: 5,
          quote: "Gradient clipping prevents exploding norms.",
          annotation: "Why clip gradients?\nCompare global norm vs value clipping.",
          color: "red",
          sourceNoteId: "src-1",
        },
      ],
      "Deep Learning",
    );

    assert.equal(
      md,
      [
        "## Study Q&A — Deep Learning",
        [
          "<details>",
          "<summary>When does memory consolidation occur? (p. 2)</summary>",
          "",
          "> Memory consolidation happens primarily during slow-wave sleep cycles in mammals.",
          "",
          "Source: [Deep Learning · p. 2](/cards/src-1?page=2&highlightId=hl-1) · [Card](/cards/card-1)",
          "",
          "</details>",
        ].join("\n"),
        [
          "<details>",
          "<summary>Formula / Code · p. 2: Scaled dot-product attention divides the dot…</summary>",
          "",
          "> Scaled dot-product attention divides the dot product by the square root of dimension.",
          "",
          "Source: [Deep Learning · p. 2](/cards/src-1?page=2&highlightId=hl-2)",
          "",
          "</details>",
        ].join("\n"),
        [
          "<details>",
          "<summary>Why clip gradients? (p. 5)</summary>",
          "",
          "> Gradient clipping prevents exploding norms.",
          "",
          "Why clip gradients?\nCompare global norm vs value clipping.",
          "",
          "Source: [Deep Learning · p. 5](/cards/src-1?page=5&highlightId=hl-3)",
          "",
          "</details>",
        ].join("\n"),
        [
          "<details>",
          "<summary>Concept · p. 9: Area diagram</summary>",
          "",
          "![Area highlight](/api/workspaces/w1/assets/fig3)",
          "",
          "Source: [Deep Learning · p. 9](/cards/src-1?page=9&highlightId=hl-area)",
          "",
          "</details>",
        ].join("\n"),
      ].join("\n\n") + "\n",
    );

    const parsed = markdownToNoteDocument(md);
    assert.equal(parsed.content[0]?.type, "heading");
    const toggles = parsed.content.slice(1);
    assert.equal(toggles.length, 4);
    for (const block of toggles) {
      assert.equal(block.type, "toggle");
      assert.equal(block.attrs.open, false);
    }
  });

  it("truncates long annotation cues to 100 chars and preserves full annotation in the body", () => {
    const longPrompt =
      "How does the encoder-decoder cross-attention mechanism align source tokens with target decoding steps across layers?";
    assert.ok(longPrompt.length > 100);

    const md = formatHighlightsAsRecallToggles(
      [
        {
          kind: "text",
          quote: "Cross-attention attends over encoder keys and values.",
          annotation: longPrompt,
          color: "orange",
        },
      ],
      "   ",
    );

    const summaryMatch = /<summary>(.*?)<\/summary>/.exec(md);
    assert.ok(summaryMatch);
    assert.ok(summaryMatch[1].length <= 100);
    assert.ok(summaryMatch[1].endsWith("…"));
    assert.ok(md.includes("## Study Q&A — Source"));
    assert.ok(md.includes(longPrompt));
  });

  it("handles area highlights with an annotation and short quotes without page numbers", () => {
    const md = formatHighlightsAsRecallToggles(
      [
        {
          kind: "area",
          cropAssetSrc: "/api/workspaces/w1/assets/arch",
          annotation: "Trace the data pipeline",
          page: 4,
        },
        {
          kind: "text",
          quote: "Short four word quote",
          color: "green",
        },
      ],
      "Spec",
    );

    assert.ok(md.includes("<summary>Trace the data pipeline (p. 4)</summary>"));
    assert.ok(md.includes("![Area highlight](/api/workspaces/w1/assets/arch)"));
    assert.ok(md.includes("<summary>Example: Short four word quote</summary>"));
  });
});
