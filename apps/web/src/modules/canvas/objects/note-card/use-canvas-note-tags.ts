import { useEffect, useState } from "react";
import { subscribeLibraryChanges } from "../../../../platform/api/library-invalidation";
import { listNotes } from "../../../../platform/api/note-api";
import type { Tag } from "../../../../platform/api/tag-api";

const EMPTY_TAGS: ReadonlyMap<string, readonly Tag[]> = new Map();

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
    const unsubscribe = subscribeLibraryChanges(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [workspaceId]);

  return tagsByNoteId;
}
