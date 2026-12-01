import { stepPrice, type PriceBounds, type TickRule } from "../market-window/tick";

export const LADDER_ROW_HEIGHT_PX = 24;
const OVERSCAN_ROWS = 15;

export interface RowRange {
  readonly start: number;
  readonly end: number;
}

export function hasFullRangeBounds({ lower, upper }: PriceBounds): boolean {
  return lower !== null && upper !== null && Number.isFinite(lower) && Number.isFinite(upper) && lower > 0 && upper >= lower;
}

export function fullRangePrices(bounds: PriceBounds, rule: TickRule): number[] | null {
  if (!hasFullRangeBounds(bounds)) return null;
  const lower = bounds.lower!;
  const upper = bounds.upper!;
  const prices: number[] = [];
  for (let price = upper; price >= lower; ) {
    prices.push(price);
    const next = stepPrice(price, -1, rule);
    if (!(next < price)) break;
    price = next;
  }
  return prices;
}

export function findCenterPriceIndex(prices: readonly number[], target: number): number {
  if (prices.length === 0 || prices[prices.length - 1]! > target) return -1;
  let lo = 0;
  let hi = prices.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prices[mid]! <= target) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

export function visibleRowRange(scrollTop: number, viewportHeight: number, rowCount: number, rowHeight = LADDER_ROW_HEIGHT_PX, overscan = OVERSCAN_ROWS): RowRange {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewportHeight)) / rowHeight);
  return { start: Math.min(rowCount, Math.max(0, first - overscan)), end: Math.min(rowCount, Math.max(0, last + overscan)) };
}

export function scrollTopToCenter(rowIndex: number, viewportHeight: number, rowHeight = LADDER_ROW_HEIGHT_PX): number {
  return Math.max(0, rowIndex * rowHeight + rowHeight / 2 - viewportHeight / 2);
}
