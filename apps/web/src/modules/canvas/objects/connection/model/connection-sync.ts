/**
 * A bound connection's route is derived from its bindings and its targets' geometry.
 * Native gestures keep it that way; code that moves or resizes an object through
 * `updateScene` does not. This tracks bound targets between scene changes and says
 * which connections have to be derived again.
 */
type Binding = { elementId: string } | null | undefined;

export type SyncElement = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  version: number;
  isDeleted?: boolean;
  startBinding?: Binding;
  endBinding?: Binding;
};

type Box = { x: number; y: number; width: number; height: number; angle: number };

export type ConnectionSnapshot = {
  targets: ReadonlyMap<string, Box>;
  arrows: ReadonlyMap<string, number>;
};

export type ConnectionRouter<T extends SyncElement> = {
  /** Moves a connection as a whole, keeping its authored midpoints. */
  translate: (arrow: T, dx: number, dy: number) => T;
  /** Re-derives the bound endpoints of every connection on `targetIds`; returns the input when nothing moved. */
  reroute: (elements: readonly T[], targetIds: readonly string[]) => readonly T[];
};

const EPSILON = 0.01;
const differs = (a: number, b: number) => Math.abs(a - b) > EPSILON;

/** An arrow attached to at least one object. Its route follows that object, so layout must not move it. */
export function isBoundConnection(element: { type: string; startBinding?: Binding; endBinding?: Binding }): boolean {
  return element.type === "arrow" && Boolean(element.startBinding || element.endBinding);
}

function boundArrows<T extends SyncElement>(elements: readonly T[]): T[] {
  return elements.filter((element) => !element.isDeleted && isBoundConnection(element));
}

export function captureConnectionSnapshot(elements: readonly SyncElement[]): ConnectionSnapshot {
  const arrows = new Map<string, number>();
  const wanted = new Set<string>();
  for (const arrow of boundArrows(elements)) {
    arrows.set(arrow.id, arrow.version);
    if (arrow.startBinding) wanted.add(arrow.startBinding.elementId);
    if (arrow.endBinding) wanted.add(arrow.endBinding.elementId);
  }
  const targets = new Map<string, Box>();
  if (wanted.size > 0) {
    for (const element of elements) {
      if (element.isDeleted || !wanted.has(element.id)) continue;
      targets.set(element.id, { x: element.x, y: element.y, width: element.width, height: element.height, angle: element.angle ?? 0 });
    }
  }
  return { targets, arrows };
}

/** A pure translation of the target, or null when it was resized or rotated. */
function translation(before: Box, after: Box): { dx: number; dy: number } | null {
  if (differs(before.width, after.width) || differs(before.height, after.height) || differs(before.angle, after.angle)) return null;
  return { dx: after.x - before.x, dy: after.y - before.y };
}

export function syncConnections<T extends SyncElement>(
  previous: ConnectionSnapshot | null,
  elements: readonly T[],
  router: ConnectionRouter<T>,
): { elements: readonly T[]; snapshot: ConnectionSnapshot } {
  const snapshot = captureConnectionSnapshot(elements);
  if (!previous) return { elements, snapshot };

  const changed = new Set<string>();
  for (const [id, after] of snapshot.targets) {
    const before = previous.targets.get(id);
    if (before && (differs(before.x, after.x) || differs(before.y, after.y) || !translation(before, after))) changed.add(id);
  }
  if (changed.size === 0) return { elements, snapshot };

  const delta = (id: string) => (changed.has(id) ? translation(previous.targets.get(id)!, snapshot.targets.get(id)!) : null);
  let translated = false;
  const moved = elements.map((element) => {
    // Both ends carried by the same offset while the connection stayed behind: carry it whole.
    if (!element.startBinding || !element.endBinding || previous.arrows.get(element.id) !== element.version) return element;
    const start = delta(element.startBinding.elementId);
    const end = delta(element.endBinding.elementId);
    if (!start || !end || differs(start.dx, end.dx) || differs(start.dy, end.dy)) return element;
    translated = true;
    return router.translate(element, start.dx, start.dy);
  });
  const next = router.reroute(translated ? moved : elements, [...changed]);
  return { elements: next, snapshot: next === elements ? snapshot : captureConnectionSnapshot(next) };
}
