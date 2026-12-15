/* The canvas engine reroutes bound arrows only during its own gestures. Scene writes made by Notespace
 * (fold, auto height, card drag, section layout) must carry the bound arrow ends along themselves. */

type Point = readonly [number, number];
type Box = { x: number; y: number; width: number; height: number; angle?: number };
type Binding = { elementId: string } | null | undefined;

export type FollowElement = Box & {
  id: string;
  type: string;
  isDeleted?: boolean;
  points?: readonly Point[];
  startBinding?: Binding;
  endBinding?: Binding;
};

export type ArrowGeometryPatch = {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  points: [number, number][];
};

const EPSILON = 1e-6;
const same = (a: number, b: number) => Math.abs(a - b) < EPSILON;

function sameBox(a: Box, b: Box) {
  return same(a.x, b.x) && same(a.y, b.y) && same(a.width, b.width) && same(a.height, b.height) && same(a.angle ?? 0, b.angle ?? 0);
}

function rotate([x, y]: Point, [cx, cy]: Point, angle: number): [number, number] {
  if (!angle) return [x, y];
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
}

const center = (box: Box): Point => [box.x + box.width / 2, box.y + box.height / 2];

/** Keeps a gap outside the box exact, and a position inside it proportional. */
function mapAxis(value: number, from: number, fromSize: number, to: number, toSize: number) {
  if (value < from) return to - (from - value);
  if (value > from + fromSize) return to + toSize + (value - from - fromSize);
  return to + (fromSize ? ((value - from) / fromSize) * toSize : toSize / 2);
}

function followPoint(point: Point, from: Box, to: Box): [number, number] {
  const [x, y] = rotate(point, center(from), -(from.angle ?? 0));
  const mapped: Point = [
    mapAxis(x, from.x, from.width, to.x, to.width),
    mapAxis(y, from.y, from.height, to.y, to.height),
  ];
  return rotate(mapped, center(to), to.angle ?? 0);
}

function worldPoints(arrow: FollowElement): [number, number][] {
  const points = arrow.points ?? [];
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const pivot: Point = [arrow.x + (Math.min(...xs) + Math.max(...xs)) / 2, arrow.y + (Math.min(...ys) + Math.max(...ys)) / 2];
  return points.map(([x, y]) => rotate([arrow.x + x, arrow.y + y], pivot, arrow.angle ?? 0));
}

function toPatch(points: readonly Point[]): ArrowGeometryPatch {
  const [originX, originY] = points[0]!;
  const local = points.map(([x, y]): [number, number] => [x - originX, y - originY]);
  const xs = local.map(([x]) => x);
  const ys = local.map(([, y]) => y);
  return {
    x: originX,
    y: originY,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    angle: 0,
    points: local,
  };
}

function unchangedGeometry(a: FollowElement, b: FollowElement) {
  return sameBox(a, b) && a.points?.length === b.points?.length
    && (a.points ?? []).every(([x, y], index) => same(x, b.points![index]![0]) && same(y, b.points![index]![1]));
}

/**
 * Given the scene before and after a programmatic write, returns `after` with every bound arrow end
 * still sitting where it did relative to its target. Free ends and manual bends are left as written;
 * when both targets moved by the same offset the whole arrow moves with them.
 */
export function followBoundGeometry<T extends FollowElement>(
  before: readonly T[],
  after: readonly T[],
  updateArrow: (arrow: T, patch: ArrowGeometryPatch, scene: ReadonlyMap<string, T>) => T,
): T[] {
  const previous = new Map(before.map((element) => [element.id, element]));
  const scene = new Map(after.map((element) => [element.id, element]));

  return after.map((arrow) => {
    if (arrow.type !== "arrow" || arrow.isDeleted) return arrow;
    const old = previous.get(arrow.id);
    if (!old || !old.points || old.points.length < 2 || old.points.length !== arrow.points?.length) return arrow;

    const target = (side: "startBinding" | "endBinding") => {
      const id = arrow[side]?.elementId;
      if (!id || old[side]?.elementId !== id) return null;
      const from = previous.get(id);
      const to = scene.get(id);
      return from && to && !to.isDeleted ? { from, to } : null;
    };
    const start = target("startBinding");
    const end = target("endBinding");
    if (![start, end].some((bound) => bound && !sameBox(bound.from, bound.to))) return arrow;

    if (start && end) {
      const dx = start.to.x - start.from.x;
      const dy = start.to.y - start.from.y;
      const rigid = [start, end].every(({ from, to }) => sameBox({ ...from, x: from.x + dx, y: from.y + dy }, to));
      if (rigid) {
        const moved = { ...old, x: old.x + dx, y: old.y + dy };
        if (unchangedGeometry(moved, arrow)) return arrow;
        return updateArrow(arrow, {
          x: moved.x, y: moved.y, width: old.width, height: old.height, angle: old.angle ?? 0,
          points: old.points.map(([x, y]) => [x, y]),
        }, scene);
      }
    }

    const points = worldPoints(arrow);
    const oldPoints = worldPoints(old);
    if (start) points[0] = followPoint(oldPoints[0]!, start.from, start.to);
    if (end) points[points.length - 1] = followPoint(oldPoints.at(-1)!, end.from, end.to);
    return updateArrow(arrow, toPatch(points), scene);
  });
}
