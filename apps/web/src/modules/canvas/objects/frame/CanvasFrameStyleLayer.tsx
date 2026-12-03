import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { MoreHorizontal } from "lucide-react";
import { isFrameElement, readCanvasFrameStyle } from "./canvas-frame-style";

type FrameViewport = { scrollX: number; scrollY: number; zoom: number };

export function CanvasFrameStyleLayer({
  elements,
  viewport,
  appDark,
  onOpenFrameMenu,
}: {
  elements: readonly ExcalidrawElement[];
  viewport: FrameViewport;
  appDark: boolean;
  onOpenFrameMenu?: (frameId: string, point: { x: number; y: number }) => void;
}) {
  const frames = elements.flatMap((element) => {
    if (element.isDeleted || !isFrameElement(element)) return [];
    return [{ element, style: readCanvasFrameStyle(element) }];
  });

  if (frames.length === 0) return null;
  const showHeaderPills = viewport.zoom >= 0.35;

  return (
    <div className="pointer-events-none absolute inset-0 z-[var(--z-canvas-frame)] overflow-clip">
      {frames.map(({ element, style }) => {
        const left = (element.x + viewport.scrollX) * viewport.zoom;
        const top = (element.y + viewport.scrollY) * viewport.zoom;
        const width = element.width * viewport.zoom;
        const height = element.height * viewport.zoom;
        const boxStyle = {
          left,
          top,
          width,
          height,
          borderRadius: 8,
          opacity: (element.opacity ?? 100) / 100,
        };
        const frameName = "name" in element && typeof element.name === "string"
          ? element.name.trim() || "Section"
          : "Section";

        return (
          <div key={element.id} data-canvas-frame-style={element.id}>
            {style?.backgroundColor && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute"
                style={{
                  ...boxStyle,
                  backgroundColor: `color-mix(in srgb, ${style.backgroundColor} 50%, transparent)`,
                  mixBlendMode: appDark ? "normal" : "multiply",
                }}
              />
            )}
            {style?.strokeColor && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute box-border"
                style={{
                  ...boxStyle,
                  border: `2px solid ${style.strokeColor}`,
                }}
              />
            )}
            {showHeaderPills && (
              <div
                className="pointer-events-auto absolute inline-flex items-center gap-1 rounded-md border border-line/80 bg-surface px-2 py-0.5 text-xs font-medium text-ink"
                style={{
                  left: left + width,
                  top: top - 26,
                  transform: "translateX(-100%)",
                  maxWidth: Math.max(48, Math.floor(width * 0.48)),
                }}
              >
                <span className="truncate">{frameName}</span>
                {onOpenFrameMenu && (
                  <button
                    type="button"
                    aria-label="Section actions"
                    className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-tint hover:text-ink"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      onOpenFrameMenu(element.id, { x: rect.left, y: rect.bottom + 4 });
                    }}
                  >
                    <MoreHorizontal size={12} />
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
