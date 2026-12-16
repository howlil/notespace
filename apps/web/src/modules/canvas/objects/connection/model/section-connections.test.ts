import assert from "node:assert/strict";
import test from "node:test";
import { planSectionMove } from "./section-connections.ts";

const shape = (id: string) => ({ id, type: "rectangle" });
const arrow = (id: string, start: string | null, end: string | null) => ({
  id, type: "arrow",
  startBinding: start ? { elementId: start } : null,
  endBinding: end ? { elementId: end } : null,
});

test("attached ends decide whether a connection moves, stays attached to the tile, or stays", () => {
  const elements = [
    shape("a"), shape("b"), shape("out"), shape("out2"),
    arrow("internal", "a", "b"),
    arrow("self", "a", "a"),
    arrow("half-free", "a", null),
    arrow("leaving", "a", "out"),
    arrow("arriving", "out", "b"),
    arrow("external", "out", "out2"),
    arrow("loose", null, null),
    { id: "internal-text", type: "text", containerId: "internal" },
    { id: "leaving-text", type: "text", containerId: "leaving" },
  ];
  // Frame membership is deliberately wrong for several connections.
  const plan = planSectionMove(elements, new Set(["a", "b", "leaving", "leaving-text", "external", "loose"]));
  assert.deepEqual([...plan.moveIds].sort(), ["a", "b", "half-free", "internal", "internal-text", "loose", "self"]);
  assert.deepEqual([...plan.boundary].sort(), [["arriving", "endBinding"], ["leaving", "startBinding"]]);
});
