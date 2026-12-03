import { createFileRoute } from "@tanstack/react-router";
import { ALLOWED_MEDIA_ACCEPT, uploadNoteMediaAsset } from "../platform/api/media-asset-api";
import { fetchMediaMetadata } from "../platform/api/note-transcript-api";
import {
  createNote,
  deleteNote,
  getNote,
  trashNote,
  updateNote,
} from "../platform/api/note-api";
import { listAllWorkspaces } from "../platform/api/workspace-api";
import { listTags } from "../platform/api/tag-api";
import { CardsPage } from "../app/pages/CardsPage";

export const Route = createFileRoute("/cards/")({
  ssr: false,
  component: CardsRoute,
});

function CardsRoute() {
  return (
    <CardsPage
      loadWorkspaces={async () => {
        const page = await listAllWorkspaces({ limit: 50, snapshot: "start" });
        return page.items;
      }}
      loadTags={listTags}
      createCard={createNote}
      trashCard={trashNote}
      deleteEmptyCard={deleteNote}
      getCard={getNote}
      updateCard={updateNote}
      uploadMediaAsset={uploadNoteMediaAsset}
      mediaAccept={ALLOWED_MEDIA_ACCEPT}
      resolveMediaTitle={async (url) => (await fetchMediaMetadata(url)).title}
    />
  );
}
