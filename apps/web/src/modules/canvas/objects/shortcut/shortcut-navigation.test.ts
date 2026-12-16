import assert from "node:assert/strict";
import test from "node:test";
import { arrowKeyDirection, firstTileInReadingOrder, nextTileInDirection, type TileBox } from "./shortcut-navigation.ts";

// 3-column Map grid like the auto-placed layout: a b c / d e
const tile = (id: string, col: number, row: number): TileBox => ({ id, x: 80 + col * 288, y: 88 + row * 284, width: 240, height: 240 });
const grid = [tile("e", 1, 1), tile("c", 2, 0), tile("a", 0, 0), tile("d", 0, 1), tile("b", 1, 0)];

test("arrow keys move the selection to the neighbouring tile in that direction", () => {
  assert.equal(nextTileInDirection(grid, "a", "right"), "b");
  assert.equal(nextTileInDirection(grid, "b", "down"), "e");
  assert.equal(nextTileInDirection(grid, "e", "left"), "d");
  assert.equal(nextTileInDirection(grid, "d", "up"), "a");
});

test("the selection stays put at the edge of the Map", () => {
  assert.equal(nextTileInDirection(grid, "c", "right"), null);
  assert.equal(nextTileInDirection(grid, "a", "up"), null);
});

test("a row neighbour wins over a closer tile in another row", () => {
  const tiles = [tile("a", 0, 0), { id: "near-below", x: 200, y: 340, width: 240, height: 240 }, tile("far-right", 2, 0)];
  assert.equal(nextTileInDirection(tiles, "a", "right"), "far-right");
});

test("with nothing selected the first tile in reading order is chosen", () => {
  assert.equal(nextTileInDirection(grid, null, "down"), "a");
  assert.equal(nextTileInDirection(grid, "missing", "left"), "a");
  assert.equal(firstTileInReadingOrder([]), null);
});

test("only arrow keys map to directions", () => {
  assert.equal(arrowKeyDirection("ArrowLeft"), "left");
  assert.equal(arrowKeyDirection("a"), null);
});
