import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { WorkspaceSummary } from "../../entities/workspace";
import { Dialog, DialogContent, DialogDescription, DialogHeader, Skeleton } from "../../shared/ui";
import { queuePlaceNotesOnWorkspace } from "../shell/stores/active-workspace-store";

type PlacedCard = { id: string; title: string };

type PlaceCardInWorkspaceDialogProps = {
  note?: PlacedCard | null;
  /** Several selected cards placed together (Heptabase Cmd/Ctrl+M on a Card Library selection). */
  notes?: readonly PlacedCard[];
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
  onClose: () => void;
};

export function PlaceCardInWorkspaceDialog({
  note,
  notes,
  loadWorkspaces,
  onClose,
}: PlaceCardInWorkspaceDialogProps) {
  const navigate = useNavigate();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [workspacesLoading, setWorkspacesLoading] = useState(false);
  const targets = notes && notes.length > 0 ? notes : note ? [note] : [];
  const open = targets.length > 0;

  useEffect(() => {
    if (!open) return undefined;
    let mounted = true;
    setWorkspacesLoading(true);
    void loadWorkspaces()
      .then((items) => {
        if (mounted) setWorkspaces(items);
      })
      .catch(() => {
        if (mounted) setWorkspaces([]);
      })
      .finally(() => {
        if (mounted) setWorkspacesLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [loadWorkspaces, open]);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent size="sm" padded={false}>
        <DialogDescription className="sr-only">
          {targets.length > 1
            ? `Choose a Workspace Canvas to place these ${targets.length} linked cards on.`
            : "Choose a Workspace Canvas to place this linked card on."}
        </DialogDescription>
        <DialogHeader
          title={targets.length > 1 ? `Place ${targets.length} cards in workspace` : "Place card in workspace"}
          subtitle={targets.length > 1
            ? targets.slice(0, 3).map((item) => item.title.trim() || "Untitled card").join(", ") + (targets.length > 3 ? "…" : "")
            : targets[0]?.title.trim() || "Untitled card"}
          closeLabel="Cancel placement"
          onClose={onClose}
        />
        <div className="max-h-[300px] overflow-y-auto p-3 no-scrollbar">
          {workspacesLoading ? (
            <div className="grid gap-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : workspaces.length === 0 ? (
            <p className="m-0 text-center text-xs text-muted">No workspaces available yet.</p>
          ) : (
            <div className="grid gap-1">
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  className="flex w-full items-center justify-between rounded-md border border-line bg-surface px-3 py-2 text-left text-sm font-medium text-ink hover:border-accent hover:bg-tint/40"
                  onClick={() => {
                    if (!open) return;
                    const noteIds = targets.map((item) => item.id);
                    onClose();
                    queuePlaceNotesOnWorkspace(ws.id, noteIds);
                    void navigate({
                      to: "/workspaces/$workspaceId",
                      params: { workspaceId: ws.id },
                      search: { noteId: undefined },
                    });
                  }}
                >
                  <span className="truncate">{ws.title}</span>
                  <span className="text-xs text-accent">Place →</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
