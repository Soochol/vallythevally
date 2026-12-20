import type { IChartApi } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { isIntraday, toChartTime } from "../lib/time";
import type { AxisSizer } from "./axisSizer";
import type { History } from "./barFeed";
import { barAtRightEdge } from "./barJump";
import type { ChartTimeTravel, ChartTimeTravelLiveFocus } from "./chartTimeTravel";
import type { CellView, ReadyStatus } from "./chartTypes";
import type { ChartViewport } from "./chartViewport";
import type { CompareLayer } from "./compare";
import type { JumpableFeed } from "./jumpFeed";
import type { LegendScheduler } from "./legendScheduler";
import { findMatchedBarIndex, MatchedDayBandPrimitive, positionMatchedDayRange } from "./matchedDayBand";
import type { MainSeries } from "./series";
import type { ThemeTokens } from "./theme";

export interface ChartMatchedDayHost {
  readonly disposed: () => boolean;
  readonly chart: () => IChartApi;
  readonly view: () => CellView | null;
  readonly period: () => Period;
  readonly bars: () => readonly Bar[];
  readonly history: () => History | null;
  readonly ready: () => ReadyStatus | null;
  readonly feed: () => JumpableFeed;
  readonly viewport: () => ChartViewport;
  readonly timeTravel: () => ChartTimeTravel;
  readonly axisSizer: () => AxisSizer;
  readonly compare: () => CompareLayer;
  readonly legendScheduler: () => LegendScheduler;
  readonly notifyViewport: () => void;
  readonly onMatchedDay?: (day: KstDate | null) => void;
}

interface PendingMatchedDay {
  readonly symbol: SymbolCode;
  readonly day: KstDate;
  readonly token: number;
  readonly preservedSpan: number | null;
}

export class ChartMatchedDay implements ChartTimeTravelLiveFocus {
  private readonly band: MatchedDayBandPrimitive;
  private value: KstDate | null = null;
  private token = 0;
  private extending = false;
  private pending: PendingMatchedDay | null = null;
  private lastVisibleSpan: number | null = null;

  constructor(private readonly host: ChartMatchedDayHost, tokens: ThemeTokens) {
    this.band = new MatchedDayBandPrimitive(
      {
        bars: () => this.host.bars(),
        period: () => this.host.period(),
        timeScale: () => this.host.chart().timeScale(),
      },
      tokens,
    );
  }

  attach(series: MainSeries["api"]): void {
    series.attachPrimitive(this.band);
  }

  detach(series: MainSeries["api"]): void {
    series.detachPrimitive(this.band);
  }

  setTheme(tokens: ThemeTokens): void {
    this.band.setTheme(tokens);
  }

  refreshBandIfActive(): void {
    if (this.value !== null) this.band.refresh();
  }

  dispose(series: MainSeries["api"]): void {
    this.clearState();
    series.detachPrimitive(this.band);
  }

  matchedDay(): KstDate | null {
    return this.value;
  }

  visibleLastBarTime(): UnixSeconds | null {
    return barAtRightEdge(this.host.bars(), this.host.timeTravel().rightEdgeT())?.t ?? null;
  }

  captureVisibleSpan(): void {
    const span = this.liveVisibleSpan();
    if (span !== null) this.lastVisibleSpan = span;
  }

  clearState(): void {
    this.token += 1;
    this.pending = null;
    this.extending = false;
    this.setActive(null);
  }

  isExtending(): boolean {
    return this.extending;
  }

  hasPendingFocus(): boolean {
    const pending = this.pending;
    const view = this.host.view();
    return (
      pending !== null &&
      view !== null &&
      !isIntraday(view.period) &&
      pending.symbol === view.symbol &&
      pending.token === this.token
    );
  }

  onLiveBarsLoaded(): void {
    const pending = this.pending;
    this.pending = null;
    const view = this.host.view();
    if (!pending || !view || isIntraday(view.period) || pending.symbol !== view.symbol || pending.token !== this.token) {
      if (this.host.bars().length > 0) {
        const timeTravel = this.host.timeTravel();
        this.host.viewport().showLatest();
        timeTravel.commitReady(timeTravel.isPastView());
        timeTravel.renderBadge();
      }
      return;
    }
    void this.settle(pending.day, pending.token, pending.preservedSpan);
  }

  onJumpToPastDate(): void {
    this.clearState();
  }

  async focusMatchedDay(day: KstDate): Promise<void> {
    const view = this.host.view();
    if (this.host.disposed() || !view || isIntraday(view.period)) return;
    const preservedSpan = this.currentVisibleSpan();
    const feed = this.host.feed();
    const timeTravel = this.host.timeTravel();
    const wasFeedJump = feed.activeDate !== null;
    if (timeTravel.isPastView() || timeTravel.isCutoffBlockingRealtime() || feed.mode !== null) {
      timeTravel.endJumpMode();
    }
    const token = ++this.token;
    this.extending = false;
    this.setActive(day);
    const liveReady =
      !wasFeedJump &&
      this.host.ready() !== null &&
      this.host.bars().length > 0 &&
      !timeTravel.isPastView() &&
      feed.mode === null;
    if (!liveReady) {
      this.pending = { symbol: view.symbol, day, token, preservedSpan };
      return;
    }
    this.pending = null;
    await this.settle(day, token, preservedSpan);
  }

  clearMatchedDay(opts?: { returnToLatest?: boolean }): void {
    this.clearState();
    const bars = this.host.bars();
    if (!opts?.returnToLatest || this.host.disposed() || bars.length === 0) return;
    const scale = this.host.chart().timeScale();
    const cur = scale.getVisibleLogicalRange();
    const last = bars[bars.length - 1];
    const lastIdx = last ? scale.timeToIndex(toChartTime(last.t), false) : null;
    if (cur !== null && Number.isFinite(cur.from) && Number.isFinite(cur.to) && cur.to > cur.from && lastIdx !== null && Number.isFinite(lastIdx)) {
      const span = cur.to - cur.from;
      const to = lastIdx + this.host.axisSizer().rightOffset();
      this.lastVisibleSpan = span;
      this.host.viewport().showRange({ from: to - span, to });
    } else {
      this.host.viewport().showLatest();
    }
    this.host.compare().coverFrom(this.host.legendScheduler().leftT());
    this.host.timeTravel().updateHistoryEnd();
    this.host.notifyViewport();
    this.host.legendScheduler().scheduleFrame();
  }

  private setActive(day: KstDate | null): void {
    const changed = this.value !== day;
    this.value = day;
    this.band.setMatchedDay(day);
    if (changed) this.host.onMatchedDay?.(day);
  }

  private liveVisibleSpan(): number | null {
    const range = this.host.chart().timeScale().getVisibleLogicalRange();
    if (range !== null && Number.isFinite(range.from) && Number.isFinite(range.to) && range.to > range.from) {
      return range.to - range.from;
    }
    return null;
  }

  private currentVisibleSpan(): number | null {
    return this.liveVisibleSpan() ?? this.lastVisibleSpan;
  }

  private defaultVisibleSpan(): number {
    return this.host.view()?.settings.visibleBars ?? (this.host.axisSizer().narrow ? 90 : 130);
  }

  private applyPosition(day: KstDate, preservedSpan: number | null): boolean {
    const scale = this.host.chart().timeScale();
    const current = scale.getVisibleLogicalRange();
    const effectiveRange = preservedSpan !== null ? { from: 0, to: preservedSpan } : current;
    const range = positionMatchedDayRange({
      bars: this.host.bars(),
      matchedDay: day,
      period: this.host.period(),
      currentRange: effectiveRange,
      fallbackSpan: this.defaultVisibleSpan(),
      rightOffset: this.host.axisSizer().rightOffset(),
      timeToIndex: (time) => scale.timeToIndex(time, false),
    });
    if (!range) return false;
    this.lastVisibleSpan = range.to - range.from;
    this.host.viewport().showRange(range);
    return true;
  }

  private async settle(day: KstDate, token: number, preservedSpan: number | null): Promise<void> {
    const view = this.host.view();
    if (this.host.disposed() || token !== this.token || !view || isIntraday(view.period)) return;
    const period = view.period;
    const timeTravel = this.host.timeTravel();
    const history = this.host.history();
    if (findMatchedBarIndex(this.host.bars(), day, period) < 0 && history?.nextBefore !== null && history?.nextBefore !== undefined) {
      this.extending = true;
      try {
        await timeTravel.extendLiveOlderUntil((bars) => findMatchedBarIndex(bars, day, period) >= 0);
      } finally {
        if (token === this.token) this.extending = false;
      }
      const nextView = this.host.view();
      if (this.host.disposed() || token !== this.token || !nextView || isIntraday(nextView.period)) return;
    }
    const bars = this.host.bars();
    const positioned = this.applyPosition(day, preservedSpan);
    if (!positioned && this.host.ready() === null && bars.length > 0) {
      const span = preservedSpan ?? this.defaultVisibleSpan();
      const firstBar = bars[0]!;
      const firstLogical = this.host.chart().timeScale().timeToIndex(toChartTime(firstBar.t), false);
      if (firstLogical !== null && Number.isFinite(firstLogical)) {
        this.host.viewport().showRange({ from: firstLogical, to: firstLogical + span });
      } else {
        this.host.viewport().showLatest();
      }
    }
    if (this.host.ready() === null && bars.length > 0) {
      timeTravel.commitReady(false);
      timeTravel.renderBadge();
    } else if (positioned) {
      this.host.compare().coverFrom(this.host.legendScheduler().leftT());
      timeTravel.updateHistoryEnd();
      this.host.notifyViewport();
      this.host.legendScheduler().scheduleFrame();
    }
    this.band.refresh();
  }
}
