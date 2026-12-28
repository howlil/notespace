import { useEffect, useState } from "react";
import { subscribeLibraryChanges } from "../../../../platform/api/library-invalidation";
import { listNotes } from "../../../../platform/api/note-api";
import {
  listWorkspaceCardProperties,
  type NotePropertyDisplay,
  type Tag,
} from "../../../../platform/api/tag-api";

const EMPTY_TAGS: ReadonlyMap<string, readonly Tag[]> = new Map();
const EMPTY_PROPS: ReadonlyMap<string, readonly NotePropertyDisplay[]> = new Map();

export function useCanvasNoteTags(workspaceId: string): ReadonlyMap<string, readonly Tag[]> {
  const [tagsByNoteId, setTagsByNoteId] = useState<ReadonlyMap<string, readonly Tag[]>>(EMPTY_TAGS);

  useEffect(() => {
    if (!workspaceId) {
      setTagsByNoteId(EMPTY_TAGS);
      return undefined;
    }
    let cancelled = false;
    const load = () => {
      void listNotes({ workspaceId, limit: 100 })
        .then((notes) => {
          if (cancelled) return;
          const next = new Map<string, readonly Tag[]>();
          for (const note of notes) {
            next.set(note.id, note.tags ?? []);
          }
          setTagsByNoteId(next);
        })
        .catch(() => {
          // Non-fatal: cards still render if tag metadata fails to load.
        });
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
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [workspaceId]);

  return tagsByNoteId;
}

export function useCanvasNoteProperties(
  workspaceId: string,
): ReadonlyMap<string, readonly NotePropertyDisplay[]> {
  const [propsByNoteId, setPropsByNoteId] = useState<ReadonlyMap<string, readonly NotePropertyDisplay[]>>(EMPTY_PROPS);

  useEffect(() => {
    if (!workspaceId) {
      setPropsByNoteId(EMPTY_PROPS);
      return undefined;
    }
    let cancelled = false;
    const load = () => {
      void listWorkspaceCardProperties(workspaceId)
        .then((record) => {
          if (cancelled) return;
          const next = new Map<string, readonly NotePropertyDisplay[]>();
          for (const [noteId, items] of Object.entries(record)) {
            next.set(noteId, items);
          }
          setPropsByNoteId(next);
        })
        .catch(() => {
          // Non-fatal
        });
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
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [workspaceId]);

  return propsByNoteId;
}
