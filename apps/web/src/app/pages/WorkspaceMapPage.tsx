import { Suspense, useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { prepareActiveWorkspaceForDelete } from "../shell/stores/active-workspace-store";
import { openAppSettings } from "../shell/stores/app-shell-store";
import { pruneDeletedWorkspace, syncEntityTitle } from "../shell/stores/browser-nav-store";
import { openWorkspaceFromCanvas } from "../shell/PersistentAppShell";
import { TabHistoryControls } from "../shell/TabHistoryControls";
import { LazyCanvasEditor } from "../../modules/canvas";
import {
  WorkspaceMapCanvas,
  useWorkspaceLibrary,
  type MapCanvasState,
  type MapNoteSummary,
} from "../../modules/library";
import type { WorkspacePage, WorkspaceSummary } from "../../entities/workspace";

type Props = {
  initialView: "roots" | "all";
  initialPage: WorkspacePage;
  initialError?: string | null;
  initialAllWorkspaces: WorkspaceSummary[];
  initialMapCanvas: MapCanvasState;
  initialNotes: MapNoteSummary[];
};

export function WorkspaceMapPage(props: Props) {
  const navigate = useNavigate();
  const library = useWorkspaceLibrary({
    ...props,
    beforeDeleteWorkspace: prepareActiveWorkspaceForDelete,
    onWorkspaceRenamed: (id, title) => syncEntityTitle({ kind: "workspace", workspaceId: id }, title),
    onWorkspaceDeleted: (id) => pruneDeletedWorkspace(id),
  });

  const handleOpenWorkspace = useCallback((workspaceId: string, options?: { background?: boolean }) => {
    const title = library.allWorkspaces.find((ws) => ws.id === workspaceId)?.title
      ?? library.items.find((ws) => ws.id === workspaceId)?.title
      ?? "Workspace";
    if (openWorkspaceFromCanvas(workspaceId, title, options?.background)) {
      void navigate({
        to: "/workspaces/$workspaceId",
        params: { workspaceId },
        search: { noteId: undefined },
      });
    }
  }, [library.allWorkspaces, library.items, navigate]);

  return (
    <WorkspaceMapCanvas
      model={library}
      initialMapCanvas={props.initialMapCanvas}
      initialNotes={props.initialNotes}
      topLeftBar={(
        <div className="flex min-w-0 items-center gap-1 text-sm text-muted">
          <TabHistoryControls />
          <span className="mx-0.5 h-3.5 w-px bg-line" aria-hidden="true" />
          <span className="px-1 font-medium text-ink">Map</span>
        </div>
      )}
      onOpenWorkspace={handleOpenWorkspace}
      onOpenDataSettings={() => openAppSettings("data")}
      renderCanvas={(canvasProps) => (
        <Suspense
          fallback={(
            <div className="flex h-full w-full items-center justify-center text-sm text-muted">
              Loading Map canvas…
            </div>
          )}
        >
          <LazyCanvasEditor mode="map" {...canvasProps} />
        </Suspense>
      )}
    />
  );
}
