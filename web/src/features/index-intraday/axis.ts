import type { IndexScale } from "../../api/generated/IndexScale";
import type { IndexSpan } from "../../api/generated/IndexSpan";
import type { IntradayPoint } from "./percent";

export const REGULAR_START = 9 * 60;
export const REGULAR_END = 15 * 60 + 30;
export const EXTENDED_START = 8 * 60 + 45;
export const EXTENDED_END = 15 * 60 + 45;
export const CLOSING_AUCTION_START = 15 * 60 + 20;

export interface NumericRange {
  readonly min: number;
  readonly max: number;
}

const ANCHOR_MINUTES = [REGULAR_START, 12 * 60, REGULAR_END] as const;
const Y_STEP_CANDIDATES = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20] as const;
const MIN_SYMMETRIC_HALF = 0.5;
const DECIMATE_THRESHOLD = 1000;

export function computeTimeDomain(span: IndexSpan, dataMinutes: readonly number[]): NumericRange {
  let min = span === "extended" ? EXTENDED_START : REGULAR_START;
  let max = span === "extended" ? EXTENDED_END : REGULAR_END;
  for (const minute of dataMinutes) {
    if (minute < min) min = minute;
    if (minute > max) max = minute;
  }
  return { min, max };
}

export function computeTimeTicks(domain: NumericRange, plotWidth: number): number[] {
  const step = plotWidth < 340 ? 60 : 30;
  const ticks = new Set<number>();

  for (const anchor of ANCHOR_MINUTES) {
    if (anchor >= domain.min && anchor <= domain.max) ticks.add(anchor);
  }
  if (domain.min < REGULAR_START) ticks.add(domain.min);
  if (domain.max > REGULAR_END) ticks.add(domain.max);

  const firstGrid = Math.ceil(domain.min / step) * step;
  for (let m = firstGrid; m <= domain.max; m += step) {
    let collides = false;
    for (const existing of ticks) {
      if (Math.abs(existing - m) < Math.min(20, step / 2)) {
        collides = true;
        break;
      }
    }
    if (!collides) ticks.add(m);
  }
  return [...ticks].sort((a, b) => a - b);
}

export function computeYDomain(scale: IndexScale, values: readonly number[]): NumericRange {
  if (values.length === 0) return { min: -MIN_SYMMETRIC_HALF, max: MIN_SYMMETRIC_HALF };
  let dataMin = values[0]!;
  let dataMax = values[0]!;
  for (let i = 1; i < values.length; i++) {
    const v = values[i]!;
    if (v < dataMin) dataMin = v;
    if (v > dataMax) dataMax = v;
  }
  if (scale === "symmetric") {
    const half = Math.max(MIN_SYMMETRIC_HALF, Math.max(Math.abs(dataMin), Math.abs(dataMax)) * 1.1);
    return { min: -half, max: half };
  }
  const lo = Math.min(0, dataMin);
  const hi = Math.max(0, dataMax);
  const span = Math.max(0.2, hi - lo);
  const pad = span * 0.12;
  return { min: lo - pad, max: hi + pad };
}

export function computeYTicks(domain: NumericRange): number[] {
  let step: number = Y_STEP_CANDIDATES[Y_STEP_CANDIDATES.length - 1]!;
  for (const candidate of Y_STEP_CANDIDATES) {
    const count = Math.floor(domain.max / candidate) - Math.ceil(domain.min / candidate) + 1;
    if (count <= 6) {
      step = candidate;
      break;
    }
  }
  const start = Math.ceil(domain.min / step);
  const end = Math.floor(domain.max / step);
  const ticks: number[] = [];
  for (let k = start; k <= end; k++) {
    const v = Math.round(k * step * 1000) / 1000;
    ticks.push(Object.is(v, -0) ? 0 : v);
  }
  if (!ticks.includes(0) && domain.min <= 0 && domain.max >= 0) {
    ticks.push(0);
    ticks.sort((a, b) => a - b);
  }
  return ticks;
}

export function decimatePoints(points: readonly IntradayPoint[], maxColumns: number): readonly IntradayPoint[] {
  if (points.length <= DECIMATE_THRESHOLD || maxColumns <= 0 || points.length <= maxColumns * 2) {
    return points;
  }
  const bucketSize = points.length / maxColumns;
  const out: IntradayPoint[] = [];
  for (let col = 0; col < maxColumns; col++) {
    const start = Math.floor(col * bucketSize);
    const end = Math.min(points.length, Math.floor((col + 1) * bucketSize));
    if (start >= end) continue;
    let minIdx = start;
    let maxIdx = start;
    for (let i = start + 1; i < end; i++) {
      if (points[i]!.pct < points[minIdx]!.pct) minIdx = i;
      if (points[i]!.pct > points[maxIdx]!.pct) maxIdx = i;
    }
    if (minIdx === maxIdx) {
      out.push(points[minIdx]!);
    } else if (minIdx < maxIdx) {
      out.push(points[minIdx]!, points[maxIdx]!);
    } else {
      out.push(points[maxIdx]!, points[minIdx]!);
    }
  }
  return out;
}
