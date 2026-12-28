import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExternalStore } from "../../../../shared/lib/store";
import { cn } from "../../../../shared/ui";
import { useWorldLayerViewport } from "../../core/viewport/use-world-layer-viewport";
import { elementIntersectsViewport, worldLayerTransform } from "../note-card/model/note-card-layout";
import { computeArrowMidpoint, readConnectionLabel } from "./model/connection-model";

type Viewport = { scrollX: number; scrollY: number; zoom: number };

export const CanvasConnectionLabelLayer = memo(function CanvasConnectionLabelLayer({
  elements,
  viewport,
  viewportStore,
  editingArrowId,
  onStartEdit,
  onCommitLabel,
  onCancelEdit,
}: {
  elements: readonly ExcalidrawElement[];
  viewport?: Viewport;
  viewportStore?: ExternalStore<Viewport>;
  editingArrowId: string | null;
  onStartEdit: (arrowId: string) => void;
  onCommitLabel: (arrowId: string, label: string) => void;
  onCancelEdit: () => void;
}) {
  const arrowEntries = useMemo(() => {
    const out: Array<{ arrow: ExcalidrawElement; mid: { x: number; y: number }; label: string }> = [];
    for (const el of elements) {
      if (el.isDeleted || el.type !== "arrow") continue;
      const label = readConnectionLabel(el);
      if (el.id !== editingArrowId && label.length === 0) continue;
      out.push({
        arrow: el,
        mid: computeArrowMidpoint(el as Parameters<typeof computeArrowMidpoint>[0]),
        label,
      });
    }
    return out;
  }, [editingArrowId, elements]);

  const { layerRef, worldRef, layerSize, liveViewport, cullViewport } = useWorldLayerViewport({
    viewportStore,
    viewport,
    enabled: arrowEntries.length > 0,
  });
  const [draft, setDraft] = useState("");
  const elementsRef = useRef(elements);
  elementsRef.current = elements;

  useEffect(() => {
    if (!editingArrowId) return;
    const target = elementsRef.current.find((el) => el.id === editingArrowId && !el.isDeleted);
    setDraft(target ? readConnectionLabel(target) : "");
  }, [editingArrowId]);

  const visibleEntries = useMemo(() => {
    if (arrowEntries.length === 0 || layerSize.width <= 0 || layerSize.height <= 0) return arrowEntries;
    return arrowEntries.filter(({ arrow, mid }) => {
      if (arrow.id === editingArrowId) return true;
      return elementIntersectsViewport({
        x: mid.x - 100,
        y: mid.y - 24,
        width: 200,
        height: 48,
        zoom: cullViewport.zoom,
        scrollX: cullViewport.scrollX,
        scrollY: cullViewport.scrollY,
        viewportWidth: layerSize.width,
        viewportHeight: layerSize.height,
      });
    });
  }, [arrowEntries, cullViewport.scrollX, cullViewport.scrollY, cullViewport.zoom, editingArrowId, layerSize.height, layerSize.width]);

  if (arrowEntries.length === 0) return null;

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 z-[var(--z-canvas-overlay)] overflow-clip">
      <div
        ref={worldRef}
        className="pointer-events-none absolute inset-0 origin-top-left will-change-transform"
        style={{ transform: worldLayerTransform(liveViewport) }}
      >
        {visibleEntries.map(({ arrow, mid, label }) => {
          const isEditing = arrow.id === editingArrowId;

          return (
            <div
              key={arrow.id}
              style={{ left: 0, top: 0, transform: `translate3d(${mid.x}px, ${mid.y}px, 0) translate(-50%, -50%)` }}
              className={cn(
                "absolute",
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
    </div>
  );
});
