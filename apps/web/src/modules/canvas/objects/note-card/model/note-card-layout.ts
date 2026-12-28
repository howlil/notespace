type NoteCardViewport = { zoom: number; scrollX: number; scrollY: number };
type NoteCardGeometry = { x: number; y: number; width: number; height: number; angle?: number };

/** Below this zoom a card shows only its derived first line (level of detail). */
export const NOTE_CARD_LABEL_ZOOM = 0.35;
/** Below this zoom (or when viewport is dense), non-selected cards render a lightweight summary tier. */
export const NOTE_CARD_SUMMARY_ZOOM = 0.55;
/** Visible card count above which non-selected cards automatically enter lightweight summary tier. */
export const NOTE_CARD_DENSE_VISIBLE_THRESHOLD = 60;
export const NOTE_CARD_FOLDED_HEIGHT = 48;
export const NOTE_CARD_MIN_HEIGHT = 180;
/** Defensive upper ceiling for auto-fit cards (matches MAX_EXPANDED_HEIGHT); auto cards grow freely to fit content. */
export const NOTE_CARD_MAX_AUTO_HEIGHT = 10000;
/** Screen-space overscan margin (px) so offscreen cards pre-mount smoothly before entering the viewport. */
export const NOTE_CARD_VIEWPORT_OVERSCAN = 420;
/** Screen-space pan threshold (px) before recomputing viewport culling (strictly < half of overscan). */
export const NOTE_CARD_CULL_RECOMPUTE_DELTA = 180;
const NOTE_CARD_BODY_FONT_SIZE = 14;
const NOTE_CARD_MAX_LABEL_FONT_SIZE = 48;
const NOTE_CARD_MAX_FOLDED_FONT_SIZE = 24;

export function clampNoteAutoHeight(height: number): number {
  if (!Number.isFinite(height)) return NOTE_CARD_MIN_HEIGHT;
  return Math.min(NOTE_CARD_MAX_AUTO_HEIGHT, Math.max(NOTE_CARD_MIN_HEIGHT, Math.ceil(height)));
}

export function noteHeightChanged(previous: number, current: number): boolean {
  return Math.abs(previous - current) >= 4;
}

export function shouldSwitchNoteToFixedHeight({
  heightMode = "auto",
  previousHeight,
  currentHeight,
  expectedAutoFitHeight,
}: {
  heightMode?: "auto" | "fixed";
  previousHeight: number | undefined;
  currentHeight: number;
  expectedAutoFitHeight: number | undefined;
}): boolean {
  if (heightMode === "fixed" || previousHeight === undefined) return false;
  if (expectedAutoFitHeight !== undefined && !noteHeightChanged(expectedAutoFitHeight, currentHeight)) return false;
  return noteHeightChanged(previousHeight, currentHeight);
}

export function noteCardBodyMaxHeight(
  height: number,
  collapsed: boolean,
  heightMode: "auto" | "fixed" = "auto",
): number | undefined {
  if (collapsed) return undefined;
  if (heightMode === "fixed") return Math.max(80, height);
  return undefined;
}

type NoteCardFrame = {
  left: number;
  top: number;
  width: number;
  minHeight: number;
  height?: number;
  transform: string;
  transformOrigin: string;
};

/**
 * The card is laid out in Canvas units and scaled as one surface, so content wraps identically
 * at every zoom. Rotation follows Excalidraw: around the instance's geometric center.
 */
export function noteCardFrame(element: NoteCardGeometry, viewport: NoteCardViewport, collapsed: boolean): NoteCardFrame {
  const zoom = viewport.zoom > 0 && Number.isFinite(viewport.zoom) ? viewport.zoom : 1;
  const angle = element.angle ?? 0;
  const halfWidth = element.width / 2;
  const effectiveHeight = collapsed ? NOTE_CARD_FOLDED_HEIGHT : element.height;
  const halfHeight = effectiveHeight / 2;
  const rotation = angle ? ` translate(${halfWidth}px, ${halfHeight}px) rotate(${angle}rad) translate(${-halfWidth}px, ${-halfHeight}px)` : "";
  return {
    left: (element.x + viewport.scrollX) * zoom,
    top: (element.y + viewport.scrollY) * zoom,
    width: element.width,
    minHeight: collapsed ? NOTE_CARD_FOLDED_HEIGHT : element.height,
    ...(collapsed ? { height: NOTE_CARD_FOLDED_HEIGHT } : {}),
    transform: `scale(${zoom})${rotation}`,
    transformOrigin: "0 0",
  };
}

export type NoteCardDetail = "content" | "summary" | "label";

export function noteCardDetail(
  zoom: number,
  editing: boolean,
  options?: { dense?: boolean; selected?: boolean },
): NoteCardDetail {
  if (editing) return "content";
  if (zoom < NOTE_CARD_LABEL_ZOOM) return "label";
  if (!options?.selected && (zoom < NOTE_CARD_SUMMARY_ZOOM || options?.dense)) return "summary";
  return "content";
}

/** Label text grows in Canvas units as the view zooms out so it stays readable on screen. */
export function noteCardLabelFontSize(zoom: number, folded = false): number {
  const safeZoom = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
  const cap = folded ? NOTE_CARD_MAX_FOLDED_FONT_SIZE : NOTE_CARD_MAX_LABEL_FONT_SIZE;
  return Math.min(cap, Math.max(NOTE_CARD_BODY_FONT_SIZE, NOTE_CARD_BODY_FONT_SIZE * 0.8 / safeZoom));
}

/**
 * Single GPU compositor transform for a world-space overlay layer.
 * Children positioned with `noteCardWorldFrame` stay stationary in scene units so panning
 * and zooming never trigger per-card layout recalculations or React re-renders.
 */
export function worldLayerTransform(viewport: NoteCardViewport): string {
  const zoom = viewport.zoom > 0 && Number.isFinite(viewport.zoom) ? viewport.zoom : 1;
  const scrollX = Number.isFinite(viewport.scrollX) ? viewport.scrollX : 0;
  const scrollY = Number.isFinite(viewport.scrollY) ? viewport.scrollY : 0;
  return `translate3d(${scrollX * zoom}px, ${scrollY * zoom}px, 0) scale(${zoom})`;
}

/**
 * Viewport-independent scene-space frame for a card mounted inside a `worldLayerTransform` container.
 * Mathematically identical in screen space to `noteCardFrame`, with zero dependency on scroll or zoom.
 */
export function noteCardWorldFrame(element: NoteCardGeometry, collapsed: boolean): NoteCardFrame {
  const angle = element.angle ?? 0;
  const halfWidth = element.width / 2;
  const effectiveHeight = collapsed ? NOTE_CARD_FOLDED_HEIGHT : element.height;
  const halfHeight = effectiveHeight / 2;
  const rotation = angle ? ` translate(${halfWidth}px, ${halfHeight}px) rotate(${angle}rad) translate(${-halfWidth}px, ${-halfHeight}px)` : "";
  return {
    left: 0,
    top: 0,
    width: element.width,
    minHeight: effectiveHeight,
    ...(collapsed ? { height: NOTE_CARD_FOLDED_HEIGHT } : {}),
    transform: `translate3d(${element.x}px, ${element.y}px, 0)${rotation}`,
    transformOrigin: "0 0",
  };
}

/**
 * Tests whether a scene element (including rotation) intersects the visible screen viewport
 * expanded by `overscan` screen pixels. Returns true when viewport dimensions are not yet measured.
 */
export function elementIntersectsViewport({
  x,
  y,
  width,
  height,
  angle = 0,
  zoom,
  scrollX,
  scrollY,
  viewportWidth,
  viewportHeight,
  overscan = NOTE_CARD_VIEWPORT_OVERSCAN,
}: NoteCardGeometry & NoteCardViewport & {
  viewportWidth: number;
  viewportHeight: number;
  overscan?: number;
}): boolean {
  if (viewportWidth <= 0 || viewportHeight <= 0) return true;
  const safeZoom = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const scaledWidth = Math.max(0, width) * safeZoom;
  const scaledHeight = Math.max(0, height) * safeZoom;
  const halfWidth = (scaledWidth * cos + scaledHeight * sin) / 2;
  const halfHeight = (scaledWidth * sin + scaledHeight * cos) / 2;
  const centerX = (x + width / 2 + scrollX) * safeZoom;
  const centerY = (y + height / 2 + scrollY) * safeZoom;
  return centerX + halfWidth >= -overscan
    && centerX - halfWidth <= viewportWidth + overscan
    && centerY + halfHeight >= -overscan
    && centerY - halfHeight <= viewportHeight + overscan;
}

/**
 * Hysteresis check deciding when a camera change warrants recomputing viewport culling
 * or LOD state in React. Small pans inside the overscan buffer stay 100% GPU-only.
 */
export function shouldRecomputeViewportCull(
  previous: NoteCardViewport,
  next: NoteCardViewport,
  deltaPx = NOTE_CARD_CULL_RECOMPUTE_DELTA,
): boolean {
  const prevZoom = previous.zoom > 0 && Number.isFinite(previous.zoom) ? previous.zoom : 1;
  const nextZoom = next.zoom > 0 && Number.isFinite(next.zoom) ? next.zoom : 1;
  if ((prevZoom < NOTE_CARD_LABEL_ZOOM) !== (nextZoom < NOTE_CARD_LABEL_ZOOM)) {
    return true;
  }
  if ((prevZoom < NOTE_CARD_SUMMARY_ZOOM) !== (nextZoom < NOTE_CARD_SUMMARY_ZOOM)) {
    return true;
  }
  if (Math.abs(nextZoom - prevZoom) / Math.max(0.05, prevZoom) >= 0.12) {
    return true;
  }
  const dx = next.scrollX * nextZoom - previous.scrollX * prevZoom;
  const dy = next.scrollY * nextZoom - previous.scrollY * prevZoom;
  return Math.hypot(dx, dy) >= deltaPx;
}
