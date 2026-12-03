import assert from "node:assert/strict";
import test from "node:test";
import type { TagProperty } from "../../../platform/api/tag-api.ts";
import {
  TAG_PROPERTY_KINDS,
  evaluateTagFilter,
  formatPropertyDisplayValue,
  serializeTagTableCsv,
  serializeTagTableExcelXml,
  serializeTagTableTsv,
  sortTagCards,
} from "./tag-database.ts";

const PROPS: TagProperty[] = [
  {
    id: "p-status",
    tagId: "t-1",
    name: "Status",
    kind: "select",
    options: [
      { id: "todo", label: "To Read", color: "yellow" },
      { id: "done", label: "Done", color: "green" },
    ],
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "p-score",
    tagId: "t-1",
    name: "Score",
    kind: "number",
    options: [],
    sortOrder: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "p-read",
    tagId: "t-1",
    name: "Reviewed",
    kind: "checkbox",
    options: [],
    sortOrder: 2,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  },
];

const PROPS_BY_ID = new Map(PROPS.map((p) => [p.id, p]));

test("TAG_PROPERTY_KINDS contains all 10 Heptabase property types", () => {
  assert.deepEqual(
    TAG_PROPERTY_KINDS.map((k) => k.kind),
    ["text", "number", "select", "multi_select", "date", "checkbox", "url", "phone", "email", "relation"],
  );
});

test("evaluateTagFilter supports All (AND) and Any (OR) rules", () => {
  const card = { id: "n-1", label: "Attention Is All You Need", createdAt: "2026-01-01", updatedAt: "2026-01-02" };
  const vals = new Map<string, unknown>([
    ["p-status", "done"],
    ["p-score", 95],
    ["p-read", true],
  ]);

  assert.equal(
    evaluateTagFilter(card, vals, PROPS_BY_ID, {
      conjunction: "and",
      rules: [
        { id: "r1", field: "p-status", operator: "is", value: "done" },
        { id: "r2", field: "p-score", operator: "gt", value: "90" },
        { id: "r3", field: "p-read", operator: "is_checked" },
      ],
    }),
    true,
  );

  assert.equal(
    evaluateTagFilter(card, vals, PROPS_BY_ID, {
      conjunction: "and",
      rules: [
        { id: "r1", field: "p-status", operator: "is", value: "done" },
        { id: "r2", field: "p-score", operator: "lt", value: "50" },
      ],
    }),
    false,
  );

  assert.equal(
    evaluateTagFilter(card, vals, PROPS_BY_ID, {
      conjunction: "or",
      rules: [
        { id: "r1", field: "p-status", operator: "is", value: "todo" },
        { id: "r2", field: "p-score", operator: "gt", value: "90" },
      ],
    }),
    true,
  );
});

test("sortTagCards sorts numerically and multi-level cleanly", () => {
  const cards = [
    { id: "n1", label: "B", createdAt: "2026-01-01", updatedAt: "2026-01-01" },
    { id: "n2", label: "A", createdAt: "2026-01-01", updatedAt: "2026-01-01" },
    { id: "n3", label: "C", createdAt: "2026-01-01", updatedAt: "2026-01-01" },
  ];
  const values = new Map<string, Map<string, unknown>>([
    ["n1", new Map([["p-score", 10]])],
    ["n2", new Map([["p-score", 10]])],
    ["n3", new Map([["p-score", 2]])],
  ]);
  const sorted = sortTagCards(cards, values, PROPS_BY_ID, [
    { id: "s1", field: "p-score", direction: "asc" },
    { id: "s2", field: "title", direction: "asc" },
  ]);
  assert.deepEqual(sorted.map((c) => c.id), ["n3", "n2", "n1"]);
});

test("formatPropertyDisplayValue and CSV/TSV/Excel XML serializers escape safely", () => {
  assert.equal(formatPropertyDisplayValue(PROPS[0], "todo"), "To Read");
  const csv = serializeTagTableCsv(["Title", "Notes"], [['Paper "A"', "Line 1, Line 2"]]);
  assert.ok(csv.startsWith("\uFEFFTitle,Notes\r\n"));
  assert.ok(csv.includes('"Paper ""A""","Line 1, Line 2"'));

  const tsv = serializeTagTableTsv(["Title", "Notes"], [["A\tB", "C\nD"]]);
  assert.equal(tsv, "Title\tNotes\nA B\tC D");

  const xls = serializeTagTableExcelXml("Papers", ["Title"], [["A & <B>"]]);
  assert.ok(xls.includes("<Data ss:Type=\"String\">A &amp; &lt;B&gt;</Data>"));
});
