import { createFileRoute } from "@tanstack/react-router";
import { listPlacedNotesForMap, type NoteSummary } from "../platform/api/note-api";
import {
  getMapCanvas,
  listAllWorkspaces,
  listRootWorkspaces,
  type CanvasState,
} from "../platform/api/workspace-api";
import { WorkspaceMapPage } from "../app/pages/WorkspaceMapPage";

const EMPTY_MAP_CANVAS: CanvasState = {
  canvas: { format: "excalidraw", version: 1, data: { elements: [], appState: {}, files: {} } },
  version: 1,
  updatedAt: "",
};

export const Route = createFileRoute("/map")({
  ssr: false,
  loader: async () => {
    const emptyPage = { items: [], offset: 0, limit: 50, total: 0, snapshot: "" };
    try {
      const [initialPage, allPage, initialMapCanvas, initialNotes] = await Promise.all([
        listRootWorkspaces({ limit: 50, snapshot: "start" }),
        listAllWorkspaces({ limit: 100, snapshot: "start" }),
        getMapCanvas().catch(() => EMPTY_MAP_CANVAS),
        listPlacedNotesForMap().catch(() => [] as NoteSummary[]),
      ]);

      return {
        initialView: "roots" as const,
        initialPage,
        initialError: null as string | null,
        initialAllWorkspaces: allPage.items,
        initialMapCanvas,
        initialNotes,
      };
    } catch (error) {
      return {
        initialView: "roots" as const,
        initialPage: emptyPage,
        initialError: error instanceof Error ? error.message : "Map could not be loaded.",
        initialAllWorkspaces: [],
        initialMapCanvas: EMPTY_MAP_CANVAS,
        initialNotes: [] as NoteSummary[],
      };
    }
  },
  component: MapRoute,
});

function MapRoute() {
  return <WorkspaceMapPage {...Route.useLoaderData()} />;
}
