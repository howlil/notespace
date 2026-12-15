import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { followBoundGeometry, type FollowElement } from "./follow-bound-geometry.ts";

const card = (id: string, x: number, y: number, width = 100, height = 200): FollowElement => ({
  id, type: "rectangle", x, y, width, height,
});

/** Leaves card "a" 10px right of its edge, bends once, and arrives 10px left of card "b". */
const arrow: FollowElement = {
  id: "link", type: "arrow", x: 110, y: 100, width: 180, height: 40,
  points: [[0, 0], [90, -40], [180, 0]],
  startBinding: { elementId: "a" }, endBinding: { elementId: "b" },
};
const scene = [card("a", 0, 0), card("b", 300, 0), arrow];

const follow = (after: FollowElement[], before: FollowElement[] = scene) =>
  followBoundGeometry(before, after, (element, patch) => ({ ...element, ...patch }));

const replace = (id: string, patch: Partial<FollowElement>) =>
  scene.map((element) => (element.id === id ? { ...element, ...patch } : element));

function ends(element: FollowElement) {
  return [element.points![0]!, element.points!.at(-1)!].map(([x, y]) => [Math.round(element.x + x), Math.round(element.y + y)]);
}

const linkIn = (elements: FollowElement[]) => elements.find((element) => element.id === "link")!;

describe("followBoundGeometry", () => {
  it("keeps an end attached when its target folds, preserving the gap and the manual bend", () => {
    const folded = linkIn(follow(replace("b", { height: 48 })));
    assert.deepEqual(ends(folded), [[110, 100], [290, 24]]);
    assert.deepEqual([folded.x + folded.points![1]![0], folded.y + folded.points![1]![1]], [200, 60]);
    assert.deepEqual([folded.width, folded.height], [180, 76]);
  });

  it("restores the same geometry when the target is unfolded again", () => {
    const foldedScene = follow(replace("b", { height: 48 }));
    const unfolded = foldedScene.map((element) => (element.id === "b" ? { ...element, height: 200 } : element));
    assert.deepEqual(ends(linkIn(follow(unfolded, foldedScene))), [[110, 100], [290, 100]]);
  });

  it("moves only the end whose target moved", () => {
    assert.deepEqual(ends(linkIn(follow(replace("a", { x: -50, y: 30 })))), [[60, 130], [290, 100]]);
  });

  it("translates the whole route once when both targets move together, even if the arrow already moved", () => {
    const shifted = scene.map((element) => ({ ...element, x: element.x + 40, y: element.y + 10 }));
    for (const after of [shifted, shifted.map((element) => (element.id === "link" ? arrow : element))]) {
      const moved = linkIn(follow(after));
      assert.deepEqual([moved.x, moved.y], [150, 110]);
      assert.deepEqual(moved.points, arrow.points);
    }
  });

  it("keeps the far end on its unmoved target when a layout translates the arrow with one card", () => {
    const after = scene.map((element) => (element.id === "b" ? element : { ...element, y: element.y + 50 }));
    assert.deepEqual(ends(linkIn(follow(after))), [[110, 150], [290, 100]]);
  });

  it("carries an end around a rotated target", () => {
    const turned = linkIn(follow(replace("b", { angle: Math.PI })));
    assert.deepEqual(ends(turned)[1], [410, 100]);
  });

  it("leaves free arrows, unrelated writes and removed targets alone", () => {
    const free: FollowElement = { ...arrow, id: "free", startBinding: null, endBinding: null };
    const withFree = [...scene, free];
    const after = withFree.map((element) => (element.id === "b" ? { ...element, isDeleted: true, height: 1 } : element));
    follow(after, withFree).forEach((element, index) => assert.equal(element, after[index]));
    follow(scene).forEach((element, index) => assert.equal(element, scene[index]));
  });
});
