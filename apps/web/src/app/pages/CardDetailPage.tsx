import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { noteFirstLine } from "../../entities/note";
import type { WorkspaceSummary } from "../../entities/workspace";
import {
  DockedAIPanelView,
  type AIPendingContext,
  type CitationOpenTarget,
} from "../../modules/ai";
import {
  CardDetailView,
  ensureNoteDocument,
  extractPrimaryMediaFromDoc,
  triggerPdfReindex,
  usePdfIndexStatus,
  type Note,
} from "../../modules/note-editor";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { pruneDeletedCard } from "../shell/stores/browser-nav-store";
import {
  closeRightDock,
  openNoteInSideCards,
  pruneDeletedCard as pruneDeletedDockCard,
  registerPlaceNoteDialogHandler,
} from "../shell/stores/right-dock-store";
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
  const [pdfLocate, setPdfLocate] = useState<{ noteId: string; page?: number; token: number } | null>(null);
  const [activePdfPage, setActivePdfPage] = useState<number>(() => Math.max(1, initialPage ?? 1));
  const [pendingPdfAI, setPendingPdfAI] = useState<AIPendingContext | null>(null);

  const isPdfCard = extractPrimaryMediaFromDoc(ensureNoteDocument(note.document))?.mediaType === "pdf";
  const pdfIndexStatus = usePdfIndexStatus(isPdfCard ? note.id : undefined);
  const pdfTitle = useMemo(
    () => noteFirstLine(ensureNoteDocument(note.document)).trim() || "Untitled PDF",
    [note.document],
  );
  const lockedPdfContext = useMemo(
    () => (isPdfCard ? { id: note.id, title: pdfTitle, activePage: activePdfPage } : undefined),
    [activePdfPage, isPdfCard, note.id, pdfTitle],
  );

  useEffect(() => {
    setActivePdfPage(Math.max(1, initialPage ?? 1));
  }, [initialPage, note.id]);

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

  const handleOpenPdfAICitation = useCallback(
    (target: CitationOpenTarget) => {
      if (target.noteId === note.id && target.page !== undefined && target.page > 0) {
        setPdfLocate((prev) => ({
          noteId: note.id,
          page: target.page,
          token: (prev?.token ?? 0) + 1,
        }));
        return;
      }
      if (target.noteId) {
        void navigate({
          to: "/cards/$noteId",
          params: { noteId: target.noteId },
        });
        return;
      }
      if (target.workspaceId) {
        void navigate({
          to: "/workspaces/$workspaceId",
          params: { workspaceId: target.workspaceId },
          search: { noteId: undefined },
        });
      }
    },
    [navigate, note.id],
  );

  const handleAskPdfAI = useCallback(
    (quote: string, page: number) => {
      const cleaned = quote.trim();
      if (!cleaned) return;
      setPendingPdfAI({
        noteId: note.id,
        noteTitle: `${pdfTitle} (p.${page})`,
        quote: cleaned,
        token: Date.now(),
      });
    },
    [note.id, pdfTitle],
  );

  const activePdfLocate = pdfLocate?.noteId === note.id ? pdfLocate : null;
  const effectivePdfPage = activePdfLocate?.page ?? initialPage;
  const effectivePdfLocateToken = activePdfLocate?.token;

  const pdfAiSlot = isPdfCard && lockedPdfContext ? (
    <DockedAIPanelView
      key={note.id}
      lockedNoteContext={lockedPdfContext}
      pdfIndexStatus={pdfIndexStatus}
      onTriggerPdfIndex={() => {
        triggerPdfReindex(note.id);
      }}
      pendingContext={pendingPdfAI}
      onConsumePendingContext={() => setPendingPdfAI(null)}
      onOpenCitation={handleOpenPdfAICitation}
      onSavedCard={(savedId) => {
        showToast({ kind: "success", message: "Saved AI answer as Card." });
        void navigate({ to: "/cards/$noteId", params: { noteId: savedId } });
      }}
    />
  ) : undefined;

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-surface">
      <CardDetailView
        initialNote={note}
        highlightBlockId={blockId ?? null}
        initialPage={effectivePdfPage}
        initialHighlightId={activePdfLocate ? null : (initialHighlightId ?? null)}
        initialTimestamp={initialTimestamp}
        pdfLocateToken={effectivePdfLocateToken}
        pdfAiSlot={pdfAiSlot}
        onAskPdfAI={isPdfCard ? handleAskPdfAI : undefined}
        onPdfPageChange={isPdfCard ? setActivePdfPage : undefined}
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
