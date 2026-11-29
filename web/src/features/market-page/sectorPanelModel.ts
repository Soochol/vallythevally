import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";

export function pickSectorHighlights(sectors: readonly MarketOverviewSector[]): MarketOverviewSector[] {
  const sorted = [...sectors].sort((a, b) => b.changeRate - a.changeRate || b.tradeValueEok - a.tradeValueEok);
  if (sorted.length <= 6) return sorted;
  return [...sorted.slice(0, 3), ...sorted.slice(-3)];
}
