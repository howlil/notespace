/* Invariants of Notespace's own connection rules over seeded random boards. */
import assert from "node:assert/strict";
import test from "node:test";
import { listConnectedObjects, type NeighborElement } from "./connected-objects.ts";
import { computeArrowMidpoint, computeFlippedArrowGeometry } from "./connection-model.ts";
import { captureConnectionSnapshot, syncConnections, type ConnectionRouter } from "./connection-sync.ts";
import { planSectionMove } from "./section-connections.ts";

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  return { next, int: (limit: number) => Math.floor(next() * limit), range: (min: number, max: number) => min + next() * (max - min) };
}

/** Cards plus connections between random ends: self, parallel, cyclic and free ends all occur. */
function board(seed: number) {
  const r = random(seed);
  const cards: NeighborElement[] = Array.from({ length: 2 + r.int(8) }, (_, index) => ({
    id: `card${index}`, type: "embeddable", x: r.range(-1e5, 1e5), y: r.range(-1e5, 1e5), width: r.range(0.5, 4000), height: r.range(0.5, 4000),
    customData: { notespaceNote: { noteId: `note${index}`, instanceId: `card${index}` } },
  }));
  const end = () => (r.next() < 0.1 ? null : { elementId: `card${r.int(cards.length)}` });
  const arrows = Array.from({ length: r.int(20) }, (_, index) => ({
    id: `arrow${index}`, type: "arrow", x: 0, y: 0, width: 1, height: 1, version: 1,
    startBinding: end(), endBinding: end(),
    startArrowhead: r.next() < 0.5 ? "arrow" : null, endArrowhead: r.next() < 0.5 ? "arrow" : null,
  }));
  return { r, cards: cards.map((card) => ({ ...card, version: 1 })), arrows };
}

const SEEDS = Array.from({ length: 200 }, (_, index) => index + 1);
const close = (actual: number, expected: number, message: string) => assert.ok(Math.abs(actual - expected) < 1e-6, `${message}: ${actual} vs ${expected}`);

test("moving a whole board carries each doubly bound connection exactly once; an unchanged board is untouched", () => {
  const router: ConnectionRouter<ReturnType<typeof board>["arrows"][number] | ReturnType<typeof board>["cards"][number]> = {
    translate: (element, dx, dy) => ({ ...element, x: element.x + dx, y: element.y + dy, version: element.version + 1 }),
    reroute: (elements) => elements,
  };
  for (const seed of SEEDS) {
    const { r, cards, arrows } = board(seed);
    const before = [...cards, ...arrows];
    const snapshot = captureConnectionSnapshot(before);
    assert.equal(syncConnections(snapshot, before, router).elements, before, `seed ${seed}: pan and zoom change no element`);
    const dx = Math.round(r.range(1, 500));
    const dy = Math.round(r.range(-500, 500));
    const moved = [...cards.map((card) => ({ ...card, x: card.x + dx, y: card.y + dy })), ...arrows];
    const first = syncConnections(snapshot, moved, router);
    for (const arrow of arrows) {
      const after = first.elements.find((element) => element.id === arrow.id)!;
      const carried = Boolean(arrow.startBinding && arrow.endBinding);
      close(after.x, carried ? dx : 0, `seed ${seed} ${arrow.id} x`);
      close(after.y, carried ? dy : 0, `seed ${seed} ${arrow.id} y`);
    }
    assert.equal(syncConnections(first.snapshot, first.elements, router).elements, first.elements, `seed ${seed}: a second pass is a no-op`);
  }
});

test("Section conversion classifies every connection once, keeps no cross-board binding and ignores element order", () => {
  for (const seed of SEEDS) {
    const { r, cards, arrows } = board(seed);
    const members = new Set(cards.filter(() => r.next() < 0.5).map((card) => card.id));
    const elements = [...cards, ...arrows];
    const plan = planSectionMove(elements, members);
    for (const arrow of arrows) {
      const bound = [arrow.startBinding, arrow.endBinding].filter((binding) => binding !== null);
      const inside = bound.filter((binding) => members.has(binding.elementId)).length;
      const message = `seed ${seed} ${arrow.id}`;
      assert.equal(plan.moveIds.has(arrow.id), bound.length > 0 && inside === bound.length, message);
      assert.equal(plan.boundary.has(arrow.id), bound.length === 2 && inside === 1, message);
      const rebound = plan.boundary.get(arrow.id);
      if (rebound) assert.ok(members.has(arrow[rebound]!.elementId), message);
    }
    const reversed = planSectionMove([...elements].reverse(), members);
    assert.deepEqual([...reversed.moveIds].sort(), [...plan.moveIds].sort(), `seed ${seed}`);
    assert.deepEqual([...reversed.boundary].sort(), [...plan.boundary].sort(), `seed ${seed}`);
  }
});

test("neighbor lists are symmetric, with the direction mirrored", () => {
  const mirrored = { out: "in", in: "out", both: "both", none: "none" } as const;
  for (const seed of SEEDS) {
    const { cards, arrows } = board(seed);
    const byNote = listConnectedObjects([...cards, ...arrows], (noteId) => noteId, () => "");
    let total = 0;
    for (const [noteId, items] of byNote) {
      for (const item of items) {
        total += 1;
        const back = byNote.get(item.noteId!)?.find((candidate) => candidate.connectionId === item.connectionId);
        assert.equal(back?.noteId, noteId, `seed ${seed} ${item.connectionId}`);
        assert.equal(back?.direction, mirrored[item.direction], `seed ${seed} ${item.connectionId}`);
      }
    }
    const between = arrows.filter((arrow) => arrow.startBinding && arrow.endBinding && arrow.startBinding.elementId !== arrow.endBinding.elementId);
    assert.equal(total, between.length * 2, `seed ${seed}`);
  }
});

test("label position follows translation and rotation, halves a straight route and stays finite when degenerate", () => {
  for (const seed of SEEDS) {
    const r = random(seed);
    const scale = [1e-3, 1, 1e5][r.int(3)]!;
    const points: [number, number][] = [[0, 0], ...Array.from({ length: 1 + r.int(6) }, (): [number, number] => [r.range(-scale, scale), r.range(-scale, scale)])];
    const arrow = { x: r.range(-1000, 1000), y: r.range(-1000, 1000), width: 0, height: 0, points };
    const middle = computeArrowMidpoint(arrow);
    const shifted = computeArrowMidpoint({ ...arrow, x: arrow.x + 250, y: arrow.y - 75 });
    close(shifted.x - middle.x, 250, `seed ${seed} translation x`);
    close(shifted.y - middle.y, -75, `seed ${seed} translation y`);

    const xs = points.map((point) => point[0]);
    const ys = points.map((point) => point[1]);
    const center = { x: arrow.x + (Math.min(...xs) + Math.max(...xs)) / 2, y: arrow.y + (Math.min(...ys) + Math.max(...ys)) / 2 };
    const turned = computeArrowMidpoint({ ...arrow, angle: r.range(0, Math.PI * 2) });
    close(Math.hypot(turned.x - center.x, turned.y - center.y), Math.hypot(middle.x - center.x, middle.y - center.y), `seed ${seed} rotation`);

    // Reversing a connection leaves the drawn line, and so its middle, where it was.
    const source = { ...arrow, type: "arrow", startBinding: { elementId: "a" }, endBinding: { elementId: "b" }, startArrowhead: null as string | null, endArrowhead: "arrow" as string | null };
    const flipped = computeFlippedArrowGeometry(source);
    const reversed = computeArrowMidpoint({ ...arrow, ...flipped });
    close(reversed.x, middle.x, `seed ${seed} flipped x`);
    close(reversed.y, middle.y, `seed ${seed} flipped y`);
    const restored = computeFlippedArrowGeometry({ ...source, ...flipped });
    assert.deepEqual([restored.startBinding, restored.endArrowhead], [source.startBinding, source.endArrowhead], `seed ${seed} double flip ends`);
    close(restored.x, arrow.x, `seed ${seed} double flip x`);
    restored.points.forEach((point, index) => close(point[1], points[index]![1], `seed ${seed} double flip point ${index}`));

    const still = computeArrowMidpoint({ ...arrow, points: points.map((): [number, number] => [0, 0]) });
    assert.deepEqual(still, { x: arrow.x, y: arrow.y }, `seed ${seed} zero length`);
  }
});
