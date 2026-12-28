import assert from "node:assert/strict";
import test from "node:test";
import type { Tag, TagProperty } from "../../../../platform/api/tag-api.ts";
import {
  KANBAN_NONE_COLUMN,
  TAG_PROPERTY_KINDS,
  applyCardOrderToGroup,
  buildTagTree,
  collectTagDescendantIds,
  computeUpdatedCardOrder,
  evaluateTagFilter,
  formatPropertyDisplayValue,
  isCompleteFilterRule,
  operatorsForField,
  groupCardsByKanbanColumn,
  isValidTagParent,
  kanbanColumnIdsForValue,
  kanbanColumnsForProperty,
  kanbanValueAfterMove,
  moveCardInOrder,
  serializeTagTableCsv,
  serializeTagTableExcelXml,
  serializeTagTableTsv,
  sortTagCards,
} from "./tag-database.ts";

import {
  computeColumnSummary,
  coercePastedPropertyValue,
  evaluateFormulaValue,
  evaluateRollupValue,
  normalizeTagViewDisplayConfig,
  parseClipboardGrid,
  resolveCardPropertyValue,
} from "./tag-database-computed.ts";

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

test("TAG_PROPERTY_KINDS contains all 12 Heptabase property types", () => {
  assert.deepEqual(
    TAG_PROPERTY_KINDS.map((k) => k.kind),
    [
      "text",
      "number",
      "select",
      "multi_select",
      "date",
      "checkbox",
      "url",
      "phone",
      "email",
      "relation",
      "rollup",
      "formula",
    ],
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

test("CSV keeps formula-like text from being executed by a spreadsheet and leaves numbers alone", () => {
  const csv = serializeTagTableCsv(["Title", "Pages"], [["=HYPERLINK(\"http://x\")", "-5"], ["+1 555 0100", "@SUM(A1)"], ["-note", "3.5"]]);
  assert.equal(
    csv,
    "﻿Title,Pages\r\n\"'=HYPERLINK(\"\"http://x\"\")\",-5\r\n'+1 555 0100,'@SUM(A1)\r\n'-note,3.5",
  );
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


function mkTag(id: string, name: string, parentId: string | null = null): Tag {
  return { id, name, normalizedKey: name.toLowerCase(), parentId, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
}

test("buildTagTree nests children by name and surfaces orphans and cycles as roots", () => {
  const tags = [mkTag("b", "Beta"), mkTag("a", "Alpha"), mkTag("a2", "Zed", "a"), mkTag("a1", "Apple", "a"), mkTag("o", "Orphan", "missing")];
  const tree = buildTagTree(tags);
  assert.deepEqual(tree.map((n) => n.tag.id), ["a", "b", "o"]);
  assert.deepEqual(tree[0].children.map((n) => n.tag.id), ["a1", "a2"]);
  assert.equal(tree[0].children[0].depth, 1);

  const cyclic = [mkTag("x", "X", "y"), mkTag("y", "Y", "x")];
  const cycleTree = buildTagTree(cyclic);
  const flat = JSON.stringify(cycleTree.map((n) => n.tag.id));
  assert.equal(flat, JSON.stringify(["x"]));
  assert.deepEqual(cycleTree[0].children.map((n) => n.tag.id), ["y"]);
});

test("collectTagDescendantIds and isValidTagParent block cycles", () => {
  const tags = [mkTag("a", "A"), mkTag("b", "B", "a"), mkTag("c", "C", "b"), mkTag("d", "D")];
  assert.deepEqual(collectTagDescendantIds(tags, "a").sort(), ["b", "c"]);
  assert.deepEqual(collectTagDescendantIds(tags, "d"), []);
  assert.equal(isValidTagParent(tags, "a", null), true);
  assert.equal(isValidTagParent(tags, "a", "a"), false);
  assert.equal(isValidTagParent(tags, "a", "c"), false);
  assert.equal(isValidTagParent(tags, "c", "d"), true);
  assert.equal(isValidTagParent(tags, "c", "ghost"), false);

  const corrupt = [mkTag("x", "X", "y"), mkTag("y", "Y", "x")];
  assert.deepEqual(collectTagDescendantIds(corrupt, "x"), ["y"]);
});

const MULTI: TagProperty = {
  ...PROPS[0],
  id: "p-multi",
  name: "Topics",
  kind: "multi_select",
  options: [
    { id: "ai", label: "AI", color: "blue" },
    { id: "ux", label: "UX", color: "green" },
  ],
};

test("kanban columns and grouping for select, checkbox and multi_select", () => {
  assert.deepEqual(kanbanColumnsForProperty(PROPS[0]).map((c) => c.id), [KANBAN_NONE_COLUMN, "todo", "done"]);
  assert.deepEqual(kanbanColumnsForProperty(PROPS[2]).map((c) => c.id), ["unchecked", "checked"]);

  const cards = [{ id: "n1" }, { id: "n2" }, { id: "n3" }];
  const values = new Map<string, Map<string, unknown>>([
    ["n1", new Map([["p-multi", ["ai", "ux"]]])],
    ["n2", new Map([["p-multi", ["ux", "stale"]]])],
  ]);
  const groups = groupCardsByKanbanColumn(cards, MULTI, values, "p-multi");
  assert.deepEqual(groups.get("ai")?.map((c) => c.id), ["n1"]);
  assert.deepEqual(groups.get("ux")?.map((c) => c.id), ["n1", "n2"]);
  assert.deepEqual(groups.get(KANBAN_NONE_COLUMN)?.map((c) => c.id), ["n3"]);

  assert.deepEqual(kanbanColumnIdsForValue(PROPS[2], true), ["checked"]);
  assert.deepEqual(kanbanColumnIdsForValue(PROPS[2], null), ["unchecked"]);
  assert.deepEqual(kanbanColumnIdsForValue(PROPS[0], "gone"), [KANBAN_NONE_COLUMN]);
});

test("kanbanValueAfterMove swaps multi_select options and toggles checkbox", () => {
  assert.deepEqual(kanbanValueAfterMove(MULTI, ["ai", "ux"], "ai", "ux"), ["ux"]);
  assert.deepEqual(kanbanValueAfterMove(MULTI, ["ai"], "ai", "ux"), ["ux"]);
  assert.deepEqual(kanbanValueAfterMove(MULTI, null, KANBAN_NONE_COLUMN, "ai"), ["ai"]);
  assert.equal(kanbanValueAfterMove(MULTI, ["ai"], "ai", KANBAN_NONE_COLUMN), null);
  assert.equal(kanbanValueAfterMove(PROPS[2], false, "unchecked", "checked"), true);
  assert.equal(kanbanValueAfterMove(PROPS[2], true, "checked", "unchecked"), false);
  assert.equal(kanbanValueAfterMove(PROPS[0], "todo", "todo", KANBAN_NONE_COLUMN), null);
  assert.equal(kanbanValueAfterMove(PROPS[0], null, KANBAN_NONE_COLUMN, "done"), "done");
});

test("card order helpers apply, update immutably and move", () => {
  const cards = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  assert.deepEqual(applyCardOrderToGroup(cards, ["c", "gone", "a"]).map((c) => c.id), ["c", "a", "b", "d"]);
  assert.deepEqual(applyCardOrderToGroup(cards, undefined).map((c) => c.id), ["a", "b", "c", "d"]);

  const current = { x: ["1"], y: ["2"] };
  const next = computeUpdatedCardOrder(current, "y", ["3", "3", "4"]);
  assert.deepEqual(next, { x: ["1"], y: ["3", "4"] });
  assert.deepEqual(current, { x: ["1"], y: ["2"] });
  assert.deepEqual(computeUpdatedCardOrder(undefined, "k", ["z"]), { k: ["z"] });

  assert.deepEqual(moveCardInOrder(["a", "b", "c"], "c", "a"), ["c", "a", "b"]);
  assert.deepEqual(moveCardInOrder(["a", "b", "c"], "a"), ["b", "c", "a"]);
  assert.deepEqual(moveCardInOrder(["a", "b"], "z", "b"), ["a", "z", "b"]);
});

test("date rules compare calendar days and multi-select rules compare option ids", () => {
  const props = new Map<string, TagProperty>([
    ["p-due", { id: "p-due", tagId: "t-1", name: "Due", kind: "date", options: [], sortOrder: 0, createdAt: "", updatedAt: "" }],
    ["p-labels", {
      id: "p-labels",
      tagId: "t-1",
      name: "Labels",
      kind: "multi_select",
      options: [{ id: "o-a", label: "Alpha", color: "blue" }, { id: "o-b", label: "Beta", color: "green" }],
      sortOrder: 1,
      createdAt: "",
      updatedAt: "",
    }],
  ]);
  // Midday local time stays on the same local calendar day in every timezone.
  const created = new Date(2026, 0, 15, 12, 0, 0).toISOString();
  const card = { id: "c", label: "Card", createdAt: created, updatedAt: created };
  const vals = new Map<string, unknown>([["p-due", "2026-03-10"], ["p-labels", ["o-b"]]]);
  const match = (field: string, operator: "is" | "is_not" | "gt" | "lt" | "contains", value: string) =>
    evaluateTagFilter(card, vals, props, { conjunction: "and", rules: [{ id: "r", field, operator, value }] });

  assert.equal(match("created_at", "is", "2026-01-15"), true);
  assert.equal(match("created_at", "gt", "2026-01-15"), false);
  assert.equal(match("created_at", "lt", "2026-01-16"), true);
  assert.equal(match("p-due", "is", "2026-03-10"), true);
  assert.equal(match("p-due", "gt", "2026-03-10"), false);
  assert.equal(match("p-labels", "is", "o-b"), true);
  assert.equal(match("p-labels", "is_not", "o-a"), true);
  assert.equal(match("p-labels", "contains", "bet"), true);

  assert.deepEqual(operatorsForField("created_at", props).map((op) => op.value), ["is", "lt", "gt"]);
  assert.equal(isCompleteFilterRule({ id: "r", field: "created_at", operator: "is", value: "" }), false);
  assert.equal(isCompleteFilterRule({ id: "r", field: "p-due", operator: "is_empty" }), true);
});

test("evaluateTagFilter supports membership filters (workspace_id, tag_id, kind)", () => {
  const card = {
    id: "c-mem",
    label: "Paper",
    kind: "note",
    workspaceIds: ["ws-1", "ws-2"],
    tags: [
      { id: "t-res", name: "research" },
      { id: "t-ml", name: "ml" },
    ],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
  };
  const emptyVals = new Map<string, unknown>();

  assert.equal(
    evaluateTagFilter(card, emptyVals, PROPS_BY_ID, {
      conjunction: "and",
      rules: [
        { id: "r1", field: "workspace_id", operator: "is", value: "ws-1" },
        { id: "r2", field: "tag_id", operator: "is", value: "t-ml" },
        { id: "r3", field: "kind", operator: "is", value: "note" },
      ],
    }),
    true,
  );
  assert.equal(
    evaluateTagFilter(card, emptyVals, PROPS_BY_ID, {
      conjunction: "and",
      rules: [{ id: "r1", field: "workspace_id", operator: "is_not", value: "ws-1" }],
    }),
    false,
  );
  assert.equal(
    evaluateTagFilter(
      { ...card, workspaceIds: [] },
      emptyVals,
      PROPS_BY_ID,
      { conjunction: "and", rules: [{ id: "r1", field: "workspace_id", operator: "is_empty" }] },
    ),
    true,
  );
  assert.deepEqual(
    operatorsForField("workspace_id", PROPS_BY_ID).map((o) => o.value),
    ["is", "is_not", "is_empty", "is_not_empty"],
  );
  assert.deepEqual(
    operatorsForField("kind", PROPS_BY_ID).map((o) => o.value),
    ["is", "is_not", "is_empty", "is_not_empty"],
  );
});

test("normalizeTagViewDisplayConfig applies safe defaults", () => {
  const empty = normalizeTagViewDisplayConfig(undefined);
  assert.deepEqual(empty, {
    columnWidths: {},
    stickyTitle: true,
    wrapCells: false,
    summaries: {},
    systemColumns: [],
    visibleCardProperties: [],
    hideEmptyColumns: false,
  });

  const populated = normalizeTagViewDisplayConfig({
    columnWidths: { title: 260, p1: 180 },
    stickyTitle: false,
    wrapCells: true,
    summaries: { title: "count", p1: "sum" },
    systemColumns: ["workspaces", "tags"],
    visibleCardProperties: ["p1"],
    hideEmptyColumns: true,
  });
  assert.equal(populated.stickyTitle, false);
  assert.equal(populated.columnWidths.title, 260);
  assert.deepEqual(populated.systemColumns, ["workspaces", "tags"]);
  assert.deepEqual(populated.visibleCardProperties, ["p1"]);
});

test("computeColumnSummary computes all table footer modes accurately", () => {
  assert.equal(computeColumnSummary("none", [1, 2, 3]), "");
  assert.equal(computeColumnSummary("count", [1, null, ""]), "Count 3");
  assert.equal(computeColumnSummary("empty", [1, null, "", []]), "Empty 3");
  assert.equal(computeColumnSummary("not_empty", [1, null, "ok"]), "Filled 2");
  assert.equal(computeColumnSummary("sum", [10, "20.5", null]), "Sum 30.5");
  assert.equal(computeColumnSummary("avg", [10, 20, 30]), "Avg 20");
  assert.equal(computeColumnSummary("min", [10, 2, 30]), "Min 2");
  assert.equal(computeColumnSummary("max", [10, 2, 30]), "Max 30");
  assert.equal(computeColumnSummary("checked", [true, false, true]), "Checked 2");
  assert.equal(computeColumnSummary("percent_checked", [true, false, true, false]), "50%");
});

test("evaluateRollupValue and evaluateFormulaValue compute derived values safely", () => {
  const relProp: TagProperty = {
    id: "p-rel",
    tagId: "t-1",
    name: "Linked",
    kind: "relation",
    options: [],
    sortOrder: 3,
    createdAt: "",
    updatedAt: "",
  };
  const rollupSum: TagProperty = {
    id: "p-rollup-sum",
    tagId: "t-1",
    name: "Linked Score Sum",
    kind: "rollup",
    options: [],
    config: { relationPropertyId: "p-rel", targetPropertyId: "p-score", aggregation: "sum" },
    sortOrder: 4,
    createdAt: "",
    updatedAt: "",
  };
  const rollupTitles: TagProperty = {
    id: "p-rollup-titles",
    tagId: "t-1",
    name: "Linked Titles",
    kind: "rollup",
    options: [],
    config: { relationPropertyId: "p-rel", targetPropertyId: "title", aggregation: "show_original" },
    sortOrder: 5,
    createdAt: "",
    updatedAt: "",
  };
  const formulaProp: TagProperty = {
    id: "p-formula",
    tagId: "t-1",
    name: "Weighted",
    kind: "formula",
    options: [],
    config: { expression: 'if(prop("Score") >= 50, round(prop("Score") * 1.5, 1), 0)' },
    sortOrder: 6,
    createdAt: "",
    updatedAt: "",
  };
  const cyclicA: TagProperty = {
    id: "p-cyc-a",
    tagId: "t-1",
    name: "CycA",
    kind: "formula",
    options: [],
    config: { expression: 'prop("CycB") + 1' },
    sortOrder: 7,
    createdAt: "",
    updatedAt: "",
  };
  const cyclicB: TagProperty = {
    id: "p-cyc-b",
    tagId: "t-1",
    name: "CycB",
    kind: "formula",
    options: [],
    config: { expression: 'prop("CycA") + 1' },
    sortOrder: 8,
    createdAt: "",
    updatedAt: "",
  };

  const allProps = [...PROPS, relProp, rollupSum, rollupTitles, formulaProp, cyclicA, cyclicB];
  const allPropsById = new Map(allProps.map((p) => [p.id, p]));
  const valuesByCard = new Map<string, Map<string, unknown>>([
    ["c1", new Map<string, unknown>([["p-score", 60], ["p-rel", ["c2", "c3"]]])],
    ["c2", new Map<string, unknown>([["p-score", 15]])],
    ["c3", new Map<string, unknown>([["p-score", 25]])],
  ]);
  const titles = new Map<string, string>([
    ["c1", "Root"],
    ["c2", "Child A"],
    ["c3", "Child B"],
  ]);

  const card1 = { id: "c1", label: "Root", createdAt: "", updatedAt: "" };
  const c1Vals = valuesByCard.get("c1")!;

  assert.equal(evaluateRollupValue(rollupSum, c1Vals, valuesByCard, allPropsById, titles), 40);
  assert.equal(evaluateRollupValue(rollupTitles, c1Vals, valuesByCard, allPropsById, titles), "Child A, Child B");
  assert.equal(resolveCardPropertyValue(card1, formulaProp, allProps, valuesByCard, titles), 90);
  assert.equal(resolveCardPropertyValue(card1, cyclicA, allProps, valuesByCard, titles), "#CYCLE");

  assert.equal(
    evaluateFormulaValue('concat(title, " (", len(title), ")")', {
      card: card1,
      properties: allProps,
      cardTitleById: titles,
      resolvePropValue: (dep) => resolveCardPropertyValue(card1, dep, allProps, valuesByCard, titles),
    }),
    "Root (4)",
  );

  assert.equal(
    evaluateFormulaValue("1 + (2 *", {
      card: card1,
      properties: allProps,
      cardTitleById: titles,
      resolvePropValue: (dep) => resolveCardPropertyValue(card1, dep, allProps, valuesByCard, titles),
    }),
    "#ERR",
  );
});

test("parseClipboardGrid and coercePastedPropertyValue handle TSV paste", () => {
  assert.deepEqual(parseClipboardGrid("Alpha\t10\ttrue\r\nBeta\t20\tno\n"), [
    ["Alpha", "10", "true"],
    ["Beta", "20", "no"],
  ]);
  assert.equal(coercePastedPropertyValue(PROPS[0], "Done"), "done");
  assert.equal(coercePastedPropertyValue(PROPS[1], "42.5"), 42.5);
  assert.equal(coercePastedPropertyValue(PROPS[2], "yes"), true);
  assert.equal(coercePastedPropertyValue(PROPS[2], "false"), false);
  assert.deepEqual(coercePastedPropertyValue(MULTI, "AI, UX"), ["ai", "ux"]);
});
