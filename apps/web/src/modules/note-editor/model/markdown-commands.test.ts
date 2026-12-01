import assert from "node:assert/strict";
import test from "node:test";
import {
  SLASH_COMMANDS,
  continueListOnEnter,
  detectSlashTrigger,
  duplicateLines,
  filterSlashCommands,
  findTextMatches,
  indentListLines,
  insertMarkdownLink,
  moveLines,
  outdentListLines,
  toggleInlineWrap,
  transformBlockType,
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

test("SLASH_COMMANDS includes all expected block commands", () => {
  const labels = SLASH_COMMANDS.map((item) => item.label);
  for (const expected of [
    "Heading 1",
    "Heading 2",
    "Heading 3",
    "Task list",
    "Bullet list",
    "Numbered list",
    "Callout",
    "Toggle",
    "Code block",
    "Math block",
    "Table",
    "Divider",
    "Template",
  ]) {
    assert.ok(labels.includes(expected), `Missing slash command: ${expected}`);
  }
  assert.ok(filterSlashCommands("todo").some((item) => item.id === "task"));
  assert.ok(filterSlashCommands("literature").some((item) => item.id === "template"));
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
