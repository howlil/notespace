import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { Maximize2, Minus, Plus } from "lucide-react";
import { useCallback } from "react";
import { Button, IconButton, cn } from "../../../shared/ui";
import type { CanvasActionName } from "../core/excalidraw-bridge/canvas-action-names";

export function CanvasViewportBar({
  api,
  viewport,
  fullMode = false,
  narrowCanvas = false,
  showBackToContent = false,
  onAction,
  onZoomToFit,
  onToggleFullMode,
}: {
  api: ExcalidrawImperativeAPI | null;
  viewport: { zoom: number; scrollX: number; scrollY: number };
  fullMode?: boolean;
  narrowCanvas?: boolean;
  showBackToContent?: boolean;
  onAction: (name: CanvasActionName) => void;
  onZoomToFit?: () => void;
  onToggleFullMode?: () => void;
}) {
  const handleZoomToFit = useCallback(() => {
    if (onZoomToFit) {
      onZoomToFit();
      return;
    }
    const scrollApi = api as (ExcalidrawImperativeAPI & {
      scrollToContent?: (target?: unknown, opts?: { fitToContent?: boolean; animate?: boolean }) => void;
    }) | null;
    if (scrollApi?.scrollToContent) {
      scrollApi.scrollToContent(undefined, { fitToContent: true, animate: true });
      return;
    }
    onAction("zoomToFit");
  }, [api, onAction, onZoomToFit]);

  const zoomPercent = Math.round(viewport.zoom * 100);

  return (
    <>
      {showBackToContent && (
        <div
          className={cn(
            "pointer-events-auto absolute left-1/2 z-[var(--z-canvas-chrome)] flex -translate-x-1/2 items-center gap-2 rounded-full border border-line bg-surface py-1 pr-1.5 pl-3 text-xs text-muted",
            narrowCanvas ? "bottom-16" : "bottom-3",
          )}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span>You&apos;re viewing an empty area.</span>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            onClick={handleZoomToFit}
          >
            Back to content
          </Button>
        </div>
      )}

      {fullMode ? (
        onToggleFullMode && (
          <div
            className={cn(
              "pointer-events-auto absolute right-3 z-[var(--z-canvas-chrome)]",
              narrowCanvas ? "bottom-16" : "bottom-3",
            )}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={onToggleFullMode}
            >
              Exit focus
            </Button>
          </div>
        )
      ) : (
        <div
          className={cn(
            "pointer-events-auto absolute right-3 z-[var(--z-canvas-chrome)] flex items-center gap-0.5 rounded-lg border border-line/80 bg-surface px-1 py-1",
            narrowCanvas ? "bottom-16" : "bottom-3",
          )}
          role="toolbar"
          aria-label="Canvas viewport controls"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <IconButton
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Zoom out"
            title="Zoom out"
            onClick={() => onAction("zoomOut")}
          >
            <Minus size={13} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>

          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Reset zoom"
            title="Reset zoom (Ctrl+0)"
            className="min-w-[42px] px-1.5 font-mono text-xs tabular-nums text-ink"
            onClick={() => onAction("resetZoom")}
          >
            {zoomPercent}%
          </Button>

          <IconButton
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Zoom in"
            title="Zoom in"
            onClick={() => onAction("zoomIn")}
          >
            <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>

          <div className="mx-0.5 h-3.5 w-px bg-line/80" aria-hidden="true" />

          <IconButton
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Zoom to fit"
            title="Zoom to fit (Shift+1)"
            onClick={handleZoomToFit}
          >
            <Maximize2 size={13} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        </div>
      )}
    </>
  );
}
