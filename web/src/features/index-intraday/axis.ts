import type { IntradayPoint } from "./percent";

export const REGULAR_START = 9 * 60;
export const REGULAR_END = 15 * 60 + 30;

export interface NumericRange {
  readonly min: number;
  readonly max: number;
}

const ANCHOR_MINUTES = [REGULAR_START, 12 * 60, REGULAR_END] as const;
const Y_STEP_CANDIDATES = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20] as const;
const EMPTY_HALF = 0.5;
const MIN_Y_SPAN = 0.2;
const DATA_SIDE_PAD = 0.1;
const ZERO_SIDE_PAD = 0.04;
const DECIMATE_THRESHOLD = 1000;
export const TIME_LABEL_WIDTH = 34;
const TIME_LABEL_GAP = 8;

export const FOLD_WIDTH = 58;
const MIN_SHOWN_SPAN = 15;
const FOLD_MARK_HALF = 5;
const FOLD_MARK_GAP = 4;
const FOLDED_TICK_STEPS = [5, 10, 15, 30, 60, 120] as const;

export function computeTimeDomain(dataMinutes: readonly number[]): NumericRange {
  let min = REGULAR_START;
  let max = REGULAR_END;
  for (const minute of dataMinutes) {
    if (minute < min) min = minute;
    if (minute > max) max = minute;
  }
  return { min, max };
}

export interface TimeFold {
  readonly x: number;
  readonly markX: number;
}

export interface TimeScale {
  readonly domain: NumericRange;
  readonly shownEnd: number;
  readonly fold: TimeFold | null;
  xOf(minute: number): number;
  minuteAt(x: number): number;
}

export function computeTimeScale(domain: NumericRange, latestMinute: number, plotLeft: number, plotRight: number, rightEdge: number): TimeScale {
  const plotWidth = plotRight - plotLeft;
  const span = Math.max(1, domain.max - domain.min);
  const restWidth = ((domain.max - latestMinute) / span) * plotWidth;
  const folded = restWidth > FOLD_WIDTH && plotWidth > FOLD_WIDTH * 2;
  const shownEnd = folded ? Math.max(domain.min + MIN_SHOWN_SPAN, latestMinute) : domain.max;
  const shownRight = folded ? plotRight - FOLD_WIDTH : plotRight;
  const shownSpan = Math.max(1, shownEnd - domain.min);
  const shownWidth = shownRight - plotLeft;
  const endLabelLeft = clampLabelX(plotRight, rightEdge) - TIME_LABEL_WIDTH / 2;
  return {
    domain,
    shownEnd,
    fold: folded ? { x: shownRight, markX: (shownRight + endLabelLeft) / 2 } : null,
    xOf: (minute) => plotLeft + ((minute - domain.min) / shownSpan) * shownWidth,
    minuteAt: (x) => domain.min + ((x - plotLeft) / shownWidth) * shownSpan,
  };
}

export function overlapsFoldMark(labelX: number, markX: number): boolean {
  return Math.abs(labelX - markX) < TIME_LABEL_WIDTH / 2 + FOLD_MARK_HALF + FOLD_MARK_GAP;
}

export function computeFoldedTimeTicks(scale: TimeScale, fold: TimeFold, plotRight: number, rightEdge: number): TimeTick[] {
  const { domain, shownEnd } = scale;
  const toTick = (minute: number, x: number): TimeTick => ({ minute, x, labelX: clampLabelX(x, rightEdge) });
  const start = toTick(domain.min, scale.xOf(domain.min));
  const end = toTick(domain.max, plotRight);
  const minuteWidth = scale.xOf(domain.min + 1) - scale.xOf(domain.min);
  const step =
    FOLDED_TICK_STEPS.find((candidate) => candidate * minuteWidth >= TIME_LABEL_WIDTH + TIME_LABEL_GAP * 2) ??
    FOLDED_TICK_STEPS[FOLDED_TICK_STEPS.length - 1]!;
  const inner: TimeTick[] = [];
  for (let minute = (Math.floor(domain.min / step) + 1) * step; minute <= shownEnd; minute += step) {
    const tick = toTick(minute, scale.xOf(minute));
    if (timeLabelsOverlap(tick.labelX, start.labelX) || overlapsFoldMark(tick.labelX, fold.markX)) continue;
    inner.push(tick);
  }
  return [start, ...inner, end];
}

export interface TimeTick {
  readonly minute: number;
  readonly x: number;
  readonly labelX: number;
}

export function clampLabelX(x: number, rightEdge: number): number {
  const half = TIME_LABEL_WIDTH / 2;
  return Math.max(half, Math.min(rightEdge - half, x));
}

export function timeLabelsOverlap(labelXA: number, labelXB: number): boolean {
  return Math.abs(labelXA - labelXB) < TIME_LABEL_WIDTH + TIME_LABEL_GAP;
}

export function computeTimeTicks(
  domain: NumericRange,
  plotLeft: number,
  plotWidth: number,
  rightEdge: number,
): TimeTick[] {
  const span = Math.max(1, domain.max - domain.min);
  const toTick = (minute: number): TimeTick => {
    const x = plotLeft + ((minute - domain.min) / span) * plotWidth;
    return { minute, x, labelX: clampLabelX(x, rightEdge) };
  };

  const accepted: TimeTick[] = [];
  const accept = (minute: number, required: boolean) => {
    if (minute < domain.min || minute > domain.max) return;
    if (accepted.some((tick) => tick.minute === minute)) return;
    const tick = toTick(minute);
    if (!required && accepted.some((other) => timeLabelsOverlap(other.labelX, tick.labelX))) return;
    accepted.push(tick);
  };

  for (const anchor of ANCHOR_MINUTES) accept(anchor, true);
  accept(domain.min, false);
  accept(domain.max, false);
  for (const gridStep of [60, 30]) {
    for (let minute = Math.ceil(domain.min / gridStep) * gridStep; minute <= domain.max; minute += gridStep) {
      accept(minute, false);
    }
  }
  return accepted.sort((a, b) => a.minute - b.minute);
}

export function computeYDomain(values: readonly number[]): NumericRange {
  if (values.length === 0) return { min: -EMPTY_HALF, max: EMPTY_HALF };
  let dataMin = values[0]!;
  let dataMax = values[0]!;
  for (let i = 1; i < values.length; i++) {
    const v = values[i]!;
    if (v < dataMin) dataMin = v;
    if (v > dataMax) dataMax = v;
  }
  const lo = Math.min(0, dataMin);
  const hi = Math.max(0, dataMax);
  const span = Math.max(MIN_Y_SPAN, hi - lo);
  return {
    min: lo - span * (lo < 0 ? DATA_SIDE_PAD : ZERO_SIDE_PAD),
    max: hi + span * (hi > 0 ? DATA_SIDE_PAD : ZERO_SIDE_PAD),
  };
}

export function computeYTicks(domain: NumericRange, maxTicks = 6): number[] {
  let step: number = Y_STEP_CANDIDATES[Y_STEP_CANDIDATES.length - 1]!;
  for (const candidate of Y_STEP_CANDIDATES) {
    const count = Math.floor(domain.max / candidate) - Math.ceil(domain.min / candidate) + 1;
    if (count <= maxTicks) {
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

export function formatYTicks(ticks: readonly number[]): string[] {
  const hundredths = ticks.some((tick) => Math.round(tick * 100) % 10 !== 0);
  const tenths = ticks.some((tick) => Math.round(tick * 100) % 100 !== 0);
  const digits = hundredths ? 2 : tenths ? 1 : 0;
  return ticks.map((tick) => {
    if (tick === 0) return "0%";
    return `${tick > 0 ? "+" : "-"}${Math.abs(tick).toFixed(digits)}`;
  });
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
