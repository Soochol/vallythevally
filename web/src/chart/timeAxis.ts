import type { ITimeScaleApi, Logical, Time } from "lightweight-charts";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { barLength, logicalToT, tToLogical } from "./drawings/anchor";
import { fromChartTime, toChartTime } from "../lib/time";

export type ChartTimeScale = Pick<ITimeScaleApi<Time>, "logicalToCoordinate" | "coordinateToTime" | "timeToIndex" | "getVisibleLogicalRange" | "scrollPosition" | "scrollToPosition">;
export type AnchorBar = { readonly t: UnixSeconds };

const isLogical = (index: number): index is Logical => Number.isFinite(index);

export function timeAtIndex(scale: ChartTimeScale, index: number): number | null {
  if (!isLogical(index)) return null;
  const x = scale.logicalToCoordinate(index);
  const time = x === null ? null : scale.coordinateToTime(x);
  return typeof time === "number" ? fromChartTime(time) : null;
}

export function chartTimeProjection(scale: ChartTimeScale, period: Period) {
  const at = (index: number) => timeAtIndex(scale, index);
  const lastIndex = () => {
    if (at(0) === null) return null;
    let low = 0;
    let high = 1;
    while (at(high) !== null) { low = high; high *= 2; }
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (at(mid) === null) high = mid;
      else low = mid;
    }
    return low;
  };
  return {
    toLogical(t: number): number | null {
      const next = scale.timeToIndex(toChartTime(t), true);
      if (next === null) return null;
      const nextTime = at(next);
      if (nextTime === null) return null;
      if (nextTime === t) return next;
      const index = nextTime > t ? next - 1 : next;
      if (index < 0) return tToLogical({ period, starts: [nextTime] }, t);
      const start = at(index);
      if (start === null) return null;
      if (nextTime < t) {
        const extra = tToLogical({ period, starts: [start] }, t);
        return extra === null ? null : index + extra;
      }
      return t < start + barLength(period, start) ? index + (t - start) / barLength(period, start) : next;
    },
    toTime(logical: number): number | null {
      if (!Number.isFinite(logical)) return null;
      const index = Math.floor(logical);
      if (index < 0) {
        const first = at(0);
        return first === null ? null : logicalToT({ period, starts: [first] }, logical);
      }
      const start = at(index);
      if (start !== null) return Math.round(start + (logical - index) * barLength(period, start));
      const last = lastIndex();
      const lastTime = last === null ? null : at(last);
      return last === null || lastTime === null ? null : logicalToT({ period, starts: [lastTime] }, logical - last);
    },
  };
}

type ScrollScale = Pick<ChartTimeScale, "scrollPosition" | "scrollToPosition">;

export class PendingScroll {
  private pending: { target: number; userShift: number } | null = null;

  constructor(private readonly afterNextPaint: (callback: () => void) => void) {}

  position(scale: ScrollScale): number {
    return this.pending ? this.pending.target : scale.scrollPosition();
  }

  get unpaintedUserShift(): number {
    return this.pending ? this.pending.userShift : 0;
  }

  scrollTo(scale: ScrollScale, target: number): void {
    this.schedule(scale, target, this.unpaintedUserShift);
  }

  scrollByUser(scale: ScrollScale, shift: number): void {
    this.schedule(scale, this.position(scale) + shift, this.unpaintedUserShift + shift);
  }

  private schedule(scale: ScrollScale, target: number, userShift: number): void {
    const command = { target, userShift };
    this.pending = command;
    scale.scrollToPosition(target, false);
    this.afterNextPaint(() => {
      if (this.pending === command) this.pending = null;
    });
  }
}

function pickBarAnchor(
  scale: ChartTimeScale,
  bars: readonly AnchorBar[],
  range: { readonly from: number; readonly to: number },
): { readonly index: number; readonly time: UnixSeconds } | null {
  if (bars.length === 0) return null;
  const firstIdx = scale.timeToIndex(toChartTime(bars[0]!.t), false);
  const lastIdx = scale.timeToIndex(toChartTime(bars[bars.length - 1]!.t), false);
  if (firstIdx === null || lastIdx === null) return null;
  const target = Math.max(firstIdx, Math.min(lastIdx, Math.floor(range.to)));
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const idx = scale.timeToIndex(toChartTime(bars[mid]!.t), false);
    if (idx !== null && idx <= target) lo = mid;
    else hi = mid - 1;
  }
  const time = bars[lo]!.t;
  const index = scale.timeToIndex(toChartTime(time), false);
  return index === null ? null : { index, time };
}

export function preserveTimeRange(
  scale: ChartTimeScale,
  period: Period,
  scroll: PendingScroll,
  change: () => void,
  bars?: readonly AnchorBar[],
): void {
  const range = scale.getVisibleLogicalRange();
  const barAnchor = range && bars ? pickBarAnchor(scale, bars, range) : null;
  const fallbackIndex = range ? Math.max(0, Math.floor(range.to)) : 0;
  const fallbackAnchor = barAnchor === null && range ? chartTimeProjection(scale, period).toTime(fallbackIndex) : null;
  const unappliedShift = scroll.position(scale) - scale.scrollPosition();
  change();
  if (!range) return;
  let beforeIndex: number;
  let moved: number | null;
  if (barAnchor !== null) {
    beforeIndex = barAnchor.index;
    moved = scale.timeToIndex(toChartTime(barAnchor.time), false) ?? chartTimeProjection(scale, period).toLogical(barAnchor.time);
  } else if (fallbackAnchor !== null) {
    beforeIndex = fallbackIndex;
    moved = chartTimeProjection(scale, period).toLogical(fallbackAnchor);
  } else {
    return;
  }
  const current = scale.getVisibleLogicalRange();
  if (moved === null || !current) return;
  const shift = range.to + moved - beforeIndex - current.to;
  if (Math.abs(shift) > 1e-9 || unappliedShift !== 0) {
    scroll.scrollTo(scale, scale.scrollPosition() + unappliedShift + shift);
  }
}

export function preserveInitialOrTimeRange(
  scale: ChartTimeScale,
  period: Period,
  scroll: PendingScroll,
  change: () => void,
  bars: readonly AnchorBar[] | undefined,
  refitInitial: (() => { readonly to: number } | null) | null,
): void {
  if (refitInitial !== null) {
    const userShift = scroll.unpaintedUserShift;
    change();
    const drawn = scale.getVisibleLogicalRange();
    const lastPointIndex = drawn ? drawn.to - scale.scrollPosition() : null;
    const fitted = refitInitial();
    if (userShift !== 0 && fitted && lastPointIndex !== null) {
      scroll.scrollTo(scale, fitted.to - lastPointIndex + userShift);
    }
    return;
  }
  preserveTimeRange(scale, period, scroll, change, bars);
}
