import type { TileRect } from "./treemap";

export type NavDirection = "up" | "down" | "left" | "right";

export const ARROW_TO_DIRECTION: Readonly<Record<string, NavDirection>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

const DIRECTION_VECTOR: Record<NavDirection, readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

const MIN_ALONG_DELTA = 0.5;

export function nearestInDirection(
  rects: readonly TileRect[],
  currentKey: string,
  direction: NavDirection,
): string | null {
  const from = rects.find((rect) => rect.key === currentKey);
  if (!from) return null;

  const cx = from.x + from.w / 2;
  const cy = from.y + from.h / 2;
  const [vx, vy] = DIRECTION_VECTOR[direction];

  let bestKey: string | null = null;
  let bestScore = Infinity;

  for (const rect of rects) {
    if (rect.key === currentKey) continue;
    const dx = rect.x + rect.w / 2 - cx;
    const dy = rect.y + rect.h / 2 - cy;
    const along = dx * vx + dy * vy;
    if (along <= MIN_ALONG_DELTA) continue;
    const across = Math.abs(dx * vy) + Math.abs(dy * vx);
    const score = along + across * 2;
    if (score < bestScore || (score === bestScore && bestKey !== null && rect.key < bestKey)) {
      bestScore = score;
      bestKey = rect.key;
    }
  }

  return bestKey;
}
