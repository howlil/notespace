import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveActiveHighlightShortcut,
  resolvePendingHighlightShortcut,
} from "./pdf-highlight-shortcuts.ts";

describe("resolvePendingHighlightShortcut", () => {
  const canPlace = { canPlaceOnCanvas: true };

  it("maps S, N, and D to highlight, annotate, and place", () => {
    assert.deepEqual(resolvePendingHighlightShortcut({ key: "s" }, canPlace), { type: "save", placeOnCanvas: false });
    assert.deepEqual(resolvePendingHighlightShortcut({ key: "n" }, canPlace), { type: "annotate" });
    assert.deepEqual(resolvePendingHighlightShortcut({ key: "N" }, { canPlaceOnCanvas: false }), { type: "annotate" });
    assert.equal(resolvePendingHighlightShortcut({ key: "A" }, canPlace), null);
    assert.deepEqual(resolvePendingHighlightShortcut({ key: "d" }, canPlace), { type: "save", placeOnCanvas: true });
  });

  it("ignores D where the reader cannot place on a Whiteboard", () => {
    assert.equal(resolvePendingHighlightShortcut({ key: "d" }, { canPlaceOnCanvas: false }), null);
  });

  it("picks a tone with 1-7 and saves with Enter", () => {
    assert.deepEqual(resolvePendingHighlightShortcut({ key: "2" }, canPlace), { type: "save", tone: "red", placeOnCanvas: false });
    assert.equal(resolvePendingHighlightShortcut({ key: "8" }, canPlace), null);
    assert.deepEqual(resolvePendingHighlightShortcut({ key: "Enter" }, canPlace), { type: "save", placeOnCanvas: false });
  });

  it("never claims modified keys such as Ctrl+S, Ctrl+N, or Ctrl+A", () => {
    for (const mod of ["ctrlKey", "metaKey", "altKey"] as const) {
      for (const key of ["s", "n", "N", "a", "d", "1", "Enter"]) {
        assert.equal(resolvePendingHighlightShortcut({ key, [mod]: true }, canPlace), null);
      }
    }
  });
});

describe("resolveActiveHighlightShortcut", () => {
  const allEnabled = { canDelete: true, canChangeColor: true };

  it("maps Delete and Backspace to instant delete when deletion is allowed", () => {
    assert.deepEqual(resolveActiveHighlightShortcut({ key: "Delete" }, allEnabled), { type: "delete" });
    assert.deepEqual(resolveActiveHighlightShortcut({ key: "Backspace" }, allEnabled), { type: "delete" });
    assert.equal(resolveActiveHighlightShortcut({ key: "Delete" }, { canDelete: false, canChangeColor: true }), null);
  });

  it("maps 1-7 to color changes when color updates are allowed", () => {
    assert.deepEqual(resolveActiveHighlightShortcut({ key: "4" }, allEnabled), { type: "color", tone: "green" });
    assert.equal(resolveActiveHighlightShortcut({ key: "4" }, { canDelete: true, canChangeColor: false }), null);
    assert.equal(resolveActiveHighlightShortcut({ key: "9" }, allEnabled), null);
  });

  it("ignores modified Delete/Backspace and number shortcuts", () => {
    for (const mod of ["ctrlKey", "metaKey", "altKey"] as const) {
      assert.equal(resolveActiveHighlightShortcut({ key: "Delete", [mod]: true }, allEnabled), null);
      assert.equal(resolveActiveHighlightShortcut({ key: "Backspace", [mod]: true }, allEnabled), null);
      assert.equal(resolveActiveHighlightShortcut({ key: "1", [mod]: true }, allEnabled), null);
    }
  });
});
