import assert from "node:assert/strict";
import test from "node:test";
import { captureConnectionSnapshot, syncConnections, type ConnectionRouter, type SyncElement } from "./connection-sync.ts";

const box = (id: string, x: number, y = 0, extra: Partial<SyncElement> = {}): SyncElement =>
  ({ id, type: "rectangle", x, y, width: 100, height: 80, version: 1, ...extra });
const arrow = (extra: Partial<SyncElement> = {}): SyncElement => ({
  id: "edge", type: "arrow", x: 100, y: 40, width: 200, height: 0, version: 1,
  startBinding: { elementId: "a" }, endBinding: { elementId: "b" }, ...extra,
});

function recordingRouter() {
  const calls: { translated: Array<[string, number, number]>; rerouted: string[][] } = { translated: [], rerouted: [] };
  const router: ConnectionRouter<SyncElement> = {
    translate: (element, dx, dy) => {
      calls.translated.push([element.id, dx, dy]);
      return { ...element, x: element.x + dx, y: element.y + dy, version: element.version + 1 };
    },
    reroute: (elements, targetIds) => {
      calls.rerouted.push([...targetIds].sort());
      return elements;
    },
  };
  return { calls, router };
}

test("nothing is routed without a previous snapshot, on unrelated changes, or on unbound targets", () => {
  const scene = [box("a", 0), box("b", 300), arrow(), box("free", 900)];
  const { calls, router } = recordingRouter();
  const first = syncConnections(null, scene, router);
  const unrelated = [box("a", 0), box("b", 300), arrow(), box("free", 1200)];
  const second = syncConnections(first.snapshot, unrelated, router);
  assert.equal(second.elements, unrelated);
  assert.deepEqual(calls, { translated: [], rerouted: [] });
});

test("a resized or moved target is re-routed once", () => {
  const { calls, router } = recordingRouter();
  const before = captureConnectionSnapshot([box("a", 0), box("b", 300), arrow()]);
  const folded = [box("a", 0, 0, { height: 48 }), box("b", 300), arrow()];
  const next = syncConnections(before, folded, router);
  syncConnections(next.snapshot, folded, router);
  assert.deepEqual(calls.rerouted, [["a"]]);
  assert.deepEqual(calls.translated, []);
});

test("equal offsets on both ends carry an untouched connection exactly once", () => {
  const { calls, router } = recordingRouter();
  const before = captureConnectionSnapshot([box("a", 0), box("b", 300), arrow()]);
  const next = syncConnections(before, [box("a", 50, 20), box("b", 350, 20), arrow()], router);
  assert.deepEqual(calls.translated, [["edge", 50, 20]]);
  assert.equal(next.elements.find((element) => element.id === "edge")?.x, 150);
});

test("a connection that already moved, or whose ends moved differently, is not translated", () => {
  const { calls, router } = recordingRouter();
  const before = captureConnectionSnapshot([box("a", 0), box("b", 300), arrow()]);
  syncConnections(before, [box("a", 50), box("b", 350), arrow({ x: 150, version: 2 })], router);
  syncConnections(before, [box("a", 50), box("b", 400), arrow()], router);
  assert.deepEqual(calls.translated, []);
});

test("self connections translate with their target and deleted connections are ignored", () => {
  const loop = arrow({ endBinding: { elementId: "a" } });
  const { calls, router } = recordingRouter();
  syncConnections(captureConnectionSnapshot([box("a", 0), loop]), [box("a", 10), loop], router);
  assert.deepEqual(calls.translated, [["edge", 10, 0]]);
  const gone = arrow({ isDeleted: true });
  assert.equal(captureConnectionSnapshot([box("a", 0), box("b", 300), gone]).targets.size, 0);
});
