import type { Editor } from "@tiptap/core";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import {
  CellSelection,
  TableMap,
  addColumnAfter,
  addRowAfter,
  findTable,
  goToNextCell,
  isInTable,
  moveTableColumn as pmMoveTableColumn,
  moveTableRow as pmMoveTableRow,
  selectedRect,
  toggleHeaderColumn as pmToggleHeaderColumn,
} from "@tiptap/pm/tables";
import {
  generateBlockId,
  NOTE_HIGHLIGHT_TONES,
  normalizeNoteHexColor,
  type NoteTextAlign,
} from "../../../entities/note";
import { ADDRESSABLE_BLOCK_TYPE_SET } from "./block-identity";

const HIGHLIGHT_TONE_SET: ReadonlySet<string> = new Set(NOTE_HIGHLIGHT_TONES);

function parseCellBackground(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (HIGHLIGHT_TONE_SET.has(trimmed)) return trimmed;
  return normalizeNoteHexColor(trimmed);
}

function parseCellAlign(value: unknown): NoteTextAlign | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "left" || trimmed === "center" || trimmed === "right") return trimmed;
  return null;
}

function buildCellStyle(bg: string | null, align: NoteTextAlign | null): string | undefined {
  const parts: string[] = [];
  if (bg && bg.startsWith("#")) {
    parts.push(`background-color: color-mix(in srgb, ${bg} 24%, transparent)`);
  }
  if (align) {
    parts.push(`text-align: ${align}`);
  }
  return parts.length ? parts.join("; ") : undefined;
}

const sharedCellAttributes = {
  backgroundColor: {
    default: null as string | null,
    parseHTML: (element: HTMLElement) =>
      parseCellBackground(element.getAttribute("data-cell-bg") || element.style.backgroundColor || null),
    renderHTML: (attributes: Record<string, unknown>) => {
      const bg = parseCellBackground(attributes.backgroundColor);
      if (!bg) return {};
      const style = buildCellStyle(bg, null);
      return {
        "data-cell-bg": bg,
        ...(style ? { style } : {}),
      };
    },
  },
  textAlign: {
    default: null as NoteTextAlign | null,
    parseHTML: (element: HTMLElement) =>
      parseCellAlign(element.getAttribute("data-text-align") || element.style.textAlign || null),
    renderHTML: (attributes: Record<string, unknown>) => {
      const align = parseCellAlign(attributes.textAlign);
      if (!align) return {};
      return {
        "data-text-align": align,
        style: `text-align: ${align};`,
      };
    },
  },
};

export const NotespaceTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      headerColumn: {
        default: false,
        parseHTML: (element) => element.getAttribute("data-header-column") === "true",
        renderHTML: (attributes) => (attributes.headerColumn ? { "data-header-column": "true" } : {}),
      },
    };
  },

  addKeyboardShortcuts() {
    const parentShortcuts = this.parent?.() ?? {};
    return {
      ...parentShortcuts,

      Tab: () => {
        const { state, view } = this.editor;
        if (!isInTable(state)) return false;
        if (goToNextCell(1)(state, view.dispatch)) {
          return true;
        }
        // At final cell of the table: add a new row and move into its first cell
        if (addRowAfter(state, view.dispatch)) {
          return goToNextCell(1)(this.editor.state, this.editor.view.dispatch);
        }
        return false;
      },

      "Shift-Tab": () => {
        const { state, view } = this.editor;
        if (!isInTable(state)) return false;
        return goToNextCell(-1)(state, view.dispatch);
      },

      Escape: () => {
        const { state, view } = this.editor;
        if (!isInTable(state)) return false;

        if (state.selection instanceof CellSelection) {
          const table = findTable(state.selection.$from);
          if (!table) return false;
          const tr = state.tr.setSelection(NodeSelection.create(state.doc, table.pos));
          view.dispatch(tr);
          return true;
        }

        // Move from text selection inside cell to structured CellSelection on current cell
        const $from = state.selection.$from;
        for (let depth = $from.depth; depth > 0; depth -= 1) {
          const name = $from.node(depth).type.name;
          if (name === "tableCell" || name === "tableHeader") {
            const cellPos = $from.before(depth);
            const tr = state.tr.setSelection(CellSelection.create(state.doc, cellPos));
            view.dispatch(tr);
            return true;
          }
        }
        return false;
      },
    };
  },
}).configure({
  resizable: true,
});

export const NotespaceTableRow = TableRow;

export const NotespaceTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...sharedCellAttributes,
    };
  },
});

export const NotespaceTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...sharedCellAttributes,
    };
  },
});

function clonePmNodeWithFreshBlockIds(node: ProseMirrorNode, schema: Schema): ProseMirrorNode {
  if (node.isText) return node;
  const nextAttrs = ADDRESSABLE_BLOCK_TYPE_SET.has(node.type.name)
    ? { ...node.attrs, blockId: generateBlockId() }
    : node.attrs;
  if (node.childCount === 0) {
    return node.type.create(nextAttrs, null, node.marks);
  }
  const children: ProseMirrorNode[] = [];
  node.forEach((child) => {
    children.push(clonePmNodeWithFreshBlockIds(child, schema));
  });
  return node.type.create(nextAttrs, children, node.marks);
}

export function insertTableWithSize(
  editor: Editor,
  rows: number,
  cols: number,
  withHeaderRow = true,
): boolean {
  const safeRows = Math.max(1, Math.min(50, Math.floor(rows)));
  const safeCols = Math.max(1, Math.min(20, Math.floor(cols)));
  return editor
    .chain()
    .focus()
    .insertTable({ rows: safeRows, cols: safeCols, withHeaderRow })
    .run();
}

export function duplicateTableRow(editor: Editor): boolean {
  const { state, view } = editor;
  if (!isInTable(state)) return false;
  let rect;
  try {
    rect = selectedRect(state);
  } catch {
    return false;
  }
  const targetRowIndex = rect.bottom - 1;
  if (targetRowIndex < 0 || targetRowIndex >= rect.table.childCount) return false;

  const sourceRow = rect.table.child(targetRowIndex);
  const clonedRow = clonePmNodeWithFreshBlockIds(sourceRow, state.schema);

  // Compute exact insertion offset right after targetRowIndex inside table
  let insertOffset = rect.tableStart;
  for (let i = 0; i <= targetRowIndex; i += 1) {
    insertOffset += rect.table.child(i).nodeSize;
  }

  const tr = state.tr.insert(insertOffset, clonedRow);
  const firstCellCursor = Math.min(insertOffset + 3, tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(firstCellCursor)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function duplicateTableColumn(editor: Editor): boolean {
  const { state, view } = editor;
  if (!isInTable(state)) return false;
  let rect;
  try {
    rect = selectedRect(state);
  } catch {
    return false;
  }

  const colIndex = rect.right - 1;
  const map = rect.map;
  if (colIndex < 0 || colIndex >= map.width) return false;

  // Insert from bottom row to top row so earlier offsets remain stable
  const tr = state.tr;
  for (let row = map.height - 1; row >= 0; row -= 1) {
    const cellOffset = map.map[row * map.width + colIndex];
    // Skip merged cell continuations from previous rows
    if (row > 0 && map.map[(row - 1) * map.width + colIndex] === cellOffset) {
      continue;
    }
    const cellPos = rect.tableStart + cellOffset;
    const cellNode = state.doc.nodeAt(cellPos);
    if (!cellNode) continue;

    const clonedCell = clonePmNodeWithFreshBlockIds(cellNode, state.schema);
    tr.insert(cellPos + cellNode.nodeSize, clonedCell);
  }

  if (!tr.docChanged) return false;
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function moveTableRow(editor: Editor, direction: "up" | "down"): boolean {
  const { state, view } = editor;
  if (!isInTable(state)) return false;
  let rect;
  try {
    rect = selectedRect(state);
  } catch {
    return false;
  }

  const from = rect.top;
  const to = direction === "up" ? from - 1 : from + 1;
  if (to < 0 || to >= rect.map.height) return false;

  return pmMoveTableRow({ from, to, select: true })(state, view.dispatch);
}

export function moveTableColumn(editor: Editor, direction: "left" | "right"): boolean {
  const { state, view } = editor;
  if (!isInTable(state)) return false;
  let rect;
  try {
    rect = selectedRect(state);
  } catch {
    return false;
  }

  const from = rect.left;
  const to = direction === "left" ? from - 1 : from + 1;
  if (to < 0 || to >= rect.map.width) return false;

  return pmMoveTableColumn({ from, to, select: true })(state, view.dispatch);
}

export function setCellBackground(editor: Editor, color: string | null): boolean {
  const normalized = color === null ? null : parseCellBackground(color);
  return editor
    .chain()
    .focus()
    .setCellAttribute("backgroundColor", normalized)
    .run();
}

export function setCellTextAlign(editor: Editor, align: NoteTextAlign | null): boolean {
  const normalized = align === null ? null : parseCellAlign(align);
  return editor
    .chain()
    .focus()
    .setCellAttribute("textAlign", normalized)
    .run();
}

export function toggleTableHeaderColumn(editor: Editor): boolean {
  const { state, view } = editor;
  if (!isInTable(state)) return false;
  const table = findTable(state.selection.$from);
  if (!table) return false;

  const nextHeaderColumn = !table.node.attrs.headerColumn;
  // First toggle ProseMirror header column cells, then persist headerColumn attr on table
  const didToggleCells = pmToggleHeaderColumn(state, (tr) => {
    const mappedTablePos = tr.mapping.map(table.pos);
    const updatedTable = tr.doc.nodeAt(mappedTablePos);
    if (updatedTable && updatedTable.type.name === "table") {
      tr.setNodeAttribute(mappedTablePos, "headerColumn", nextHeaderColumn);
    }
    view.dispatch(tr);
  });

  if (didToggleCells) return true;

  const tr = state.tr.setNodeAttribute(table.pos, "headerColumn", nextHeaderColumn);
  view.dispatch(tr);
  return true;
}

function cellPlainText(cell: ProseMirrorNode): string {
  const paragraphs: string[] = [];
  cell.forEach((child) => {
    paragraphs.push(child.textContent);
  });
  return paragraphs.join(" ").replace(/[\t\r\n]+/g, " ").trim();
}

export function copyTableSelectionAsTsv(editor: Editor): string {
  const { state } = editor;
  if (!isInTable(state)) return "";
  let rect;
  try {
    rect = selectedRect(state);
  } catch {
    return "";
  }

  const lines: string[] = [];
  for (let row = rect.top; row < rect.bottom; row += 1) {
    const rowValues: string[] = [];
    for (let col = rect.left; col < rect.right; col += 1) {
      const cellOffset = rect.map.map[row * rect.map.width + col];
      const cellNode = state.doc.nodeAt(rect.tableStart + cellOffset);
      rowValues.push(cellNode ? cellPlainText(cellNode) : "");
    }
    lines.push(rowValues.join("\t"));
  }
  return lines.join("\n");
}

function parseTsvMatrix(tsv: string): string[][] {
  const normalized = tsv.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n$/, "");
  if (!normalized) return [];
  return normalized.split("\n").map((line) => line.split("\t"));
}

export function pasteTsvIntoTable(editor: Editor, tsv: string): boolean {
  const matrix = parseTsvMatrix(tsv);
  if (matrix.length === 0) return false;
  if (!isInTable(editor.state)) return false;

  const neededRows = matrix.length;
  const neededCols = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  if (neededCols === 0) return false;

  let rect;
  try {
    rect = selectedRect(editor.state);
  } catch {
    return false;
  }

  const startRow = rect.top;
  const startCol = rect.left;

  // Ensure table has enough rows and columns before filling cells
  const missingRows = startRow + neededRows - rect.map.height;
  for (let i = 0; i < missingRows; i += 1) {
    const currentRect = selectedRect(editor.state);
    const lastRowCellPos = currentRect.tableStart
      + currentRect.map.map[(currentRect.map.height - 1) * currentRect.map.width + startCol];
    const selTr = editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(lastRowCellPos + 1)));
    editor.view.dispatch(selTr);
    addRowAfter(editor.state, editor.view.dispatch);
  }

  const afterRowsRect = selectedRect(editor.state);
  const missingCols = startCol + neededCols - afterRowsRect.map.width;
  for (let i = 0; i < missingCols; i += 1) {
    const currentRect = selectedRect(editor.state);
    const lastColCellPos = currentRect.tableStart
      + currentRect.map.map[startRow * currentRect.map.width + (currentRect.map.width - 1)];
    const selTr = editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(lastColCellPos + 1)));
    editor.view.dispatch(selTr);
    addColumnAfter(editor.state, editor.view.dispatch);
  }

  // Write all matrix cells in a single transaction (reverse document order keeps positions exact)
  const latestState = editor.state;
  const table = findTable(latestState.selection.$from);
  if (!table) return false;
  const tableStart = table.pos + 1;
  const map = TableMap.get(table.node);
  const paragraphType = latestState.schema.nodes.paragraph;
  if (!paragraphType) return false;

  const updates: Array<{ pos: number; node: ProseMirrorNode; text: string }> = [];
  const seenOffsets = new Set<number>();

  for (let r = 0; r < neededRows; r += 1) {
    const targetRow = startRow + r;
    if (targetRow >= map.height) break;
    const rowData = matrix[r];
    for (let c = 0; c < rowData.length; c += 1) {
      const targetCol = startCol + c;
      if (targetCol >= map.width) break;
      const offset = map.map[targetRow * map.width + targetCol];
      if (seenOffsets.has(offset)) continue;
      seenOffsets.add(offset);
      const cellPos = tableStart + offset;
      const cellNode = latestState.doc.nodeAt(cellPos);
      if (cellNode) {
        updates.push({ pos: cellPos, node: cellNode, text: rowData[c] ?? "" });
      }
    }
  }

  if (updates.length === 0) return false;
  updates.sort((a, b) => b.pos - a.pos);

  const tr = latestState.tr;
  for (const item of updates) {
    const existingBlockId = typeof item.node.firstChild?.attrs?.blockId === "string"
      ? item.node.firstChild.attrs.blockId
      : generateBlockId();
    const contentNode = item.text
      ? paragraphType.create({ blockId: existingBlockId }, latestState.schema.text(item.text))
      : paragraphType.create({ blockId: existingBlockId });
    tr.replaceWith(item.pos + 1, item.pos + item.node.nodeSize - 1, contentNode);
  }

  editor.view.dispatch(tr.scrollIntoView());
  return true;
}
