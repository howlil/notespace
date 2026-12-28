import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { memo, useCallback, useEffect, useMemo, useRef, type PointerEvent } from "react";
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

type MinimapItem = {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "note" | "frame" | "mindmap" | "shape";
};

export const CanvasMinimap = memo(function CanvasMinimap({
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
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef(false);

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

  const minimapItems = useMemo<MinimapItem[]>(() => {
    const items: MinimapItem[] = [];
    for (const el of elements) {
      if (el.isDeleted) continue;
      const isNote = Boolean(readCanvasNoteReference(el));
      const isFrame = el.type === "frame" || el.type === "magicframe";
      items.push({
        x: Math.min(el.x, el.x + el.width),
        y: Math.min(el.y, el.y + el.height),
        width: Math.abs(el.width),
        height: Math.abs(el.height),
        kind: isNote ? "note" : isFrame ? "frame" : "shape",
      });
    }
    for (const mm of mindmapRects) {
      items.push({ x: mm.x, y: mm.y, width: mm.width, height: mm.height, kind: "mindmap" });
    }
    return items;
  }, [elements, mindmapRects]);

  const sceneBounds = useMemo(
    () => computeSceneBounds(elements, mindmapRects),
    [elements, mindmapRects],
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
  }, [sceneBounds, viewRect]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const pixelW = Math.round(MINIMAP_WIDTH * dpr);
    const pixelH = Math.round(MINIMAP_HEIGHT * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, MINIMAP_WIDTH, MINIMAP_HEIGHT);

    const styles = typeof window !== "undefined" ? getComputedStyle(canvas) : null;
    const accent = styles?.getPropertyValue("--accent").trim() || "#6366f1";
    const muted = styles?.getPropertyValue("--muted").trim() || "#9ca3af";
    const tint = styles?.getPropertyValue("--tint").trim() || "#e5e7eb";

    for (const item of minimapItems) {
      const x = world.offsetX + (item.x - world.minX) * world.scale;
      const y = world.offsetY + (item.y - world.minY) * world.scale;
      const minW = item.kind === "mindmap" ? 4 : 2;
      const minH = item.kind === "mindmap" ? 3 : 2;
      const w = Math.max(minW, item.width * world.scale);
      const h = Math.max(minH, item.height * world.scale);

      if (item.kind === "frame") {
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = tint;
        ctx.fillRect(x, y, w, h);
      } else if (item.kind === "note" || item.kind === "mindmap") {
        ctx.globalAlpha = item.kind === "note" ? 0.25 : 0.2;
        ctx.fillStyle = accent;
        ctx.fillRect(x, y, w, h);
        ctx.globalAlpha = 0.65;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 0.75;
        ctx.strokeRect(x, y, w, h);
      } else {
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = muted;
        ctx.fillRect(x, y, w, h);
      }
    }
    ctx.globalAlpha = 1;
  }, [minimapItems, open, world]);

  const panToClientPoint = useCallback(
    (clientX: number, clientY: number) => {
      if (!api || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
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
    (event: PointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      event.preventDefault();
      draggingRef.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      panToClientPoint(event.clientX, event.clientY);
    },
    [panToClientPoint],
  );

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) return;
      event.stopPropagation();
      panToClientPoint(event.clientX, event.clientY);
    },
    [panToClientPoint],
  );

  const handlePointerEnd = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  if (!open) return null;

  const vpLeft = world.offsetX + (viewRect.x - world.minX) * world.scale;
  const vpTop = world.offsetY + (viewRect.y - world.minY) * world.scale;
  const vpWidth = Math.max(4, viewRect.width * world.scale);
  const vpHeight = Math.max(4, viewRect.height * world.scale);

  return (
    <div
      className={
        "pointer-events-auto absolute right-3 z-[var(--z-canvas-chrome)] "
        + (narrowCanvas ? "bottom-28" : "bottom-14")
      }
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        ref={containerRef}
        role="img"
        aria-label="Canvas minimap"
        className="relative h-[116px] w-[180px] cursor-crosshair select-none overflow-hidden rounded-lg border border-line bg-surface [box-shadow:var(--shadow-float)]"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <canvas
          ref={canvasRef}
          className="pointer-events-none block h-[116px] w-[180px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-sm border border-accent bg-accent/10"
          style={{
            left: 0,
            top: 0,
            width: vpWidth,
            height: vpHeight,
            transform: `translate3d(${vpLeft}px, ${vpTop}px, 0)`,
          }}
        />
      </div>
    </div>
  );
});
