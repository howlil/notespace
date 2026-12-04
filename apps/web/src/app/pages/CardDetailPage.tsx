import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { noteFirstLine } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import {
  CardDetailView,
  ensureNoteDocument,
  extractPrimaryMediaFromDoc,
  type Note,
} from "../../modules/note-editor";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { pruneDeletedCard } from "../shell/browser-nav-store";
import {
  closeRightDock,
  openNoteInSideCards,
  pruneDeletedCard as pruneDeletedDockCard,
  registerPlaceNoteDialogHandler,
} from "../shell/right-dock-store";
import { TabHistoryControls } from "../shell/TabHistoryControls";

export function CardDetailPage({
  note,
  blockId,
  initialPage,
  initialHighlightId,
  initialTimestamp,
  trashCard,
  loadWorkspaces,
}: {
  note: Note;
  blockId?: string;
  initialPage?: number;
  initialHighlightId?: string;
  initialTimestamp?: number;
  trashCard?: (noteId: string) => Promise<void>;
  loadWorkspaces: () => Promise<WorkspaceSummary[]>;
}) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [placingNote, setPlacingNote] = useState<Note | null>(null);
  const isPdfCard = extractPrimaryMediaFromDoc(ensureNoteDocument(note.document))?.mediaType === "pdf";

  useEffect(() => {
    if (isPdfCard) {
      closeRightDock();
    }
  }, [isPdfCard, note.id]);

  useEffect(() => {
    return registerPlaceNoteDialogHandler((targetNoteId) => {
      if (targetNoteId === note.id) {
        setPlacingNote(note);
      }
    });
  }, [note]);

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-surface">
      <CardDetailView
        initialNote={note}
        highlightBlockId={blockId ?? null}
        initialPage={initialPage}
        initialHighlightId={initialHighlightId ?? null}
        initialTimestamp={initialTimestamp}
        historyControls={<TabHistoryControls />}
        parentLink={(
          <Link
            to="/cards"
            activeOptions={{ exact: true }}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-muted transition-colors hover:bg-tint hover:text-ink"
          >
            Cards
          </Link>
        )}
        onOpenInSideCards={(id, options) => openNoteInSideCards(id, { focusDock: true, ...options })}
        onTrashCard={trashCard ? async (id) => {
          try {
            await trashCard(id);
            pruneDeletedCard(id);
            pruneDeletedDockCard(id);
            showToast({ kind: "success", message: "Card moved to Trash." });
            void navigate({ to: "/cards" });
          } catch (error) {
            showToast({
              kind: "error",
              message: error instanceof Error ? error.message : "Could not move card to Trash.",
            });
          }
        } : undefined}
        onPlaceOnWorkspace={(target) => setPlacingNote(target)}
        onOpenRelatedCard={(relatedNoteId) => {
          void navigate({ to: "/cards/$noteId", params: { noteId: relatedNoteId } });
        }}
        onNavigateToWorkspace={(workspaceId, noteId) => {
          void navigate({
            to: "/workspaces/$workspaceId",
            params: { workspaceId },
            search: { noteId },
          });
        }}
      />

      <PlaceCardInWorkspaceDialog
        note={placingNote ? { id: placingNote.id, title: noteFirstLine(placingNote.document).trim() || "Untitled card" } : null}
        loadWorkspaces={loadWorkspaces}
        onClose={() => setPlacingNote(null)}
      />
    </div>
  );
}
