import type { IRange, ITimeScaleApi, Time } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import { isIntraday, kstDay, toChartTime } from "../lib/time";

export const RIGHT_OFFSET = 6;
const SAME_RANGE = 0.001;
const DESKTOP_BARS = 130;
const NARROW_BARS = 90;
export const MIN_BAR_PX = 3;
export const MAX_FIRST_BARS = 900;

export type RangeScale = Pick<ITimeScaleApi<Time>, "timeToIndex" | "setVisibleLogicalRange" | "applyOptions" | "width"> & {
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
  plotWidth?: number;
}

export function minuteBarsFitting(width: number): number {
  return Math.min(MAX_FIRST_BARS, Math.max(1, Math.floor(width / MIN_BAR_PX)));
}

function readableMinuteBars(input: Pick<FitInput, "period" | "visibleBars" | "replaying" | "plotWidth" | "rightOffset">): number | null {
  const wide = input.plotWidth !== undefined && input.plotWidth > 0;
  if (input.visibleBars !== null || input.replaying || !isIntraday(input.period) || !wide) return null;
  return Math.max(1, minuteBarsFitting(input.plotWidth!) - (input.rightOffset ?? RIGHT_OFFSET));
}

function firstDayStartFrom(bars: readonly Bar[], index: number): number | null {
  for (let i = index; i < bars.length; i++) {
    if (kstDay(bars[i]!.t) !== kstDay(bars[i - 1]!.t)) return i;
  }
  return null;
}

export function initialRangeOf(input: FitInput, startIndex: number, endIndex: number): IRange<number> {
  const to = endIndex + (input.rightOffset ?? RIGHT_OFFSET);
  const readable = readableMinuteBars(input);
  if (readable !== null) {
    const skipped = input.bars.length - readable;
    const dayStart = skipped > 0 ? firstDayStartFrom(input.bars, skipped) : null;
    const snapped = dayStart !== null && (input.bars.length - dayStart) * 2 >= readable;
    return { from: snapped ? startIndex + dayStart - 0.5 : endIndex + 1 - readable, to };
  }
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
    const range = initialRangeOf({ ...input, plotWidth: scale.width() }, start, end);
    const current = scale.getVisibleLogicalRange();
    const alreadySettled = !this.pending && current !== null && sameRange(current, range);
    const entry = { range, host: this.host(), applied: alreadySettled };
    this.fitted = null;
    scale.applyOptions({ lockVisibleTimeRangeOnResize: true });
    if (!alreadySettled) scale.setVisibleLogicalRange(range);
    this.fitted = entry;
    if (!alreadySettled) {
      this.afterNextPaint(() => {
        if (this.fitted !== entry) return;
        entry.applied = true;
        const settled = this.scale().getVisibleLogicalRange();
        if (settled && !sameRange(settled, entry.range)) this.release();
      });
    }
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
