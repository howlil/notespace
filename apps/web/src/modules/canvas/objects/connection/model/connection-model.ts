export const CONNECTION_COLORS: readonly string[] = [
  "#1e1e1e",
  "#e03131",
  "#f08c00",
  "#f59f00",
  "#2f9e44",
  "#1971c2",
  "#7048e8",
  "#868e96",
];

export const CONNECTION_LABEL_KEY = "notespaceConnectionLabel";

type ArrowElementLike = {
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  elbowed?: boolean;
  roundness?: unknown;
  points?: readonly (readonly [number, number])[];
  customData?: Record<string, unknown> | null;
  startBinding?: unknown;
  endBinding?: unknown;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
};

export function readConnectionLabel(element: Pick<ArrowElementLike, "type" | "customData">): string {
  if (element.type !== "arrow") return "";
  const raw = element.customData?.[CONNECTION_LABEL_KEY];
  return typeof raw === "string" ? raw.trim() : "";
}

export function withConnectionLabelData(
  customData: Record<string, unknown> | null | undefined,
  label: string,
): Record<string, unknown> | undefined {
  const next = { ...(customData ?? {}) };
  const trimmed = label.trim();
  if (trimmed) {
    next[CONNECTION_LABEL_KEY] = trimmed;
  } else {
    delete next[CONNECTION_LABEL_KEY];
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

type RoutedArrow = Pick<ArrowElementLike, "x" | "y" | "width" | "height" | "points" | "angle" | "elbowed" | "roundness">;

/** Where a connection's label and floating controls sit, in world coordinates. */
export function computeArrowMidpoint(arrow: RoutedArrow): { x: number; y: number } {
  const point = routeMidpoint(arrow);
  if (!arrow.angle || !arrow.points?.length) return point;
  const xs = arrow.points.map((p) => p[0]);
  const ys = arrow.points.map((p) => p[1]);
  const cx = arrow.x + (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = arrow.y + (Math.min(...ys) + Math.max(...ys)) / 2;
  const cos = Math.cos(arrow.angle);
  const sin = Math.sin(arrow.angle);
  return {
    x: cx + (point.x - cx) * cos - (point.y - cy) * sin,
    y: cy + (point.x - cx) * sin + (point.y - cy) * cos,
  };
}

function routeMidpoint(arrow: RoutedArrow): { x: number; y: number } {
  const pts = arrow.points;
  if (!pts || pts.length === 0) {
    return { x: arrow.x + arrow.width / 2, y: arrow.y + arrow.height / 2 };
  }
  if (pts.length === 1) {
    return { x: arrow.x + pts[0]![0], y: arrow.y + pts[0]![1] };
  }

  // A curve passes through its points but not along the chords between them, so with an
  // odd count the middle point is the one place known to be on the drawn line.
  if (arrow.roundness && !arrow.elbowed && pts.length > 2 && pts.length % 2 === 1) {
    const middle = pts[(pts.length - 1) / 2]!;
    return { x: arrow.x + middle[0], y: arrow.y + middle[1] };
  }

  let totalLength = 0;
  const lengths: number[] = [];
  for (let i = 1; i < pts.length; i += 1) {
    const dx = pts[i]![0] - pts[i - 1]![0];
    const dy = pts[i]![1] - pts[i - 1]![1];
    const segLen = Math.hypot(dx, dy);
    lengths.push(segLen);
    totalLength += segLen;
  }

  if (totalLength === 0) {
    return { x: arrow.x + pts[0]![0], y: arrow.y + pts[0]![1] };
  }

  const target = totalLength / 2;
  let walked = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    const segLen = lengths[i]!;
    if (walked + segLen >= target) {
      const ratio = segLen === 0 ? 0 : (target - walked) / segLen;
      const p0 = pts[i]!;
      const p1 = pts[i + 1]!;
      return {
        x: arrow.x + p0[0] + (p1[0] - p0[0]) * ratio,
        y: arrow.y + p0[1] + (p1[1] - p0[1]) * ratio,
      };
    }
    walked += segLen;
  }

  const last = pts[pts.length - 1]!;
  return { x: arrow.x + last[0], y: arrow.y + last[1] };
}

export function computeFlippedArrowGeometry<T extends ArrowElementLike>(arrow: T): {
  x: number;
  y: number;
  points: [number, number][];
  startBinding: T["endBinding"];
  endBinding: T["startBinding"];
  startArrowhead: T["endArrowhead"];
  endArrowhead: T["startArrowhead"];
} {
  const pts = arrow.points && arrow.points.length > 0 ? arrow.points : [[0, 0], [arrow.width, arrow.height]];
  const last = pts[pts.length - 1]!;
  const newX = arrow.x + last[0];
  const newY = arrow.y + last[1];
  const reversedPoints: [number, number][] = [...pts]
    .reverse()
    .map(([px, py]) => [px - last[0], py - last[1]]);

  return {
    x: newX,
    y: newY,
    points: reversedPoints,
    startBinding: arrow.endBinding,
    endBinding: arrow.startBinding,
    startArrowhead: arrow.endArrowhead ?? null,
    endArrowhead: arrow.startArrowhead ?? null,
  };
}
