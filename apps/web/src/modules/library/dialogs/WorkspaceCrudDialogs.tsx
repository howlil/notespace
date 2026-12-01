import { useMemo } from "react";
import { Button, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, Input } from "../../../shared/ui";
import { WorkspaceMoveDialog } from "../explorer/WorkspaceMoveDialog";
import type { WorkspaceLibraryModel } from "../collection/use-workspace-library";

type WorkspaceCrudDialogsProps = {
  model: WorkspaceLibraryModel;
  allowTopLevelCreate?: boolean;
};

export function WorkspaceCrudDialogs({
  model,
  allowTopLevelCreate = false,
}: WorkspaceCrudDialogsProps) {
  const {
    allWorkspaces,
    items,
    creatingWorkspace,
    creatingParentId,
    newWorkspaceTitle,
    createLoading,
    deletingWorkspace,
    movingWorkspace,
    setCreatingWorkspace,
    setCreatingParentId,
    setNewWorkspaceTitle,
    setDeletingWorkspace,
    setMovingWorkspace,
    handleCreateWorkspace,
    confirmDeleteWorkspace,
    moveWorkspaceToParent,
  } = model;

  const creatingParentWorkspace = useMemo(
    () => (
      creatingParentId
        ? allWorkspaces.find((ws) => ws.id === creatingParentId) ?? items.find((ws) => ws.id === creatingParentId)
        : undefined
    ),
    [allWorkspaces, creatingParentId, items],
  );

  const isSubWorkspace = !allowTopLevelCreate || Boolean(creatingParentId);
  const createDialogOpen = allowTopLevelCreate ? creatingWorkspace : creatingWorkspace && Boolean(creatingParentId);

  const closeCreateDialog = () => {
    if (!createLoading) {
      setCreatingWorkspace(false);
      setCreatingParentId(null);
      setNewWorkspaceTitle("");
    }
  };

  return (
    <>
      <Dialog
        open={createDialogOpen}
        onOpenChange={(open) => {
          if (!open) closeCreateDialog();
        }}
      >
        <DialogContent size="sm" padded={false}>
          <DialogDescription className="sr-only">
            {isSubWorkspace
              ? "Create a nested sub-workspace inside the selected workspace."
              : "Create a new top-level workspace."}
          </DialogDescription>
          <DialogHeader
            title={isSubWorkspace ? "New sub-workspace" : "New workspace"}
            subtitle={creatingParentWorkspace ? `Inside “${creatingParentWorkspace.title}”` : undefined}
            closeLabel={isSubWorkspace ? "Cancel new sub-workspace" : "Cancel new workspace"}
            onClose={closeCreateDialog}
          />
          <form onSubmit={(event) => { void handleCreateWorkspace(event); }} className="grid gap-3 p-4">
            <Input
              autoFocus
              aria-label={isSubWorkspace ? "Sub-workspace name" : "Workspace name"}
              placeholder={isSubWorkspace ? "Sub-workspace name" : "Workspace name"}
              value={newWorkspaceTitle}
              onChange={(event) => setNewWorkspaceTitle(event.target.value)}
              disabled={createLoading}
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={createLoading}
                onClick={closeCreateDialog}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={!newWorkspaceTitle.trim() || createLoading}>
                {createLoading ? "Creating…" : "Create"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <WorkspaceMoveDialog
        workspace={movingWorkspace}
        onOpenChange={(open) => { if (!open) setMovingWorkspace(null); }}
        onSelectParent={async (targetParentId) => {
          if (movingWorkspace) await moveWorkspaceToParent(movingWorkspace, targetParentId);
        }}
      />

      <ConfirmDialog
        open={!!deletingWorkspace}
        title="Move to Trash?"
        description={deletingWorkspace
          ? deletingWorkspace.childCount > 0
            ? `“${deletingWorkspace.title}” will be moved to Trash (includes ${deletingWorkspace.childCount} ${deletingWorkspace.childCount === 1 ? "sub-board" : "sub-boards"}; cards remain in Library).`
            : `“${deletingWorkspace.title}” will be moved to Trash.`
          : ""}
        confirmLabel={deletingWorkspace && deletingWorkspace.childCount > 0
          ? `Move to Trash (includes ${deletingWorkspace.childCount} ${deletingWorkspace.childCount === 1 ? "sub-board" : "sub-boards"})`
          : "Move to Trash"}
        onOpenChange={(open) => { if (!open) setDeletingWorkspace(null); }}
        onConfirm={() => void confirmDeleteWorkspace()}
      />
    </>
  );
}
