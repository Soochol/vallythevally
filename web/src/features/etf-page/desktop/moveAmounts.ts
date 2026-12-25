import type { FundMove, MoveSide, StockMoves } from "./stockMoves";

const FULL_WEIGHT_BPS = 10_000;

export type MarketCaps = ReadonlyMap<string, number>;

export function moveWon({ fundCode, kind, realChange, beforeBps, afterBps }: FundMove, caps: MarketCaps): number | null {
  const cap = caps.get(fundCode);
  if (cap === undefined) return null;
  const beforeWon = (cap * beforeBps) / FULL_WEIGHT_BPS;
  const afterWon = (cap * afterBps) / FULL_WEIGHT_BPS;
  if (kind === "added") return afterWon;
  if (kind === "removed") return beforeWon;
  if (realChange === null || realChange <= -1) return null;
  return kind === "increased" ? (afterWon * realChange) / (1 + realChange) : beforeWon * Math.abs(realChange);
}

export function sideWon(stock: StockMoves, side: MoveSide, caps: MarketCaps): number {
  return stock[side].reduce((sum, move) => sum + (moveWon(move, caps) ?? 0), 0);
}
