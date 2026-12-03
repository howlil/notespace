import { createFileRoute } from "@tanstack/react-router";
import { ensureJournalNote, getJournalOverview } from "../platform/api/journal-api";
import { getNote, updateNote } from "../platform/api/note-api";
import { listAllWorkspaces } from "../platform/api/workspace-api";
import { JournalPage } from "../app/pages/JournalPage";

type JournalSearch = {
  date?: string;
};

export const Route = createFileRoute("/journal")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): JournalSearch => {
    const date = typeof search.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(search.date)
      ? search.date
      : undefined;
    return date ? { date } : {};
  },
  component: JournalRoute,
});

function JournalRoute() {
  const search = Route.useSearch();
  return (
    <JournalPage
      initialDate={search.date}
      loadJournalOverview={getJournalOverview}
      ensureJournalCard={ensureJournalNote}
      getCard={getNote}
      updateCard={updateNote}
      loadWorkspaces={async () => {
        const page = await listAllWorkspaces({ limit: 50, snapshot: "start" });
        return page.items;
      }}
    />
  );
}
