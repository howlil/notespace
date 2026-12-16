import { createFileRoute } from "@tanstack/react-router";
import { ALLOWED_MEDIA_ACCEPT, uploadNoteMediaAsset } from "../platform/api/media-asset-api";
import { fetchMediaMetadata } from "../platform/api/note-transcript-api";
import {
  batchTrashNotes,
  createNote,
  deleteNote,
  duplicateNote,
  getNote,
  trashNote,
  updateNote,
} from "../platform/api/note-api";
import { fetchAllWorkspaces } from "../platform/api/workspace-api";
import { batchUpdateNoteTags, listTags } from "../platform/api/tag-api";
import { CardsPage } from "../app/pages/CardsPage";

export const Route = createFileRoute("/cards/")({
  ssr: false,
  component: CardsRoute,
});

function CardsRoute() {
  return (
    <CardsPage
      loadWorkspaces={() => fetchAllWorkspaces(Number.POSITIVE_INFINITY)}
      loadTags={listTags}
      createCard={createNote}
      trashCard={trashNote}
      duplicateCard={duplicateNote}
      batchTrashCards={batchTrashNotes}
      batchUpdateCardTags={batchUpdateNoteTags}
      deleteEmptyCard={deleteNote}
      getCard={getNote}
      updateCard={updateNote}
      uploadMediaAsset={uploadNoteMediaAsset}
      mediaAccept={ALLOWED_MEDIA_ACCEPT}
      resolveMediaTitle={async (url) => (await fetchMediaMetadata(url)).title}
    />
  );
}
