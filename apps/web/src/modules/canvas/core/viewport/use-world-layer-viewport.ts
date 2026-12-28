import { useEffect, useRef, useState } from "react";
import type { ExternalStore } from "../../../../shared/lib/store";
import {
  shouldRecomputeViewportCull,
  worldLayerTransform,
} from "../../objects/note-card/model/note-card-layout";

export type WorldLayerViewport = { zoom: number; scrollX: number; scrollY: number };

const DEFAULT_VIEWPORT: WorldLayerViewport = { zoom: 1, scrollX: 0, scrollY: 0 };

/**
 * Connects an overlay layer directly to `viewportStore` so pan/zoom updates
 * `worldRef.current.style.transform` on the GPU compositor with zero React re-renders.
 * React state (`cullViewport`) updates only when the camera crosses the hysteresis threshold.
 */
export function useWorldLayerViewport({
  viewportStore,
  viewport,
  deltaPx,
  enabled = true,
}: {
  viewportStore?: ExternalStore<WorldLayerViewport>;
  viewport?: WorldLayerViewport;
  deltaPx?: number;
  enabled?: boolean;
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const [layerSize, setLayerSize] = useState({ width: 0, height: 0 });
  const liveViewport = viewportStore ? viewportStore.getSnapshot() : (viewport ?? DEFAULT_VIEWPORT);
  const [cullViewport, setCullViewport] = useState<WorldLayerViewport>(liveViewport);
  const cullViewportRef = useRef<WorldLayerViewport>(cullViewport);
  cullViewportRef.current = cullViewport;

  useEffect(() => {
    if (!enabled) return;
    const layer = layerRef.current;
    if (!layer || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const nextWidth = layer.clientWidth;
      const nextHeight = layer.clientHeight;
      setLayerSize((prev) => (prev.width === nextWidth && prev.height === nextHeight ? prev : { width: nextWidth, height: nextHeight }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !viewportStore) return undefined;
    const syncViewport = () => {
      const next = viewportStore.getSnapshot();
      if (worldRef.current) {
        worldRef.current.style.transform = worldLayerTransform(next);
      }
      if (shouldRecomputeViewportCull(cullViewportRef.current, next, deltaPx)) {
        cullViewportRef.current = next;
        setCullViewport(next);
      }
    };
    syncViewport();
    return viewportStore.subscribe(syncViewport);
  }, [deltaPx, enabled, viewportStore]);

  useEffect(() => {
    if (!enabled || viewportStore || !viewport) return;
    if (worldRef.current) {
      worldRef.current.style.transform = worldLayerTransform(viewport);
    }
    if (shouldRecomputeViewportCull(cullViewportRef.current, viewport, deltaPx)) {
      cullViewportRef.current = viewport;
      setCullViewport(viewport);
    }
  }, [deltaPx, enabled, viewport, viewportStore]);

  return { layerRef, worldRef, layerSize, liveViewport, cullViewport };
}
