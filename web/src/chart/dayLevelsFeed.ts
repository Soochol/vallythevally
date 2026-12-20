import type { IChartApi, ISeriesApi, SeriesType, Time } from "lightweight-charts";
import type { Bar } from "../api/generated/Bar";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolDaySummary } from "../api/generated/SymbolDaySummary";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { Venue } from "../api/generated/Venue";
import { isIndexCode } from "../lib/symbol";
import { isIntraday, kstDay } from "../lib/time";
import type { FetchPage } from "./barFeed";
import type { CellView } from "./chartTypes";
import {
  anyDayLevelOn,
  buildRenderedDayLevels,
  EMPTY_DAY_LEVEL_PRICES,
  EMPTY_RENDERED_DAY_LEVELS,
  extractDayLevelPrices,
  foldIntradayBarIntoDayPrices,
  mergeTodayOhl,
  type DayLevelPrices,
} from "./dayLevels";
import { DayLevelsPrimitive } from "./dayLevelsPrimitive";
import type { ThemeTokens } from "./theme";

interface DailySnapshot {
  readonly bars: readonly Bar[];
  readonly current: Bar | null;
}

class ActiveFetchSlot<T> {
  private entry: { readonly key: string; readonly value: T } | null = null;
  private inFlight: { readonly key: string; readonly controller: AbortController } | null = null;

  get(key: string): T | undefined {
    return this.entry !== null && this.entry.key === key ? this.entry.value : undefined;
  }

  has(key: string): boolean {
    return this.entry !== null && this.entry.key === key;
  }

  ensure(
    key: string,
    load: (signal: AbortSignal) => Promise<T>,
    onResolved: () => void,
    isDisposed: () => boolean,
  ): void {
    if (this.entry !== null && this.entry.key === key) {
      if (this.inFlight !== null && this.inFlight.key !== key) {
        this.inFlight.controller.abort();
        this.inFlight = null;
      }
      return;
    }
    if (this.entry !== null && this.entry.key !== key) {
      this.entry = null;
    }
    if (this.inFlight?.key === key) return;
    this.inFlight?.controller.abort();
    const controller = new AbortController();
    const flight = { key, controller };
    this.inFlight = flight;
    void load(controller.signal).then(
      (value) => {
        if (isDisposed() || controller.signal.aborted) return;
        if (this.inFlight === flight) this.inFlight = null;
        this.entry = { key, value };
        onResolved();
      },
      () => {
        if (this.inFlight === flight) this.inFlight = null;
      },
    );
  }

  abortIfMismatch(key: string | null): void {
    if (this.inFlight !== null && (key === null || this.inFlight.key !== key)) {
      this.inFlight.controller.abort();
      this.inFlight = null;
    }
  }

  clear(): void {
    this.abortIfMismatch(null);
    this.entry = null;
  }
}

export interface DayLevelsFeedDeps {
  readonly chart: IChartApi;
  readonly el: HTMLElement;
  readonly fetchPage: FetchPage;
  readonly fetchDaySummary: (code: SymbolCode, venue: Venue, signal?: AbortSignal) => Promise<SymbolDaySummary>;
  readonly now: () => UnixSeconds;
  readonly regularDailyActive: (view: CellView) => boolean;
  readonly suppressed: () => boolean;
  readonly tokens: ThemeTokens;
}

interface ActiveTarget {
  readonly view: CellView;
  readonly todayDay: number;
  readonly isIndex: boolean;
  readonly regularHours: boolean;
  readonly dailyIsKrxRegular: boolean;
  readonly dailyKey: string;
  readonly baseKey: string;
  readonly needBase: boolean;
}

const DAILY_LIMIT = 5;

function fitSignature(fitToScale: boolean, prices: readonly number[]): string {
  if (!fitToScale || prices.length === 0) return "";
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const price of prices) {
    if (price < min) min = price;
    if (price > max) max = price;
  }
  return `${min}:${max}`;
}

export class DayLevelsFeed {
  private readonly chart: IChartApi;
  private readonly fetchPage: FetchPage;
  private readonly fetchDaySummary: DayLevelsFeedDeps["fetchDaySummary"];
  private readonly now: () => UnixSeconds;
  private readonly regularDailyActive: (view: CellView) => boolean;
  private readonly suppressed: () => boolean;
  private readonly primitive: DayLevelsPrimitive;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private tokens: ThemeTokens;
  private view: CellView | null = null;
  private readonly dailySlot = new ActiveFetchSlot<DailySnapshot>();
  private readonly baseSlot = new ActiveFetchSlot<number | null>();
  private activeFolded: { readonly key: string; prices: DayLevelPrices } | null = null;
  private lastFitSignature = "";
  private disposed = false;

  constructor(deps: DayLevelsFeedDeps) {
    this.chart = deps.chart;
    this.fetchPage = deps.fetchPage;
    this.fetchDaySummary = deps.fetchDaySummary;
    this.now = deps.now;
    this.regularDailyActive = deps.regularDailyActive;
    this.suppressed = deps.suppressed;
    this.tokens = deps.tokens;
    this.primitive = new DayLevelsPrimitive(deps.el);
  }

  reattach(series: ISeriesApi<SeriesType, Time>): void {
    if (this.disposed || this.series === series) return;
    if (this.series !== null) {
      this.series.detachPrimitive(this.primitive);
    }
    this.series = series;
    series.attachPrimitive(this.primitive);
    this.render();
  }

  sync(view: CellView | null, tokens: ThemeTokens): void {
    if (this.disposed) return;
    this.view = view;
    this.tokens = tokens;
    const target = this.activeTarget();
    if (target === null) {
      this.dailySlot.clear();
      this.baseSlot.abortIfMismatch(null);
      this.activeFolded = null;
      this.applyEmpty();
      return;
    }
    this.ensureTargetData(target);
    this.render();
  }

  noteIntradayBar(bar: Bar): void {
    if (this.disposed) return;
    const target = this.activeTarget();
    if (target === null) return;
    if (!this.dailySlot.has(target.dailyKey) || (target.needBase && !this.baseSlot.has(target.baseKey))) {
      this.ensureTargetData(target);
    }
    const existing = this.activeFolded?.key === target.dailyKey ? this.activeFolded.prices : EMPTY_DAY_LEVEL_PRICES;
    const next = foldIntradayBarIntoDayPrices(existing, bar, target.todayDay);
    if (next === existing && this.activeFolded?.key === target.dailyKey) return;
    this.activeFolded = { key: target.dailyKey, prices: next };
    this.render();
  }

  setTheme(tokens: ThemeTokens): void {
    if (this.disposed) return;
    this.tokens = tokens;
    this.render();
  }

  reload(): void {
    if (this.disposed) return;
    this.dailySlot.clear();
    this.baseSlot.clear();
    this.activeFolded = null;
    this.sync(this.view, this.tokens);
  }

  dispose(): void {
    this.disposed = true;
    this.dailySlot.clear();
    this.baseSlot.clear();
    this.activeFolded = null;
    this.primitive.clear();
    if (this.series !== null) {
      this.series.detachPrimitive(this.primitive);
      this.series = null;
    }
  }

  private activeTarget(): ActiveTarget | null {
    const view = this.view;
    if (
      view === null
      || this.suppressed()
      || !isIntraday(view.period)
      || !anyDayLevelOn(view.settings.dayLevels)
    ) {
      return null;
    }
    const todayDay = kstDay(this.now());
    const isIndex = isIndexCode(view.symbol);
    const regularHours = this.regularDailyActive(view);
    const dailyIsKrxRegular = !isIndex && (view.venue === "krx" || regularHours);
    return {
      view,
      todayDay,
      isIndex,
      regularHours,
      dailyIsKrxRegular,
      dailyKey: `${view.symbol}|${view.venue ?? "idx"}|${regularHours ? "R" : "A"}|${todayDay}`,
      baseKey: `${view.symbol}|${todayDay}`,
      needBase: !isIndex && view.settings.dayLevels.lines.prevBase.on,
    };
  }

  private ensureTargetData(target: ActiveTarget): void {
    if (this.activeFolded !== null && this.activeFolded.key !== target.dailyKey) {
      this.activeFolded = null;
    }
    this.dailySlot.ensure(
      target.dailyKey,
      async (signal) => {
        const page = await this.fetchPage(
          {
            symbol: target.view.symbol,
            venue: target.view.venue,
            period: "D",
            limit: DAILY_LIMIT,
            ...(target.regularHours ? { regularHours: true } : {}),
          },
          signal,
        );
        return { bars: page.bars, current: page.current };
      },
      () => this.render(),
      () => this.disposed,
    );
    if (!target.needBase) {
      this.baseSlot.abortIfMismatch(null);
      return;
    }
    this.baseSlot.ensure(
      target.baseKey,
      async (signal) => {
        const summary = await this.fetchDaySummary(target.view.symbol, "combined", signal);
        return summary.previousClose ?? null;
      },
      () => this.render(),
      () => this.disposed,
    );
  }

  private currentPrices(target: ActiveTarget): DayLevelPrices {
    const daily = this.dailySlot.get(target.dailyKey);
    const basePrice = this.baseSlot.get(target.baseKey) ?? null;
    const extracted = daily !== undefined
      ? extractDayLevelPrices(daily, {
          todayDay: target.todayDay,
          basePrice,
          isIndex: target.isIndex,
          dailyIsKrxRegular: target.dailyIsKrxRegular,
        })
      : {
          ...EMPTY_DAY_LEVEL_PRICES,
          prevBase: !target.isIndex && basePrice !== null && Number.isFinite(basePrice) && basePrice > 0 ? basePrice : null,
        };
    const folded = this.activeFolded?.key === target.dailyKey ? this.activeFolded.prices : undefined;
    return folded === undefined ? extracted : mergeTodayOhl(extracted, folded);
  }

  private render(): void {
    const target = this.activeTarget();
    if (target === null) {
      this.applyEmpty();
      return;
    }
    const { dayLevels } = target.view.settings;
    const prices = this.currentPrices(target);
    const rendered = buildRenderedDayLevels(dayLevels, prices, this.tokens);
    this.primitive.setState({
      rendered,
      showAxisLabels: dayLevels.showAxisLabels,
      fitToScale: dayLevels.fitToScale,
      isIndex: target.isIndex,
      tokens: this.tokens,
    });
    this.syncAutoscale(fitSignature(dayLevels.fitToScale, rendered.lines.map((line) => line.price)));
  }

  private applyEmpty(): void {
    this.primitive.setState({
      rendered: EMPTY_RENDERED_DAY_LEVELS,
      showAxisLabels: false,
      fitToScale: false,
      isIndex: false,
      tokens: this.tokens,
    });
    this.syncAutoscale("");
  }

  private syncAutoscale(nextSignature: string): void {
    if (nextSignature === this.lastFitSignature) return;
    this.lastFitSignature = nextSignature;
    const scale = this.chart.priceScale("right");
    if (scale.options().autoScale) {
      scale.applyOptions({ autoScale: true });
    }
  }
}
