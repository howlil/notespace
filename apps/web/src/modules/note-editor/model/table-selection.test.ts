import assert from "node:assert/strict";
import test from "node:test";
import {
  NO_SELECTION,
  enterSelection,
  escapeSelection,
  extendSelection,
  moveSelection,
  reconcileSelection,
  selectCell,
  selectRowRange,
  selectedAddresses,
  serializeSelectedCells,
  type TableGrid,
  type TableSelection,
} from "./table-selection.ts";

const grid: TableGrid = { rowIds: ["r1", "r2", "r3", "r4"], fieldIds: ["title", "status", "pages"] };
const cell = (rowId: string, fieldId: string) => ({ rowId, fieldId });

test("arrows move one cell, collapse a range and stop at the edges", () => {
  let selection = selectCell(grid, cell("r1", "title"));
  selection = moveSelection(grid, selection, "up");
  assert.deepEqual(selection.kind === "cells" && selection.active, cell("r1", "title"));
  selection = moveSelection(grid, selection, "right");
  selection = moveSelection(grid, selection, "down");
  assert.deepEqual(selection.kind === "cells" && selection.active, cell("r2", "status"));
  selection = extendSelection(grid, selection, "down");
  selection = moveSelection(grid, selection, "right");
  assert.ok(selection.kind === "cells" && selection.rowIds.length === 1 && selection.active.rowId === "r3");
  assert.deepEqual(selection.kind === "cells" && selection.active, cell("r3", "pages"));
  assert.deepEqual(moveSelection(grid, selection, "right"), selection);
});

test("Shift+Arrow grows and shrinks the range around a fixed anchor", () => {
  let selection = selectCell(grid, cell("r2", "status"));
  selection = extendSelection(grid, selection, "down");
  selection = extendSelection(grid, selection, "right");
  assert.deepEqual(selectedAddresses(grid, selection), [
    cell("r2", "status"), cell("r2", "pages"), cell("r3", "status"), cell("r3", "pages"),
  ]);
  selection = extendSelection(grid, selection, "up");
  assert.deepEqual(selectedAddresses(grid, selection), [cell("r2", "status"), cell("r2", "pages")]);
  selection = extendSelection(grid, selection, "up");
  assert.deepEqual(selectedAddresses(grid, selection).map((address) => address.rowId), ["r1", "r1", "r2", "r2"]);
  assert.equal(selection.kind === "cells" && selection.anchor.rowId, "r2");
});

test("Escape goes cell → row → nothing, and Enter resolves rows and ranges to the top-left cell", () => {
  const range = extendSelection(grid, selectCell(grid, cell("r2", "status")), "down");
  const rows = escapeSelection(range);
  assert.deepEqual(rows, { kind: "rows", rowIds: ["r3"], anchorId: "r3", activeId: "r3" });
  assert.deepEqual(escapeSelection(rows), NO_SELECTION);

  const fromRows = enterSelection(grid, { kind: "rows", rowIds: ["r4", "r3"], anchorId: "r4", activeId: "r3" });
  assert.deepEqual(fromRows.selection.kind === "cells" && fromRows.selection.active, cell("r3", "title"));
  assert.equal(fromRows.action, null);

  const fromRange = enterSelection(grid, range);
  assert.deepEqual(fromRange.selection.kind === "cells" && fromRange.selection.active, cell("r2", "status"));
  assert.equal(fromRange.action, null);
});

test("Enter edits a property cell and opens the card from a title cell", () => {
  assert.equal(enterSelection(grid, selectCell(grid, cell("r1", "status"))).action, "edit");
  assert.equal(enterSelection(grid, selectCell(grid, cell("r1", "title"))).action, "open");
});

test("Shift+Up/Down changes a row range and Shift+Click selects consecutive rows", () => {
  let selection: TableSelection = selectRowRange(grid, "r2", "r2");
  selection = extendSelection(grid, selection, "down");
  selection = extendSelection(grid, selection, "down");
  assert.deepEqual(selection.kind === "rows" && selection.rowIds, ["r2", "r3", "r4"]);
  selection = extendSelection(grid, selection, "up");
  assert.deepEqual(selection.kind === "rows" && selection.rowIds, ["r2", "r3"]);
  assert.deepEqual(selectRowRange(grid, "r4", "r2"), { kind: "rows", rowIds: ["r2", "r3", "r4"], anchorId: "r4", activeId: "r2" });
  assert.equal(selectRowRange(grid, "r4", "gone").kind, "none");
});

test("a reorder never retargets a range: it collapses to its active cell", () => {
  const range = extendSelection(grid, selectCell(grid, cell("r1", "status")), "down");
  const sorted: TableGrid = { ...grid, rowIds: ["r3", "r1", "r4", "r2"] };
  const after = reconcileSelection(sorted, range);
  assert.deepEqual(after.kind === "cells" && [after.rowIds, after.active], [["r2"], cell("r2", "status")]);
  assert.deepEqual(selectedAddresses(sorted, after), [cell("r2", "status")]);

  assert.equal(reconcileSelection(grid, range), range);
});

test("filtering, removed rows and removed columns reduce or clear the selection by id", () => {
  const range = extendSelection(grid, selectCell(grid, cell("r2", "status")), "down");
  // The active end was filtered out: nothing is left to act on.
  assert.equal(reconcileSelection({ ...grid, rowIds: ["r1", "r2", "r4"] }, range).kind, "none");
  // The anchor was filtered out: the range collapses onto the active cell.
  const reduced = reconcileSelection({ ...grid, rowIds: ["r1", "r3", "r4"] }, range);
  assert.deepEqual(reduced.kind === "cells" && [reduced.rowIds, reduced.active], [["r3"], cell("r3", "status")]);
  assert.equal(reconcileSelection({ ...grid, rowIds: ["r1", "r4"] }, selectCell(grid, cell("r2", "status"))).kind, "none");
  assert.equal(reconcileSelection({ ...grid, fieldIds: ["title", "pages"] }, selectCell(grid, cell("r2", "status"))).kind, "none");

  const rows: TableSelection = { kind: "rows", rowIds: ["r2", "r3", "r4"], anchorId: "r2", activeId: "r4" };
  assert.deepEqual(reconcileSelection({ ...grid, rowIds: ["r1", "r3"] }, rows), { kind: "rows", rowIds: ["r3"], anchorId: "r3", activeId: "r3" });
  assert.equal(reconcileSelection({ ...grid, rowIds: ["r1"] }, rows).kind, "none");
});

test("selected cells serialize as rows of tab-separated text without headers", () => {
  const range = extendSelection(grid, extendSelection(grid, selectCell(grid, cell("r1", "title")), "down"), "right");
  const text = { "r1:title": "Dune", "r1:status": "Reading", "r2:title": "Hyperion", "r2:status": "Line\none\ttab" } as Record<string, string>;
  assert.equal(
    serializeSelectedCells(grid, range, (address) => text[`${address.rowId}:${address.fieldId}`] ?? ""),
    "Dune\tReading\nHyperion\tLine one tab",
  );
  assert.equal(serializeSelectedCells(grid, NO_SELECTION, () => "x"), "");
});
