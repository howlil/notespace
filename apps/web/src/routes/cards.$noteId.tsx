import { createFileRoute } from "@tanstack/react-router";
import { getNote, trashNote } from "../platform/api/note-api";
import { listAllWorkspaces } from "../platform/api/workspace-api";
import { CardDetailPage } from "../app/pages/CardDetailPage";

export const Route = createFileRoute("/cards/$noteId")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { blockId?: string; page?: number; highlightId?: string; t?: number } => {
    const rawPage = typeof search.page === "number"
      ? search.page
      : typeof search.page === "string" && search.page.trim()
        ? Number.parseInt(search.page, 10)
        : Number.NaN;
    const rawT = typeof search.t === "number"
      ? search.t
      : typeof search.t === "string" && search.t.trim()
        ? Number.parseFloat(search.t)
        : Number.NaN;
    return {
      blockId: typeof search.blockId === "string" && search.blockId.trim() ? search.blockId : undefined,
      page: Number.isInteger(rawPage) && rawPage > 0 ? rawPage : undefined,
      highlightId: typeof search.highlightId === "string" && search.highlightId.trim() ? search.highlightId.trim() : undefined,
      t: Number.isFinite(rawT) && rawT >= 0 ? rawT : undefined,
    };
  },
  loader: async ({ params }) => {
    const note = await getNote(params.noteId);
    return { note };
  },
  component: CardDetailRoute,
});

function CardDetailRoute() {
  const { note } = Route.useLoaderData();
  const search = Route.useSearch();
  return (
    <CardDetailPage
      note={note}
      blockId={search.blockId}
      initialPage={search.page}
      initialHighlightId={search.highlightId}
      initialTimestamp={search.t}
      trashCard={trashNote}
      loadWorkspaces={async () => {
        const page = await listAllWorkspaces({ limit: 50, snapshot: "start" });
        return page.items;
      }}
    />
  );
}
