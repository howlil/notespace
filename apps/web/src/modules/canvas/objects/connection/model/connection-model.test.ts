import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CONNECTION_LABEL_KEY,
  computeArrowMidpoint,
  computeFlippedArrowGeometry,
  readConnectionLabel,
  withConnectionLabelData,
} from "./connection-model.ts";

describe("connection-model", () => {
  it("reads and writes connection labels in customData without mutating input", () => {
    const original = { foo: "bar" };
    const updated = withConnectionLabelData(original, "  depends on  ");
    assert.deepEqual(original, { foo: "bar" });
    assert.equal(updated?.[CONNECTION_LABEL_KEY], "depends on");
    assert.equal(
      readConnectionLabel({ type: "arrow", customData: updated }),
      "depends on",
    );
    assert.equal(
      readConnectionLabel({ type: "rectangle", customData: updated }),
      "",
    );

    const cleared = withConnectionLabelData(updated, "   ");
    assert.deepEqual(cleared, { foo: "bar" });
    assert.equal(withConnectionLabelData({ [CONNECTION_LABEL_KEY]: "x" }, ""), undefined);
  });

  it("computes midpoint along polyline points", () => {
    // L-shape: (0,0) -> (100,0) -> (100,100), total length = 200, midpoint = (100, 0)
    const mid = computeArrowMidpoint({
      x: 10,
      y: 20,
      width: 100,
      height: 100,
      points: [
        [0, 0],
        [100, 0],
        [100, 100],
      ],
    });
    assert.deepEqual(mid, { x: 110, y: 20 });
  });

  it("keeps the label on a curve through its control point and follows rotation", () => {
    const points: [number, number][] = [[0, 0], [10, 80], [300, 80]];
    assert.deepEqual(
      computeArrowMidpoint({ x: 0, y: 0, width: 300, height: 80, points, roundness: { type: 2 } }),
      { x: 10, y: 80 },
    );
    const turned = computeArrowMidpoint({ x: 0, y: 0, width: 100, height: 0, points: [[0, 0], [25, 0], [100, 0]], angle: Math.PI / 2 });
    assert.ok(Math.abs(turned.x - 50) < 1e-9 && Math.abs(turned.y) < 1e-9);
  });

  it("flips arrow direction, points, bindings, and arrowheads", () => {
    const flipped = computeFlippedArrowGeometry({
      type: "arrow",
      x: 10,
      y: 20,
      width: 100,
      height: 40,
      points: [
        [0, 0],
        [50, 10],
        [100, 40],
      ],
      startBinding: { elementId: "a" },
      endBinding: { elementId: "b" },
      startArrowhead: null,
      endArrowhead: "triangle",
    });

    assert.equal(flipped.x, 110);
    assert.equal(flipped.y, 60);
    assert.deepEqual(flipped.points, [
      [0, 0],
      [-50, -30],
      [-100, -40],
    ]);
    assert.deepEqual(flipped.startBinding, { elementId: "b" });
    assert.deepEqual(flipped.endBinding, { elementId: "a" });
    assert.equal(flipped.startArrowhead, "triangle");
    assert.equal(flipped.endArrowhead, null);
  });
});
