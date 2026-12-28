import { memo, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  FolderInput,
  Hash,
  MoreHorizontal,
  Pencil,
  Trash2,
} from "lucide-react";
import type { Tag } from "../../../modules/note-editor";
import {
  AnchoredPopover,
  IconButton,
  Input,
  MenuDivider,
  MenuItem,
  cn,
} from "../../../shared/ui";

export type TagRow = { tag: Tag; depth: number; hasChildren: boolean; expanded: boolean };

type TagTreeListProps = {
  rows: readonly TagRow[];
  selectedTagId: string | null;
  /** Valid new parents for a tag (cycle-guarded), excluding its current parent. */
  moveTargetsFor: (tag: Tag) => ReadonlyArray<{ id: string; label: string }>;
  onSelect: (tagId: string) => void;
  onPrefetch?: (tagId: string) => void;
  onToggle: (tagId: string) => void;
  onRename: (tagId: string, name: string) => void;
  onCreateSubtag: (parentId: string, name: string) => void;
  onMove: (tag: Tag, parentId: string | null) => void;
  onDelete: (tag: Tag) => void;
};

type RowEdit = { kind: "rename" | "subtag"; tagId: string; draft: string };
type RowMenuMode = "actions" | "move";

const TagRowItem = memo(function TagRowItem({
  row,
  isSelected,
  hasTreeHierarchy,
  rowEdit,
  moveTargetsFor,
  onSelect,
  onPrefetch,
  onToggle,
  onStartEdit,
  onDraftChange,
  onCommitEdit,
  onCancelEdit,
  onMove,
  onDelete,
}: {
  row: TagRow;
  isSelected: boolean;
  hasTreeHierarchy: boolean;
  rowEdit: RowEdit | null;
  moveTargetsFor: (tag: Tag) => ReadonlyArray<{ id: string; label: string }>;
  onSelect: (tagId: string) => void;
  onPrefetch?: (tagId: string) => void;
  onToggle: (tagId: string) => void;
  onStartEdit: (next: RowEdit) => void;
  onDraftChange: (draft: string) => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onMove: (tag: Tag, parentId: string | null) => void;
  onDelete: (tag: Tag) => void;
}) {
  const { tag, depth, hasChildren, expanded } = row;
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuMode, setMenuMode] = useState<RowMenuMode>("actions");
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Only compute valid move targets when this row's popover menu is actually open (avoids O(N^2 log N) work on every render).
  const moveTargets = useMemo(
    () => (menuOpen ? moveTargetsFor(tag) : []),
    [menuOpen, moveTargetsFor, tag],
  );

  const openMenu = (mode: RowMenuMode = "actions") => {
    setMenuMode(mode);
    setMenuOpen(true);
  };

  const closeMenu = () => {
    setMenuOpen(false);
    setMenuMode("actions");
  };

  const renderInlineForm = (label: string) => (
    <form
      className="flex min-w-0 flex-1 items-center gap-1 py-0.5"
      onSubmit={(e) => {
        e.preventDefault();
        onCommitEdit();
      }}
    >
      <Input
        autoFocus
        aria-label={label}
        placeholder={label}
        value={rowEdit?.draft ?? ""}
        onChange={(e) => onDraftChange(e.target.value)}
        onBlur={onCommitEdit}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancelEdit();
          }
        }}
        className="h-7 text-xs"
      />
    </form>
  );

  const canMove = Boolean(tag.parentId) || moveTargets.length > 0;
  const moveItemCount = (tag.parentId ? 1 : 0) + moveTargets.length;

  return (
    <li>
      <div
        className={cn(
          "group flex h-8 items-center gap-1 rounded-md px-1.5 transition-colors",
          rowEdit?.kind === "rename"
            ? "bg-transparent"
            : isSelected
              ? "bg-tint font-medium text-accent"
              : "text-ink hover:bg-tint",
        )}
        style={{ paddingLeft: `${depth * 14 + 6}px` }}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu("actions");
        }}
      >
        {hasTreeHierarchy && (
          hasChildren ? (
            <button
              type="button"
              aria-label={`${expanded ? "Collapse" : "Expand"} #${tag.name}`}
              aria-expanded={expanded}
              onClick={(event) => {
                event.stopPropagation();
                onToggle(tag.id);
              }}
              className="grid size-4 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              {expanded ? (
                <ChevronDown className="size-3" aria-hidden="true" />
              ) : (
                <ChevronRight className="size-3" aria-hidden="true" />
              )}
            </button>
          ) : (
            <span className="size-4 shrink-0" aria-hidden="true" />
          )
        )}

        {rowEdit?.kind === "rename" ? (
          renderInlineForm(`Rename #${tag.name}`)
        ) : (
          <>
            <button
              type="button"
              onClick={() => onSelect(tag.id)}
              onPointerEnter={onPrefetch ? () => onPrefetch(tag.id) : undefined}
              aria-current={isSelected ? "true" : undefined}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 text-left text-xs focus-visible:outline-2 focus-visible:outline-accent"
            >
              <Hash
                className={cn(
                  "size-3.5 shrink-0",
                  isSelected ? "text-accent" : "text-muted",
                )}
                aria-hidden="true"
              />
              <span className="truncate">{tag.name}</span>
            </button>
            <IconButton
              ref={triggerRef}
              type="button"
              size="xs"
              active={menuOpen}
              aria-label={`Actions for #${tag.name}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="Tag actions"
              className={cn(
                "shrink-0 transition-opacity",
                menuOpen
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
              )}
              onClick={(event) => {
                event.stopPropagation();
                if (menuOpen) closeMenu();
                else openMenu("actions");
              }}
            >
              <MoreHorizontal className="size-3.5" aria-hidden="true" />
            </IconButton>
            <AnchoredPopover
              open={menuOpen}
              anchorRef={triggerRef}
              onClose={closeMenu}
              width={196}
              height={menuMode === "move" ? Math.min(240, Math.max(80, (moveItemCount + 1) * 30 + 16)) : 156}
              horizontalAlignment="end"
              role="menu"
              aria-label={`Actions for #${tag.name}`}
              className="p-1"
            >
              {menuMode === "actions" ? (
                <>
                  <MenuItem
                    icon={<CornerDownRight size={13} aria-hidden="true" />}
                    label="Add subtag"
                    onClick={() => {
                      closeMenu();
                      onStartEdit({ kind: "subtag", tagId: tag.id, draft: "" });
                    }}
                  />
                  {canMove && (
                    <MenuItem
                      icon={<FolderInput size={13} aria-hidden="true" />}
                      label="Move under…"
                      onClick={() => setMenuMode("move")}
                    />
                  )}
                  <MenuItem
                    icon={<Pencil size={13} aria-hidden="true" />}
                    label="Rename"
                    onClick={() => {
                      closeMenu();
                      onStartEdit({ kind: "rename", tagId: tag.id, draft: tag.name });
                    }}
                  />
                  <MenuDivider />
                  <MenuItem
                    icon={<Trash2 size={13} aria-hidden="true" />}
                    label="Delete"
                    danger
                    onClick={() => {
                      closeMenu();
                      onDelete(tag);
                    }}
                  />
                </>
              ) : (
                <div className="max-h-52 overflow-y-auto no-scrollbar">
                  <div className="px-2 py-1 text-2xs font-medium text-muted">Move under</div>
                  {tag.parentId && (
                    <MenuItem
                      label="Top level"
                      onClick={() => {
                        closeMenu();
                        onMove(tag, null);
                      }}
                    />
                  )}
                  {moveTargets.map((target) => (
                    <MenuItem
                      key={target.id}
                      icon={<Hash size={12} aria-hidden="true" />}
                      label={target.label.replace(/^#/, "")}
                      onClick={() => {
                        closeMenu();
                        onMove(tag, target.id);
                      }}
                    />
                  ))}
                </div>
              )}
            </AnchoredPopover>
          </>
        )}
      </div>
      {rowEdit?.kind === "subtag" && (
        <div
          className="pr-1.5"
          style={{ paddingLeft: `${(depth + 1) * 14 + (hasTreeHierarchy ? 22 : 6)}px` }}
        >
          {renderInlineForm(`New subtag of #${tag.name}`)}
        </div>
      )}
    </li>
  );
});

export function TagTreeList({
  rows,
  selectedTagId,
  moveTargetsFor,
  onSelect,
  onPrefetch,
  onToggle,
  onRename,
  onCreateSubtag,
  onMove,
  onDelete,
}: TagTreeListProps) {
  const [edit, setEdit] = useState<RowEdit | null>(null);
  const committedRef = useRef(false);

  const startEdit = (next: RowEdit) => {
    committedRef.current = false;
    setEdit(next);
  };

  const cancelEdit = () => {
    committedRef.current = true;
    setEdit(null);
  };

  const commit = () => {
    if (!edit || committedRef.current) return;
    committedRef.current = true;
    const current = edit;
    setEdit(null);
    const name = current.draft.trim().replace(/^#/, "");
    if (!name) return;
    if (current.kind === "rename") onRename(current.tagId, name);
    if (current.kind === "subtag") onCreateSubtag(current.tagId, name);
  };

  const handleDraftChange = (draft: string) => setEdit((prev) => (prev ? { ...prev, draft } : prev));
  const hasTreeHierarchy = rows.some((row) => row.hasChildren || row.depth > 0);

  return (
    <ul className="space-y-0.5">
      {rows.map((row) => (
        <TagRowItem
          key={row.tag.id}
          row={row}
          isSelected={row.tag.id === selectedTagId}
          hasTreeHierarchy={hasTreeHierarchy}
          rowEdit={edit?.tagId === row.tag.id ? edit : null}
          moveTargetsFor={moveTargetsFor}
          onSelect={onSelect}
          onPrefetch={onPrefetch}
          onToggle={onToggle}
          onStartEdit={startEdit}
          onDraftChange={handleDraftChange}
          onCommitEdit={commit}
          onCancelEdit={cancelEdit}
          onMove={onMove}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}
