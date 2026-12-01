import { Plus } from "lucide-react";
import type { WorkspaceSummary } from "../../entities/workspace";
import type { NoteSummary } from "../../platform/api/note-api";
import {
  Badge,
  CardEntityIcon,
  FloatingRectPortal,
  Skeleton,
  WorkspaceEntityIcon,
  cn,
  type FloatingAnchorRect,
} from "../../shared/ui";

export type NoteMentionAnchorRect = FloatingAnchorRect;

export type NoteMentionMode = "link" | "embed";

export type NoteMentionPopoverProps = {
  open: boolean;
  anchorRect: NoteMentionAnchorRect | null;
  query: string;
  notes: NoteSummary[];
  workspaces?: WorkspaceSummary[];
  loading: boolean;
  selectedIndex: number;
  onSelectedIndexChange: (index: number) => void;
  onSelectNote: (note: NoteSummary) => void;
  onSelectWorkspace?: (workspace: WorkspaceSummary) => void;
  mode?: NoteMentionMode;
  onModeChange?: (mode: NoteMentionMode) => void;
  onCreateNote?: (title: string) => void;
  creating?: boolean;
};

export function NoteMentionPopover({
  open,
  anchorRect,
  query,
  notes,
  workspaces = [],
  loading,
  selectedIndex,
  onSelectedIndexChange,
  onSelectNote,
  onSelectWorkspace,
  mode = "link",
  onModeChange,
  onCreateNote,
  creating = false,
}: NoteMentionPopoverProps) {
  if (!open || !anchorRect) {
    return null;
  }

  const trimmedQuery = query.trim();
  const hasExactMatch = trimmedQuery.length > 0 &&
    notes.some((note) => note.label.trim().toLowerCase() === trimmedQuery.toLowerCase());
  const showCreateOption = Boolean(onCreateNote) && trimmedQuery.length > 0 && !hasExactMatch;
  const createIndex = notes.length + workspaces.length;
  const hasAnyResults = notes.length > 0 || workspaces.length > 0;

  return (
    <FloatingRectPortal
      rect={anchorRect}
      width={296}
      height={260}
      placement="below"
      role="listbox"
      ariaLabel="Link to Note or Workspace"
      dataAttr={{ "data-note-mention-popover": "" }}
      className="w-[296px] max-h-[260px] overflow-y-auto overscroll-contain no-scrollbar"
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1 text-2xs font-medium text-muted">
        <span className="truncate">{trimmedQuery ? `“${trimmedQuery}”` : "Link Note or Workspace"}</span>
        {onModeChange ? (
          <div
            className="inline-flex shrink-0 items-center rounded-md border border-line bg-canvas p-0.5"
            role="group"
            aria-label="Insertion mode"
          >
            {(["link", "embed"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={mode === option}
                className={cn(
                  "rounded px-1.5 py-0.5 text-2xs font-medium capitalize transition-colors",
                  mode === option ? "bg-tint text-ink" : "text-muted hover:text-ink",
                )}
                onClick={() => onModeChange(option)}
              >
                {option}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {loading && !hasAnyResults ? (
        <div className="grid gap-1 p-1" role="status" aria-live="polite" aria-label="Searching Notes">
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-full" />
        </div>
      ) : !hasAnyResults && !showCreateOption ? (
        <p className="m-0 px-2.5 py-3 text-center text-xs text-muted">
          No matching Cards or Workspaces
        </p>
      ) : (
        <div className="grid gap-0.5">
          {notes.length > 0 && workspaces.length > 0 && (
            <div className="px-2 pt-1 text-2xs font-medium text-muted">Cards</div>
          )}
          {notes.map((note, index) => {
            const title = note.label.trim() || "Untitled card";
            const isSelected = index === selectedIndex;
            return (
              <button
                key={note.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={cn(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                  isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                )}
                onMouseEnter={() => onSelectedIndexChange(index)}
                onClick={() => onSelectNote(note)}
              >
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <CardEntityIcon size={12} className="shrink-0 text-muted" />
                  <span className="truncate text-xs font-medium">{title}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {isSelected && mode === "link" && (
                    <span className="text-2xs text-muted">Shift+↵ embed</span>
                  )}
                  {note.tags && note.tags.length > 0 && (
                    <Badge variant="neutral" className="max-w-[76px] truncate">
                      #{note.tags[0].name}
                    </Badge>
                  )}
                </span>
              </button>
            );
          })}
          {workspaces.length > 0 && (
            <>
              <div className="px-2 pt-1 text-2xs font-medium text-muted">Workspaces</div>
              {workspaces.map((ws, offset) => {
                const index = notes.length + offset;
                const title = ws.title.trim() || "Untitled workspace";
                const isSelected = index === selectedIndex;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-75",
                      isSelected ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
                    )}
                    onMouseEnter={() => onSelectedIndexChange(index)}
                    onClick={() => onSelectWorkspace?.(ws)}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <WorkspaceEntityIcon size={12} className="text-success" />
                      <span className="truncate text-xs font-medium">{title}</span>
                    </span>
                    <Badge variant="neutral">Workspace</Badge>
                  </button>
                );
              })}
            </>
          )}
          {showCreateOption && (
            <button
              type="button"
              role="option"
              aria-selected={selectedIndex === createIndex}
              disabled={creating}
              className={cn(
                "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors duration-75 disabled:opacity-60",
                selectedIndex === createIndex ? "bg-tint text-ink" : "text-ink hover:bg-tint/60",
              )}
              onMouseEnter={() => onSelectedIndexChange(createIndex)}
              onClick={() => onCreateNote?.(trimmedQuery)}
            >
              <Plus size={12} className="shrink-0 text-accent" aria-hidden="true" />
              <span className="truncate text-xs font-medium">
                {creating ? `Creating “${trimmedQuery}”…` : `+ Create card “${trimmedQuery}”`}
              </span>
            </button>
          )}
        </div>
      )}
    </FloatingRectPortal>
  );
}
