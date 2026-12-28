import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowUpRight,
  FilePlus2,
  Library,
  Link2,
  RotateCcw,
  Type,
  X,
} from "lucide-react";
import { noteFirstLine } from "../../../entities/note";
import { createNote, listNotes, type NoteSummary } from "../../../platform/api/note-api";
import {
  Button,
  FloatingRectPortal,
  IconButton,
  SearchInput,
  cn,
  type FloatingAnchorRect,
} from "../../../shared/ui";
import { useDismissablePopup } from "../../../shared/ui/overlays/dismissable";
import {
  buildCreatedCardDocument,
  getUnresolvedReferenceActions,
  getUnresolvedReferenceCopy,
  normalizeRecoveryPlainText,
  type UnresolvedReferenceKind,
} from "../model/doc/unresolved-reference";
import { useNoteSurfaceActions } from "../surfaces/note-surface-actions";
import { useSharedNoteStore } from "../store/use-note-store";

export type UnresolvedReferencePopoverProps = {
  anchor: FloatingAnchorRect | null;
  kind: UnresolvedReferenceKind;
  targetNoteId: string;
  label?: string;
  onClose: () => void;
  /** Provided when inside an editable editor so the reference target can be rewritten. */
  onRelink?: (target: { targetNoteId: string; label: string }) => void;
  /** Provided when inside an editable editor so the reference node can be replaced with plain text. */
  onConvertToPlainText?: (plainText: string) => void;
  /** Optional navigation hook when opening a newly created or target card. */
  onOpenCard?: (noteId: string) => void;
};

/**
 * Lightweight flat-elevation inline recovery popover for unresolved or trashed
 * note/block references across both live Tiptap editors and read-only views.
 */
export function UnresolvedReferencePopover({
  anchor,
  kind,
  targetNoteId,
  label,
  onClose,
  onRelink,
  onConvertToPlainText,
  onOpenCard,
}: UnresolvedReferencePopoverProps) {
  const router = useRouter({ warn: false });
  const store = useSharedNoteStore();
  const surfaceActions = useNoteSurfaceActions();
  const popoverRef = useRef<HTMLDivElement>(null);

  const [busyAction, setBusyAction] = useState<"restore" | "create" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [relinkOpen, setRelinkOpen] = useState(false);
  const [relinkQuery, setRelinkQuery] = useState("");
  const [relinkResults, setRelinkResults] = useState<NoteSummary[]>([]);
  const [relinkLoading, setRelinkLoading] = useState(false);

  const isOpen = Boolean(anchor);
  useDismissablePopup(popoverRef, isOpen, onClose);

  useEffect(() => {
    if (!isOpen) {
      setBusyAction(null);
      setErrorMessage(null);
      setRelinkOpen(false);
      setRelinkQuery("");
      setRelinkResults([]);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !relinkOpen) return undefined;
    let active = true;
    setRelinkLoading(true);
    const timer = window.setTimeout(() => {
      void listNotes({ q: relinkQuery.trim() || undefined, limit: 8 })
        .then((notes) => {
          if (!active) return;
          setRelinkResults(notes.filter((note) => note.id !== targetNoteId));
        })
        .catch(() => {
          if (!active) return;
          setRelinkResults([]);
        })
        .finally(() => {
          if (active) setRelinkLoading(false);
        });
    }, 120);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isOpen, relinkOpen, relinkQuery, targetNoteId]);

  const copy = useMemo(() => getUnresolvedReferenceCopy(kind), [kind]);
  const actions = useMemo(
    () =>
      getUnresolvedReferenceActions({
        kind,
        targetNoteId,
        canMutateEditor: Boolean(onRelink || onConvertToPlainText),
        canOpenLibrary: Boolean(router),
      }),
    [kind, onConvertToPlainText, onRelink, router, targetNoteId],
  );
  const plainLabel = useMemo(() => normalizeRecoveryPlainText(label), [label]);

  if (!anchor) return null;

  const openNote = (noteId: string) => {
    if (onOpenCard) {
      onOpenCard(noteId);
      return;
    }
    if (surfaceActions.openInSideCards) {
      surfaceActions.openInSideCards(noteId);
      return;
    }
    if (router) {
      void router.navigate({ href: `/cards/${encodeURIComponent(noteId)}` });
    }
  };

  const handleRestore = async () => {
    if (!targetNoteId || busyAction) return;
    setBusyAction("restore");
    setErrorMessage(null);
    try {
      await store.restore(targetNoteId);
      onClose();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not restore card from Trash.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateCard = async () => {
    if (busyAction) return;
    setBusyAction("create");
    setErrorMessage(null);
    try {
      const created = await createNote(buildCreatedCardDocument(label));
      store.seed(created);
      const createdLabel = noteFirstLine(created.document).trim() || plainLabel || "Untitled card";
      onRelink?.({ targetNoteId: created.id, label: createdLabel });
      onClose();
      openNote(created.id);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not create card.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleConvertPlain = () => {
    if (!onConvertToPlainText) return;
    onConvertToPlainText(plainLabel);
    onClose();
  };

  const handleOpenLibrary = () => {
    onClose();
    if (router) {
      void router.navigate({ href: "/cards" });
    }
  };

  const estimatedHeight = relinkOpen ? 290 : 196;

  return (
    <FloatingRectPortal
      rect={anchor}
      width={288}
      height={estimatedHeight}
      placement="below"
      gap={6}
      role="dialog"
      ariaLabel={copy.title}
      dataAttr={{ "data-unresolved-reference-popover": kind }}
      onMouseDown={(event) => event.stopPropagation()}
      className="w-72 p-2.5"
    >
      <div
        ref={popoverRef}
        className="space-y-2"
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <div className="text-xs font-semibold text-ink">{copy.title}</div>
              <p className="m-0 text-2xs leading-snug text-muted">{copy.description}</p>
            </div>
          </div>
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label="Close reference recovery"
            title="Close (Esc)"
            onClick={onClose}
            className="shrink-0"
          >
            <X size={12} aria-hidden="true" />
          </IconButton>
        </div>

        {errorMessage && (
          <p role="alert" className="m-0 rounded border border-danger/35 bg-danger/5 px-2 py-1 text-2xs text-danger">
            {errorMessage}
          </p>
        )}

        <div className="grid gap-1">
          {actions.canRestore && (
            <Button
              type="button"
              size="xs"
              variant="primary"
              disabled={busyAction !== null}
              onClick={() => void handleRestore()}
              className="w-full justify-start"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>{busyAction === "restore" ? "Restoring…" : "Restore from Trash"}</span>
            </Button>
          )}

          {actions.canCreateCard && (
            <Button
              type="button"
              size="xs"
              variant="primary"
              disabled={busyAction !== null}
              onClick={() => void handleCreateCard()}
              className="w-full justify-start"
            >
              <FilePlus2 size={12} aria-hidden="true" />
              <span className="truncate">
                {busyAction === "create"
                  ? "Creating…"
                  : plainLabel && plainLabel !== "Unresolved reference"
                    ? `Create card “${plainLabel}”`
                    : "Create card"}
              </span>
            </Button>
          )}

          {actions.canOpenTargetCard && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => {
                onClose();
                openNote(targetNoteId);
              }}
              className="w-full justify-start"
            >
              <ArrowUpRight size={12} aria-hidden="true" />
              <span>Open target card</span>
            </Button>
          )}

          {actions.canRelink && onRelink && (
            <Button
              type="button"
              size="xs"
              variant={relinkOpen ? "secondary" : "ghost"}
              disabled={busyAction !== null}
              onClick={() => setRelinkOpen((prev) => !prev)}
              className="w-full justify-start"
            >
              <Link2 size={12} aria-hidden="true" />
              <span>Relink to card…</span>
            </Button>
          )}

          {relinkOpen && onRelink && (
            <div className="space-y-1.5 rounded-md border border-line bg-canvas p-1.5">
              <SearchInput
                value={relinkQuery}
                onChange={setRelinkQuery}
                onClear={() => setRelinkQuery("")}
                placeholder="Search active cards…"
                aria-label="Search cards to relink"
                autoFocus
              />
              <div className="max-h-36 space-y-0.5 overflow-y-auto no-scrollbar">
                {relinkLoading ? (
                  <div className="px-2 py-1.5 text-2xs text-muted">Searching cards…</div>
                ) : relinkResults.length === 0 ? (
                  <div className="px-2 py-1.5 text-2xs text-muted">No matching active cards.</div>
                ) : (
                  relinkResults.map((note) => {
                    const noteTitle = note.label.trim() || "Untitled card";
                    return (
                      <button
                        key={note.id}
                        type="button"
                        onClick={() => {
                          onRelink({ targetNoteId: note.id, label: noteTitle });
                          onClose();
                        }}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-xs text-ink transition-colors",
                          "hover:bg-tint focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate font-medium">{noteTitle}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {actions.canConvertToPlainText && onConvertToPlainText && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busyAction !== null}
              onClick={handleConvertPlain}
              className="w-full justify-start text-muted hover:text-ink"
            >
              <Type size={12} aria-hidden="true" />
              <span>Convert to plain text</span>
            </Button>
          )}

          {actions.canOpenCardLibrary && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={handleOpenLibrary}
              className="w-full justify-start"
            >
              <Library size={12} aria-hidden="true" />
              <span>Open Card Library</span>
            </Button>
          )}
        </div>
      </div>
    </FloatingRectPortal>
  );
}
