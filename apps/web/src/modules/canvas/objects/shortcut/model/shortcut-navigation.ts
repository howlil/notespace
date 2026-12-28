export type TileBox = { id: string; x: number; y: number; width: number; height: number };
export type TileDirection = "left" | "right" | "up" | "down";

const ARROW_DIRECTIONS: Record<string, TileDirection> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

export function arrowKeyDirection(key: string): TileDirection | null {
  return ARROW_DIRECTIONS[key] ?? null;
}

function center(tile: TileBox) {
  return { x: tile.x + tile.width / 2, y: tile.y + tile.height / 2 };
}

/** First tile in reading order (top row first, then left to right). */
export function firstTileInReadingOrder(tiles: readonly TileBox[]): string | null {
  let best: TileBox | null = null;
  for (const tile of tiles) {
    if (!best || tile.y < best.y - 1 || (Math.abs(tile.y - best.y) <= 1 && tile.x < best.x)) best = tile;
  }
  return best?.id ?? null;
}

/**
 * Nearest tile in a direction from the current one, for Map arrow-key selection. Only tiles
 * whose center lies ahead count; distance along the axis plus twice the sideways offset keeps
 * the move in the same row or column when one exists. Returns null at the edge.
 */
export function nextTileInDirection(
  tiles: readonly TileBox[],
  currentId: string | null,
  direction: TileDirection,
): string | null {
  const current = currentId ? tiles.find((tile) => tile.id === currentId) : undefined;
  if (!current) return firstTileInReadingOrder(tiles);
  const from = center(current);
  let bestId: string | null = null;
  let bestScore = Infinity;
  for (const tile of tiles) {
    if (tile.id === current.id) continue;
    const to = center(tile);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const ahead = direction === "left" ? -dx : direction === "right" ? dx : direction === "up" ? -dy : dy;
    if (ahead <= 1) continue;
    const sideways = direction === "left" || direction === "right" ? Math.abs(dy) : Math.abs(dx);
    const score = ahead + sideways * 2;
    if (score < bestScore) {
      bestScore = score;
      bestId = tile.id;
    }
  }
  return bestId;
}
