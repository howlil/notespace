import assert from "node:assert/strict";
import test from "node:test";
import {
  CANVAS_SEARCH_BLOCKED_SELECTOR,
  CANVAS_SURFACE_SELECTOR,
  SHELL_NON_CANVAS_SELECTOR,
  findNonFrameElementAtScenePoint,
  isCanvasSearchBlockedTarget,
  isCanvasShortcutScope,
} from "./canvas-shortcuts.ts";

function fakeElement(matches: readonly string[]): HTMLElement {
  return {
    closest(selector: string) {
      return matches.some((token) => selector.includes(token)) ? ({} as Element) : null;
    },
  } as unknown as HTMLElement;
}

test("isCanvasShortcutScope allows focused canvas and body when mounted, and blocks Sidebar/Header/RightDock", () => {
  const body = fakeElement([]);
  const html = fakeElement([]);
  const canvasEl = fakeElement([".notespace-canvas-surface"]);
  const sidebarEl = fakeElement(["#notespace-home-sidebar"]);
  const rightDockEl = fakeElement(["[data-notespace-right-drawer]"]);
  const headerEl = fakeElement(["header"]);

  const docWithCanvas = {
    body,
    documentElement: html,
    activeElement: body,
    querySelector: (selector: string) => (selector === CANVAS_SURFACE_SELECTOR ? canvasEl : null),
  };

  const docWithoutCanvas = {
    body,
    documentElement: html,
    activeElement: body,
    querySelector: () => null,
  };

  assert.equal(isCanvasShortcutScope(canvasEl, docWithCanvas), true);
  assert.equal(isCanvasShortcutScope(body, docWithCanvas), true);
  assert.equal(isCanvasShortcutScope(body, docWithoutCanvas), false);
  assert.equal(isCanvasShortcutScope(sidebarEl, docWithCanvas), false);
  assert.equal(isCanvasShortcutScope(rightDockEl, docWithCanvas), false);
  assert.equal(isCanvasShortcutScope(headerEl, docWithCanvas), false);

  // When target is body but activeElement is inside Right Dock, block shortcuts
  assert.equal(
    isCanvasShortcutScope(body, { ...docWithCanvas, activeElement: rightDockEl }),
    false,
  );
  assert.ok(SHELL_NON_CANVAS_SELECTOR.includes("#notespace-home-sidebar"));
});

test("isCanvasSearchBlockedTarget blocks Ctrl/Cmd+F inside BlockNoteEditor, ProseMirror, and PDF reader", () => {
  assert.equal(isCanvasSearchBlockedTarget(fakeElement(["[data-notespace-block-editor]"])), true);
  assert.equal(isCanvasSearchBlockedTarget(fakeElement([".ProseMirror"])), true);
  assert.equal(isCanvasSearchBlockedTarget(fakeElement(["[data-pdf-interactive-reader]"])), true);
  assert.equal(isCanvasSearchBlockedTarget(fakeElement([".notespace-canvas-surface"])), false);
  assert.equal(isCanvasSearchBlockedTarget(null), false);
  assert.ok(CANVAS_SEARCH_BLOCKED_SELECTOR.includes("[data-notespace-block-editor]"));
});

test("findNonFrameElementAtScenePoint ignores frames and deleted elements and hits live shapes/arrows", () => {
  const elements = [
    { id: "frame-1", type: "frame", x: 0, y: 0, width: 500, height: 500 },
    { id: "deleted-1", type: "rectangle", x: 100, y: 100, width: 100, height: 100, isDeleted: true },
    { id: "card-1", type: "rectangle", x: 50, y: 50, width: 200, height: 120 },
    { id: "arrow-1", type: "arrow", x: 300, y: 100, width: 100, height: 0 },
  ];

  // Empty point inside frame-1 -> null (double-click creates a Note Card inside the Section)
  assert.equal(findNonFrameElementAtScenePoint(elements, 400, 400, 1), null);
  // Point over deleted element -> null
  assert.equal(findNonFrameElementAtScenePoint(elements, 150, 190, 1), null);
  // Point inside card-1 -> card-1
  assert.equal(findNonFrameElementAtScenePoint(elements, 100, 100, 1)?.id, "card-1");
  // Point within arrow linear tolerance (8px / zoom) -> arrow-1
  assert.equal(findNonFrameElementAtScenePoint(elements, 350, 106, 1)?.id, "arrow-1");
  assert.equal(findNonFrameElementAtScenePoint(elements, 350, 120, 1), null);
});
