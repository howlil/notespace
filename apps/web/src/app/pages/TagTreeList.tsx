import { useState } from "react";
import { ChevronDown, ChevronRight, CornerDownRight, FolderInput, Pencil, Tags, Trash2 } from "lucide-react";
import type { Tag } from "../../modules/note-editor";
import { IconButton, Input, cn } from "../../shared/ui";

export type TagRow = { tag: Tag; depth: number; hasChildren: boolean; expanded: boolean };

const TOP_LEVEL = "__top__";

type TagTreeListProps = {
  rows: readonly TagRow[];
  selectedTagId: string | null;
  /** Valid new parents for a tag (cycle-guarded), excluding its current parent. */
  moveTargetsFor: (tag: Tag) => ReadonlyArray<{ id: string; label: string }>;
  onSelect: (tagId: string) => void;
  onToggle: (tagId: string) => void;
  onRename: (tagId: string, name: string) => void;
  onCreateSubtag: (parentId: string, name: string) => void;
  onMove: (tag: Tag, parentId: string | null) => void;
  onDelete: (tag: Tag) => void;
};

type RowEdit = { kind: "rename" | "subtag" | "move"; tagId: string; draft: string };

export function TagTreeList({
  rows,
  selectedTagId,
  moveTargetsFor,
  onSelect,
  onToggle,
  onRename,
  onCreateSubtag,
  onMove,
  onDelete,
}: TagTreeListProps) {
  const [edit, setEdit] = useState<RowEdit | null>(null);

  const commit = () => {
    if (!edit) return;
    setEdit(null);
    const name = edit.draft.trim().replace(/^#/, "");
    if (!name) return;
    if (edit.kind === "rename") onRename(edit.tagId, name);
    if (edit.kind === "subtag") onCreateSubtag(edit.tagId, name);
  };

  const nameForm = (label: string) => (
    <form
      className="flex min-w-0 flex-1 items-center gap-1 px-1 py-0.5"
      onSubmit={(e) => {
        e.preventDefault();
        commit();
      }}
    >
      <Input
        autoFocus
        aria-label={label}
        placeholder={label}
        value={edit?.draft ?? ""}
        onChange={(e) => {
          const draft = e.target.value;
          setEdit((prev) => (prev ? { ...prev, draft } : prev));
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setEdit(null);
          }
        }}
        className="h-7 text-xs"
      />
    </form>
  );

  return (
    <ul className="space-y-0.5">
      {rows.map(({ tag, depth, hasChildren, expanded }) => {
        const isSelected = tag.id === selectedTagId;
        const rowEdit = edit?.tagId === tag.id ? edit : null;
        const indent = { paddingLeft: `${depth * 12}px` };
        return (
          <li key={tag.id}>
            <div className="group flex items-center gap-0.5" style={indent}>
              {hasChildren ? (
                <button
                  type="button"
                  aria-label={`${expanded ? "Collapse" : "Expand"} #${tag.name}`}
                  aria-expanded={expanded}
                  onClick={() => onToggle(tag.id)}
                  className="grid size-4 shrink-0 place-items-center rounded-md text-muted hover:bg-tint hover:text-ink"
                >
                  {expanded ? (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3" aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="size-4 shrink-0" aria-hidden="true" />
              )}
              {rowEdit?.kind === "rename" ? (
                nameForm(`Rename #${tag.name}`)
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onSelect(tag.id)}
                    aria-current={isSelected ? "true" : undefined}
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                      isSelected ? "bg-tint font-medium text-accent" : "text-ink hover:bg-tint",
                    )}
                  >
                    <Tags className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    <span className="truncate">#{tag.name}</span>
                  </button>
                  <div className="flex w-0 shrink-0 items-center overflow-hidden opacity-0 group-focus-within:w-auto group-focus-within:opacity-100 group-hover:w-auto group-hover:opacity-100">
                    <IconButton
                      size="sm"
                      aria-label={`Add subtag under #${tag.name}`}
                      title="Add subtag"
                      onClick={() => setEdit({ kind: "subtag", tagId: tag.id, draft: "" })}
                    >
                      <CornerDownRight className="size-3" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      size="sm"
                      aria-label={`Move #${tag.name}`}
                      title="Move under…"
                      onClick={() => setEdit({ kind: "move", tagId: tag.id, draft: "" })}
                    >
                      <FolderInput className="size-3" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      size="sm"
                      aria-label={`Rename #${tag.name}`}
                      title="Rename"
                      onClick={() => setEdit({ kind: "rename", tagId: tag.id, draft: tag.name })}
                    >
                      <Pencil className="size-3" aria-hidden="true" />
                    </IconButton>
                    <IconButton
                      size="sm"
                      aria-label={`Delete #${tag.name}`}
                      title="Delete"
                      onClick={() => onDelete(tag)}
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </IconButton>
                  </div>
                </>
              )}
            </div>
            {rowEdit?.kind === "subtag" ? (
              <div className="flex" style={{ paddingLeft: `${(depth + 1) * 12 + 16}px` }}>
                {nameForm(`New subtag of #${tag.name}`)}
              </div>
            ) : null}
            {rowEdit?.kind === "move" ? (
              <div className="py-0.5 pr-1" style={{ paddingLeft: `${depth * 12 + 20}px` }}>
                <select
                  autoFocus
                  aria-label={`Move #${tag.name} under`}
                  value=""
                  onBlur={() => setEdit(null)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEdit(null);
                  }}
                  onChange={(e) => {
                    const target = e.target.value;
                    setEdit(null);
                    if (target) onMove(tag, target === TOP_LEVEL ? null : target);
                  }}
                  className="h-7 w-full rounded-md border border-line bg-canvas px-1.5 text-xs text-ink"
                >
                  <option value="">Move under…</option>
                  {tag.parentId ? <option value={TOP_LEVEL}>Make top-level</option> : null}
                  {moveTargetsFor(tag).map((target) => (
                    <option key={target.id} value={target.id}>
                      {target.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
