export type CanvasNavMode = "trackpad" | "mouse";
export type SubWhiteboardView = "list" | "preview";

/**
 * Display settings shared by every whiteboard and the Map (Heptabase v1.117.0: dotted grid,
 * snap to grid and sub-whiteboard view apply to all whiteboards and the Map).
 * `gridMode` / `objectsSnap` stay null until first chosen, so a board keeps its own saved
 * setting once and then adopts the shared one.
 */
export type CanvasDisplayPrefs = {
  navMode: CanvasNavMode;
  minimapOpen: boolean;
  fullFoldedTitles: boolean;
  dottedGrid: boolean;
  showTagsAndProperties: boolean;
  largeTextAtSmallZoom: boolean;
  subWhiteboardView: SubWhiteboardView;
  gridMode: boolean | null;
  objectsSnap: boolean | null;
};

export const DEFAULT_CANVAS_DISPLAY_PREFS: CanvasDisplayPrefs = {
  navMode: "trackpad",
  minimapOpen: false,
  fullFoldedTitles: false,
  dottedGrid: false,
  showTagsAndProperties: true,
  largeTextAtSmallZoom: false,
  subWhiteboardView: "list",
  gridMode: null,
  objectsSnap: null,
};

const CANVAS_DISPLAY_PREFS_KEY = "notespace-canvas-display-prefs-v1";
/** Map-only key used before the setting became shared; read once as a fallback. */
const LEGACY_MAP_SUB_WHITEBOARD_VIEW_KEY = "notespace:map-sub-whiteboard-view";

function legacySubWhiteboardView(): SubWhiteboardView {
  try {
    return localStorage.getItem(LEGACY_MAP_SUB_WHITEBOARD_VIEW_KEY) === "preview" ? "preview" : "list";
  } catch {
    return "list";
  }
}

function optionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export type SceneBounds = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

export type SceneElementLike = {
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
};

export function loadCanvasDisplayPrefs(): CanvasDisplayPrefs {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_CANVAS_DISPLAY_PREFS };
  }
  try {
    const raw = localStorage.getItem(CANVAS_DISPLAY_PREFS_KEY);
    if (!raw) return { ...DEFAULT_CANVAS_DISPLAY_PREFS, subWhiteboardView: legacySubWhiteboardView() };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_CANVAS_DISPLAY_PREFS };
    }
    const record = parsed as Record<string, unknown>;
    return {
      navMode: record.navMode === "mouse" ? "mouse" : "trackpad",
      minimapOpen: typeof record.minimapOpen === "boolean"
        ? record.minimapOpen
        : DEFAULT_CANVAS_DISPLAY_PREFS.minimapOpen,
      fullFoldedTitles: typeof record.fullFoldedTitles === "boolean"
        ? record.fullFoldedTitles
        : DEFAULT_CANVAS_DISPLAY_PREFS.fullFoldedTitles,
      dottedGrid: typeof record.dottedGrid === "boolean"
        ? record.dottedGrid
        : DEFAULT_CANVAS_DISPLAY_PREFS.dottedGrid,
      showTagsAndProperties: typeof record.showTagsAndProperties === "boolean"
        ? record.showTagsAndProperties
        : DEFAULT_CANVAS_DISPLAY_PREFS.showTagsAndProperties,
      largeTextAtSmallZoom: typeof record.largeTextAtSmallZoom === "boolean"
        ? record.largeTextAtSmallZoom
        : DEFAULT_CANVAS_DISPLAY_PREFS.largeTextAtSmallZoom,
      subWhiteboardView: record.subWhiteboardView === "preview" || record.subWhiteboardView === "list"
        ? record.subWhiteboardView
        : legacySubWhiteboardView(),
      gridMode: optionalBoolean(record.gridMode),
      objectsSnap: optionalBoolean(record.objectsSnap),
    };
  } catch {
    return { ...DEFAULT_CANVAS_DISPLAY_PREFS };
  }
}

export function saveCanvasDisplayPrefs(prefs: CanvasDisplayPrefs): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(CANVAS_DISPLAY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or security errors in restricted environments.
  }
}

export function computeSceneBounds(
  elements: readonly SceneElementLike[],
  extraBounds?: readonly SceneElementLike[],
): SceneBounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  const visit = (list: readonly SceneElementLike[]) => {
    for (const el of list) {
      if (el.isDeleted) continue;
      if (
        !Number.isFinite(el.x)
        || !Number.isFinite(el.y)
        || !Number.isFinite(el.width)
        || !Number.isFinite(el.height)
      ) {
        continue;
      }
      const left = Math.min(el.x, el.x + el.width);
      const right = Math.max(el.x, el.x + el.width);
      const top = Math.min(el.y, el.y + el.height);
      const bottom = Math.max(el.y, el.y + el.height);
      if (left < minX) minX = left;
      if (top < minY) minY = top;
      if (right > maxX) maxX = right;
      if (bottom > maxY) maxY = bottom;
      count += 1;
    }
  };

  visit(elements);
  if (extraBounds && extraBounds.length > 0) visit(extraBounds);

  if (count === 0) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

const VIEWPORT_SCENE_MARGIN = 24;

export function isViewportEmptyOfElements(
  elements: readonly SceneElementLike[],
  viewport: { zoom: number; scrollX: number; scrollY: number },
  surfaceSize: { width: number; height: number },
  extraBounds?: readonly SceneElementLike[],
): boolean {
  if (
    !Number.isFinite(viewport.zoom)
    || viewport.zoom <= 0
    || !Number.isFinite(viewport.scrollX)
    || !Number.isFinite(viewport.scrollY)
    || !Number.isFinite(surfaceSize.width)
    || !Number.isFinite(surfaceSize.height)
    || surfaceSize.width <= 0
    || surfaceSize.height <= 0
  ) {
    return false;
  }

  const viewMinX = -viewport.scrollX - VIEWPORT_SCENE_MARGIN;
  const viewMinY = -viewport.scrollY - VIEWPORT_SCENE_MARGIN;
  const viewMaxX = surfaceSize.width / viewport.zoom - viewport.scrollX + VIEWPORT_SCENE_MARGIN;
  const viewMaxY = surfaceSize.height / viewport.zoom - viewport.scrollY + VIEWPORT_SCENE_MARGIN;

  let hasLiveElement = false;
  const checkList = (list: readonly SceneElementLike[]): boolean => {
    for (const el of list) {
      if (el.isDeleted) continue;
      if (
        !Number.isFinite(el.x)
        || !Number.isFinite(el.y)
        || !Number.isFinite(el.width)
        || !Number.isFinite(el.height)
      ) {
        continue;
      }
      hasLiveElement = true;
      const left = Math.min(el.x, el.x + el.width);
      const right = Math.max(el.x, el.x + el.width);
      const top = Math.min(el.y, el.y + el.height);
      const bottom = Math.max(el.y, el.y + el.height);

      if (
        right >= viewMinX
        && left <= viewMaxX
        && bottom >= viewMinY
        && top <= viewMaxY
      ) {
        return true;
      }
    }
    return false;
  };

  if (checkList(elements)) return false;
  if (extraBounds && extraBounds.length > 0 && checkList(extraBounds)) return false;

  return hasLiveElement;
}
