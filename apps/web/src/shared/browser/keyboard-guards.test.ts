import assert from "node:assert/strict";
import test from "node:test";
import { hasActiveOverlay, isTextInputTarget } from "./keyboard-guards.ts";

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
