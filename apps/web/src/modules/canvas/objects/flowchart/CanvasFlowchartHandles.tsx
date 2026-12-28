import { AnimatePresence, motion } from "motion/react";
import type { DirectionalSpawnDirection } from "./model/CanvasDirectionalSpawn";

export type CanvasFlowchartAnchor = {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

function arrowFor(direction: DirectionalSpawnDirection) {
  if (direction === "up") return "↑";
  if (direction === "right") return "→";
  if (direction === "down") return "↓";
  return "←";
}

function handlePosition(anchor: CanvasFlowchartAnchor, direction: DirectionalSpawnDirection) {
  const centerX = (anchor.left + anchor.right) / 2;
  const centerY = (anchor.top + anchor.bottom) / 2;
  if (direction === "up") return { left: centerX, top: anchor.top - 18 };
  if (direction === "right") return { left: anchor.right + 18, top: centerY };
  if (direction === "down") return { left: centerX, top: anchor.bottom + 18 };
  return { left: anchor.left - 18, top: centerY };
}

function hintPosition(anchor: CanvasFlowchartAnchor, direction: DirectionalSpawnDirection) {
  const point = handlePosition(anchor, direction);
  if (direction === "up") return { left: point.left, top: point.top - 26 };
  if (direction === "right") return { left: point.left + 42, top: point.top };
  if (direction === "down") return { left: point.left, top: point.top + 26 };
  return { left: point.left - 42, top: point.top };
}

export function CanvasFlowchartHandles({
  anchor,
  activeDirection,
  previewDirection,
  onPreviewStart,
  onPreviewCancel,
  onCommit,
}: {
  anchor: CanvasFlowchartAnchor | null;
  activeDirection: DirectionalSpawnDirection | null;
  previewDirection: DirectionalSpawnDirection | null;
  onPreviewStart: (direction: DirectionalSpawnDirection) => void;
  onPreviewCancel: () => void;
  onCommit: (direction: DirectionalSpawnDirection) => void;
}) {
  if (!anchor || !activeDirection) return null;
  const position = handlePosition(anchor, activeDirection);

  return (
    <>
      <motion.button
        key={`${anchor.id}:${activeDirection}`}
        data-flowchart-handle="true"
        type="button"
        className="fixed z-[var(--z-canvas-chrome)] grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-line bg-surface text-base leading-none text-muted transition-colors hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
        style={{ left: position.left, top: position.top }}
        initial={false}
        animate={{ scale: previewDirection === activeDirection ? 1.08 : 1, opacity: 1 }}
        transition={{ duration: 0.12 }}
        aria-label={`Add connected shape ${activeDirection}`}
        title={`Add connected shape ${activeDirection} (Alt + Shift + ${arrowFor(activeDirection)})`}
        onPointerEnter={() => onPreviewStart(activeDirection)}
        onPointerLeave={onPreviewCancel}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onCommit(activeDirection);
        }}
      >
        +
      </motion.button>

      <AnimatePresence>
        {previewDirection && (() => {
          const position = hintPosition(anchor, previewDirection);
          return (
            <motion.div
              key={previewDirection}
              className="pointer-events-none fixed z-[calc(var(--z-canvas-chrome)+1)] -translate-x-1/2 -translate-y-1/2 rounded-md border border-line bg-surface px-2 py-1 text-2xs font-medium text-muted"
              style={{ left: position.left, top: position.top }}
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.12 }}
            >
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-md border border-line bg-canvas px-1 py-0.5 font-sans text-2xs text-ink">Alt</kbd>
                <kbd className="rounded-md border border-line bg-canvas px-1 py-0.5 font-sans text-2xs text-ink">Shift</kbd>
                <kbd className="rounded-md border border-line bg-canvas px-1 py-0.5 font-sans text-2xs text-ink">{arrowFor(previewDirection)}</kbd>
              </span>
            </motion.div>
          );
        })()}
      </AnimatePresence>
    </>
  );
}
