import assert from "node:assert/strict";
import test from "node:test";
import { joinCardDocument, splitCardDocument } from "./card-document-sections.ts";
import {
  extractPrimaryMediaFromMarkdown,
  extractSourceLocationFromMarkdown,
  formatHighlightCardMarkdown,
  formatSourceMediaMarkdown,
  formatTimestamp,
  parseMediaLink,
  parseSourceLocationFromHref,
  parseTimestampSeconds,
  parseYouTubeVideoId,
  restorePrimaryMediaDirectiveInMarkdown,
  stripPrimaryMediaDirectiveFromMarkdown,
} from "./note-media.ts";

test("parseYouTubeVideoId supports watch, youtu.be, shorts, and embed URLs", () => {
  assert.equal(parseYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(parseYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ?t=42"), "dQw4w9WgXcQ");
  assert.equal(parseYouTubeVideoId("https://youtube.com/shorts/abc123XYZ"), "abc123XYZ");
  assert.equal(parseYouTubeVideoId("https://www.youtube-nocookie.com/embed/abc123XYZ"), "abc123XYZ");
  assert.equal(parseYouTubeVideoId("https://example.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(parseYouTubeVideoId("not-a-url"), null);
});

test("parseTimestampSeconds and formatTimestamp round-trip timestamps", () => {
  assert.equal(parseTimestampSeconds("3:45"), 225);
  assert.equal(parseTimestampSeconds("1:02:15"), 3735);
  assert.equal(parseTimestampSeconds("225"), 225);
  assert.equal(parseTimestampSeconds("0:00"), 0);
  assert.equal(parseTimestampSeconds("1:99"), null);
  assert.equal(parseTimestampSeconds("-5"), null);
  assert.equal(parseTimestampSeconds("abc"), null);

  assert.equal(formatTimestamp(225), "03:45");
  assert.equal(formatTimestamp(3735), "1:02:15");
  assert.equal(formatTimestamp(0), "00:00");
  assert.equal(formatTimestamp(-10), "00:00");
});

test("parseMediaLink parses pdf, video, audio, and bare YouTube links", () => {
  assert.deepEqual(
    parseMediaLink("pdf: Paper Title", "https://example.com/paper.pdf#page=12"),
    {
      mediaType: "pdf",
      label: "Paper Title",
      src: "https://example.com/paper.pdf#page=12",
      page: 12,
    },
  );

  assert.deepEqual(
    parseMediaLink("video: Lecture 1", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90"),
    {
      mediaType: "youtube",
      label: "Lecture 1",
      src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90",
      youtubeId: "dQw4w9WgXcQ",
      startSeconds: 90,
    },
  );

  assert.deepEqual(
    parseMediaLink("video: Demo Clip", "/api/workspaces/w1/assets/clip.mp4#t=1:15"),
    {
      mediaType: "video",
      label: "Demo Clip",
      src: "/api/workspaces/w1/assets/clip.mp4#t=1:15",
      startSeconds: 75,
    },
  );

  assert.deepEqual(
    parseMediaLink("audio: Podcast", "https://example.com/ep1.mp3?t=45"),
    {
      mediaType: "audio",
      label: "Podcast",
      src: "https://example.com/ep1.mp3?t=45",
      startSeconds: 45,
    },
  );

  assert.deepEqual(
    parseMediaLink("https://youtu.be/dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ"),
    {
      mediaType: "youtube",
      label: "YouTube Video",
      src: "https://youtu.be/dQw4w9WgXcQ",
      youtubeId: "dQw4w9WgXcQ",
    },
  );

  assert.equal(parseMediaLink("pdf: Bad", "javascript:alert(1)"), null);
  assert.equal(parseMediaLink("Regular Link", "https://example.com"), null);
});

test("extractPrimaryMediaFromMarkdown ignores code fences and finds first media link", () => {
  const markdown = [
    "# Source Note",
    "",
    "```markdown",
    "[pdf: Ignored](https://example.com/ignored.pdf)",
    "```",
    "",
    "Some intro text.",
    "",
    "[audio: Real Audio](https://example.com/real.mp3)",
    "",
    "[pdf: Second](https://example.com/second.pdf)",
  ].join("\n");

  assert.deepEqual(extractPrimaryMediaFromMarkdown(markdown), {
    mediaType: "audio",
    label: "Real Audio",
    src: "https://example.com/real.mp3",
  });

  const bareYoutube = "Check this out:\nhttps://youtu.be/dQw4w9WgXcQ?t=12";
  assert.deepEqual(extractPrimaryMediaFromMarkdown(bareYoutube), {
    mediaType: "youtube",
    label: "YouTube Video",
    src: "https://youtu.be/dQw4w9WgXcQ?t=12",
    youtubeId: "dQw4w9WgXcQ",
    startSeconds: 12,
  });

  assert.equal(extractPrimaryMediaFromMarkdown("# Plain note\n\nJust text."), null);
});

test("formatSourceMediaMarkdown and formatHighlightCardMarkdown produce expected markdown", () => {
  assert.equal(
    formatSourceMediaMarkdown({
      title: "Attention Is All You Need",
      mediaType: "pdf",
      src: "https://arxiv.org/pdf/1706.03762.pdf",
    }),
    "# Attention Is All You Need\n\n[pdf: Attention Is All You Need](https://arxiv.org/pdf/1706.03762.pdf)\n\n",
  );

  assert.equal(
    formatSourceMediaMarkdown({
      title: "Attention Is All You Need",
      mediaType: "pdf",
      src: "https://arxiv.org/pdf/1706.03762.pdf",
      includeHeading: false,
    }),
    "[pdf: Attention Is All You Need](https://arxiv.org/pdf/1706.03762.pdf)\n",
  );

  assert.equal(
    formatHighlightCardMarkdown({
      quote: "First line\nSecond line",
      annotation: "Key insight",
      sourceNoteId: "src-1",
      sourceTitle: "Paper",
      page: 4,
    }),
    "First line\nSecond line\n\nKey insight\n\nSource: [Paper · p. 4](/cards/src-1?page=4)",
  );

  assert.equal(
    formatHighlightCardMarkdown({
      quote: "Spoken quote",
      sourceNoteId: "src-2",
      sourceTitle: "Talk",
      timestampSeconds: 225,
    }),
    "Spoken quote\n\nSource: [Talk · 03:45](/cards/src-2?t=225)",
  );

  assert.equal(
    formatHighlightCardMarkdown({
      quote: "Highlight with id",
      sourceNoteId: "src-1",
      sourceTitle: "Paper",
      page: 4,
      highlightId: "hl-42",
    }),
    "Highlight with id\n\nSource: [Paper · p. 4](/cards/src-1?page=4&highlightId=hl-42)",
  );

  assert.equal(
    formatHighlightCardMarkdown({
      quote: "Audio highlight",
      sourceNoteId: "src-2",
      sourceTitle: "Talk",
      timestampSeconds: 90,
      highlightId: "hl/a&b",
    }),
    "Audio highlight\n\nSource: [Talk · 01:30](/cards/src-2?t=90&highlightId=hl%2Fa%26b)",
  );

  assert.equal(
    formatHighlightCardMarkdown({
      quote: "Plain highlight",
      sourceNoteId: "src-3",
      sourceTitle: "Book",
      highlightId: "hl-only",
    }),
    "Plain highlight\n\nSource: [Book](/cards/src-3?highlightId=hl-only)",
  );

  assert.equal(
    formatHighlightCardMarkdown({
      quote: "Blank id ignored",
      sourceNoteId: "src-3",
      sourceTitle: "Book",
      highlightId: "   ",
    }),
    "Blank id ignored\n\nSource: [Book](/cards/src-3)",
  );
});

test("parseSourceLocationFromHref extracts noteId, page, highlightId, and timestampSeconds", () => {
  assert.deepEqual(parseSourceLocationFromHref("/cards/n1?page=5"), {
    noteId: "n1",
    page: 5,
  });
  assert.deepEqual(parseSourceLocationFromHref("/cards/n1?page=5&highlightId=hl-42"), {
    noteId: "n1",
    page: 5,
    highlightId: "hl-42",
  });
  assert.deepEqual(parseSourceLocationFromHref("/cards/n1?highlightId=hl%2F1%262"), {
    noteId: "n1",
    highlightId: "hl/1&2",
  });
  assert.deepEqual(parseSourceLocationFromHref("/cards/n1?page=2&highlightId=%20%20"), {
    noteId: "n1",
    page: 2,
  });
  assert.deepEqual(parseSourceLocationFromHref("/cards/n2?t=3:45&highlightId=hl-t1"), {
    noteId: "n2",
    highlightId: "hl-t1",
    timestampSeconds: 225,
  });
  assert.deepEqual(parseSourceLocationFromHref("/workspaces/w1?noteId=n3&page=2&highlightId=hl-w1"), {
    noteId: "n3",
    page: 2,
    highlightId: "hl-w1",
  });
  assert.equal(parseSourceLocationFromHref("https://example.com/cards/n1"), null);
  assert.equal(parseSourceLocationFromHref("/cards/"), null);
});

test("extractSourceLocationFromMarkdown ignores code fences and prefers located links", () => {
  const markdown = [
    "```md",
    "[Ignored](/cards/ignored?page=9&highlightId=hl-ignored)",
    "```",
    "",
    "See also [Related Card](/cards/related-1) and ![Embedded](/cards/embed-1?page=1).",
    "",
    "Source: [Paper · p. 3](/cards/pdf-1?page=3&highlightId=hl-abc)",
  ].join("\n");

  assert.deepEqual(extractSourceLocationFromMarkdown(markdown), {
    noteId: "pdf-1",
    page: 3,
    highlightId: "hl-abc",
  });

  const fallbackOnly = "Linked to [General Card](/cards/plain-1) and [Second](/cards/plain-2).";
  assert.deepEqual(extractSourceLocationFromMarkdown(fallbackOnly), {
    noteId: "plain-1",
  });

  const timestamped = formatHighlightCardMarkdown({
    quote: "Quote",
    sourceNoteId: "vid-1",
    sourceTitle: "Lecture",
    timestampSeconds: 125,
    highlightId: "hl-v1",
  });
  assert.deepEqual(extractSourceLocationFromMarkdown(timestamped), {
    noteId: "vid-1",
    highlightId: "hl-v1",
    timestampSeconds: 125,
  });

  assert.equal(extractSourceLocationFromMarkdown("Just [External](https://example.com) text."), null);
});

test("stripPrimaryMediaDirectiveFromMarkdown and restorePrimaryMediaDirectiveInMarkdown preserve clean notes", () => {
  const created = formatSourceMediaMarkdown({
    title: "Attention Is All You Need",
    mediaType: "pdf",
    src: "/api/workspaces/w1/assets/paper.pdf",
  });
  const splitEmpty = splitCardDocument(created);
  const strippedEmpty = stripPrimaryMediaDirectiveFromMarkdown(splitEmpty.body);
  assert.deepEqual(strippedEmpty, {
    directiveLine: "[pdf: Attention Is All You Need](/api/workspaces/w1/assets/paper.pdf)",
    notesText: "",
  });

  const restoredEmpty = restorePrimaryMediaDirectiveInMarkdown(strippedEmpty.directiveLine, "");
  assert.equal(
    restoredEmpty,
    "[pdf: Attention Is All You Need](/api/workspaces/w1/assets/paper.pdf)\n",
  );
  const rejoinedEmpty = joinCardDocument(splitEmpty.headline, restoredEmpty, splitEmpty.prefix);
  assert.equal(
    rejoinedEmpty,
    "# Attention Is All You Need\n\n[pdf: Attention Is All You Need](/api/workspaces/w1/assets/paper.pdf)\n",
  );
  assert.deepEqual(
    stripPrimaryMediaDirectiveFromMarkdown(splitCardDocument(rejoinedEmpty).body),
    strippedEmpty,
  );

  const withNotes = [
    "# Attention Is All You Need",
    "",
    "[pdf: Attention Is All You Need](/api/workspaces/w1/assets/paper.pdf)",
    "",
    "Key takeaways:",
    "",
    "- Self-attention replaces recurrence.",
  ].join("\n");
  const splitWithNotes = splitCardDocument(withNotes);
  const strippedWithNotes = stripPrimaryMediaDirectiveFromMarkdown(splitWithNotes.body);
  assert.deepEqual(strippedWithNotes, {
    directiveLine: "[pdf: Attention Is All You Need](/api/workspaces/w1/assets/paper.pdf)",
    notesText: "Key takeaways:\n\n- Self-attention replaces recurrence.",
  });

  const editedNotes = `${strippedWithNotes.notesText}\n- Multi-head attention.`;
  const restoredWithNotes = restorePrimaryMediaDirectiveInMarkdown(strippedWithNotes.directiveLine, editedNotes);
  const rejoinedWithNotes = joinCardDocument(splitWithNotes.headline, restoredWithNotes, splitWithNotes.prefix);
  assert.equal(
    rejoinedWithNotes,
    [
      "# Attention Is All You Need",
      "",
      "[pdf: Attention Is All You Need](/api/workspaces/w1/assets/paper.pdf)",
      "",
      "Key takeaways:",
      "",
      "- Self-attention replaces recurrence.",
      "- Multi-head attention.",
    ].join("\n"),
  );
});

test("stripPrimaryMediaDirectiveFromMarkdown handles fences, inline links, middle/end placement, and restore idempotency", () => {
  const fencedAndInline = [
    "```markdown",
    "[pdf: In Fence](/api/fenced.pdf)",
    "```",
    "",
    "Inline link [audio: Inline](/api/inline.mp3) stays.",
    "",
    "[VIDEO: Lecture 1](/api/lecture.mp4)",
    "",
    "After video.",
  ].join("\n");

  const stripped = stripPrimaryMediaDirectiveFromMarkdown(fencedAndInline);
  assert.equal(stripped.directiveLine, "[VIDEO: Lecture 1](/api/lecture.mp4)");
  assert.equal(
    stripped.notesText,
    [
      "```markdown",
      "[pdf: In Fence](/api/fenced.pdf)",
      "```",
      "",
      "Inline link [audio: Inline](/api/inline.mp3) stays.",
      "",
      "After video.",
    ].join("\n"),
  );

  const atEnd = "Notes first.\n\n[audio: Ep 1](/api/ep1.mp3)";
  assert.deepEqual(stripPrimaryMediaDirectiveFromMarkdown(atEnd), {
    directiveLine: "[audio: Ep 1](/api/ep1.mp3)",
    notesText: "Notes first.",
  });

  const plain = "No standalone media directive here.\n[pdf: Bad](javascript:alert(1))";
  assert.deepEqual(stripPrimaryMediaDirectiveFromMarkdown(plain), {
    directiveLine: null,
    notesText: plain,
  });

  assert.equal(restorePrimaryMediaDirectiveInMarkdown(null, "Just notes"), "Just notes");
  assert.equal(
    restorePrimaryMediaDirectiveInMarkdown(
      "[pdf: Paper](/api/p.pdf)",
      "[pdf: Paper](/api/p.pdf)\n\nAlready present",
    ),
    "[pdf: Paper](/api/p.pdf)\n\nAlready present",
  );
  assert.equal(
    restorePrimaryMediaDirectiveInMarkdown("[pdf: Paper](/api/p.pdf)", "\n\nTrim leading newlines"),
    "[pdf: Paper](/api/p.pdf)\n\nTrim leading newlines",
  );
});
