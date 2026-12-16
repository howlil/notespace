export const CANVAS_SURFACE_SELECTOR = ".notespace-canvas-surface, [data-notespace-canvas-surface]";

export const SHELL_NON_CANVAS_SELECTOR =
  "#notespace-home-sidebar, [data-notespace-library-explorer], [data-notespace-right-drawer], [data-notespace-right-rail], header";

export const CANVAS_SEARCH_BLOCKED_SELECTOR =
  '[data-notespace-block-editor], .ProseMirror, [data-note-editing="true"], [data-pdf-reader], [data-pdf-interactive-reader]';

export type SceneHitElement = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
};

/**
 * Returns true when keyboard focus is inside the mounted whiteboard canvas surface
 * (or on `document.body` / `document.documentElement` while a canvas surface is present),
 * ensuring single-key canvas shortcuts never fire from the Left Sidebar, Header, or Right Dock.
 */
export function isCanvasShortcutScope(
  target: EventTarget | null,
  doc: Pick<Document, "activeElement" | "body" | "documentElement" | "querySelector"> | null = typeof document !== "undefined" ? document : null,
): boolean {
  if (!doc) return false;
  const targetEl = target && typeof (target as Element).closest === "function"
    ? (target as Element)
    : null;

  if (targetEl) {
    if (targetEl.closest(SHELL_NON_CANVAS_SELECTOR)) return false;
    if (targetEl.closest(CANVAS_SURFACE_SELECTOR)) return true;
    const isRootTarget = targetEl === doc.body || targetEl === doc.documentElement;
    if (!isRootTarget) return false;
  }

  const active = doc.activeElement && typeof doc.activeElement.closest === "function"
    ? doc.activeElement
    : null;
  if (active && active !== doc.body && active !== doc.documentElement) {
    if (active.closest(SHELL_NON_CANVAS_SELECTOR)) return false;
    return Boolean(active.closest(CANVAS_SURFACE_SELECTOR));
  }

  return Boolean(doc.querySelector(CANVAS_SURFACE_SELECTOR));
}

/**
 * Returns true if the target resides inside an embedded note editor or PDF reader
 * where Ctrl/Cmd+F should belong to that editor/reader rather than Whiteboard Search.
 */
export function isCanvasSearchBlockedTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  return Boolean((target as Element).closest(CANVAS_SEARCH_BLOCKED_SELECTOR));
}

/**
 * Hit-tests live non-frame elements at a world-space point so plain double-click on empty
 * canvas (including empty space inside a Section/frame) creates a Note Card without hijacking
 * double-click on shapes, text, arrows, images, or existing cards.
 */
export function findNonFrameElementAtScenePoint<T extends SceneHitElement>(
  elements: readonly T[],
  sceneX: number,
  sceneY: number,
  zoom = 1,
): T | null {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const linearTolerance = 8 / safeZoom;

  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const el = elements[i];
    if (!el || el.isDeleted) continue;
    if (el.type === "frame" || el.type === "magicframe") continue;
    const minX = Math.min(el.x, el.x + el.width);
    const maxX = Math.max(el.x, el.x + el.width);
    const minY = Math.min(el.y, el.y + el.height);
    const maxY = Math.max(el.y, el.y + el.height);
    const pad = el.type === "arrow" || el.type === "line" || el.type === "freedraw" ? linearTolerance : 0;
    if (
      sceneX >= minX - pad
      && sceneX <= maxX + pad
      && sceneY >= minY - pad
      && sceneY <= maxY + pad
    ) {
      return el;
    }
  }
  return null;
}
