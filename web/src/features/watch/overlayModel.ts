import type { SymbolCode } from "../../api/generated/SymbolCode";
import { type DayPoint, rateAt } from "./dayLine";

export interface Strand {
  readonly code: SymbolCode;
  readonly points: readonly DayPoint[];
  readonly shownInFilter: boolean;
}

export interface OverlayPlot {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly labelWidth: number;
  readonly low: number;
  readonly high: number;
}

export interface StrandLabel {
  readonly code: SymbolCode;
  readonly rate: number;
  readonly top: number;
}

const EDGE = 14;
const LABEL_GAP = 28;
const LABEL_WIDE = 172;
const LABEL_NARROW = 142;
const NARROW_PLOT = 330;
const LABEL_HEIGHT = 26;
const LABEL_HEIGHT_MIN = 18;
const RATE_BEND = 5;
const LEAST_RANGE = 1;

const bend = (rate: number) => Math.asinh(rate / RATE_BEND);

export function overlayPlot(strands: readonly Strand[], width: number, height: number): OverlayPlot {
  const labelWidth = width < NARROW_PLOT ? LABEL_NARROW : LABEL_WIDE;
  let low = -LEAST_RANGE;
  let high = LEAST_RANGE;
  for (const { points, shownInFilter } of strands) {
    if (!shownInFilter) continue;
    for (const { rate } of points) {
      low = Math.min(low, rate);
      high = Math.max(high, rate);
    }
  }
  return { width, height, labelWidth, left: 10, right: Math.max(30, width - labelWidth - LABEL_GAP), low, high };
}

export const plotX = ({ left, right }: OverlayPlot, share: number) => left + (right - left) * share;

export const plotY = ({ height, low, high }: OverlayPlot, rate: number) =>
  EDGE + ((bend(high) - bend(rate)) / (bend(high) - bend(low))) * (height - EDGE * 2);

export function strandLabels(strands: readonly Strand[], plot: OverlayPlot, share: number): { readonly labels: readonly StrandLabel[]; readonly height: number } {
  const room = Math.max(0, plot.height - 4);
  const rated = strands.flatMap(({ code, points, shownInFilter }) => {
    const rate = shownInFilter ? rateAt(points, share) : null;
    return rate === null ? [] : [{ code, rate }];
  });
  const kept = [...rated].sort((a, b) => Math.abs(b.rate) - Math.abs(a.rate)).slice(0, Math.floor(room / LABEL_HEIGHT_MIN));
  if (kept.length === 0) return { labels: [], height: LABEL_HEIGHT };
  const height = Math.min(LABEL_HEIGHT, room / kept.length);
  const ordered = kept.sort((a, b) => b.rate - a.rate);
  const tops: number[] = [];
  let next = 2;
  for (const { rate } of ordered) {
    const top = Math.max(next, plotY(plot, rate) - height / 2);
    tops.push(top);
    next = top + height;
  }
  let floor = plot.height - 2;
  for (let at = tops.length - 1; at >= 0; at -= 1) {
    tops[at] = Math.min(tops[at]!, floor - height);
    floor = tops[at]!;
  }
  return { labels: ordered.map(({ code, rate }, at) => ({ code, rate, top: tops[at]! })), height };
}

export function nearestStrand(strands: readonly Strand[], plot: OverlayPlot, share: number, y: number, reach = 18): SymbolCode | null {
  let best: SymbolCode | null = null;
  let distance = reach;
  for (const { code, points, shownInFilter } of strands) {
    const rate = shownInFilter ? rateAt(points, share) : null;
    if (rate === null) continue;
    const away = Math.abs(plotY(plot, rate) - y);
    if (away < distance) {
      distance = away;
      best = code;
    }
  }
  return best;
}
