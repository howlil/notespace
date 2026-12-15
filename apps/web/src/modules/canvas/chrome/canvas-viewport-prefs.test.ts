import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_CANVAS_DISPLAY_PREFS,
  computeSceneBounds,
  isViewportEmptyOfElements,
  loadCanvasDisplayPrefs,
  saveCanvasDisplayPrefs,
  type CanvasDisplayPrefs,
} from "./canvas-viewport-prefs.ts";

function withMockStorage(initial: Record<string, string>, fn: () => void) {
  const store = new Map<string, string>(Object.entries(initial));
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
  try {
    fn();
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: original,
    });
  }
}

test("loadCanvasDisplayPrefs returns defaults when localStorage is unavailable or empty", () => {
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: undefined,
  });
  try {
    assert.deepEqual(loadCanvasDisplayPrefs(), DEFAULT_CANVAS_DISPLAY_PREFS);
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: original,
    });
  }

  withMockStorage({}, () => {
    assert.deepEqual(loadCanvasDisplayPrefs(), DEFAULT_CANVAS_DISPLAY_PREFS);
  });
});

test("loadCanvasDisplayPrefs falls back safely on corrupt JSON or invalid fields", () => {
  withMockStorage({ "notespace-canvas-display-prefs-v1": "{not valid json" }, () => {
    assert.deepEqual(loadCanvasDisplayPrefs(), DEFAULT_CANVAS_DISPLAY_PREFS);
  });

  withMockStorage(
    {
      "notespace-canvas-display-prefs-v1": JSON.stringify({
        navMode: "joystick",
        minimapOpen: "yes",
        fullFoldedTitles: true,
        dottedGrid: 1,
      }),
    },
    () => {
      assert.deepEqual(loadCanvasDisplayPrefs(), {
        navMode: "trackpad",
        minimapOpen: false,
        fullFoldedTitles: true,
        dottedGrid: false,
        showTagsAndProperties: true,
        largeTextAtSmallZoom: false,
        subWhiteboardView: "list",
        gridMode: null,
        objectsSnap: null,
      });
    },
  );
});

test("sub-whiteboard view falls back to the old Map-only setting until the shared one is saved", () => {
  withMockStorage({ "notespace:map-sub-whiteboard-view": "preview" }, () => {
    assert.equal(loadCanvasDisplayPrefs().subWhiteboardView, "preview");
  });
  withMockStorage(
    {
      "notespace:map-sub-whiteboard-view": "preview",
      "notespace-canvas-display-prefs-v1": JSON.stringify({ subWhiteboardView: "list", gridMode: true, objectsSnap: false }),
    },
    () => {
      const prefs = loadCanvasDisplayPrefs();
      assert.equal(prefs.subWhiteboardView, "list");
      assert.equal(prefs.gridMode, true);
      assert.equal(prefs.objectsSnap, false);
    },
  );
});

test("saveCanvasDisplayPrefs persists and round-trips via loadCanvasDisplayPrefs", () => {
  withMockStorage({}, () => {
    const prefs: CanvasDisplayPrefs = {
      navMode: "mouse",
      minimapOpen: true,
      fullFoldedTitles: true,
      dottedGrid: true,
      showTagsAndProperties: false,
      largeTextAtSmallZoom: true,
      subWhiteboardView: "preview",
      gridMode: true,
      objectsSnap: false,
    };
    saveCanvasDisplayPrefs(prefs);
    assert.deepEqual(loadCanvasDisplayPrefs(), prefs);
  });
});

test("computeSceneBounds returns null for empty or all-deleted elements", () => {
  assert.equal(computeSceneBounds([]), null);
  assert.equal(
    computeSceneBounds([
      { x: 10, y: 20, width: 100, height: 50, isDeleted: true },
    ]),
    null,
  );
});

test("computeSceneBounds computes bounding box across live elements only", () => {
  const bounds = computeSceneBounds([
    { x: 100, y: 50, width: 200, height: 100 },
    { x: -40, y: -10, width: 60, height: 80 },
    { x: -1000, y: -1000, width: 50, height: 50, isDeleted: true },
  ]);
  assert.deepEqual(bounds, {
    minX: -40,
    minY: -10,
    maxX: 300,
    maxY: 150,
    width: 340,
    height: 160,
  });
});

test("isViewportEmptyOfElements returns false when canvas has no live elements", () => {
  assert.equal(
    isViewportEmptyOfElements(
      [{ x: 0, y: 0, width: 100, height: 100, isDeleted: true }],
      { zoom: 1, scrollX: 0, scrollY: 0 },
      { width: 800, height: 600 },
    ),
    false,
  );
});

test("isViewportEmptyOfElements detects when live elements are outside vs inside viewport with 24px margin", () => {
  const elements = [{ x: 100, y: 100, width: 120, height: 80 }];
  const surface = { width: 800, height: 600 };

  // Element is inside [0, 800] x [0, 600]
  assert.equal(
    isViewportEmptyOfElements(elements, { zoom: 1, scrollX: 0, scrollY: 0 }, surface),
    false,
  );

  // Viewport panned far away: visible scene is [1000, 1800] x [1000, 1600]
  assert.equal(
    isViewportEmptyOfElements(elements, { zoom: 1, scrollX: -1000, scrollY: -1000 }, surface),
    true,
  );

  // Element right edge is 220; viewport left edge is 240, within 24px margin (240 - 24 = 216 <= 220)
  assert.equal(
    isViewportEmptyOfElements(elements, { zoom: 1, scrollX: -240, scrollY: 0 }, surface),
    false,
  );

  // Element right edge is 220; viewport left edge is 245, outside 24px margin (245 - 24 = 221 > 220)
  assert.equal(
    isViewportEmptyOfElements(elements, { zoom: 1, scrollX: -245, scrollY: 0 }, surface),
    true,
  );
});

test("computeSceneBounds and isViewportEmptyOfElements include extraBounds (mindmaps)", () => {
  const mindmapBounds = [{ x: 400, y: 200, width: 320, height: 180 }];
  const surface = { width: 800, height: 600 };

  assert.deepEqual(computeSceneBounds([], mindmapBounds), {
    minX: 400,
    minY: 200,
    maxX: 720,
    maxY: 380,
    width: 320,
    height: 180,
  });

  // Viewport sees the mindmap -> not empty
  assert.equal(
    isViewportEmptyOfElements([], { zoom: 1, scrollX: 0, scrollY: 0 }, surface, mindmapBounds),
    false,
  );

  // Viewport panned away from the mindmap -> shows "Back to content"
  assert.equal(
    isViewportEmptyOfElements([], { zoom: 1, scrollX: -1200, scrollY: -1200 }, surface, mindmapBounds),
    true,
  );
});
