import { useEffect, useRef, useState } from "react";
import { CaptureUpdateAction, newElementWith } from "@excalidraw/excalidraw";
import type { Arrowhead, OrderedExcalidrawElement, StrokeStyle } from "@excalidraw/excalidraw/element/types";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { ArrowLeftRight, Minus, Palette, Pencil, Trash2 } from "lucide-react";
import { IconButton, cn } from "../../../../shared/ui";
import { applyArrowType, selectionContext, type ArrowType } from "../../selection/canvas-selection-styles";
import {
  CONNECTION_COLORS,
  computeArrowMidpoint,
  computeFlippedArrowGeometry,
} from "./model/connection-model";

type Viewport = { scrollX: number; scrollY: number; zoom: number };

const ENDPOINTS: ReadonlyArray<{ value: Arrowhead | null; label: string; glyph: string }> = [
  { value: null, label: "None", glyph: "—" },
  { value: "triangle", label: "Solid arrowhead", glyph: "▶" },
  { value: "arrow", label: "Open arrowhead", glyph: ">" },
];

function nextEndpoint(current: Arrowhead | null | undefined): Arrowhead | null {
  const idx = ENDPOINTS.findIndex((e) => e.value === (current ?? null));
  const next = ENDPOINTS[(idx + 1) % ENDPOINTS.length]!;
  return next.value;
}

function endpointLabel(current: Arrowhead | null | undefined, side: "L" | "R"): string {
  const found = ENDPOINTS.find((e) => e.value === (current ?? null)) ?? ENDPOINTS[0]!;
  if (side === "L" && found.value === "triangle") return "◀";
  if (side === "L" && found.value === "arrow") return "<";
  return found.glyph;
}

export function ConnectionFloatingToolbar({
  api,
  arrow,
  viewport,
  onEditLabel,
  onCommitSnapshot,
}: {
  api: ExcalidrawImperativeAPI;
  arrow: OrderedExcalidrawElement;
  viewport: Viewport;
  onEditLabel: (arrowId: string) => void;
  onCommitSnapshot?: (elements: readonly OrderedExcalidrawElement[], state: AppState) => void;
}) {
  const [openMenu, setOpenMenu] = useState<"color" | "path" | "line" | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && toolbarRef.current?.contains(event.target)) return;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpenMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openMenu]);

  if (arrow.type !== "arrow" || arrow.isDeleted) return null;

  const mid = computeArrowMidpoint(arrow as Parameters<typeof computeArrowMidpoint>[0]);
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1200;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.min(Math.max(180, viewportWidth - 180), Math.max(180, (mid.x + viewport.scrollX) * viewport.zoom));
  const top = Math.min(Math.max(16, viewportHeight - 64), Math.max(16, (arrow.y + viewport.scrollY) * viewport.zoom - 46));

  const patchArrow = (patch: Record<string, unknown>) => {
    const elements = api.getSceneElementsIncludingDeleted().map((el) =>
      el.id === arrow.id ? newElementWith(el, patch as never) : el,
    ) as OrderedExcalidrawElement[];
    api.updateScene({ elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
    onCommitSnapshot?.(elements, api.getAppState());
  };

  const arrowAny = arrow as OrderedExcalidrawElement & {
    startArrowhead?: Arrowhead | null;
    endArrowhead?: Arrowhead | null;
    elbowed?: boolean;
  };

  const currentPath: ArrowType = arrowAny.elbowed
    ? "elbow"
    : arrow.roundness
      ? "round"
      : "sharp";

  const handleFlip = () => {
    setOpenMenu(null);
    const flipped = computeFlippedArrowGeometry(
      arrowAny as Parameters<typeof computeFlippedArrowGeometry>[0],
    );
    patchArrow(flipped);
  };

  const handlePathStyle = (value: ArrowType) => {
    const ctx = selectionContext(api, "selection");
    applyArrowType(api, ctx, "selection", value);
    onCommitSnapshot?.(api.getSceneElementsIncludingDeleted(), api.getAppState());
    setOpenMenu(null);
  };

  const handleStrokeWidth = (strokeWidth: 1 | 2 | 4) => {
    patchArrow({ strokeWidth });
    setOpenMenu(null);
  };

  const handleStrokeStyle = (strokeStyle: StrokeStyle) => {
    patchArrow({ strokeStyle });
    setOpenMenu(null);
  };

  const handleRemove = () => {
    setOpenMenu(null);
    const elements = api.getSceneElementsIncludingDeleted().map((el) =>
      el.id === arrow.id ? newElementWith(el, { isDeleted: true }) : el,
    ) as OrderedExcalidrawElement[];
    api.updateScene({
      elements,
      appState: { selectedElementIds: {} },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    onCommitSnapshot?.(elements, api.getAppState());
  };

  return (
    <div
      ref={toolbarRef}
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto absolute z-[var(--z-popover)] flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-line bg-surface p-1 shadow-[var(--shadow-float)]"
      role="toolbar"
      aria-label="Connection actions"
    >
      {/* 1. Edit connection (Enter) */}
      <IconButton
        size="sm"
        aria-label="Edit connection label (Enter)"
        title="Edit connection (Enter)"
        onClick={() => {
          setOpenMenu(null);
          onEditLabel(arrow.id);
        }}
      >
        <Pencil className="size-3.5" aria-hidden="true" />
      </IconButton>

      {/* 2. Color (8 swatches) */}
      <div className="relative">
        <IconButton
          size="sm"
          aria-label="Connection color"
          title="Color"
          onClick={() => setOpenMenu((m) => (m === "color" ? null : "color"))}
        >
          <Palette className="size-3.5" style={{ color: arrow.strokeColor }} aria-hidden="true" />
        </IconButton>
        {openMenu === "color" ? (
          <div className="absolute left-0 top-9 z-[var(--z-popover)] flex items-center gap-1 rounded-lg border border-line bg-surface p-1.5 shadow-[var(--shadow-float)]">
            {CONNECTION_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`Color ${color}`}
                onClick={() => {
                  patchArrow({ strokeColor: color });
                  setOpenMenu(null);
                }}
                style={{ backgroundColor: color }}
                className={cn(
                  "size-5 rounded-full border border-line transition-transform hover:scale-110",
                  arrow.strokeColor === color && "ring-2 ring-accent ring-offset-1 ring-offset-surface",
                )}
              />
            ))}
          </div>
        ) : null}
      </div>

      {/* 3. Flip direction */}
      <IconButton
        size="sm"
        aria-label="Flip direction"
        title="Flip direction"
        onClick={handleFlip}
      >
        <ArrowLeftRight className="size-3.5" aria-hidden="true" />
      </IconButton>

      <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />

      {/* 4. Left endpoint */}
      <button
        type="button"
        aria-label="Cycle left endpoint"
        title="Left endpoint (None / Solid / Open)"
        onClick={() => {
          setOpenMenu(null);
          patchArrow({ startArrowhead: nextEndpoint(arrowAny.startArrowhead) });
        }}
        className="grid h-7 min-w-7 place-items-center rounded-md px-1 text-xs font-semibold text-ink hover:bg-tint hover:text-accent"
      >
        {endpointLabel(arrowAny.startArrowhead, "L")}
      </button>

      {/* 5. Right endpoint */}
      <button
        type="button"
        aria-label="Cycle right endpoint"
        title="Right endpoint (None / Solid / Open)"
        onClick={() => {
          setOpenMenu(null);
          patchArrow({ endArrowhead: nextEndpoint(arrowAny.endArrowhead) });
        }}
        className="grid h-7 min-w-7 place-items-center rounded-md px-1 text-xs font-semibold text-ink hover:bg-tint hover:text-accent"
      >
        {endpointLabel(arrowAny.endArrowhead, "R")}
      </button>

      <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />

      {/* 6. Path style */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpenMenu((m) => (m === "path" ? null : "path"))}
          className="h-7 rounded-md px-2 text-xs font-medium text-ink hover:bg-tint hover:text-accent"
          title="Path style"
        >
          {currentPath === "round" ? "Curve" : currentPath === "elbow" ? "Elbow" : "Straight"}
        </button>
        {openMenu === "path" ? (
          <div className="absolute left-0 top-9 z-[var(--z-popover)] w-28 rounded-lg border border-line bg-surface p-1 shadow-[var(--shadow-float)]">
            {(
              [
                { value: "round", label: "Curve" },
                { value: "sharp", label: "Straight" },
                { value: "elbow", label: "Elbow" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => handlePathStyle(opt.value)}
                className={cn(
                  "flex w-full items-center rounded-md px-2 py-1 text-left text-xs hover:bg-tint",
                  currentPath === opt.value ? "bg-tint font-medium text-accent" : "text-ink",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* 7. Line style */}
      <div className="relative">
        <IconButton
          size="sm"
          aria-label="Line style"
          title="Line thickness and stroke style"
          onClick={() => setOpenMenu((m) => (m === "line" ? null : "line"))}
        >
          <Minus className="size-3.5" aria-hidden="true" />
        </IconButton>
        {openMenu === "line" ? (
          <div className="absolute left-0 top-9 z-[var(--z-popover)] w-32 rounded-lg border border-line bg-surface p-1 shadow-[var(--shadow-float)]">
            <div className="px-2 py-0.5 text-2xs font-medium text-muted">Thickness</div>
            {(
              [
                { width: 1, label: "Thin" },
                { width: 2, label: "Regular" },
                { width: 4, label: "Thick" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.width}
                type="button"
                onClick={() => handleStrokeWidth(opt.width)}
                className={cn(
                  "flex w-full items-center rounded-md px-2 py-1 text-left text-xs hover:bg-tint",
                  arrow.strokeWidth === opt.width ? "bg-tint font-medium text-accent" : "text-ink",
                )}
              >
                {opt.label}
              </button>
            ))}
            <div className="my-1 border-t border-line" />
            <div className="px-2 py-0.5 text-2xs font-medium text-muted">Stroke</div>
            {(
              [
                { style: "solid", label: "Solid" },
                { style: "dashed", label: "Dashed" },
                { style: "dotted", label: "Dotted" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.style}
                type="button"
                onClick={() => handleStrokeStyle(opt.style)}
                className={cn(
                  "flex w-full items-center rounded-md px-2 py-1 text-left text-xs hover:bg-tint",
                  arrow.strokeStyle === opt.style ? "bg-tint font-medium text-accent" : "text-ink",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* 8. Remove (Del) */}
      <IconButton
        size="sm"
        aria-label="Remove connection (Del)"
        title="Remove (Del)"
        onClick={handleRemove}
      >
        <Trash2 className="size-3.5 text-danger" aria-hidden="true" />
      </IconButton>
    </div>
  );
}
