import { createFileRoute } from "@tanstack/react-router";
import { notifyLibraryChanged } from "../platform/api/library-invalidation";
import { createNote, getNote, listNotes, trashNote } from "../platform/api/note-api";
import { listAllWorkspaces } from "../platform/api/workspace-api";
import { JournalPage } from "../app/pages/JournalPage";

export const Route = createFileRoute("/journal")({
  ssr: false,
  component: JournalRoute,
});

function JournalRoute() {
  return (
    <JournalPage
      listJournalEntries={() => listNotes({ kind: "journal", sort: "created", limit: 60 })}
      getCard={getNote}
      createJournalCard={async (document) => {
        const created = await createNote(document, { kind: "journal" });
        notifyLibraryChanged();
        return created;
      }}
      trashCard={async (noteId) => {
        await trashNote(noteId);
        notifyLibraryChanged();
      }}
      loadWorkspaces={async () => {
        const page = await listAllWorkspaces({ limit: 50, snapshot: "start" });
        return page.items;
      }}
    />
  );
}
