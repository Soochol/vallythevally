import type { BacktestExitReason } from "../../../api/generated/BacktestExitReason";
import type { BacktestTradeColumns } from "../../../api/generated/BacktestTradeColumns";

export interface TradeDot {
  pct: number;
  bars: number;
}

export interface ExitDomain {
  gainMax: number;
  lossMax: number;
  barsMax: number;
}

export interface PictureSize {
  width: number;
  height: number;
}

export interface ExitScale {
  left: number;
  right: number;
  mid: number;
  x(bars: number): number;
  y(pct: number): number;
  barsAt(x: number): number;
  pctAt(y: number): number;
}

const PLOT = { left: 10, labels: 184, top: 14, bottom: 14 };
const BEND = { gain: 10, loss: 8, bars: 12 };

const bent = (value: number, bend: number, max: number) => Math.log1p(value / bend) / Math.log1p(max / bend);

const straightened = (share: number, bend: number, max: number) => bend * Math.expm1(share * Math.log1p(max / bend));

export function exitScale({ gainMax, lossMax, barsMax }: ExitDomain, { width, height }: PictureSize): ExitScale {
  const left = PLOT.left;
  const right = Math.max(left + 1, width - PLOT.labels);
  const mid = Math.round(height * 0.53);
  const up = mid - PLOT.top;
  const down = height - PLOT.bottom - mid;
  return {
    left,
    right,
    mid,
    x: (bars) => left + (right - left) * bent(bars, BEND.bars, barsMax),
    y: (pct) => (pct >= 0 ? mid - up * bent(pct, BEND.gain, gainMax) : mid + down * bent(-pct, BEND.loss, lossMax)),
    barsAt: (x) => straightened((x - left) / (right - left), BEND.bars, barsMax),
    pctAt: (y) => (y <= mid ? straightened((mid - y) / up, BEND.gain, gainMax) : -straightened((y - mid) / down, BEND.loss, lossMax)),
  };
}

export const tradeDots = ({ returnPct, barsHeld }: Pick<BacktestTradeColumns, "returnPct" | "barsHeld">): TradeDot[] => returnPct.map((pct, at) => ({ pct, bars: barsHeld[at]! }));

export function domainOf(dots: ReadonlyArray<TradeDot>, highs: ExitDomain): ExitDomain {
  return dots.reduce((domain, dot) => ({ gainMax: Math.max(domain.gainMax, dot.pct), lossMax: Math.max(domain.lossMax, -dot.pct), barsMax: Math.max(domain.barsMax, dot.bars) }), highs);
}

export const dotPath = (dots: ReadonlyArray<TradeDot>, scale: ExitScale) => dots.map((dot) => `M${scale.x(dot.bars).toFixed(1)} ${scale.y(dot.pct).toFixed(1)}h0`).join("");

export function reasonCounts({ reason, reasons }: Pick<BacktestTradeColumns, "reason" | "reasons">): Partial<Record<BacktestExitReason, number>> {
  const counts: Partial<Record<BacktestExitReason, number>> = {};
  for (const code of reason) {
    const kind = reasons[code];
    if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

export const snapped = (value: number, { low, high, step }: { low: number; high: number; step: number }) => Number(Math.min(high, Math.max(low, low + Math.round((value - low) / step) * step)).toPrecision(12));
