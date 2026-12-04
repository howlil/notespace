import { Copy, Columns3, Merge, Plus, Rows3, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../../shared/ui";
import {
  addTableColumn,
  addTableRow,
  mergeTableCellRight,
  removeTableColumn,
  removeTableRow,
} from "./model/markdown-table";

export type NoteTableBlockProps = {
  rawMarkdown: string;
  blockId?: string;
  headers: Array<{ rawText: string; content: ReactNode; align?: "left" | "center" | "right" }>;
  rows: Array<Array<{ rawText: string; content: ReactNode; align?: "left" | "center" | "right" }>>;
  onRewriteTable?: (nextMarkdown: string) => void;
};

export function NoteTableBlock({
  rawMarkdown,
  blockId,
  headers,
  rows,
  onRewriteTable,
}: NoteTableBlockProps) {
  const [firstColHeader, setFirstColHeader] = useState(false);
  const [copiedTsv, setCopiedTsv] = useState(false);
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number } | null>(null);

  const activeCell =
    selectedCell
    && selectedCell.row >= 0
    && selectedCell.row < rows.length
    && selectedCell.col >= 0
    && selectedCell.col < headers.length
    && rows[selectedCell.row]?.[selectedCell.col]?.rawText.trim() !== "<<"
      ? selectedCell
      : null;

  let activeColSpan = 1;
  if (activeCell) {
    const activeRow = rows[activeCell.row];
    while (
      activeCell.col + activeColSpan < activeRow.length
      && activeRow[activeCell.col + activeColSpan].rawText.trim() === "<<"
    ) {
      activeColSpan += 1;
    }
  }
  const canMergeRight = Boolean(
    activeCell && activeCell.col + activeColSpan < headers.length,
  );

  const handleCopyTsv = () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    const lines = [
      headers.map((h) => h.rawText).join("\t"),
      ...rows.map((row) => row.map((c) => c.rawText).join("\t")),
    ].join("\n");
    void navigator.clipboard.writeText(lines).then(() => {
      setCopiedTsv(true);
      window.setTimeout(() => setCopiedTsv(false), 1200);
    }).catch(() => {});
  };

  return (
    <div className="group/table relative my-2 overflow-x-auto rounded-lg border border-line bg-surface" data-note-block-id={blockId}>
      {onRewriteTable && (
        <div className="flex flex-wrap items-center justify-end gap-1 border-b border-line/60 bg-canvas/70 px-2 py-1 text-2xs text-muted">
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => onRewriteTable(addTableRow(rawMarkdown, activeCell?.row))}
            className="pointer-events-auto inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-tint hover:text-ink"
          >
            <Plus size={11} aria-hidden="true" />
            <Rows3 size={11} aria-hidden="true" />
            <span>Row</span>
          </button>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => onRewriteTable(addTableColumn(rawMarkdown, activeCell?.col))}
            className="pointer-events-auto inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-tint hover:text-ink"
          >
            <Plus size={11} aria-hidden="true" />
            <Columns3 size={11} aria-hidden="true" />
            <span>Col</span>
          </button>
          {rows.length > 1 && (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => onRewriteTable(removeTableRow(rawMarkdown, activeCell ? activeCell.row : rows.length - 1))}
              className="pointer-events-auto inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-tint hover:text-danger"
              title={activeCell ? "Remove selected row" : "Remove last row"}
            >
              <Trash2 size={11} aria-hidden="true" />
              <span>Row</span>
            </button>
          )}
          {headers.length > 1 && (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => onRewriteTable(removeTableColumn(rawMarkdown, activeCell ? activeCell.col : headers.length - 1))}
              className="pointer-events-auto inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-tint hover:text-danger"
              title={activeCell ? "Remove selected column" : "Remove last column"}
            >
              <Trash2 size={11} aria-hidden="true" />
              <span>Col</span>
            </button>
          )}
          {rows.length > 0 && headers.length > 1 && (
            <button
              type="button"
              disabled={!canMergeRight}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                if (!activeCell || !canMergeRight) return;
                onRewriteTable(mergeTableCellRight(rawMarkdown, activeCell.row, activeCell.col));
              }}
              className={cn(
                "pointer-events-auto inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 transition-colors",
                canMergeRight ? "hover:bg-tint hover:text-ink" : "cursor-not-allowed opacity-40",
              )}
              title={canMergeRight ? "Merge selected cell right" : "Select a cell (not in last column) to merge right"}
            >
              <Merge size={11} aria-hidden="true" />
              <span>Merge</span>
            </button>
          )}
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => setFirstColHeader((prev) => !prev)}
            className={cn(
              "pointer-events-auto rounded px-1.5 py-0.5 transition-colors",
              firstColHeader ? "bg-tint text-ink" : "hover:bg-tint hover:text-ink",
            )}
          >
            Header col
          </button>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={handleCopyTsv}
            className="pointer-events-auto inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-tint hover:text-ink"
          >
            <Copy size={11} aria-hidden="true" />
            <span>{copiedTsv ? "Copied" : "TSV"}</span>
          </button>
        </div>
      )}

      <table className="m-0 w-full border-collapse text-left text-xs">
        <thead className="bg-canvas">
          <tr>
            {headers.map((cell, i) => (
              <th
                key={i}
                style={{ textAlign: cell.align }}
                className="border-b border-r border-line px-2.5 py-1.5 font-semibold text-ink last:border-r-0"
              >
                {cell.content}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => {
            const cells: ReactNode[] = [];
            for (let c = 0; c < row.length; c += 1) {
              const cell = row[c];
              if (cell.rawText.trim() === "<<") {
                continue;
              }
              let colSpan = 1;
              while (c + colSpan < row.length && row[c + colSpan].rawText.trim() === "<<") {
                colSpan += 1;
              }
              const isRowHeader = firstColHeader && c === 0;
              const isSelected = Boolean(onRewriteTable && activeCell && activeCell.row === r && activeCell.col === c);
              cells.push(
                <td
                  key={c}
                  colSpan={colSpan > 1 ? colSpan : undefined}
                  style={{ textAlign: cell.align }}
                  aria-selected={isSelected || undefined}
                  onPointerDown={onRewriteTable ? (event) => event.stopPropagation() : undefined}
                  onClick={onRewriteTable ? () => {
                    setSelectedCell((prev) => (prev?.row === r && prev.col === c ? null : { row: r, col: c }));
                  } : undefined}
                  className={cn(
                    "border-b border-r border-line/70 px-2.5 py-1.5 text-ink last:border-r-0",
                    isRowHeader && "bg-canvas font-medium",
                    onRewriteTable && "pointer-events-auto cursor-pointer",
                    isSelected && "bg-tint/40 ring-2 ring-inset ring-accent",
                  )}
                >
                  {cell.content}
                </td>,
              );
            }
            return (
              <tr key={r} className="last:[&>td]:border-b-0">
                {cells}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
