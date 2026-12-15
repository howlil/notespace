/* Selection model of the Tag Database table. Addresses use stable row (card) and field (property) ids;
 * grid order is only used to resolve a rectangle at the moment a selection changes. */

export const TITLE_FIELD = "title";

export type CellAddress = { rowId: string; fieldId: string };

export type TableGrid = {
  /** Visible cards in presentation order. */
  rowIds: readonly string[];
  /** Visible columns in presentation order, starting with the title. */
  fieldIds: readonly string[];
};

export type TableSelection =
  | { kind: "none" }
  | { kind: "cells"; anchor: CellAddress; active: CellAddress; rowIds: string[]; fieldIds: string[] }
  | { kind: "rows"; rowIds: string[]; anchorId: string; activeId: string };

export type Direction = "up" | "down" | "left" | "right";

export const NO_SELECTION: TableSelection = { kind: "none" };

function slice(order: readonly string[], a: string, b: string): string[] | null {
  const from = order.indexOf(a);
  const to = order.indexOf(b);
  if (from < 0 || to < 0) return null;
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

function step(order: readonly string[], id: string, delta: number): string | null {
  const index = order.indexOf(id);
  if (index < 0) return null;
  return order[Math.min(order.length - 1, Math.max(0, index + delta))] ?? null;
}

function neighbour(grid: TableGrid, from: CellAddress, direction: Direction): CellAddress | null {
  const rowId = direction === "up" ? step(grid.rowIds, from.rowId, -1) : direction === "down" ? step(grid.rowIds, from.rowId, 1) : from.rowId;
  const fieldId = direction === "left" ? step(grid.fieldIds, from.fieldId, -1) : direction === "right" ? step(grid.fieldIds, from.fieldId, 1) : from.fieldId;
  return rowId && fieldId ? { rowId, fieldId } : null;
}

export function selectCell(grid: TableGrid, address: CellAddress): TableSelection {
  if (!grid.rowIds.includes(address.rowId) || !grid.fieldIds.includes(address.fieldId)) return NO_SELECTION;
  return { kind: "cells", anchor: address, active: address, rowIds: [address.rowId], fieldIds: [address.fieldId] };
}

/** Plain arrows move one cell and collapse any range; they stop at the edges instead of wrapping. */
export function moveSelection(grid: TableGrid, selection: TableSelection, direction: Direction): TableSelection {
  if (selection.kind !== "cells") return selection;
  const next = neighbour(grid, selection.active, direction);
  return next ? selectCell(grid, next) : selection;
}

/** Shift+Arrow keeps the anchor and moves the active end, so the range can grow and shrink. */
export function extendSelection(grid: TableGrid, selection: TableSelection, direction: Direction): TableSelection {
  if (selection.kind === "rows") {
    if (direction !== "up" && direction !== "down") return selection;
    const activeId = step(grid.rowIds, selection.activeId, direction === "up" ? -1 : 1);
    const rowIds = activeId ? slice(grid.rowIds, selection.anchorId, activeId) : null;
    return activeId && rowIds ? { ...selection, rowIds, activeId } : selection;
  }
  if (selection.kind !== "cells") return selection;
  const active = neighbour(grid, selection.active, direction);
  if (!active) return selection;
  const rowIds = slice(grid.rowIds, selection.anchor.rowId, active.rowId);
  const fieldIds = slice(grid.fieldIds, selection.anchor.fieldId, active.fieldId);
  return rowIds && fieldIds ? { ...selection, active, rowIds, fieldIds } : selection;
}

/** Shift+Click: the range between the existing anchor and the clicked cell. */
export function extendSelectionTo(grid: TableGrid, selection: TableSelection, target: CellAddress): TableSelection {
  if (selection.kind !== "cells") return selectCell(grid, target);
  const rowIds = slice(grid.rowIds, selection.anchor.rowId, target.rowId);
  const fieldIds = slice(grid.fieldIds, selection.anchor.fieldId, target.fieldId);
  return rowIds && fieldIds ? { ...selection, active: target, rowIds, fieldIds } : selectCell(grid, target);
}

/** Cell → whole row → nothing. */
export function escapeSelection(selection: TableSelection): TableSelection {
  if (selection.kind === "cells") {
    return { kind: "rows", rowIds: [selection.active.rowId], anchorId: selection.active.rowId, activeId: selection.active.rowId };
  }
  return NO_SELECTION;
}

export type EnterResult = { selection: TableSelection; action: "edit" | "open" | null };

/** Rows and ranges resolve to their top-left cell; a lone title cell opens, a lone property cell edits. */
export function enterSelection(grid: TableGrid, selection: TableSelection): EnterResult {
  if (selection.kind === "rows") {
    const first = grid.rowIds.find((id) => selection.rowIds.includes(id));
    const field = grid.fieldIds[0];
    return { selection: first && field ? selectCell(grid, { rowId: first, fieldId: field }) : NO_SELECTION, action: null };
  }
  if (selection.kind !== "cells") return { selection, action: null };
  if (selection.rowIds.length > 1 || selection.fieldIds.length > 1) {
    const rowId = grid.rowIds.find((id) => selection.rowIds.includes(id));
    const fieldId = grid.fieldIds.find((id) => selection.fieldIds.includes(id));
    return { selection: rowId && fieldId ? selectCell(grid, { rowId, fieldId }) : NO_SELECTION, action: null };
  }
  return { selection, action: selection.active.fieldId === TITLE_FIELD ? "open" : "edit" };
}

/** Shift+Click on a row's selection area selects the consecutive rows between the anchor and the target. */
export function selectRowRange(grid: TableGrid, anchorId: string, targetId: string): TableSelection {
  const rowIds = slice(grid.rowIds, anchorId, targetId);
  return rowIds ? { kind: "rows", rowIds, anchorId, activeId: targetId } : NO_SELECTION;
}

/**
 * After the dataset or columns change. Rows and fields are matched by id, never by index. A range whose
 * rows are no longer the same consecutive block collapses to its active cell instead of retargeting.
 */
export function reconcileSelection(grid: TableGrid, selection: TableSelection): TableSelection {
  if (selection.kind === "cells") {
    const rows = new Set(grid.rowIds);
    const fields = new Set(grid.fieldIds);
    if (!rows.has(selection.active.rowId) || !fields.has(selection.active.fieldId)) return NO_SELECTION;
    const intact = selection.rowIds.every((id) => rows.has(id)) && selection.fieldIds.every((id) => fields.has(id));
    const block = slice(grid.rowIds, selection.rowIds[0]!, selection.rowIds.at(-1)!);
    const sameRows = intact && block?.length === selection.rowIds.length && block.every((id, index) => id === selection.rowIds[index]);
    const fieldBlock = slice(grid.fieldIds, selection.fieldIds[0]!, selection.fieldIds.at(-1)!);
    const sameFields = intact && fieldBlock?.length === selection.fieldIds.length && fieldBlock.every((id, index) => id === selection.fieldIds[index]);
    return sameRows && sameFields ? selection : selectCell(grid, selection.active);
  }
  if (selection.kind === "rows") {
    const rows = new Set(grid.rowIds);
    const rowIds = selection.rowIds.filter((id) => rows.has(id));
    if (rowIds.length === 0) return NO_SELECTION;
    const anchorId = rows.has(selection.anchorId) ? selection.anchorId : rowIds[0]!;
    const activeId = rows.has(selection.activeId) ? selection.activeId : rowIds.at(-1)!;
    return rowIds.length === selection.rowIds.length ? selection : { kind: "rows", rowIds, anchorId, activeId };
  }
  return selection;
}

/** The selected cells as addresses, in grid order, with duplicates and stale ids removed. */
export function selectedAddresses(grid: TableGrid, selection: TableSelection): CellAddress[] {
  if (selection.kind !== "cells") return [];
  const addresses: CellAddress[] = [];
  for (const rowId of grid.rowIds) {
    if (!selection.rowIds.includes(rowId)) continue;
    for (const fieldId of grid.fieldIds) {
      if (selection.fieldIds.includes(fieldId)) addresses.push({ rowId, fieldId });
    }
  }
  return addresses;
}

/** Rectangular text of the selected cells: one line per row, tab between columns, no header line. */
export function serializeSelectedCells(
  grid: TableGrid,
  selection: TableSelection,
  textOf: (address: CellAddress) => string,
): string {
  const addresses = selectedAddresses(grid, selection);
  const lines = new Map<string, string[]>();
  for (const address of addresses) {
    const cell = textOf(address).replace(/[\t\r\n]+/g, " ");
    const line = lines.get(address.rowId);
    if (line) line.push(cell);
    else lines.set(address.rowId, [cell]);
  }
  return [...lines.values()].map((line) => line.join("\t")).join("\n");
}
