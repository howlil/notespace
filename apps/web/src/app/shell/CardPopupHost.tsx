import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { Maximize2, PanelRight, X } from "lucide-react";
import { noteFirstLine } from "../../entities/note";
import { trashNote } from "../../platform/api/note-api";
import { listAllWorkspaces } from "../../platform/api/workspace-api";
import { CardDetailView, useReferencedCanvasNote, type Note } from "../../modules/note-editor";
import { useStore } from "../../shared/lib/use-store";
import { IconButton } from "../../shared/ui";
import { useToast } from "../../shared/ui/feedback/toast-provider";
import { PlaceCardInWorkspaceDialog } from "../dialogs/PlaceCardInWorkspaceDialog";
import { activeWorkspaceStore, placeNotesOnActiveCanvas } from "./stores/active-workspace-store";
import { pruneDeletedCard } from "./stores/browser-nav-store";
import { cardPopupStore, closeCardPopup, openCardPopup } from "./stores/card-popup-store";
import { openNoteInSideCards, pruneDeletedCard as pruneDeletedDockCard } from "./stores/right-dock-store";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * Heptabase Card Popup: edit one card over the current page.
 * Esc or the scrim closes it; Ctrl/Cmd+Enter opens it as a tab; Alt+Enter sends it to Side Cards;
 * Ctrl/Cmd+Shift+Enter adds it to the open whiteboard. Sits below popovers so the card's own
 * menus (tags, actions) still layer above it.
 */
export function CardPopupHost() {
  const { noteId, token } = useStore(cardPopupStore);
  if (!noteId || typeof document === "undefined") return null;
  return createPortal(<CardPopup key={`${noteId}:${token}`} noteId={noteId} />, document.body);
}

function CardPopup({ noteId }: { noteId: string }) {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const entry = useReferencedCanvasNote(noteId);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const [placingNote, setPlacingNote] = useState<Note | null>(null);
  const note = entry.status === "ready" ? entry.note : null;

  useEffect(() => {
    // Focus now, not in a frame: keyboard shortcuts must reach the popup immediately.
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    const restore = restoreFocusRef.current;
    return () => {
      if (restore?.isConnected) restore.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (entry.status === "missing" || entry.status === "trashed") closeCardPopup();
  }, [entry.status]);

  const openAsTab = () => {
    closeCardPopup();
    void navigate({ to: "/cards/$noteId", params: { noteId } });
  };
  const sendToSideCards = () => {
    closeCardPopup();
    openNoteInSideCards(noteId, { focusDock: true });
  };
  const addToWhiteboard = () => {
    if (!activeWorkspaceStore.getSnapshot().notePlacer) {
      showToast({ kind: "info", message: "Open a whiteboard to add this card to it." });
      return;
    }
    void placeNotesOnActiveCanvas([noteId]).then((placed) => {
      if (placed) showToast({ kind: "success", message: "Card added to the whiteboard." });
    });
  };

  const handleKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      openAsTab();
    } else if (mod && event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      addToWhiteboard();
    } else if (event.altKey && !mod && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      sendToSideCards();
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    // Keys from the card's own portaled menus bubble here through React; they close themselves.
    if (!panel || !(event.target instanceof Node) || !panel.contains(event.target)) return;
    // The editor and title input preventDefault a bare Esc; their own popovers stop propagation instead.
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeCardPopup();
      return;
    }
    if (event.key === "Tab") {
      const targets = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((element) => element.getClientRects().length > 0);
      const first = targets[0];
      const last = targets[targets.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const title = note ? (noteFirstLine(note.document).trim() || "Untitled card") : "Card";

  return (
    <div className="fixed inset-0 z-[var(--z-card-popup)] flex items-center justify-center p-6 max-[560px]:p-2">
      <div className="absolute inset-0 bg-black/30" aria-hidden="true" onPointerDown={() => closeCardPopup()} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-card-popup=""
        className="relative flex h-[min(86dvh,920px)] w-[min(94vw,860px)] flex-col overflow-hidden rounded-xl border border-line bg-surface text-ink focus:outline-none"
        // The card header reserves room for desktop window controls; inside the popup it must not.
        style={{ "--desktop-top-left-inset": "0px", "--desktop-top-right-inset": "0px" } as CSSProperties}
        onKeyDownCapture={handleKeyDownCapture}
        onKeyDown={handleKeyDown}
      >
        {note ? (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <CardDetailView
              key={note.id}
              initialNote={note}
              headerExtraRight={(
                <>
                  <IconButton type="button" variant="ghost" size="sm" title="Open as tab (Ctrl+Enter)" aria-label="Open as tab" onClick={openAsTab}>
                    <Maximize2 size={14} aria-hidden="true" />
                  </IconButton>
                  <IconButton type="button" variant="ghost" size="sm" title="Open in Side Cards (Alt+Enter)" aria-label="Open in Side Cards" onClick={sendToSideCards}>
                    <PanelRight size={14} aria-hidden="true" />
                  </IconButton>
                </>
              )}
              headerTitleSlot={(
                <>
                  <IconButton type="button" variant="ghost" size="sm" title="Close (Esc)" aria-label="Close card popup" onClick={() => closeCardPopup()}>
                    <X size={14} aria-hidden="true" />
                  </IconButton>
                  <span className="truncate px-1 font-medium text-ink">{title}</span>
                </>
              )}
              onOpenInSideCards={(id, options) => {
                closeCardPopup();
                openNoteInSideCards(id, { focusDock: true, ...options });
              }}
              onTrashCard={async (id) => {
                try {
                  await trashNote(id);
                  pruneDeletedCard(id);
                  pruneDeletedDockCard(id);
                  closeCardPopup();
                  showToast({ kind: "success", message: "Card moved to Trash." });
                } catch (error) {
                  showToast({
                    kind: "error",
                    message: error instanceof Error ? error.message : "Could not move card to Trash.",
                  });
                }
              }}
              onPlaceOnWorkspace={(target) => setPlacingNote(target)}
              onOpenRelatedCard={(relatedId) => openCardPopup(relatedId)}
              onNavigateToWorkspace={(workspaceId, cardId) => {
                closeCardPopup();
                void navigate({ to: "/workspaces/$workspaceId", params: { workspaceId }, search: { noteId: cardId } });
              }}
            />
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center gap-3 p-6 text-sm text-muted" role="status">
            <span>{entry.status === "failed" ? entry.message : "Opening card…"}</span>
            <IconButton type="button" variant="ghost" size="sm" aria-label="Close card popup" onClick={() => closeCardPopup()}>
              <X size={14} aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </div>
      <PlaceCardInWorkspaceDialog
        note={placingNote ? { id: placingNote.id, title: noteFirstLine(placingNote.document).trim() || "Untitled card" } : null}
        loadWorkspaces={async () => (await listAllWorkspaces({ limit: 50, snapshot: "start" })).items}
        onClose={() => setPlacingNote(null)}
      />
    </div>
  );
}
