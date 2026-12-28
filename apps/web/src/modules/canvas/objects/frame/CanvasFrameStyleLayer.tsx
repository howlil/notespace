import { memo, useMemo } from "react";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExternalStore } from "../../../../shared/lib/store";
import { useWorldLayerViewport } from "../../core/viewport/use-world-layer-viewport";
import { elementIntersectsViewport, worldLayerTransform } from "../note-card/model/note-card-layout";
import { isFrameElement, readCanvasFrameStyle } from "./canvas-frame-style";

type FrameViewport = { scrollX: number; scrollY: number; zoom: number };

export const CanvasFrameStyleLayer = memo(function CanvasFrameStyleLayer({
  elements,
  viewport,
  viewportStore,
  appDark,
}: {
  elements: readonly ExcalidrawElement[];
  viewport?: FrameViewport;
  viewportStore?: ExternalStore<FrameViewport>;
  appDark: boolean;
}) {
  const frames = useMemo(() => elements.flatMap((element) => {
    if (element.isDeleted || !isFrameElement(element)) return [];
    const style = readCanvasFrameStyle(element);
    return style ? [{ element, style }] : [];
  }), [elements]);

  const { layerRef, worldRef, layerSize, liveViewport, cullViewport } = useWorldLayerViewport({
    viewportStore,
    viewport,
    enabled: frames.length > 0,
  });

  const visibleFrames = useMemo(() => {
    if (frames.length === 0 || layerSize.width <= 0 || layerSize.height <= 0) return frames;
    return frames.filter(({ element }) => elementIntersectsViewport({
      x: element.x,
      y: element.y,
      width: element.width,
      height: element.height,
      angle: element.angle,
      zoom: cullViewport.zoom,
      scrollX: cullViewport.scrollX,
      scrollY: cullViewport.scrollY,
      viewportWidth: layerSize.width,
      viewportHeight: layerSize.height,
    }));
  }, [cullViewport.scrollX, cullViewport.scrollY, cullViewport.zoom, frames, layerSize.height, layerSize.width]);

  if (frames.length === 0) return null;

  return (
    <div ref={layerRef} className="pointer-events-none absolute inset-0 z-[var(--z-canvas-frame)] overflow-clip">
      <div
        ref={worldRef}
        className="pointer-events-none absolute inset-0 origin-top-left will-change-transform"
        style={{ transform: worldLayerTransform(liveViewport) }}
      >
        {visibleFrames.map(({ element, style }) => {
          const boxStyle = {
            left: 0,
            top: 0,
            transform: `translate3d(${element.x}px, ${element.y}px, 0)`,
            width: element.width,
            height: element.height,
            borderRadius: 8,
            opacity: (element.opacity ?? 100) / 100,
            contain: "layout style paint" as const,
          };

          return (
            <div key={element.id} data-canvas-frame-style={element.id}>
              {style.backgroundColor && (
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
              {style.strokeColor && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute box-border"
                  style={{
                    ...boxStyle,
                    border: `2px solid ${style.strokeColor}`,
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
