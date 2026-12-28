import assert from "node:assert/strict";
import test from "node:test";
import { buildSpatialGrid, type SpatialRect } from "./spatial-grid.ts";

type TestItem = SpatialRect & { id: string };

function linearOverlap(items: readonly TestItem[], minX: number, minY: number, maxX: number, maxY: number) {
  return items.filter((item) => {
    const x1 = Math.min(item.x, item.x + item.width);
    const x2 = Math.max(item.x, item.x + item.width);
    const y1 = Math.min(item.y, item.y + item.height);
    const y2 = Math.max(item.y, item.y + item.height);
    return x2 >= minX && x1 <= maxX && y2 >= minY && y1 <= maxY;
  });
}

test("spatial grid matches linear AABB scan and preserves scene order", () => {
  const items: TestItem[] = [];
  for (let i = 0; i < 400; i += 1) {
    items.push({
      id: `item-${i}`,
      x: (i % 20) * 320 - 1500,
      y: Math.floor(i / 20) * 260 - 1500,
      width: 240,
      height: 180,
    });
  }

  const grid = buildSpatialGrid(items, (item) => item, 512);
  const queries: Array<[number, number, number, number]> = [
    [-400, -400, 600, 500],
    [1200, 1000, 2400, 2000],
    [-9000, -9000, -8000, -8000],
    [-10000, -10000, 10000, 10000], // wide zoom-out fallback path
  ];

  for (const [minX, minY, maxX, maxY] of queries) {
    const actual = grid.query(minX, minY, maxX, maxY).map((item) => item.id);
    const expected = linearOverlap(items, minX, minY, maxX, maxY).map((item) => item.id);
    assert.deepEqual(actual, expected);
  }
});

test("spatial grid accounts for rotated elements", () => {
  const rotated: TestItem = { id: "rot", x: 0, y: 0, width: 400, height: 40, angle: Math.PI / 2 };
  const grid = buildSpatialGrid([rotated], (item) => item, 256);
  // After 90deg rotation around center (200, 20), vertical span covers [-180, 220] around x=200.
  assert.deepEqual(grid.query(190, -160, 210, -140).map((item) => item.id), ["rot"]);
  assert.deepEqual(grid.query(450, 0, 500, 40).map((item) => item.id), []);
});
