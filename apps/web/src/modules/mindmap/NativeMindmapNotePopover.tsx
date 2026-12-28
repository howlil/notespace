import { StickyNote, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { FloatingRectPortal, type FloatingAnchorRect } from "../../shared/ui";

export type NativeMindmapNotePopoverProps = {
  anchor: FloatingAnchorRect;
  nodeTitle: string;
  initialNote: string;
  readOnly?: boolean;
  onSave: (note: string) => void;
  onClose: () => void;
};

export function NativeMindmapNotePopover({
  anchor,
  nodeTitle,
  initialNote,
  readOnly = false,
  onSave,
  onClose,
}: NativeMindmapNotePopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [draft, setDraft] = useState(initialNote);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const closedRef = useRef(false);

  const commitAndClose = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    if (!readOnly) {
      onSave(draftRef.current);
    }
    onClose();
  }, [onClose, onSave, readOnly]);

  const handleClear = useCallback(() => {
    if (readOnly || closedRef.current) return;
    closedRef.current = true;
    onSave("");
    onClose();
  }, [onClose, onSave, readOnly]);

  useEffect(() => {
    if (readOnly) return;
    const frame = requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [readOnly]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!popoverRef.current?.contains(event.target as Node)) {
        commitAndClose();
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        commitAndClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [commitAndClose]);

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      commitAndClose();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      commitAndClose();
      return;
    }
    if (
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (event.key.toLowerCase() === "n" || event.code === "KeyN")
    ) {
      event.preventDefault();
      commitAndClose();
    }
  };

  return (
    <FloatingRectPortal
      rect={anchor}
      width={304}
      height={224}
      placement="below"
      gap={6}
      role="dialog"
      ariaLabel={`Hidden note for ${nodeTitle}`}
      className="z-[var(--z-popover)] w-[304px] overflow-hidden rounded-xl border border-line bg-surface p-0 text-ink"
      onMouseDown={(event) => event.stopPropagation()}
      dataAttr={{ "data-notespace-popover": "true", "data-mindmap-note-popover": "true" }}
    >
      <div
        ref={popoverRef}
        className="grid"
        onPointerDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <StickyNote className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <span className="truncate text-xs font-medium text-ink" title={nodeTitle}>
              {nodeTitle}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {!readOnly && draft.trim().length > 0 && (
              <button
                type="button"
                title="Remove note"
                aria-label="Remove hidden note"
                className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-danger"
                onClick={handleClear}
              >
                <Trash2 className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              title="Save and close (Esc)"
              aria-label="Close hidden note"
              className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-tint hover:text-ink"
              onClick={commitAndClose}
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>

        <div className="p-2.5">
          <textarea
            ref={textareaRef}
            value={draft}
            readOnly={readOnly}
            rows={5}
            aria-label="Mindmap hidden note"
            placeholder={readOnly ? "No note" : "Add details, context, or reminders for this node…"}
            className="block max-h-48 min-h-[112px] w-full resize-none rounded-md border border-transparent bg-canvas/60 px-2.5 py-2 text-sm leading-relaxed text-ink outline-none placeholder:text-muted focus:border-line"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleTextareaKeyDown}
          />
        </div>

        <div className="flex items-center justify-between border-t border-line/70 px-3 py-1.5 text-xs text-muted">
          <span>Hidden note</span>
          <span>{readOnly ? "Esc to close" : "Auto-saved · Esc"}</span>
        </div>
      </div>
    </FloatingRectPortal>
  );
}
