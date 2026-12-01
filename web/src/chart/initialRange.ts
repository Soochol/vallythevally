import type { IRange, ITimeScaleApi, Time } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import { toChartTime } from "./time";

export const RIGHT_OFFSET = 6;
const SAME_RANGE = 0.001;
const DESKTOP_BARS = 130;
const NARROW_BARS = 90;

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
}

export function initialRangeOf(input: FitInput, startIndex: number, endIndex: number): IRange<number> {
  const whole = input.visibleBars === null && (input.period === "Y" || input.period === "Q");
  const show = input.visibleBars ?? (input.narrow ? NARROW_BARS : DESKTOP_BARS);
  return whole
    ? { from: startIndex - 0.5, to: input.rightOffset === 0 ? endIndex : endIndex + 0.5 + Math.min(2, input.bars.length * 0.05) }
    : { from: endIndex + 1 - show, to: endIndex + (input.rightOffset ?? RIGHT_OFFSET) };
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
    scale.applyOptions({ lockVisibleTimeRangeOnResize: true });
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
