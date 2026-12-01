import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { WorkspaceSummary } from "../../entities/workspace";
import { Dialog, DialogContent, DialogDescription, DialogHeader, Skeleton } from "../../shared/ui";
import { queuePlaceNoteOnWorkspace } from "../shell/active-workspace-store";

type PlaceCardInWorkspaceDialogProps = {
  note: { id: string; title: string } | null;
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
  onClose: () => void;
};

export function PlaceCardInWorkspaceDialog({
  note,
  loadWorkspaces,
  onClose,
}: PlaceCardInWorkspaceDialogProps) {
  const navigate = useNavigate();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [workspacesLoading, setWorkspacesLoading] = useState(false);

  useEffect(() => {
    if (!note) return undefined;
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
  }, [loadWorkspaces, note]);

  return (
    <Dialog open={Boolean(note)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="sm" padded={false}>
        <DialogDescription className="sr-only">
          Choose a Workspace Canvas to place this linked card on.
        </DialogDescription>
        <DialogHeader
          title="Place card in workspace"
          subtitle={note?.title.trim() || "Untitled card"}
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
                    if (!note) return;
                    const noteId = note.id;
                    onClose();
                    queuePlaceNoteOnWorkspace(ws.id, noteId);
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
