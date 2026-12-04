import assert from "node:assert/strict";
import test from "node:test";
import { listConnectedObjects, type NeighborElement } from "./connected-objects.ts";

const box = (id: string, extra: Partial<NeighborElement> = {}): NeighborElement => ({ id, type: "rectangle", x: 0, y: 0, width: 10, height: 10, ...extra });
const card = (id: string, noteId: string) => box(id, { type: "embeddable", customData: { notespaceNote: { noteId, instanceId: id } } });
const arrow = (id: string, start: string | null, end: string | null, extra: Partial<NeighborElement> = {}) => box(id, {
  type: "arrow", startArrowhead: null, endArrowhead: "arrow",
  startBinding: start ? { elementId: start } : null, endBinding: end ? { elementId: end } : null, ...extra,
});
const titles: Record<string, string> = { n1: "Alpha", n2: "Beta" };
const list = (elements: NeighborElement[]) => listConnectedObjects(elements, (id) => titles[id], () => "Sub board");

test("neighbors carry direction, labels and kind from each Card's side", () => {
  const byNote = list([
    card("a", "n1"), card("b", "n2"), box("shape"), box("area", { type: "frame", name: "Research" }),
    box("shape-text", { type: "text", containerId: "shape", text: "Idea" }),
    arrow("ab", "a", "b", { customData: { notespaceConnectionLabel: "supports" } }),
    arrow("sa", "shape", "a", { startArrowhead: null, endArrowhead: "arrow" }),
    arrow("af", "a", "area", { startArrowhead: "arrow", endArrowhead: "arrow" }),
    arrow("plain", "b", "shape", { endArrowhead: null }),
  ]);
  assert.deepEqual(byNote.get("n1")?.map((item) => [item.connectionId, item.direction, item.kind, item.label, item.connectionLabel]), [
    ["ab", "out", "note", "Beta", "supports"],
    ["sa", "in", "object", "Idea", ""],
    ["af", "both", "section", "Research", ""],
  ]);
  assert.deepEqual(byNote.get("n2")?.map((item) => [item.connectionId, item.direction, item.label]), [
    ["ab", "in", "Alpha"],
    ["plain", "none", "Idea"],
  ]);
});

test("free, dangling, deleted and self connections list nothing; parallel and cyclic ones are all listed", () => {
  const cards = [card("a", "n1"), card("a-again", "n1"), card("b", "n2")];
  assert.equal(list([...cards, arrow("free", "a", null), arrow("dangling", "a", "gone"), arrow("self", "a", "a"), arrow("same-card", "a", "a-again"), arrow("deleted", "a", "b", { isDeleted: true })]).size, 0);
  const byNote = list([...cards, arrow("one", "a", "b"), arrow("two", "a-again", "b"), arrow("back", "b", "a")]);
  assert.deepEqual(byNote.get("n1")?.map((item) => item.connectionId), ["one", "two", "back"]);
  assert.deepEqual(byNote.get("n2")?.map((item) => item.direction), ["in", "in", "out"]);
});
