import { useEffect, useRef, useState } from "react";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { cn } from "../../../../shared/ui";
import { computeArrowMidpoint, readConnectionLabel } from "./model/connection-model";

type Viewport = { scrollX: number; scrollY: number; zoom: number };

export function CanvasConnectionLabelLayer({
  elements,
  viewport,
  editingArrowId,
  onStartEdit,
  onCommitLabel,
  onCancelEdit,
}: {
  elements: readonly ExcalidrawElement[];
  viewport: Viewport;
  editingArrowId: string | null;
  onStartEdit: (arrowId: string) => void;
  onCommitLabel: (arrowId: string, label: string) => void;
  onCancelEdit: () => void;
}) {
  const [draft, setDraft] = useState("");
  const elementsRef = useRef(elements);
  elementsRef.current = elements;

  useEffect(() => {
    if (!editingArrowId) return;
    const target = elementsRef.current.find((el) => el.id === editingArrowId && !el.isDeleted);
    setDraft(target ? readConnectionLabel(target) : "");
  }, [editingArrowId]);

  const arrows = elements.filter((el) => {
    if (el.isDeleted || el.type !== "arrow") return false;
    return el.id === editingArrowId || readConnectionLabel(el).length > 0;
  });

  if (arrows.length === 0) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-[var(--z-canvas-overlay)] overflow-clip">
      {arrows.map((arrow) => {
        const mid = computeArrowMidpoint(arrow as Parameters<typeof computeArrowMidpoint>[0]);
        const left = (mid.x + viewport.scrollX) * viewport.zoom;
        const top = (mid.y + viewport.scrollY) * viewport.zoom;
        const isEditing = arrow.id === editingArrowId;
        const label = readConnectionLabel(arrow);

        return (
          <div
            key={arrow.id}
            style={{ left, top }}
            className={cn(
              "absolute -translate-x-1/2 -translate-y-1/2",
              isEditing ? "pointer-events-auto" : "pointer-events-none",
            )}
            onPointerDown={(e) => {
              if (isEditing) e.stopPropagation();
            }}
          >
            {isEditing ? (
              <input
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => onCommitLabel(arrow.id, draft)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  // Enter and Escape belong to the input method while it is composing.
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onCommitLabel(arrow.id, draft);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    onCancelEdit();
                  }
                }}
                placeholder="Label..."
                className="h-6 w-32 rounded-md border border-accent bg-surface px-2 text-center text-xs font-medium text-ink shadow-[var(--shadow-float)] focus:outline-none"
              />
            ) : (
              <button
                type="button"
                tabIndex={-1}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onStartEdit(arrow.id);
                }}
                className="pointer-events-none max-w-44 truncate rounded-md border border-line bg-surface px-2 py-0.5 text-xs font-medium text-ink transition-colors hover:border-accent/60"
                title="Double-click to edit connection label"
              >
                {label}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
