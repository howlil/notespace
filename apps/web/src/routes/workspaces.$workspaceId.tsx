import { useEffect, useState } from "react";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { subscribeEntityEvents, subscribeLibraryChanges } from "../platform/api/library-invalidation";
import { fetchAllWorkspaces, getWorkspace } from "../platform/api/workspace-api";
import { WorkspacePage } from "../app/pages/WorkspacePage";

type WorkspaceSearch = {
  noteId?: string;
  blockId?: string;
  sectionId?: string;
};

export const Route = createFileRoute("/workspaces/$workspaceId")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): WorkspaceSearch => {
    const noteId = typeof search.noteId === "string" && search.noteId ? search.noteId : undefined;
    const blockId = typeof search.blockId === "string" && search.blockId ? search.blockId : undefined;
    const sectionId = typeof search.sectionId === "string" && search.sectionId ? search.sectionId : undefined;
    return {
      ...(noteId !== undefined ? { noteId } : {}),
      ...(blockId !== undefined ? { blockId } : {}),
      ...(sectionId !== undefined ? { sectionId } : {}),
    };
  },
  // A new Canvas session must never load stale versioned Canvas snapshots.
  preload: false,
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ params }) => {
      const [workspace, allWorkspaces] = await Promise.all([
        getWorkspace(params.workspaceId),
        fetchAllWorkspaces().catch(() => []),
      ]);
      const workspaceTitles = Object.fromEntries(allWorkspaces.map((w) => [w.id, w.title]));
      const workspaceParents = Object.fromEntries(allWorkspaces.map((w) => [w.id, w.parentId ?? null]));
      return { workspace, workspaceTitles, workspaceParents };
    },
  },
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const location = useLocation();
  const focusNonce = location.state.__TSR_key ?? location.href;
  const [liveWorkspaces, setLiveWorkspaces] = useState<{
    titles: Record<string, string>;
    parents: Record<string, string | null>;
  }>(() => ({
    titles: data.workspaceTitles,
    parents: data.workspaceParents,
  }));

  useEffect(() => {
    setLiveWorkspaces({
      titles: data.workspaceTitles,
      parents: data.workspaceParents,
    });
  }, [data.workspaceParents, data.workspaceTitles]);

  useEffect(() => {
    let active = true;
    const unsubEntity = subscribeEntityEvents((event) => {
      if (event.kind === "workspace-renamed") {
        setLiveWorkspaces((prev) => ({
          ...prev,
          titles: { ...prev.titles, [event.workspaceId]: event.title },
        }));
      } else if (event.kind === "workspace-deleted") {
        setLiveWorkspaces((prev) => {
          const nextTitles = { ...prev.titles };
          const nextParents = { ...prev.parents };
          delete nextTitles[event.workspaceId];
          delete nextParents[event.workspaceId];
          return { titles: nextTitles, parents: nextParents };
        });
      }
    });
    const unsubLibrary = subscribeLibraryChanges(() => {
      void fetchAllWorkspaces()
        .then((allWorkspaces) => {
          if (!active) return;
          setLiveWorkspaces({
            titles: Object.fromEntries(allWorkspaces.map((w) => [w.id, w.title])),
            parents: Object.fromEntries(allWorkspaces.map((w) => [w.id, w.parentId ?? null])),
          });
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      unsubEntity();
      unsubLibrary();
    };
  }, []);

  return (
    <WorkspacePage
      workspace={data.workspace}
      workspaceTitles={liveWorkspaces.titles}
      workspaceParents={liveWorkspaces.parents}
      focusNoteId={search.noteId}
      focusBlockId={search.blockId}
      focusSectionId={search.sectionId}
      focusNonce={focusNonce}
    />
  );
}
