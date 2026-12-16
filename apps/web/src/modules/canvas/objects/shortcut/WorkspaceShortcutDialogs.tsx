import { useEffect, useMemo, useRef, useState } from "react";
import { CornerUpRight } from "lucide-react";
import {
  Button,
  CommandListDialog,
  Dialog,
  DialogContent,
  DialogHeader,
  Input,
  Kbd,
  WorkspaceEntityIcon,
  cn,
} from "../../../../shared/ui";
import type { WorkspaceSummary } from "../../../../entities/workspace";
import { createWorkspace, fetchAllWorkspaces } from "../../../../platform/api/workspace-api";
import { notifyLibraryChanged } from "../../../../platform/api/library-invalidation";
import { useToast } from "../../../../shared/ui/feedback/toast-provider";

export function CreateSubBoardDialog({
  open,
  parentWorkspaceId,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  parentWorkspaceId: string;
  onOpenChange: (open: boolean) => void;
  onCreated: (workspace: { id: string; title: string; parentId: string | null }) => void;
}) {
  const { showToast } = useToast();
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setSubmitting(false);
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const created = await createWorkspace(trimmed, parentWorkspaceId);
      notifyLibraryChanged();
      onCreated({ id: created.id, title: created.title, parentId: created.parentId });
      onOpenChange(false);
    } catch (error) {
      showToast({
        kind: "error",
        message: error instanceof Error ? error.message : "Could not create sub-board.",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" aria-label="New sub-board">
        <DialogHeader title="New sub-board" closeLabel="Close" onClose={() => onOpenChange(false)} />
        <form onSubmit={(event) => void handleSubmit(event)} className="grid gap-3 pt-1">
          <Input
            ref={inputRef}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Sub-board title…"
            aria-label="Sub-board title"
            disabled={submitting}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={submitting || !title.trim()}>
              {submitting ? "Creating…" : "Create sub-board"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function WorkspaceShortcutPickerDialog({
  open,
  currentWorkspaceId,
  onOpenChange,
  onSelectWorkspace,
}: {
  open: boolean;
  currentWorkspaceId: string;
  onOpenChange: (open: boolean) => void;
  onSelectWorkspace: (workspace: WorkspaceSummary) => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [selected, setSelected] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected(0);
    setStatus("loading");
    let active = true;
    void fetchAllWorkspaces(Number.POSITIVE_INFINITY)
      .then((items) => {
        if (!active) return;
        setWorkspaces(items);
        setStatus("ready");
      })
      .catch(() => {
        if (!active) return;
        setStatus("error");
      });
    return () => { active = false; };
  }, [open, reloadNonce]);

  const titleById = useMemo(() => new Map(workspaces.map((item) => [item.id, item.title])), [workspaces]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return workspaces.filter((item) => {
      if (item.id === currentWorkspaceId) return false;
      if (!needle) return true;
      const parentTitle = item.parentId ? (titleById.get(item.parentId) ?? "") : "";
      return `${item.title} ${parentTitle}`.toLowerCase().includes(needle);
    });
  }, [currentWorkspaceId, query, titleById, workspaces]);

  function choose(item: WorkspaceSummary) {
    onSelectWorkspace(item);
    onOpenChange(false);
  }

  return (
    <CommandListDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Place workspace shortcut"
      description="Link to an existing board without changing its parent."
      size="md"
      query={query}
      onQueryChange={(next) => { setQuery(next); setSelected(0); }}
      placeholder="Filter workspaces…"
      searchRightSlot={<Kbd>Esc</Kbd>}
      status={status}
      loadingFallback={(
        <p className="m-0 px-2 py-3 text-sm text-muted" role="status" aria-live="polite">
          Loading workspaces…
        </p>
      )}
      errorMessage="Could not load workspaces."
      onRetry={() => setReloadNonce((n) => n + 1)}
      items={filtered}
      selectedIndex={selected}
      onSelectedIndexChange={setSelected}
      onSelect={(item) => {
        if (item) choose(item);
      }}
      emptyFallback={<p className="m-0 px-2 py-3 text-sm text-muted">No matching workspaces.</p>}
      renderItem={(item, { selected: isSelected, index }) => {
        const parentTitle = item.parentId ? titleById.get(item.parentId) : undefined;
        return (
          <button
            key={item.id}
            type="button"
            onMouseEnter={() => setSelected(index)}
            onClick={() => choose(item)}
            className={cn(
              "flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors",
              isSelected ? "bg-tint text-accent" : "text-ink hover:bg-tint/60",
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <WorkspaceEntityIcon size={14} className={cn("shrink-0", isSelected ? "text-accent" : "text-muted")} />
              <span className="truncate font-medium">{item.title}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted">
              {parentTitle && <span className="max-w-[140px] truncate">{parentTitle}</span>}
              <CornerUpRight size={12} aria-hidden="true" />
            </span>
          </button>
        );
      }}
    />
  );
}
