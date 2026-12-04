import assert from "node:assert/strict";
import test from "node:test";
import {
  SLASH_COMMANDS,
  applySlashInsertion,
  continueListOnEnter,
  detectSlashTrigger,
  duplicateLines,
  filterSlashCommands,
  findInlineHighlightAt,
  findInlineHighlightSpans,
  findTextMatches,
  indentListLines,
  insertMarkdownLink,
  moveLines,
  outdentListLines,
  replaceInlineHighlightByOccurrence,
  resolveMarkdownBlockAtLine,
  toggleInlineWrap,
  transformBlockType,
  updateInlineHighlightByOccurrence,
  updateInlineHighlightSpan,
  wrapHighlightColor,
  wrapTextColor,
} from "./markdown-commands.ts";

test("toggleInlineWrap wraps and unwraps selections cleanly", () => {
  assert.deepEqual(toggleInlineWrap("hello world", 6, 11, "**"), {
    text: "hello **world**",
    from: 8,
    to: 13,
  });

  assert.deepEqual(toggleInlineWrap("hello **world**", 8, 13, "**"), {
    text: "hello world",
    from: 6,
    to: 11,
  });

  assert.deepEqual(toggleInlineWrap("hello **world**", 6, 15, "**"), {
    text: "hello world",
    from: 6,
    to: 11,
  });

  assert.deepEqual(toggleInlineWrap("hello world", 6, 11, "<u>", "</u>"), {
    text: "hello <u>world</u>",
    from: 9,
    to: 14,
  });

  assert.deepEqual(toggleInlineWrap("hello <u>world</u>", 9, 14, "<u>", "</u>"), {
    text: "hello world",
    from: 6,
    to: 11,
  });

  assert.deepEqual(toggleInlineWrap("hello **world**", 8, 13, "*"), {
    text: "hello ***world***",
    from: 9,
    to: 14,
  });

  assert.deepEqual(toggleInlineWrap("hello ", 6, 6, "`"), {
    text: "hello ``",
    from: 7,
    to: 7,
  });
});

test("insertMarkdownLink formats selected and empty ranges", () => {
  assert.deepEqual(insertMarkdownLink("read docs now", 5, 9), {
    text: "read [docs](https://) now",
    from: 12,
    to: 20,
  });

  assert.deepEqual(insertMarkdownLink("see ", 4, 4), {
    text: "see [](https://)",
    from: 7,
    to: 15,
  });
});

test("continueListOnEnter handles unordered, task, ordered, exit, and plain lines", () => {
  assert.deepEqual(continueListOnEnter("  - item"), {
    action: "continue",
    insert: "\n  - ",
  });
  assert.deepEqual(continueListOnEnter("* star"), {
    action: "continue",
    insert: "\n* ",
  });
  assert.deepEqual(continueListOnEnter("+ plus"), {
    action: "continue",
    insert: "\n+ ",
  });
  assert.deepEqual(continueListOnEnter("  - [x] done"), {
    action: "continue",
    insert: "\n  - [ ] ",
  });
  assert.deepEqual(continueListOnEnter("3. third"), {
    action: "continue",
    insert: "\n4. ",
  });

  assert.deepEqual(continueListOnEnter("  - "), {
    action: "exit",
    lineLength: 4,
  });
  assert.deepEqual(continueListOnEnter("- [ ] "), {
    action: "exit",
    lineLength: 6,
  });
  assert.deepEqual(continueListOnEnter("1. "), {
    action: "exit",
    lineLength: 3,
  });

  assert.equal(continueListOnEnter("plain paragraph"), null);
});

test("indentListLines and outdentListLines only modify selections containing list items", () => {
  assert.equal(indentListLines("plain text", 0, 5), null);
  assert.equal(outdentListLines("plain text", 0, 5), null);

  assert.deepEqual(indentListLines("- one\n- two", 2, 9), {
    text: "  - one\n  - two",
    from: 4,
    to: 13,
  });

  assert.deepEqual(outdentListLines("  - one\n  - two", 4, 13), {
    text: "- one\n- two",
    from: 2,
    to: 9,
  });

  assert.deepEqual(indentListLines("heading\n- item", 0, 14), {
    text: "heading\n  - item",
    from: 0,
    to: 16,
  });
});

test("detectSlashTrigger matches valid slash commands and ignores code/urls/spaces", () => {
  assert.deepEqual(detectSlashTrigger("/", 1), {
    query: "",
    from: 0,
    to: 1,
  });

  assert.deepEqual(detectSlashTrigger("hello /tab", 10), {
    query: "tab",
    from: 6,
    to: 10,
  });

  assert.equal(detectSlashTrigger("https://example.com/path", 24), null);
  assert.equal(detectSlashTrigger("/heading 1", 10), null);
  assert.equal(detectSlashTrigger("`/code` and `/nope", 19), null);
  assert.equal(detectSlashTrigger("```\n/inside\n```", 11), null);
});

test("SLASH_COMMANDS matches exact 28-item Heptabase order without Callout", () => {
  const labels = SLASH_COMMANDS.map((item) => item.label);
  assert.deepEqual(labels, [
    "Text",
    "Heading 1",
    "Heading 2",
    "Heading 3",
    "Card",
    "Whiteboard",
    "Highlight",
    "Date",
    "Now",
    "Todo list",
    "Bullet list",
    "Number list",
    "Toggle list",
    "Table",
    "Image",
    "Video",
    "Audio",
    "File",
    "PDF",
    "Divider",
    "Quote",
    "Code block",
    "Math block",
    "Inline math",
    "Toggle heading 1",
    "Toggle heading 2",
    "Toggle heading 3",
    "Template",
  ]);
  assert.ok(filterSlashCommands("todo").some((item) => item.id === "task"));
  assert.ok(filterSlashCommands("literature").some((item) => item.id === "template"));
});

test("applySlashInsertion converts empty paragraph or inserts block below non-empty line", () => {
  const emptyLine = applySlashInsertion("/", { query: "", from: 0, to: 1 }, "## ");
  assert.deepEqual(emptyLine, { text: "## ", from: 3, to: 3 });

  const nonEmpty = applySlashInsertion("Hello world /h2", { query: "h2", from: 12, to: 15 }, "## ");
  assert.deepEqual(nonEmpty, { text: "Hello world\n## ", from: 15, to: 15 });

  const inlineNow = applySlashInsertion("Time: /now", { query: "now", from: 6, to: 10 }, "19:30", { inline: true });
  assert.deepEqual(inlineNow, { text: "Time: 19:30", from: 11, to: 11 });
});

test("resolveMarkdownBlockAtLine groups fenced code and tables cleanly", () => {
  const doc = "# Title\n```mermaid\nflowchart TD\nA-->B\n```\n| A | B |\n| --- | --- |\n| 1 | 2 |";
  const fenceBlock = resolveMarkdownBlockAtLine(doc, 3);
  assert.equal(fenceBlock?.startLine, 2);
  assert.equal(fenceBlock?.endLine, 5);
  const tableBlock = resolveMarkdownBlockAtLine(doc, 7);
  assert.equal(tableBlock?.startLine, 6);
  assert.equal(tableBlock?.endLine, 8);
});

test("wrapHighlightColor wraps, replaces tone, and unwraps when null", () => {
  const wrapped = wrapHighlightColor("hello world", 6, 11, "yellow");
  assert.deepEqual(wrapped, {
    text: 'hello <mark data-tone="yellow">world</mark>',
    from: 31,
    to: 36,
  });

  const replaced = wrapHighlightColor(wrapped.text, wrapped.from, wrapped.to, "blue");
  assert.deepEqual(replaced, {
    text: 'hello <mark data-tone="blue">world</mark>',
    from: 29,
    to: 34,
  });

  const unwrapped = wrapHighlightColor(replaced.text, replaced.from, replaced.to, null);
  assert.deepEqual(unwrapped, {
    text: "hello world",
    from: 6,
    to: 11,
  });

  assert.deepEqual(wrapHighlightColor('hello <mark data-tone="pink">world</mark>', 6, 41, null), {
    text: "hello world",
    from: 6,
    to: 11,
  });
});

test("wrapTextColor wraps, replaces color, and unwraps when null", () => {
  const wrapped = wrapTextColor("hello world", 6, 11, "red");
  assert.deepEqual(wrapped, {
    text: 'hello <span data-color="red">world</span>',
    from: 29,
    to: 34,
  });

  const replaced = wrapTextColor(wrapped.text, wrapped.from, wrapped.to, "#123456");
  assert.deepEqual(replaced, {
    text: 'hello <span data-color="#123456">world</span>',
    from: 33,
    to: 38,
  });

  assert.deepEqual(wrapTextColor(replaced.text, replaced.from, replaced.to, null), {
    text: "hello world",
    from: 6,
    to: 11,
  });
});

test("transformBlockType strips existing prefixes and applies target kind", () => {
  assert.deepEqual(transformBlockType("hello", 5, 5, "h1"), {
    text: "# hello",
    from: 7,
    to: 7,
  });

  assert.deepEqual(transformBlockType("## hello", 4, 8, "task"), {
    text: "- [ ] hello",
    from: 7,
    to: 11,
  });

  assert.deepEqual(transformBlockType("- [x] one\n- two", 0, 15, "numbered"), {
    text: "1. one\n2. two",
    from: 0,
    to: 13,
  });

  assert.deepEqual(transformBlockType("1. one\n2. two", 3, 13, "text"), {
    text: "one\ntwo",
    from: 0,
    to: 7,
  });
});

test("moveLines moves selected lines up and down and respects boundaries", () => {
  assert.equal(moveLines("one\ntwo\nthree", 0, 2, "up"), null);
  assert.equal(moveLines("one\ntwo\nthree", 9, 13, "down"), null);

  assert.deepEqual(moveLines("one\ntwo\nthree", 4, 7, "up"), {
    text: "two\none\nthree",
    from: 0,
    to: 3,
  });

  assert.deepEqual(moveLines("one\ntwo\nthree", 0, 7, "down"), {
    text: "three\none\ntwo",
    from: 6,
    to: 13,
  });
});

test("duplicateLines duplicates selected lines underneath and selects copy", () => {
  assert.deepEqual(duplicateLines("one\ntwo\nthree", 4, 6), {
    text: "one\ntwo\ntwo\nthree",
    from: 8,
    to: 11,
  });

  assert.deepEqual(duplicateLines("alpha\nbeta", 0, 10), {
    text: "alpha\nbeta\nalpha\nbeta",
    from: 11,
    to: 21,
  });
});

test("findTextMatches finds case-insensitive and case-sensitive matches", () => {
  assert.deepEqual(findTextMatches("Foo bar foo FOO", "foo"), [
    { from: 0, to: 3 },
    { from: 8, to: 11 },
    { from: 12, to: 15 },
  ]);
  assert.deepEqual(findTextMatches("Foo bar foo FOO", "foo", { caseSensitive: true }), [
    { from: 8, to: 11 },
  ]);
  assert.deepEqual(findTextMatches("abc", ""), []);
});

test("wrapHighlightColor splits sub-ranges strictly inside a mark without double-nesting", () => {
  const source = '<mark data-tone="yellow">prefix middle suffix</mark>';
  const middleFrom = source.indexOf("middle");
  const middleTo = middleFrom + "middle".length;

  const clearedMiddle = wrapHighlightColor(source, middleFrom, middleTo, null);
  assert.equal(
    clearedMiddle.text,
    '<mark data-tone="yellow">prefix </mark>middle<mark data-tone="yellow"> suffix</mark>',
  );
  assert.equal(clearedMiddle.text.slice(clearedMiddle.from, clearedMiddle.to), "middle");

  const recoloredMiddle = wrapHighlightColor(source, middleFrom, middleTo, "blue");
  assert.equal(
    recoloredMiddle.text,
    '<mark data-tone="yellow">prefix </mark><mark data-tone="blue">middle</mark><mark data-tone="yellow"> suffix</mark>',
  );
  assert.equal(recoloredMiddle.text.slice(recoloredMiddle.from, recoloredMiddle.to), "middle");

  const sameToneMiddle = wrapHighlightColor(source, middleFrom, middleTo, "yellow");
  assert.equal(sameToneMiddle.text, source);
  assert.equal(sameToneMiddle.text.slice(sameToneMiddle.from, sameToneMiddle.to), "middle");

  // Omits empty prefix tag when clearing/recoloring from start of content
  const prefixFrom = source.indexOf("prefix");
  const prefixTo = prefixFrom + "prefix".length;
  const clearedPrefix = wrapHighlightColor(source, prefixFrom, prefixTo, null);
  assert.equal(clearedPrefix.text, 'prefix<mark data-tone="yellow"> middle suffix</mark>');
  assert.equal(clearedPrefix.text.slice(clearedPrefix.from, clearedPrefix.to), "prefix");

  const recoloredPrefix = wrapHighlightColor(source, prefixFrom, prefixTo, "green");
  assert.equal(
    recoloredPrefix.text,
    '<mark data-tone="green">prefix</mark><mark data-tone="yellow"> middle suffix</mark>',
  );
  assert.equal(recoloredPrefix.text.slice(recoloredPrefix.from, recoloredPrefix.to), "prefix");

  // Omits empty suffix tag when clearing/recoloring to end of content
  const suffixFrom = source.indexOf("suffix");
  const suffixTo = suffixFrom + "suffix".length;
  const clearedSuffix = wrapHighlightColor(source, suffixFrom, suffixTo, null);
  assert.equal(clearedSuffix.text, '<mark data-tone="yellow">prefix middle </mark>suffix');
  assert.equal(clearedSuffix.text.slice(clearedSuffix.from, clearedSuffix.to), "suffix");
});

test("wrapHighlightColor and wrapTextColor cleanly normalize overlapping and multi-mark ranges", () => {
  // Partial left overlap (starts outside, ends inside mark)
  const leftDoc = 'foo bar <mark data-tone="yellow">baz qux</mark>';
  const leftFrom = leftDoc.indexOf("bar");
  const leftTo = leftDoc.indexOf("baz") + 3;
  const leftRecolored = wrapHighlightColor(leftDoc, leftFrom, leftTo, "blue");
  assert.equal(
    leftRecolored.text,
    'foo <mark data-tone="blue">bar baz</mark><mark data-tone="yellow"> qux</mark>',
  );
  assert.equal(leftRecolored.text.slice(leftRecolored.from, leftRecolored.to), "bar baz");

  const leftMergedSame = wrapHighlightColor(leftDoc, leftFrom, leftTo, "yellow");
  assert.equal(leftMergedSame.text, 'foo <mark data-tone="yellow">bar baz qux</mark>');
  assert.equal(leftMergedSame.text.slice(leftMergedSame.from, leftMergedSame.to), "bar baz");

  const leftCleared = wrapHighlightColor(leftDoc, leftFrom, leftTo, null);
  assert.equal(leftCleared.text, 'foo bar baz<mark data-tone="yellow"> qux</mark>');
  assert.equal(leftCleared.text.slice(leftCleared.from, leftCleared.to), "bar baz");

  // Spanning across two marks
  const multiDoc = '<mark data-tone="yellow">one two</mark> and <mark data-tone="blue">three four</mark>';
  const spanFrom = multiDoc.indexOf("two");
  const spanTo = multiDoc.indexOf("three") + "three".length;

  const spanGreen = wrapHighlightColor(multiDoc, spanFrom, spanTo, "green");
  assert.equal(
    spanGreen.text,
    '<mark data-tone="yellow">one </mark><mark data-tone="green">two and three</mark><mark data-tone="blue"> four</mark>',
  );
  assert.equal(spanGreen.text.slice(spanGreen.from, spanGreen.to), "two and three");

  const spanYellow = wrapHighlightColor(multiDoc, spanFrom, spanTo, "yellow");
  assert.equal(
    spanYellow.text,
    '<mark data-tone="yellow">one two and three</mark><mark data-tone="blue"> four</mark>',
  );
  assert.equal(spanYellow.text.slice(spanYellow.from, spanYellow.to), "two and three");

  const spanCleared = wrapHighlightColor(multiDoc, spanFrom, spanTo, null);
  assert.equal(
    spanCleared.text,
    '<mark data-tone="yellow">one </mark>two and three<mark data-tone="blue"> four</mark>',
  );
  assert.equal(spanCleared.text.slice(spanCleared.from, spanCleared.to), "two and three");

  // Full enclosure across multiple marks
  const encloseDoc = 'pre <mark data-tone="yellow">a</mark> <mark data-tone="blue">b</mark> post';
  const encloseFrom = encloseDoc.indexOf("<mark");
  const encloseTo = encloseDoc.lastIndexOf("</mark>") + "</mark>".length;
  const enclosed = wrapHighlightColor(encloseDoc, encloseFrom, encloseTo, "pink");
  assert.equal(enclosed.text, 'pre <mark data-tone="pink">a b</mark> post');
  assert.equal(enclosed.text.slice(enclosed.from, enclosed.to), "a b");

  // Text color sub-range splitting
  const tcDoc = '<span data-color="red">alpha beta gamma</span>';
  const betaFrom = tcDoc.indexOf("beta");
  const betaTo = betaFrom + "beta".length;
  const tcSplit = wrapTextColor(tcDoc, betaFrom, betaTo, "blue");
  assert.equal(
    tcSplit.text,
    '<span data-color="red">alpha </span><span data-color="blue">beta</span><span data-color="red"> gamma</span>',
  );
  assert.equal(tcSplit.text.slice(tcSplit.from, tcSplit.to), "beta");
});

test("findInlineHighlightSpans and findInlineHighlightAt skip code blocks and check boundaries", () => {
  const doc = [
    'Start <mark data-tone="yellow">first</mark> and `<mark data-tone="red">inline code</mark>`',
    "```html",
    '<mark data-tone="green">fenced backtick</mark>',
    "```",
    "~~~",
    '<mark data-tone="purple">fenced tilde</mark>',
    "~~~",
    'End <mark data-tone="blue">second</mark> and <mark>bare</mark>',
  ].join("\n");

  const spans = findInlineHighlightSpans(doc);
  assert.equal(spans.length, 3);
  assert.deepEqual(
    spans.map((s) => ({ tone: s.tone, innerText: s.innerText })),
    [
      { tone: "yellow", innerText: "first" },
      { tone: "blue", innerText: "second" },
      { tone: "yellow", innerText: "bare" },
    ],
  );
  assert.equal(doc.slice(spans[0].fullFrom, spans[0].fullTo), '<mark data-tone="yellow">first</mark>');
  assert.equal(doc.slice(spans[0].contentFrom, spans[0].contentTo), "first");

  // Boundary behavior for findInlineHighlightAt
  assert.equal(findInlineHighlightAt(doc, spans[0].fullFrom), null);
  assert.equal(findInlineHighlightAt(doc, spans[0].fullTo), null);
  assert.deepEqual(findInlineHighlightAt(doc, spans[0].contentFrom), spans[0]);
  assert.deepEqual(findInlineHighlightAt(doc, spans[0].contentFrom + 2), spans[0]);
  assert.deepEqual(findInlineHighlightAt(doc, spans[0].contentTo), spans[0]);

  // Code block mark is ignored
  const fencedPos = doc.indexOf("fenced backtick") + 2;
  assert.equal(findInlineHighlightAt(doc, fencedPos), null);
});

test("updateInlineHighlightSpan, updateInlineHighlightByOccurrence, and replaceInlineHighlightByOccurrence", () => {
  const doc = [
    "```",
    '<mark data-tone="red">ignored</mark>',
    "```",
    'Alpha <mark data-tone="yellow">one</mark> beta <mark data-tone="blue">two</mark>',
  ].join("\n");

  const spans = findInlineHighlightSpans(doc);
  assert.equal(spans.length, 2);

  const recoloredSpan = updateInlineHighlightSpan(doc, spans[0], "green");
  assert.ok(recoloredSpan.text.includes('Alpha <mark data-tone="green">one</mark> beta'));
  assert.equal(recoloredSpan.text.slice(recoloredSpan.from, recoloredSpan.to), "one");

  const clearedSpan = updateInlineHighlightSpan(doc, spans[1], null);
  assert.ok(clearedSpan.text.endsWith('Alpha <mark data-tone="yellow">one</mark> beta two'));
  assert.equal(clearedSpan.text.slice(clearedSpan.from, clearedSpan.to), "two");

  // Occurrence helpers skip fenced code mark (index 0 -> "one", index 1 -> "two")
  const byOccRecolor = updateInlineHighlightByOccurrence(doc, 1, "pink");
  assert.ok(byOccRecolor.includes('<mark data-tone="red">ignored</mark>'));
  assert.ok(byOccRecolor.endsWith('Alpha <mark data-tone="yellow">one</mark> beta <mark data-tone="pink">two</mark>'));

  const byOccClear = updateInlineHighlightByOccurrence(doc, 0, null);
  assert.ok(byOccClear.endsWith('Alpha one beta <mark data-tone="blue">two</mark>'));
  assert.equal(updateInlineHighlightByOccurrence(doc, 5, "green"), doc);

  const replaced = replaceInlineHighlightByOccurrence(doc, 1, "[two](/cards/note-42)");
  assert.ok(replaced.includes('<mark data-tone="red">ignored</mark>'));
  assert.ok(replaced.endsWith('Alpha <mark data-tone="yellow">one</mark> beta [two](/cards/note-42)'));
  assert.equal(replaceInlineHighlightByOccurrence(doc, -1, "nope"), doc);
});
