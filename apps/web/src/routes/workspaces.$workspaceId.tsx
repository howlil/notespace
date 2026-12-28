import { useEffect, useMemo, useState } from "react";
import { listPlacedNotesForMap } from "../platform/api/note-api";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { subscribeEntityEvents, subscribeLibraryChanges } from "../platform/api/library-invalidation";
import type { WorkspaceSummary } from "../entities/workspace";
import { fetchAllWorkspaces, getWorkspace } from "../platform/api/workspace-api";
import { WorkspacePage } from "../app/pages/WorkspacePage";

function liveWorkspaceMaps(allWorkspaces: WorkspaceSummary[]) {
  return {
    titles: Object.fromEntries(allWorkspaces.map((w) => [w.id, w.title])),
    parents: Object.fromEntries(allWorkspaces.map((w) => [w.id, w.parentId ?? null])),
    // Sub-board tiles say "Empty whiteboard" only when the target has no Canvas objects.
    canvasIds: allWorkspaces.filter((w) => w.hasCanvas).map((w) => w.id),
  };
}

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
      return { workspace, workspaces: liveWorkspaceMaps(allWorkspaces) };
    },
  },
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const location = useLocation();
  const focusNonce = location.state.__TSR_key ?? location.href;
  const [liveWorkspaces, setLiveWorkspaces] = useState(data.workspaces);

  useEffect(() => {
    setLiveWorkspaces(data.workspaces);
  }, [data.workspaces]);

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
          return { ...prev, titles: nextTitles, parents: nextParents };
        });
      }
    });
    let workspaceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubLibrary = subscribeLibraryChanges(() => {
      if (workspaceTimer !== null) clearTimeout(workspaceTimer);
      workspaceTimer = setTimeout(() => {
        workspaceTimer = null;
        void fetchAllWorkspaces()
          .then((allWorkspaces) => {
            if (!active) return;
            setLiveWorkspaces(liveWorkspaceMaps(allWorkspaces));
          })
          .catch(() => {});
      }, 250);
    });
    return () => {
      active = false;
      if (workspaceTimer !== null) clearTimeout(workspaceTimer);
      unsubEntity();
      unsubLibrary();
    };
  }, []);

  // Sub-board tiles list the Cards inside each child whiteboard; skip the fetch when there is no child.
  const workspaceId = data.workspace.id;
  const hasSubBoards = useMemo(
    () => Object.values(liveWorkspaces.parents).includes(workspaceId),
    [liveWorkspaces.parents, workspaceId],
  );
  const [cardsByWorkspace, setCardsByWorkspace] = useState<Map<string, Array<{ id: string; label: string }>>>();
  useEffect(() => {
    if (!hasSubBoards) return;
    let active = true;
    const load = () => {
      void listPlacedNotesForMap()
        .then((notes) => {
          if (!active) return;
          const next = new Map<string, Array<{ id: string; label: string }>>();
          for (const note of notes) {
            for (const id of note.workspaceIds) {
              const list = next.get(id) ?? [];
              list.push({ id: note.id, label: note.label || "Untitled card" });
              next.set(id, list);
            }
          }
          setCardsByWorkspace(next);
        })
        .catch(() => undefined);
    };
    load();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeLibraryChanges(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        load();
      }, 250);
    });
    return () => {
      active = false;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [hasSubBoards, workspaceId]);

  return (
    <WorkspacePage
      workspace={data.workspace}
      workspaceTitles={liveWorkspaces.titles}
      workspaceParents={liveWorkspaces.parents}
      canvasWorkspaceIds={liveWorkspaces.canvasIds}
      cardsByWorkspace={hasSubBoards ? cardsByWorkspace : undefined}
      focusNoteId={search.noteId}
      focusBlockId={search.blockId}
      focusSectionId={search.sectionId}
      focusNonce={focusNonce}
    />
  );
}
