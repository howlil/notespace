import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolvePendingHighlightShortcut } from "./pdf-highlight-shortcuts.ts";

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
