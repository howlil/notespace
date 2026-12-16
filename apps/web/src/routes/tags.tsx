import { createFileRoute } from "@tanstack/react-router";
import { TagsPage } from "../app/pages/TagsPage";
import { emptyNoteDocument, generateBlockId, type NoteDocument } from "../entities/note";
import { batchTrashNotes, createNote } from "../platform/api/note-api";
import {
  assignNoteTag,
  batchUpdateNoteTags,
  batchUpdateTagPropertyValues,
  createTag,
  createTagProperty,
  createTagView,
  deleteTag,
  deleteTagProperty,
  deleteTagView,
  getTagDatabase,
  listTags,
  putCardPropertyValue,
  renameTag,
  updateTag,
  updateTagProperty,
  updateTagView,
} from "../platform/api/tag-api";
import { fetchAllWorkspaces } from "../platform/api/workspace-api";

export const Route = createFileRoute("/tags")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { tagId?: string } => ({
    tagId: typeof search.tagId === "string" && search.tagId.trim() ? search.tagId : undefined,
  }),
  component: TagsRoute,
});

function createNoteWithTitle(title: string, initialDocument?: NoteDocument) {
  const trimmed = title.trim();
  let document: NoteDocument;
  if (initialDocument) {
    document = initialDocument;
  } else if (trimmed) {
    document = {
      type: "doc",
      version: 2,
      content: [
        {
          type: "heading",
          attrs: { blockId: generateBlockId(), level: 1 },
          content: [{ type: "text", text: trimmed }],
        },
      ],
    };
  } else {
    document = emptyNoteDocument();
  }
  return createNote(document, { kind: "note" });
}

function TagsRoute() {
  const { tagId } = Route.useSearch();
  return (
    <TagsPage
      initialTagId={tagId}
      listTags={listTags}
      createTag={createTag}
      renameTag={renameTag}
      updateTag={updateTag}
      batchUpdateNoteTags={batchUpdateNoteTags}
      batchUpdateTagPropertyValues={batchUpdateTagPropertyValues}
      batchTrashNotes={batchTrashNotes}
      deleteTag={deleteTag}
      getTagDatabase={getTagDatabase}
      createTagProperty={createTagProperty}
      updateTagProperty={updateTagProperty}
      deleteTagProperty={deleteTagProperty}
      createTagView={createTagView}
      updateTagView={updateTagView}
      deleteTagView={deleteTagView}
      putCardPropertyValue={putCardPropertyValue}
      createNoteWithTitle={createNoteWithTitle}
      assignNoteTag={assignNoteTag}
      loadWorkspaces={fetchAllWorkspaces}
    />
  );
}
