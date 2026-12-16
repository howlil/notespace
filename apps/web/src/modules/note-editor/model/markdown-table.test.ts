import assert from "node:assert/strict";
import test from "node:test";
import {
  addTableColumn,
  addTableRow,
  mergeTableCellRight,
  parseGfmTable,
  removeTableColumn,
  removeTableRow,
  replaceMarkdownTable,
  setTableAlignment,
} from "./markdown-table.ts";

const SAMPLE = "| Name | Role |\n| --- | --- |\n| Ada | Engineer |\n| Bob | Designer |";

test("parseGfmTable parses headers, alignments, and rows", () => {
  const parsed = parseGfmTable(SAMPLE);
  assert.ok(parsed);
  assert.deepEqual(parsed.headers, ["Name", "Role"]);
  assert.deepEqual(parsed.alignments, [null, null]);
  assert.deepEqual(parsed.rows, [
    ["Ada", "Engineer"],
    ["Bob", "Designer"],
  ]);
});

test("table row, column, alignment, and merge mutations round-trip cleanly", () => {
  const withRow = addTableRow(SAMPLE, 0);
  const parsedRow = parseGfmTable(withRow);
  assert.equal(parsedRow?.rows.length, 3);
  assert.deepEqual(parsedRow?.rows[1], ["", ""]);

  const removedRow = removeTableRow(withRow, 1);
  assert.equal(parseGfmTable(removedRow)?.rows.length, 2);

  const withCol = addTableColumn(SAMPLE);
  assert.deepEqual(parseGfmTable(withCol)?.headers, ["Name", "Role", "Column 3"]);

  const aligned = setTableAlignment(withCol, 2, "right");
  assert.equal(parseGfmTable(aligned)?.alignments[2], "right");

  const merged = mergeTableCellRight(SAMPLE, 0, 0);
  assert.deepEqual(parseGfmTable(merged)?.rows[0], ["Ada", "<<"]);

  const removedCol = removeTableColumn(withCol, 1);
  assert.deepEqual(parseGfmTable(removedCol)?.headers, ["Name", "Column 3"]);
});

test("replaceMarkdownTable targets the exact table index, skips code fences, and preserves surroundings", () => {
  const doc = [
    "# Intro",
    "",
    "```md",
    "| Fake | Fence |",
    "| --- | --- |",
    "| x | y |",
    "```",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "Middle paragraph.",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "Tail.",
  ].join("\n");

  const updated = replaceMarkdownTable(doc, 1, "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |");
  assert.ok(updated.includes("| Fake | Fence |"));
  assert.equal(updated.indexOf("| 3 | 4 |"), updated.lastIndexOf("| 3 | 4 |"));
  assert.ok(updated.includes("| A | B |\n| --- | --- |\n| 1 | 2 |\n\nMiddle paragraph."));
  assert.ok(updated.includes("| 3 | 4 |\n\nTail."));
});
