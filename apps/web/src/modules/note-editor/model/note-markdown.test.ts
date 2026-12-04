import assert from "node:assert/strict";
import test from "node:test";
import {
  ensureBlockIdInMarkdown,
  findBlockPreview,
  inlineText,
  lexNote,
  noteBlocks,
  noteBodyExcerpt,
  parseInlineTag,
  parseNoteRoute,
  toggleNoteDetails,
  toggleNoteTask,
  type NoteToken,
} from "./note-markdown.ts";

const doc = (text: string) => ({ type: "markdown" as const, text });
const blocks = (text: string) => noteBlocks(lexNote(doc(text)));

test("callouts, toggles and block ids are assembled from plain Markdown", () => {
  const result = blocks([
    "# Title ^h1",
    "",
    "> [!warning]",
    "> careful **now**",
    "",
    "<details open>",
    "<summary>More &amp; more</summary>",
    "",
    "hidden ^p9",
    "",
    "</details>",
    "",
    "> plain quote",
  ].join("\n"));
  assert.deepEqual(result.map((token) => token.type), ["heading", "callout", "details", "blockquote"]);
  assert.equal(result[0].blockId, "h1");
  assert.equal(inlineText(result[0].tokens), "Title");
  assert.equal(result[1].tone, "warning");
  assert.equal(inlineText((result[1].tokens as NoteToken[])[0].tokens), "careful now");
  assert.deepEqual([result[2].summary, result[2].open, result[2].index], ["More & more", true, 0]);
  assert.equal((result[2].tokens as NoteToken[])[0].blockId, "p9");
});

test("a lone ^id line labels the previous block and an escaped marker stays text", () => {
  const result = blocks(["- one", "- two", "", "^list1", "", "tail \\^notmarker"].join("\n"));
  assert.equal(result[0].blockId, "list1");
  assert.equal(result.length, 2);
  assert.equal(result[1].blockId, undefined);
  assert.equal(inlineText(result[1].tokens), "tail ^notmarker");
});

test("unknown tones fall back and a toggle written on one block still works", () => {
  const result = blocks("> [!bogus]\n> x\n\n<details>\n<summary>S</summary>\nbody\n</details>");
  assert.equal(result[0].tone, "note");
  assert.deepEqual([result[1].type, result[1].summary, result[1].open], ["details", "S", false]);
  assert.equal(inlineText((result[1].tokens as NoteToken[])[0].tokens), "body");
});

test("math lexes as its own tokens and money stays text", () => {
  const result = blocks("cost $5 and $x^2$ ok\n\n$$\nE=mc^2\n$$");
  assert.equal(inlineText(result[0].tokens), "cost $5 and x^2 ok");
  assert.deepEqual([result[1].type, result[1].text], ["blockMath", "E=mc^2"]);
});

test("only the Note HTML allowlist is recognised", () => {
  assert.deepEqual(parseInlineTag('<mark data-tone="blue">'), { name: "mark", closing: false, value: "blue" });
  assert.deepEqual(parseInlineTag("</span>"), { name: "span", closing: true });
  assert.deepEqual(parseInlineTag("<br />"), { name: "br", closing: false });
  for (const hostile of ['<script>', '<img src=x onerror=alert(1)>', '<u onclick="x">', '<mark style="x:y">', '<a href="javascript:1">', '<u data-tone="x">']) {
    assert.equal(parseInlineTag(hostile), null, hostile);
  }
});

test("block previews come from the marked block and vanish with it", () => {
  const document = doc("# Plan ^h\n\n- a\n- b ^li\n\nbody");
  assert.equal(findBlockPreview(document, "h"), "Plan");
  assert.equal(findBlockPreview(document, "li"), "b");
  assert.equal(findBlockPreview(document, "gone"), null);
  assert.equal(findBlockPreview(null, "h"), null);
});

test("Note routes carry workspace, note and optional block", () => {
  assert.deepEqual(parseNoteRoute("/workspaces/w1?noteId=n1&blockId=b1"), { workspaceId: "w1", noteId: "n1", blockId: "b1" });
  assert.deepEqual(parseNoteRoute("/workspaces/_?noteId=n1"), { workspaceId: "", noteId: "n1", blockId: "" });
  assert.deepEqual(parseNoteRoute("/cards/n1"), { workspaceId: "", noteId: "n1", blockId: "" });
  assert.deepEqual(parseNoteRoute("/cards/n1?blockId=b2"), { workspaceId: "", noteId: "n1", blockId: "b2" });
  assert.deepEqual(parseNoteRoute("/cards/note%201"), { workspaceId: "", noteId: "note 1", blockId: "" });
  assert.equal(parseNoteRoute("/cards/"), null);
  assert.equal(parseNoteRoute("/cards/a/b"), null);
  assert.equal(parseNoteRoute("/workspaces/w1"), null);
  assert.equal(parseNoteRoute("https://x/workspaces/w1?noteId=n"), null);
});

test("noteBodyExcerpt skips the leading title block and truncates cleanly", () => {
  assert.equal(noteBodyExcerpt(null), "");
  assert.equal(noteBodyExcerpt(doc("# Just Title")), "");
  assert.equal(
    noteBodyExcerpt(doc("# Heading\n\nFirst   paragraph.\n\n- item one\n- item two")),
    "First paragraph. item one item two",
  );
  const long = noteBodyExcerpt(doc("# Title\n\n" + "word ".repeat(60)), 25);
  assert.equal(long.length <= 25, true);
  assert.ok(long.endsWith("…"));
});

test("task and toggle clicks rewrite exactly one source marker and skip code", () => {
  const text = ["- [ ] a", "```", "- [ ] code", "```", "> - [x] b", "1. [ ] c", "<details>", "<summary>S</summary>", "", "</details>"].join("\n");
  assert.equal(toggleNoteTask(text, 0, true).split("\n")[0], "- [x] a");
  assert.equal(toggleNoteTask(text, 1, false).split("\n")[4], "> - [ ] b");
  assert.equal(toggleNoteTask(text, 2, true).split("\n")[5], "1. [x] c");
  assert.equal(toggleNoteTask(text, 3, true), text);
  assert.equal(toggleNoteDetails(text, 0, true).split("\n")[6], "<details open>");
  assert.equal(toggleNoteDetails(toggleNoteDetails(text, 0, true), 0, false), text);
  assert.equal(toggleNoteDetails(text, 1, true), text);
});

test("ensureBlockIdInMarkdown returns existing blockId untouched and null when out of range", () => {
  const text = "# Heading ^h1\n\nSecond paragraph";
  assert.equal(ensureBlockIdInMarkdown(text, -1), null);
  assert.equal(ensureBlockIdInMarkdown(text, 2), null);
  assert.deepEqual(ensureBlockIdInMarkdown(text, 0, () => "unused"), {
    text,
    blockId: "h1",
    excerpt: "Heading",
  });
});

test("ensureBlockIdInMarkdown inserts inline ^id for paragraphs/headings and avoids collisions", () => {
  const text = "# Title\n\nFirst ^b1\n\nSecond **bold** block";
  let calls = 0;
  const result = ensureBlockIdInMarkdown(text, 2, () => {
    calls += 1;
    return calls === 1 ? "b1" : "b2";
  });
  assert.ok(result);
  assert.equal(result.blockId, "b2");
  assert.equal(result.excerpt, "Second bold block");
  assert.equal(result.text, "# Title\n\nFirst ^b1\n\nSecond **bold** block ^b2");
  assert.equal(findBlockPreview(doc(result.text), "b2"), "Second bold block");
});

test("ensureBlockIdInMarkdown inserts solo ^id line for code, table, blockMath, callout, details, and list", () => {
  const samples = [
    "```ts\nconst x = 1;\n```",
    "| A | B |\n| - | - |\n| 1 | 2 |",
    "$$\nE = mc^2\n$$",
    "> [!tip]\n> Helpful note",
    "<details>\n<summary>More</summary>\n\nHidden\n\n</details>",
    "- one\n- two",
  ];
  for (const sample of samples) {
    const result = ensureBlockIdInMarkdown(sample, 0, () => "blk9");
    assert.ok(result, sample);
    assert.equal(result.blockId, "blk9");
    const parsed = blocks(result.text);
    assert.equal(parsed.length, 1, sample);
    assert.equal(parsed[0].blockId, "blk9", sample);
  }
});
