import assert from "node:assert/strict";
import test from "node:test";
import {
  hasActiveOverlay,
  isFocusedInCanvasSurface,
  isSafeGlobalShellShortcut,
  isTextInputTarget,
} from "./keyboard-guards.ts";

test("isTextInputTarget returns false for null and non-element targets", () => {
  assert.equal(isTextInputTarget(null), false);
  assert.equal(isTextInputTarget({} as EventTarget), false);
});

test("isTextInputTarget detects matching input and editor targets via closest", () => {
  const inputTarget = {
    closest: (selector: string) => (selector.includes("input") ? ({} as Element) : null),
  } as unknown as EventTarget;
  const nonInputTarget = {
    closest: () => null,
  } as unknown as EventTarget;

  assert.equal(isTextInputTarget(inputTarget), true);
  assert.equal(isTextInputTarget(nonInputTarget), false);
});

test("hasActiveOverlay returns false when document is unavailable", () => {
  assert.equal(hasActiveOverlay(), false);
});

test("hasActiveOverlay checks visible dialog, alertdialog, and menu elements", () => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");

  try {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        querySelectorAll: () => [
          { getClientRects: () => [] },
          { getClientRects: () => [{ width: 100, height: 40 }] },
        ],
      },
    });
    assert.equal(hasActiveOverlay(), true);

    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        querySelectorAll: () => [
          { getClientRects: () => [] },
        ],
      },
    });
    assert.equal(hasActiveOverlay(), false);
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else delete (globalThis as { document?: unknown }).document;
  }
});

test("isFocusedInCanvasSurface matches canvas surface and excludes inputs, sidebar, header, and right dock", () => {
  const makeTarget = (matches: (selector: string) => boolean) => ({
    closest: (selector: string) => (matches(selector) ? ({} as Element) : null),
  }) as unknown as EventTarget;

  const canvasEl = makeTarget((sel) => sel.includes(".notespace-canvas-surface"));
  const sidebarEl = makeTarget((sel) => sel.includes("#notespace-home-sidebar"));
  const rightDockEl = makeTarget((sel) => sel.includes("[data-notespace-right-drawer]"));
  const headerEl = makeTarget((sel) => sel.includes("header"));
  const inputInCanvasEl = makeTarget((sel) => sel.includes("input") || sel.includes(".notespace-canvas-surface"));
  const proseMirrorInCanvasEl = makeTarget((sel) => sel.includes(".ProseMirror") || sel.includes(".notespace-canvas-surface"));
  const randomEl = makeTarget(() => false);

  assert.equal(isFocusedInCanvasSurface(canvasEl), true);
  assert.equal(isFocusedInCanvasSurface(sidebarEl), false);
  assert.equal(isFocusedInCanvasSurface(rightDockEl), false);
  assert.equal(isFocusedInCanvasSurface(headerEl), false);
  assert.equal(isFocusedInCanvasSurface(inputInCanvasEl), false);
  assert.equal(isFocusedInCanvasSurface(proseMirrorInCanvasEl), false);
  assert.equal(isFocusedInCanvasSurface(randomEl), false);
  assert.equal(isFocusedInCanvasSurface(null), false);
});

test("isSafeGlobalShellShortcut allows safe shell shortcuts and rejects text-editing or IME events", () => {
  // Allowed shortcuts
  assert.equal(isSafeGlobalShellShortcut({ key: "t", ctrlKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "T", metaKey: true, shiftKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "w", ctrlKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "Tab", ctrlKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "Tab", metaKey: true, shiftKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "1", ctrlKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "9", metaKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "\\", ctrlKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "\\", metaKey: true, altKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "1", altKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "4", altKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "¡", code: "Digit1", altKey: true }), true);
  // Cmd/Ctrl+N creates a card even while typing in a card (Heptabase); Shift+N stays with the editor.
  assert.equal(isSafeGlobalShellShortcut({ key: "n", metaKey: true }), true);
  assert.equal(isSafeGlobalShellShortcut({ key: "N", ctrlKey: true, shiftKey: true }), false);

  // Disallowed / text-editing / IME shortcuts
  assert.equal(isSafeGlobalShellShortcut({ key: "t", ctrlKey: true, isComposing: true }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "w", ctrlKey: true, shiftKey: true }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "b", ctrlKey: true }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "z", metaKey: true }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "k", ctrlKey: true }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "5", altKey: true }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "ArrowLeft", altKey: true }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "Escape" }), false);
  assert.equal(isSafeGlobalShellShortcut({ key: "a" }), false);
});
