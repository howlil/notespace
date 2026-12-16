import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { useCallback, useMemo, useRef, type PointerEvent } from "react";
import { readCanvasNoteReference } from "../../../entities/note";
import { computeNativeMindmapLayout, type NativeMindmap } from "../../mindmap";
import { computeSceneBounds } from "./canvas-viewport-prefs";

const MINIMAP_WIDTH = 180;
const MINIMAP_HEIGHT = 116;
const MINIMAP_PADDING = 8;

type MinimapWorld = {
  minX: number;
  minY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
};

export function CanvasMinimap({
  open,
  api,
  elements,
  mindmaps = [],
  viewport,
  surfaceSize,
  narrowCanvas = false,
}: {
  open: boolean;
  api: ExcalidrawImperativeAPI | null;
  elements: readonly OrderedExcalidrawElement[];
  mindmaps?: readonly NativeMindmap[];
  viewport: { zoom: number; scrollX: number; scrollY: number };
  surfaceSize: { width: number; height: number };
  narrowCanvas?: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);

  const liveElements = useMemo(
    () => elements.filter((el) => !el.isDeleted),
    [elements],
  );

  const mindmapRects = useMemo(
    () =>
      mindmaps.map((mm) => {
        const layout = computeNativeMindmapLayout(mm);
        return {
          id: mm.id,
          x: layout.bounds.minX,
          y: layout.bounds.minY,
          width: Math.max(1, layout.bounds.width),
          height: Math.max(1, layout.bounds.height),
        };
      }),
    [mindmaps],
  );

  const viewRect = useMemo(() => {
    const zoom = viewport.zoom > 0 ? viewport.zoom : 1;
    const width = surfaceSize.width > 0 ? surfaceSize.width / zoom : 800;
    const height = surfaceSize.height > 0 ? surfaceSize.height / zoom : 600;
    return {
      x: -viewport.scrollX,
      y: -viewport.scrollY,
      width,
      height,
    };
  }, [surfaceSize.height, surfaceSize.width, viewport.scrollX, viewport.scrollY, viewport.zoom]);

  const world = useMemo<MinimapWorld>(() => {
    const sceneBounds = computeSceneBounds(liveElements, mindmapRects);
    const minX = sceneBounds ? Math.min(sceneBounds.minX, viewRect.x) : viewRect.x;
    const minY = sceneBounds ? Math.min(sceneBounds.minY, viewRect.y) : viewRect.y;
    const maxX = sceneBounds
      ? Math.max(sceneBounds.maxX, viewRect.x + viewRect.width)
      : viewRect.x + viewRect.width;
    const maxY = sceneBounds
      ? Math.max(sceneBounds.maxY, viewRect.y + viewRect.height)
      : viewRect.y + viewRect.height;

    const worldWidth = Math.max(1, maxX - minX);
    const worldHeight = Math.max(1, maxY - minY);
    const innerWidth = MINIMAP_WIDTH - MINIMAP_PADDING * 2;
    const innerHeight = MINIMAP_HEIGHT - MINIMAP_PADDING * 2;
    const scale = Math.min(innerWidth / worldWidth, innerHeight / worldHeight);
    const offsetX = MINIMAP_PADDING + (innerWidth - worldWidth * scale) / 2;
    const offsetY = MINIMAP_PADDING + (innerHeight - worldHeight * scale) / 2;

    return { minX, minY, scale, offsetX, offsetY };
  }, [liveElements, mindmapRects, viewRect]);

  const panToClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      if (!api || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const sceneX = (localX - world.offsetX) / world.scale + world.minX;
      const sceneY = (localY - world.offsetY) / world.scale + world.minY;

      const appState = api.getAppState();
      const zoom = appState.zoom.value || 1;
      const viewWidth = surfaceSize.width > 0 ? surfaceSize.width : appState.width;
      const viewHeight = surfaceSize.height > 0 ? surfaceSize.height : appState.height;

      const scrollX = viewWidth / (2 * zoom) - sceneX;
      const scrollY = viewHeight / (2 * zoom) - sceneY;

      api.updateScene({
        appState: { scrollX, scrollY },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    },
    [api, surfaceSize.height, surfaceSize.width, world],
  );

  const handlePointerDown = useCallback(
    (event: PointerEvent<SVGSVGElement>) => {
      event.stopPropagation();
      event.preventDefault();
      draggingRef.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      panToClientPoint(event.clientX, event.clientY);
    },
    [panToClientPoint],
  );

  const handlePointerMove = useCallback(
    (event: PointerEvent<SVGSVGElement>) => {
      if (!draggingRef.current) return;
      event.stopPropagation();
      panToClientPoint(event.clientX, event.clientY);
    },
    [panToClientPoint],
  );

  const handlePointerEnd = useCallback((event: PointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  if (!open) return null;

  return (
    <div
      className={
        "pointer-events-auto absolute right-3 z-[var(--z-canvas-chrome)] "
        + (narrowCanvas ? "bottom-28" : "bottom-14")
      }
      onPointerDown={(event) => event.stopPropagation()}
    >
      <svg
        ref={svgRef}
        width={MINIMAP_WIDTH}
        height={MINIMAP_HEIGHT}
        viewBox={`0 0 ${MINIMAP_WIDTH} ${MINIMAP_HEIGHT}`}
        role="img"
        aria-label="Canvas minimap"
        className="h-[116px] w-[180px] cursor-crosshair select-none rounded-lg border border-line bg-surface [box-shadow:var(--shadow-float)]"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        {liveElements.map((el) => {
          const x = world.offsetX + (Math.min(el.x, el.x + el.width) - world.minX) * world.scale;
          const y = world.offsetY + (Math.min(el.y, el.y + el.height) - world.minY) * world.scale;
          const width = Math.max(2, Math.abs(el.width) * world.scale);
          const height = Math.max(2, Math.abs(el.height) * world.scale);

          const isNote = Boolean(readCanvasNoteReference(el));
          const isFrame = el.type === "frame" || el.type === "magicframe";
          const className = isNote
            ? "fill-accent/25 stroke-accent/60"
            : isFrame
              ? "fill-tint/80"
              : "fill-muted/35";

          return (
            <rect
              key={el.id}
              x={x}
              y={y}
              width={width}
              height={height}
              rx={1.5}
              strokeWidth={isNote ? 0.75 : 0}
              className={className}
            />
          );
        })}
        {mindmapRects.map((mm) => {
          const x = world.offsetX + (mm.x - world.minX) * world.scale;
          const y = world.offsetY + (mm.y - world.minY) * world.scale;
          const width = Math.max(4, mm.width * world.scale);
          const height = Math.max(3, mm.height * world.scale);
          return (
            <rect
              key={`mindmap:${mm.id}`}
              x={x}
              y={y}
              width={width}
              height={height}
              rx={2}
              strokeWidth={0.75}
              className="fill-accent/20 stroke-accent/70"
            />
          );
        })}
        <rect
          x={world.offsetX + (viewRect.x - world.minX) * world.scale}
          y={world.offsetY + (viewRect.y - world.minY) * world.scale}
          width={Math.max(4, viewRect.width * world.scale)}
          height={Math.max(4, viewRect.height * world.scale)}
          rx={2}
          strokeWidth={1.25}
          className="fill-accent/10 stroke-accent"
        />
      </svg>
    </div>
  );
}
