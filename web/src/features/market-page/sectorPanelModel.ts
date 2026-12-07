import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";

export interface RankedSectors {
  items: MarketOverviewSector[];
  maxAbsRate: number;
}

export function rankSectors(sectors: readonly MarketOverviewSector[]): RankedSectors {
  if (sectors.length === 0) return { items: [], maxAbsRate: 0 };
  const items = [...sectors].sort(
    (a, b) => b.changeRate - a.changeRate || b.tradeValueEok - a.tradeValueEok,
  );
  let maxAbsRate = 0;
  for (const sector of items) {
    const abs = Math.abs(sector.changeRate);
    if (Number.isFinite(abs) && abs > maxAbsRate) maxAbsRate = abs;
  }
  return { items, maxAbsRate };
}
