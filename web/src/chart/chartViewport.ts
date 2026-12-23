import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { toChartTime } from "../lib/time";
import { barIndexAfter } from "./chartTypes";
import { type FitInput, type HostSize, InitialRange, type RangeScale } from "./initialRange";
import { captureTimeRange, type ChartTimeScale, PendingScroll } from "./timeAxis";

export type LogicalRange = { readonly from: number; readonly to: number };

export interface ChartViewportHost {
  readonly scale: () => ChartTimeScale & RangeScale;
  readonly size: () => HostSize;
  readonly bars: () => readonly Bar[];
  readonly period: () => Period;
  readonly visibleBars: () => number | null;
  readonly narrow: () => boolean;
  readonly rightOffset: () => number;
  readonly endShown: () => void;
  readonly afterNextPaint: (callback: () => void) => void;
}

export class ChartViewport {
  private readonly initial: InitialRange;
  private readonly scroll: PendingScroll;
  private changing = false;
  private disposed = false;
  private shownEnd: UnixSeconds | null = null;
  private waitingEnd: UnixSeconds | null = null;
  private userSoughtPast = false;

  constructor(private readonly host: ChartViewportHost) {
    this.initial = new InitialRange(host.scale, host.size, host.afterNextPaint);
    this.scroll = new PendingScroll(host.afterNextPaint);
  }

  get soughtPast(): boolean {
    return this.userSoughtPast;
  }

  get waitsForSize(): boolean {
    return this.waitingEnd !== null;
  }

  markSoughtPast(): void {
    this.userSoughtPast = true;
  }

  clearSoughtPast(): void {
    this.userSoughtPast = false;
  }

  showLatest(): void {
    this.waitingEnd = null;
    this.fitLatest();
  }

  showEndingAt(endT: UnixSeconds): void {
    this.waitingEnd = endT;
    this.showWaitingEnd();
  }

  showRange(range: LogicalRange): void {
    this.release();
    this.host.scale().setVisibleLogicalRange({ from: range.from, to: range.to });
  }

  scrollByUser(shift: number): void {
    this.scroll.scrollByUser(this.host.scale(), shift);
  }

  refit(): void {
    this.refitHeld();
  }

  refitRightOffset(): void {
    if (this.shownEnd !== null) return;
    if (this.initial.held || this.showsLatest()) this.fitLatest();
  }

  release(): void {
    this.waitingEnd = null;
    this.initial.release();
  }

  cancelWaitingEnd(): void {
    this.waitingEnd = null;
  }

  silently(change: () => void): void {
    const outer = this.changing;
    this.changing = true;
    try {
      change();
    } finally {
      this.changing = outer;
    }
  }

  keep(change: () => void, anchorBars: readonly Bar[] = this.host.bars()): void {
    const lastBefore = this.lastBarTime();
    this.keepUnless(change, () => this.initial.pending || (this.initial.held && this.lastBarTime() === lastBefore), anchorBars);
  }

  reload(change: () => void): void {
    if (this.initial.held || !this.showsLatest()) return this.keepUnless(change, () => this.initial.held);
    const scale = this.host.scale();
    const position = this.scroll.position(scale);
    this.silently(() => {
      change();
      this.scroll.scrollTo(scale, position);
    });
  }

  rangeChanged(): LogicalRange | null | "own" {
    if (this.changing) return "own";
    const range = this.host.scale().getVisibleLogicalRange();
    this.initial.rangeChanged(range);
    return range;
  }

  hostResized(): void {
    this.initial.hostResized();
    if (this.waitingEnd !== null) this.host.afterNextPaint(() => this.showWaitingEnd());
  }

  dispose(): void {
    this.disposed = true;
    this.waitingEnd = null;
    this.initial.forget();
  }

  private keepUnless(change: () => void, holdsFit: () => boolean, anchorBars: readonly Bar[] = this.host.bars()): void {
    this.silently(() => {
      const scale = this.host.scale();
      const restoreTime = captureTimeRange(scale, this.host.period(), this.scroll, anchorBars);
      const userShift = this.scroll.unpaintedUserShift;
      change();
      if (!holdsFit()) return restoreTime();
      const drawn = scale.getVisibleLogicalRange();
      const lastPointIndex = drawn ? drawn.to - scale.scrollPosition() : null;
      const fitted = this.refitHeld();
      if (userShift !== 0 && fitted && lastPointIndex !== null) this.scroll.scrollTo(scale, fitted.to - lastPointIndex + userShift);
    });
  }

  private showWaitingEnd(): void {
    const endT = this.waitingEnd;
    const { width, height } = this.host.size();
    if (endT === null || this.disposed || width === 0 || height === 0) return;
    this.waitingEnd = null;
    this.shownEnd = endT;
    this.userSoughtPast = false;
    this.initial.fit(this.endingAt(endT));
    this.host.endShown();
  }

  private fitLatest(): LogicalRange | null {
    this.shownEnd = null;
    this.userSoughtPast = false;
    return this.initial.fit(this.fitInput(this.host.bars(), this.host.rightOffset()));
  }

  private refitHeld(): LogicalRange | null {
    if (!this.initial.held) return this.fitLatest();
    this.userSoughtPast = false;
    return this.initial.refit(this.shownEnd !== null ? this.endingAt(this.shownEnd) : this.fitInput(this.host.bars(), this.host.rightOffset()));
  }

  private endingAt(endT: UnixSeconds): FitInput {
    const bars = this.host.bars();
    const after = barIndexAfter(bars, endT);
    return after === -1
      ? this.fitInput(bars, this.host.rightOffset())
      : { ...this.fitInput(bars.slice(0, after), 0), flushRight: true };
  }

  private fitInput(bars: readonly Bar[], rightOffset: number): FitInput {
    return {
      bars,
      period: this.host.period(),
      visibleBars: this.host.visibleBars(),
      narrow: this.host.narrow(),
      rightOffset,
    };
  }

  private lastBarTime(): UnixSeconds | null {
    return this.host.bars().at(-1)?.t ?? null;
  }

  private showsLatest(): boolean {
    const scale = this.host.scale();
    const range = scale.getVisibleLogicalRange();
    const last = this.lastBarTime();
    const lastIndex = last === null ? null : scale.timeToIndex(toChartTime(last), false);
    return range !== null && lastIndex !== null && range.to >= lastIndex - 0.001;
  }
}
