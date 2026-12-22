export const REGULAR_START = 9 * 60;
export const REGULAR_END = 15 * 60 + 30;
export const EXTENDED_START = 8 * 60;
export const EXTENDED_END = 20 * 60;
export const FUTURES_DAY_START = 8 * 60 + 45;
export const FUTURES_DAY_END = 15 * 60 + 45;
export const FUTURES_NIGHT_START = 18 * 60;
export const FUTURES_NIGHT_END = 30 * 60;
export const OBSERVATION_ROLLOVER_SEC = 7 * 3_600 + 45 * 60;
export const FUTURES_DAY_START_SEC = FUTURES_DAY_START * 60;
export const FUTURES_TALLY_START_SEC = FUTURES_DAY_END * 60;
export const FUTURES_TALLY_END_SEC = 16 * 3_600 + 10 * 60;
export const FUTURES_NIGHT_START_SEC = FUTURES_NIGHT_START * 60;
export const FUTURES_NIGHT_END_SEC = 6 * 3_600;
export const FUTURES_STATUS_BOUNDARIES_KST: readonly number[] = Object.freeze([
  FUTURES_NIGHT_END_SEC,
  OBSERVATION_ROLLOVER_SEC,
  FUTURES_DAY_START_SEC,
  FUTURES_TALLY_START_SEC,
  FUTURES_TALLY_END_SEC,
  FUTURES_NIGHT_START_SEC,
]);

export interface NumericRange {
  readonly min: number;
  readonly max: number;
}

export const TIME_LABEL_WIDTH = 34;
const TIME_LABEL_GAP = 8;

export const FOLD_WIDTH = 58;
const MIN_SHOWN_SPAN = 15;
const FOLD_MARK_HALF = 5;
const FOLD_MARK_GAP = 4;
const FOLDED_TICK_STEPS = [5, 10, 15, 30, 60, 120] as const;

export function computeTimeDomain(
  dataMinutes: readonly number[],
  sessionWindow: NumericRange = { min: REGULAR_START, max: REGULAR_END },
): NumericRange {
  let min = sessionWindow.min;
  let max = sessionWindow.max;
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
  anchors: readonly number[] = [domain.min, 12 * 60, domain.max],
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

  for (const anchor of anchors) accept(anchor, true);
  accept(domain.min, false);
  accept(domain.max, false);
  for (const gridStep of [60, 30]) {
    for (let minute = Math.ceil(domain.min / gridStep) * gridStep; minute <= domain.max; minute += gridStep) {
      accept(minute, false);
    }
  }
  return accepted.sort((a, b) => a.minute - b.minute);
}

export function formatMinuteClock(minute: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

const MINUTES_PER_DAY = 24 * 60;

export function formatWrappedMinuteClock(minute: number): string {
  const wrapped = ((Math.round(minute) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, "0");
  const mm = String(wrapped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}
