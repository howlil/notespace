import { createFileRoute } from "@tanstack/react-router";
import { HighlightsPage } from "../app/pages/HighlightsPage";
import { deleteNoteHighlight, updateNoteHighlight } from "../platform/api/note-highlight-api";
import { listHighlightsOverview } from "../platform/api/note-transcript-api";
import { fetchAllWorkspaces } from "../platform/api/workspace-api";

export const Route = createFileRoute("/highlights")({
  ssr: false,
  component: HighlightsRoute,
});

function HighlightsRoute() {
  return (
    <HighlightsPage
      loadWorkspaces={() => fetchAllWorkspaces()}
      loadHighlightsOverview={(sourceNoteId) => listHighlightsOverview(sourceNoteId)}
      updateHighlight={updateNoteHighlight}
      deleteHighlight={deleteNoteHighlight}
    />
  );
}
