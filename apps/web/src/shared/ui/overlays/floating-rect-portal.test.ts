import assert from "node:assert/strict";
import test from "node:test";
import { computeFloatingRectPosition } from "./floating-rect-position.ts";

function withViewport(innerWidth: number, innerHeight: number, run: () => void) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { innerWidth, innerHeight },
  });
  try {
    run();
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete (globalThis as { window?: unknown }).window;
  }
}

test("computeFloatingRectPosition places below anchor when space is sufficient", () => {
  withViewport(1000, 800, () => {
    const pos = computeFloatingRectPosition(
      { top: 100, left: 120, bottom: 130 },
      { width: 200, height: 150, gap: 6, margin: 8 },
    );
    assert.deepEqual(pos, { top: 136, left: 120 });
  });
});

test("computeFloatingRectPosition flips above when space below is tight and top has more room", () => {
  withViewport(1000, 500, () => {
    const pos = computeFloatingRectPosition(
      { top: 400, left: 120, bottom: 430 },
      { width: 200, height: 150, gap: 6, margin: 8, minSpaceBelow: 156 },
    );
    assert.deepEqual(pos, { top: 244, left: 120 });
  });
});

test("computeFloatingRectPosition supports explicit above placement and falls back below if top is tight", () => {
  withViewport(1000, 600, () => {
    const abovePos = computeFloatingRectPosition(
      { top: 250, left: 100, bottom: 280 },
      { width: 200, height: 150, placement: "above", gap: 6, margin: 8 },
    );
    assert.deepEqual(abovePos, { top: 94, left: 100 });

    const fallbackBelow = computeFloatingRectPosition(
      { top: 50, left: 100, bottom: 80 },
      { width: 200, height: 150, placement: "above", gap: 6, margin: 8 },
    );
    assert.deepEqual(fallbackBelow, { top: 86, left: 100 });
  });
});

test("computeFloatingRectPosition clamps left within viewport margins", () => {
  withViewport(400, 600, () => {
    const leftClamped = computeFloatingRectPosition(
      { top: 100, left: -20, bottom: 130 },
      { width: 200, height: 100, margin: 8 },
    );
    assert.equal(leftClamped.left, 8);

    const rightClamped = computeFloatingRectPosition(
      { top: 100, left: 350, bottom: 130 },
      { width: 200, height: 100, margin: 8 },
    );
    assert.equal(rightClamped.left, 192);
  });
});
