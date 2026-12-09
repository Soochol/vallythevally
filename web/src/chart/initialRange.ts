import type { IRange, ITimeScaleApi, Time } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import { kstDay, toChartTime } from "./time";

export const RIGHT_OFFSET = 6;
const SAME_RANGE = 0.001;
const DESKTOP_BARS = 130;
const NARROW_BARS = 90;
const LIBRARY_MIN_BAR_SPACING = 0.5;
const TRADING_DAYS_MIN_BAR_SPACING = 0.02;

export type RangeScale = Pick<ITimeScaleApi<Time>, "timeToIndex" | "setVisibleLogicalRange" | "applyOptions"> & {
  getVisibleLogicalRange(): IRange<number> | null;
};

function sameRange(a: IRange<number>, b: IRange<number>): boolean {
  return Math.abs(a.from - b.from) < SAME_RANGE && Math.abs(a.to - b.to) < SAME_RANGE;
}

export interface HostSize {
  width: number;
  height: number;
}

export interface FitInput {
  bars: readonly Bar[];
  period: Period;
  visibleBars: number | null;
  narrow: boolean;
  rightOffset?: number;
  replaying?: boolean;
}

function autoTradingDays(period: Period): number | null {
  switch (period) {
    case "1m":
    case "3m":
    case "5m":
      return 5;
    case "10m":
    case "15m":
    case "30m":
    case "60m":
      return 10;
    case "D":
    case "W":
    case "M":
    case "Q":
    case "Y":
      return null;
  }
}

export function tradingDaysShown(input: Pick<FitInput, "period" | "visibleBars" | "replaying">): number | null {
  return input.visibleBars === null && !input.replaying ? autoTradingDays(input.period) : null;
}

function tradingDayWindow(bars: readonly Bar[], days: number) {
  let first = bars.length;
  let held = 0;
  let longestDay = 0;
  while (first > 0 && held < days) {
    const dayEnd = first;
    const day = kstDay(bars[first - 1]!.t);
    while (first > 0 && kstDay(bars[first - 1]!.t) === day) first--;
    held++;
    longestDay = Math.max(longestDay, dayEnd - first);
  }
  return { first, shown: bars.length - first, complete: held === days && first > 0, held, longestDay };
}

export function barsMissingForTradingDays(input: Pick<FitInput, "bars" | "period" | "visibleBars" | "replaying">): number {
  const days = tradingDaysShown(input);
  if (days === null) return 0;
  const window = tradingDayWindow(input.bars, days);
  return window.complete ? 0 : Math.max(1, (days - window.held + 1) * window.longestDay);
}

export function initialRangeOf(input: FitInput, startIndex: number, endIndex: number): IRange<number> {
  const to = endIndex + (input.rightOffset ?? RIGHT_OFFSET);
  const days = tradingDaysShown(input);
  if (days !== null) return { from: endIndex + 1 - tradingDayWindow(input.bars, days).shown - 0.5, to };
  const whole = input.visibleBars === null && (input.period === "Y" || input.period === "Q");
  const show = input.visibleBars ?? (input.narrow ? NARROW_BARS : DESKTOP_BARS);
  return whole
    ? { from: startIndex - 0.5, to: input.rightOffset === 0 ? endIndex : endIndex + 0.5 + Math.min(2, input.bars.length * 0.05) }
    : { from: endIndex + 1 - show, to };
}

export class InitialRange {
  private fitted: { range: IRange<number>; host: HostSize; applied: boolean } | null = null;

  constructor(
    private readonly scale: () => RangeScale,
    private readonly host: () => HostSize,
    private readonly afterNextPaint: (callback: () => void) => void = (callback) => callback(),
  ) {}

  get held(): boolean {
    return this.fitted !== null;
  }

  get pending(): boolean {
    return this.fitted !== null && !this.fitted.applied;
  }

  fit(input: FitInput): IRange<number> | null {
    const first = input.bars[0];
    const last = input.bars.at(-1);
    if (!first || !last) return null;
    const scale = this.scale();
    const start = scale.timeToIndex(toChartTime(first.t), false);
    const end = scale.timeToIndex(toChartTime(last.t), false);
    if (start === null || end === null) return null;
    const range = initialRangeOf(input, start, end);
    const current = scale.getVisibleLogicalRange();
    const entry = { range, host: this.host(), applied: current !== null && sameRange(current, range) };
    this.fitted = null;
    scale.applyOptions({
      lockVisibleTimeRangeOnResize: true,
      minBarSpacing: tradingDaysShown(input) === null ? LIBRARY_MIN_BAR_SPACING : TRADING_DAYS_MIN_BAR_SPACING,
    });
    scale.setVisibleLogicalRange(range);
    this.fitted = entry;
    this.afterNextPaint(() => {
      if (this.fitted !== entry) return;
      entry.applied = true;
      const settled = this.scale().getVisibleLogicalRange();
      if (settled && !sameRange(settled, entry.range)) this.release();
    });
    return range;
  }

  release(): void {
    if (!this.fitted) return;
    this.fitted = null;
    this.scale().applyOptions({ lockVisibleTimeRangeOnResize: false });
  }

  hostResized(): void {
    const host = this.host();
    if (this.fitted && (this.fitted.host.width !== host.width || this.fitted.host.height !== host.height)) this.release();
  }

  rangeChanged(range: IRange<number> | null): void {
    const fitted = this.fitted;
    if (!range || !fitted) return;
    if (sameRange(range, fitted.range)) {
      fitted.applied = true;
      return;
    }
    if (fitted.applied) this.release();
  }

  forget(): void {
    this.fitted = null;
  }
}
