export type SpatialRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
};

export type SpatialGrid<T> = {
  query: (minX: number, minY: number, maxX: number, maxY: number) => T[];
};

const DEFAULT_CELL_SIZE = 512;

function itemAabb(rect: SpatialRect): [number, number, number, number] {
  const angle = rect.angle ?? 0;
  if (!angle) {
    const x1 = Math.min(rect.x, rect.x + rect.width);
    const x2 = Math.max(rect.x, rect.x + rect.width);
    const y1 = Math.min(rect.y, rect.y + rect.height);
    const y2 = Math.max(rect.y, rect.y + rect.height);
    return [x1, y1, x2, y2];
  }
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const w = Math.abs(rect.width);
  const h = Math.abs(rect.height);
  const halfW = (w * cos + h * sin) / 2;
  const halfH = (w * sin + h * cos) / 2;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return [cx - halfW, cy - halfH, cx + halfW, cy + halfH];
}

function cellKey(cx: number, cy: number): string {
  return `${cx}:${cy}`;
}

/**
 * Lightweight zero-dependency uniform spatial grid for fast viewport culling
 * and hit-testing when a Canvas contains hundreds or thousands of objects.
 */
export function buildSpatialGrid<T>(
  items: readonly T[],
  getRect: (item: T) => SpatialRect,
  cellSize = DEFAULT_CELL_SIZE,
): SpatialGrid<T> {
  const safeCell = Math.max(64, cellSize);
  const cells = new Map<string, number[]>();
  const boxes = new Array<[number, number, number, number]>(items.length);

  for (let i = 0; i < items.length; i += 1) {
    const box = itemAabb(getRect(items[i]!));
    boxes[i] = box;
    const minCx = Math.floor(box[0] / safeCell);
    const maxCx = Math.floor(box[2] / safeCell);
    const minCy = Math.floor(box[1] / safeCell);
    const maxCy = Math.floor(box[3] / safeCell);
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const key = cellKey(cx, cy);
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(i);
      }
    }
  }

  return {
    query(minX: number, minY: number, maxX: number, maxY: number): T[] {
      if (items.length === 0) return [];
      const minCx = Math.floor(minX / safeCell);
      const maxCx = Math.floor(maxX / safeCell);
      const minCy = Math.floor(minY / safeCell);
      const maxCy = Math.floor(maxY / safeCell);
      const cellCount = (maxCx - minCx + 1) * (maxCy - minCy + 1);
      // When zoomed very far out so the viewport spans hundreds of cells,
      // a direct linear scan over precomputed AABBs avoids excessive hash lookups.
      if (cellCount > 256 || cellCount > items.length) {
        const result: T[] = [];
        for (let i = 0; i < items.length; i += 1) {
          const box = boxes[i]!;
          if (box[2] >= minX && box[0] <= maxX && box[3] >= minY && box[1] <= maxY) {
            result.push(items[i]!);
          }
        }
        return result;
      }

      const seen = new Set<number>();
      const indices: number[] = [];
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cy = minCy; cy <= maxCy; cy += 1) {
          const bucket = cells.get(cellKey(cx, cy));
          if (!bucket) continue;
          for (let j = 0; j < bucket.length; j += 1) {
            const idx = bucket[j]!;
            if (seen.has(idx)) continue;
            seen.add(idx);
            const box = boxes[idx]!;
            if (box[2] >= minX && box[0] <= maxX && box[3] >= minY && box[1] <= maxY) {
              indices.push(idx);
            }
          }
        }
      }
      // Preserve original scene order so DOM layering remains deterministic.
      indices.sort((a, b) => a - b);
      const result = new Array<T>(indices.length);
      for (let i = 0; i < indices.length; i += 1) {
        result[i] = items[indices[i]!]!;
      }
      return result;
    },
  };
}
