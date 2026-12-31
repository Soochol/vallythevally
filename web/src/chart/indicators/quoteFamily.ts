import type { ISeriesApi, SeriesType, Time } from "lightweight-charts";
import type { Bar } from "../../api/generated/Bar";
import type { FreshWallsPage } from "../../api/generated/FreshWallsPage";
import type { Period } from "../../api/generated/Period";
import type { QuoteDepthPage } from "../../api/generated/QuoteDepthPage";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { QuoteTotalPoint } from "../../api/generated/QuoteTotalPoint";
import type { QuoteTotalsPage } from "../../api/generated/QuoteTotalsPage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { fetchFreshWalls } from "../../api/freshWalls";
import { kstYyyymmdd } from "../../api/microEvents";
import { fetchQuoteDepth, fetchQuoteTotals } from "../quotes/quoteMinutes";
import type { FeedRequest } from "../../feed/marketSocket";
import type { ScreenFeedEvent } from "../../feed/lossGate";
import { formatPrice, formatVolume } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import type { ShownVenue } from "../../lib/venue";
import { useServerModeStore } from "../../api/serverMode";
import { marketSocket } from "../../stores/realtime";
import { visitorRealtimeClosed } from "../../stores/visitorGate";
import { TrackedValues } from "../legendShapes";
import { QuoteFeed, type QuoteKey, type QuoteRange, type QuoteState, type QuoteView } from "../quotes/feed";
import { FreshWallFeed, type FreshWallFeedState } from "../quotes/freshWallFeed";
import {
  absorbMinutes,
  FreshWallOverlay,
  type FreshWallBand,
  type FreshWallLayer,
  formatWallSummary,
  projectBandsAtCursor,
  wallBarSpan,
} from "../quotes/freshWalls";
import { QuoteDepthHeatmap, type QuoteDepthLayer } from "../quotes/heatmap";
import type { IndicatorConfig } from "../settings";
import { resolvePartColor, signedTokens, type ThemeTokens } from "../theme";
import { isIntraday } from "../../lib/time";
import { alertsOn } from "./alertJudge";
import { FRESH_WALL_WINDOW_MAX, isFreshWall, isQuoteDepth, isQuoteRatio, isQuoteTotals, specName, usesQuoteTotalsFeed, type QuoteTotalsSpec } from "./kinds";
import type { IndicatorRow, LegendValue, PriceLegendValues } from "./layer";
import { type QuoteMaterial, usesFamily } from "./materials";
import { avgTurnoverPerMinAt, formatNetQuoteTotal, formatQuoteTotalValue, netQuoteTotal, quoteTotalValue, formatQuoteRatio, periodMinutes, readQuoteRatio, type QuoteRatioReading } from "./quoteTotals";

export interface QuoteTarget {
  readonly symbol: SymbolCode;
  readonly venue: ShownVenue | null;
  readonly period: Period;
}

export interface QuoteFamilyDeps {
  readonly fetchQuoteTotals?: (key: QuoteKey, range: QuoteRange, signal: AbortSignal) => Promise<QuoteTotalsPage>;
  readonly fetchQuoteDepth?: (key: QuoteKey, range: QuoteRange, signal: AbortSignal) => Promise<QuoteDepthPage>;
  readonly fetchFreshWalls?: (symbol: SymbolCode, date: string, windowMin: number, signal: AbortSignal) => Promise<FreshWallsPage>;
  readonly subscribeFeed?: (request: FeedRequest, handler: (m: ScreenFeedEvent) => void) => () => void;
  readonly now?: () => UnixSeconds;
}

export interface QuoteFamilyHost {
  bars(): readonly Bar[];
  tokens(): ThemeTokens;
  configs(): readonly IndicatorConfig[];
  period?(): Period;
  onTotalsChanged(view: QuoteView<QuoteTotalPoint> | null, from: UnixSeconds | null): void;
  onDepthChanged(): void;
}

interface DepthLegend {
  asks: TrackedValues;
  bids: TrackedValues;
  dirty: boolean;
  lastT: UnixSeconds | null;
}

const QUOTE_STATE_TEXT: Readonly<Partial<Record<QuoteState, string>>> = {
  disabled: "자료 폴더 미설정",
  notCollected: "자료를 받지 않는 종목",
  failed: "호가 자료 조회 실패",
};

export function quoteStateMessage(state: QuoteState): string | null {
  return QUOTE_STATE_TEXT[state] ?? null;
}

const QUOTE_VALUE: Record<QuoteMaterial, (point: QuoteTotalPoint) => number> = {
  ask_total: (point) => point.ask,
  bid_total: (point) => point.bid,
  ask_total_won: (point) => point.askWon,
  bid_total_won: (point) => point.bidWon,
};

const LOGIN_NEEDED_TEXT = "로그인 필요";

const loginNeededRow = (config: IndicatorConfig, color: string, noticeColor: string): IndicatorRow =>
  ({ id: config.id, name: specName(config.spec), color, values: [{ text: LOGIN_NEEDED_TEXT, color: noticeColor }], state: "ok", panel: null });

const FRESH_WALL_STATE_TEXT: Readonly<Partial<Record<FreshWallFeedState, string>>> = {
  empty: "자료 없음",
  failed: "호가 벽 조회 실패",
};

export function freshWallStateMessage(state: FreshWallFeedState): string | null {
  return FRESH_WALL_STATE_TEXT[state] ?? null;
}

function freshWallFeedKey(symbol: SymbolCode, windowMin: number): string {
  return `${symbol}|${windowMin}`;
}

function quoteRatioLegendValue(reading: QuoteRatioReading, askColor: string, bidColor: string, noticeColor: string): LegendValue | null {
  switch (reading.kind) {
    case "value":
      return { text: formatQuoteRatio(reading.ratio), color: reading.ratio >= 1 ? askColor : bidColor };
    case "noBid":
      return { text: "매수 잔량 없음", color: noticeColor };
    case "noAsk":
      return { text: "매도 잔량 없음", color: noticeColor };
    case "empty":
      return null;
  }
}

function netTotalsLegend({ unit, showRatio }: QuoteTotalsSpec, pt: QuoteTotalPoint, tokens: ThemeTokens): LegendValue[] {
  const net = netQuoteTotal(unit, pt);
  const values: LegendValue[] = [{ text: formatNetQuoteTotal(unit, net), color: net === 0 ? tokens.text2 : net > 0 ? tokens.down : tokens.up }];
  const ratio = showRatio ? quoteRatioLegendValue(readQuoteRatio(pt), tokens.down, tokens.up, tokens.text2) : null;
  if (ratio !== null) values.push({ text: "호가비", color: tokens.text2 }, ratio);
  return values;
}

function splitTotalsLegend({ unit, showAsk, showBid }: QuoteTotalsSpec, pt: QuoteTotalPoint, tokens: ThemeTokens): LegendValue[] {
  const values: LegendValue[] = [];
  if (showAsk) values.push({ text: "매도", color: tokens.text2 }, { text: formatQuoteTotalValue(unit, quoteTotalValue(unit, "ask", pt)), color: tokens.down });
  if (showBid) values.push({ text: "매수", color: tokens.text2 }, { text: formatQuoteTotalValue(unit, quoteTotalValue(unit, "bid", pt)), color: tokens.up });
  return values;
}

function thickestLevel(levels: readonly (readonly [number, number])[]): readonly [number, number] | null {
  let best: readonly [number, number] | null = null;
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i]!;
    if (level[1] > 0 && (best === null || level[1] > best[1])) best = level;
  }
  return best;
}

function formatDepthLevel(level: readonly [number, number] | null): string {
  return level ? `${formatPrice(level[0], false)} ${formatVolume(level[1])}` : "—";
}

function periodSeconds(period: Period): number {
  return periodMinutes(period) * 60;
}

const defaultNowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

export class QuoteIndicatorController {
  private readonly totalsFeed: QuoteFeed<QuoteTotalPoint>;
  private readonly depthFeeds = new Map<string, QuoteFeed<QuoteDepthPoint>>();
  private readonly fetchDepth: (key: QuoteKey, range: QuoteRange, signal: AbortSignal) => Promise<QuoteDepthPage>;
  private readonly subscribeMicroFeed: (request: FeedRequest, handler: (m: ScreenFeedEvent) => void) => () => void;
  private readonly now: () => UnixSeconds;
  private readonly heatmap: QuoteDepthHeatmap;
  private readonly wallOverlay: FreshWallOverlay;
  private readonly loadFreshWalls: (symbol: SymbolCode, date: string, windowMin: number, signal: AbortSignal) => Promise<FreshWallsPage>;
  private readonly wallFeeds = new Map<string, FreshWallFeed>();
  private readonly depthLegends = new Map<string, DepthLegend>();
  private mainSeries: ISeriesApi<SeriesType, Time> | null = null;
  private target: QuoteTarget | null = null;
  private totalsOverride: QuoteView<QuoteTotalPoint> | null | undefined = undefined;
  private depthOverrides: ReadonlyMap<string, QuoteView<QuoteDepthPoint>> | null = null;
  private totalsActive = false;
  private active = true;
  private replayCursorMs: number | null = null;
  private disposed = false;
  private readonly stopAccessWatch: () => void;

  setActive(active: boolean): void {
    if (this.disposed || this.active === active) return;
    this.active = active;
    this.syncTotalsPause();
    for (const feed of this.depthFeeds.values()) feed.setPaused(!active);
    for (const feed of this.wallFeeds.values()) feed.setActive(active);
    if (!active) return;
    for (const feed of this.wallFeeds.values()) feed.cover(this.host.bars());
    this.wallOverlay.redraw();
  }

  private alertReadsQuotes(): boolean {
    return this.host.configs().some((c) => alertsOn(c) && usesFamily(c.spec, "quote"));
  }

  private syncTotalsPause(): void {
    this.totalsFeed.setPaused(!this.active && !this.alertReadsQuotes());
  }

  setReplayCursor(cursorMs: number | null): void {
    if (this.disposed || this.replayCursorMs === cursorMs) return;
    this.replayCursorMs = cursorMs;
    const liveEnabled = cursorMs === null;
    for (const feed of this.wallFeeds.values()) feed.setLiveEnabled(liveEnabled);
    if (this.wallFeeds.size > 0) {
      this.wallOverlay.redraw();
      this.host.onDepthChanged();
    }
  }

  constructor(private readonly host: QuoteFamilyHost, deps: QuoteFamilyDeps = {}) {
    this.now = deps.now ?? defaultNowSeconds;
    this.fetchDepth = deps.fetchQuoteDepth ?? fetchQuoteDepth;
    this.loadFreshWalls = deps.fetchFreshWalls ?? fetchFreshWalls;
    this.subscribeMicroFeed = deps.subscribeFeed ?? ((request, handler) => marketSocket.subscribeFeed(request, handler));
    this.totalsFeed = new QuoteFeed<QuoteTotalPoint>({
      fetch: deps.fetchQuoteTotals ?? fetchQuoteTotals,
      changed: (from) => {
        if (this.disposed) return;
        this.totalsOverride = undefined;
        this.host.onTotalsChanged(this.totalsActive ? this.totalsFeed : null, from);
      },
      now: this.now,
      keepsTailWhileHidden: () => this.alertReadsQuotes(),
    });
    this.heatmap = new QuoteDepthHeatmap({
      bars: () => this.host.bars(),
      tokens: () => this.host.tokens(),
      layers: () => this.depthLayers(),
    });
    this.wallOverlay = new FreshWallOverlay({
      bars: () => this.host.bars(),
      tokens: () => this.host.tokens(),
      period: () => this.host.period?.() ?? this.target?.period ?? "1m",
      layers: () => this.freshWallLayers(),
    });
    this.stopAccessWatch = useServerModeStore.subscribe((state, previous) => {
      if (state.visitorAccess === previous.visitorAccess) return;
      this.syncFeeds();
      this.markDepthLegendsDirty();
      this.host.onDepthChanged();
    });
  }

  attachMainSeries(series: ISeriesApi<SeriesType, Time>): void {
    if (this.mainSeries === series) return;
    if (this.mainSeries !== null) {
      this.mainSeries.detachPrimitive(this.heatmap);
      this.mainSeries.detachPrimitive(this.wallOverlay);
    }
    this.mainSeries = series;
    series.attachPrimitive(this.heatmap);
    series.attachPrimitive(this.wallOverlay);
  }

  detachMainSeries(series: ISeriesApi<SeriesType, Time>): void {
    if (this.mainSeries === series) this.mainSeries = null;
    series.detachPrimitive(this.heatmap);
    series.detachPrimitive(this.wallOverlay);
  }

  setTarget(target: QuoteTarget | null, sync = true): void {
    this.target = target;
    if (sync) this.syncFeeds();
  }

  syncFeeds(): void {
    const target = this.target;
    const configs = this.host.configs();
    const eligible = target !== null && target.venue !== null && !isIndexCode(target.symbol) && isIntraday(target.period);

    const totalsWanted = eligible && configs.some((c) => (usesQuoteTotalsFeed(c.spec) || usesFamily(c.spec, "quote")) && c.visible);
    this.totalsActive = totalsWanted;
    this.syncTotalsPause();
    if (!totalsWanted) {
      this.totalsFeed.open(null);
      if (this.totalsOverride === undefined) this.host.onTotalsChanged(null, null);
    } else {
      this.totalsOverride = undefined;
      this.totalsFeed.open({ symbol: target.symbol, venue: target.venue!, period: target.period });
      this.host.onTotalsChanged(this.totalsFeed, null);
    }

    const bookOpen = eligible && !visitorRealtimeClosed();
    const activeDepth = bookOpen ? configs.filter((c) => isQuoteDepth(c.spec) && c.visible) : [];
    const activeIds = new Set(activeDepth.map((c) => c.id));
    for (const [id, feed] of this.depthFeeds) {
      if (activeIds.has(id)) continue;
      feed.dispose();
      this.depthFeeds.delete(id);
    }
    for (const config of activeDepth) {
      if (!isQuoteDepth(config.spec)) continue;
      let feed = this.depthFeeds.get(config.id);
      if (!feed) {
        feed = new QuoteFeed<QuoteDepthPoint>({
          fetch: this.fetchDepth,
          changed: () => {
            if (this.disposed) return;
            this.depthOverrides = null;
            this.markDepthLegendsDirty();
            this.heatmap.redraw();
            this.host.onDepthChanged();
          },
          now: this.now,
        });
        feed.setPaused(!this.active);
        this.depthFeeds.set(config.id, feed);
      }
      this.depthOverrides = null;
      feed.open({ symbol: target!.symbol, venue: target!.venue!, period: target!.period, variant: config.spec.source });
    }
    this.syncWallFeeds(bookOpen ? configs.filter((c) => isFreshWall(c.spec) && c.visible) : []);
    this.cover(this.host.bars());
    this.heatmap.redraw();
    this.wallOverlay.redraw();
  }

  private syncWallFeeds(active: readonly IndicatorConfig[]): void {
    const target = this.target;
    const wanted = new Set<string>();
    for (const config of active) {
      if (!isFreshWall(config.spec) || target === null) continue;
      const windowMin = Math.min(FRESH_WALL_WINDOW_MAX, Math.max(1, Math.round(config.spec.windowMin)));
      const key = freshWallFeedKey(target.symbol, windowMin);
      wanted.add(key);
      if (this.wallFeeds.has(key)) continue;
      const feed = new FreshWallFeed(target.symbol, target.venue, windowMin, {
        fetch: this.loadFreshWalls,
        subscribe: this.subscribeMicroFeed,
        now: this.now,
        changed: () => {
          if (this.disposed) return;
          this.wallOverlay.redraw();
          this.host.onDepthChanged();
        },
      });
      feed.setActive(this.active);
      feed.setLiveEnabled(this.replayCursorMs === null);
      this.wallFeeds.set(key, feed);
    }
    for (const [key, feed] of this.wallFeeds) {
      if (wanted.has(key)) continue;
      feed.dispose();
      this.wallFeeds.delete(key);
    }
  }

  private wallFeedFor(config: IndicatorConfig): FreshWallFeed | undefined {
    if (!isFreshWall(config.spec) || this.target === null) return undefined;
    const windowMin = Math.min(FRESH_WALL_WINDOW_MAX, Math.max(1, Math.round(config.spec.windowMin)));
    return this.wallFeeds.get(freshWallFeedKey(this.target.symbol, windowMin));
  }

  freshWallState(config: IndicatorConfig): FreshWallFeedState {
    return this.wallFeedFor(config)?.state ?? "loading";
  }

  freshWallRow(config: IndicatorConfig, time: UnixSeconds | null, tokens: ThemeTokens): IndicatorRow {
    const name = specName(config.spec);
    if (!isFreshWall(config.spec)) return { id: config.id, name, color: tokens.down, values: [], state: "hidden", panel: null };
    const spec = config.spec;
    const askColor = resolvePartColor(config, "ask", tokens);
    const bidColor = resolvePartColor(config, "bid", tokens);
    const color = spec.showAsk ? askColor : bidColor;
    if (!config.visible) return { id: config.id, name, color, values: [], state: "hidden", panel: null };
    if (visitorRealtimeClosed()) return loginNeededRow(config, color, tokens.text2);
    const feed = this.wallFeedFor(config);
    const hoverDate = time !== null ? kstYyyymmdd(time * 1000) : null;
    const state = !feed ? "loading" : hoverDate !== null ? feed.stateForDate(hoverDate) : feed.state;
    if (state === "loading") return { id: config.id, name, color, values: [], state: "pending", panel: null };
    const statusText = freshWallStateMessage(state);
    if (statusText !== null || !feed) return { id: config.id, name, color, values: [{ text: statusText ?? "—", color: tokens.text2 }], state: "ok", panel: null };
    const isSingleVenue = this.target !== null && this.target.venue !== null && this.target.venue !== "combined";
    if (time === null) {
      const values: LegendValue[] = [{ text: "—", color }];
      if (isSingleVenue) values.push({ text: "통합호가 기준", color: tokens.text2 });
      return { id: config.id, name, color, values, state: "ok", panel: null };
    }
    const span = this.target ? periodSeconds(this.target.period) : 60;
    const live = feed.book.liveAt(time * 1000, (time + span) * 1000, this.replayCursorMs).filter((band) => (band.side === "ask" ? spec.showAsk : spec.showBid));
    const values: LegendValue[] = [];
    for (const side of ["ask", "bid"] as const) {
      const biggest = live.filter((band) => band.side === side).reduce<FreshWallBand | null>((best, band) => (best === null || band.peakQty > best.peakQty ? band : best), null);
      if (biggest) values.push({ text: formatWallSummary(biggest, this.wallMinutes(biggest)), color: side === "ask" ? askColor : bidColor });
    }
    if (values.length === 0) values.push({ text: "—", color });
    if (isSingleVenue) values.push({ text: "통합호가 기준", color: tokens.text2 });
    const windowMs = feed.windowMsOn(hoverDate!);
    if (windowMs !== null && windowMs !== feed.windowMin * 60_000) values.push({ text: `이 날은 ${Math.round(windowMs / 60_000)}분 기준`, color: tokens.text2 });
    return { id: config.id, name, color, values, state: "ok", panel: null };
  }

  private wallMinutes(band: FreshWallBand): number | null {
    const bars = this.host.bars();
    const period = this.host.period?.() ?? this.target?.period ?? "1m";
    const span = wallBarSpan(bars, band, period);
    if (!span) return null;
    return absorbMinutes(band, avgTurnoverPerMinAt(bars, span.start, period));
  }

  private freshWallLayers(): FreshWallLayer[] {
    const out: FreshWallLayer[] = [];
    for (const config of this.host.configs()) {
      if (!config.visible || !isFreshWall(config.spec)) continue;
      const feed = this.wallFeedFor(config);
      if (feed) out.push({ spec: config.spec, style: config.style, bands: projectBandsAtCursor(feed.book.bands(), this.replayCursorMs) });
    }
    return out;
  }

  cover(bars: readonly Bar[]): void {
    const first = bars[0];
    const last = bars[bars.length - 1];
    if (!first || !last) return;
    if (this.totalsActive) this.totalsFeed.cover(first.t, last.t);
    for (const feed of this.depthFeeds.values()) feed.cover(first.t, last.t);
    if (this.active && this.wallFeeds.size > 0) {
      for (const feed of this.wallFeeds.values()) feed.cover(bars);
      this.wallOverlay.redraw();
    }
  }

  redrawWalls(): void {
    if (this.wallFeeds.size > 0) this.wallOverlay.redraw();
  }

  redrawHeatmap(): void {
    this.heatmap.redraw();
    this.wallOverlay.redraw();
  }

  setTotalsOverride(view: QuoteView<QuoteTotalPoint> | null): void {
    this.totalsOverride = view;
  }

  setDepthOverrides(views: ReadonlyMap<string, QuoteView<QuoteDepthPoint>>): void {
    this.depthOverrides = views;
    this.markDepthLegendsDirty();
    this.heatmap.redraw();
  }

  totalsView(): QuoteView<QuoteTotalPoint> | null {
    if (this.totalsOverride !== undefined) return this.totalsOverride;
    return this.totalsActive ? this.totalsFeed : null;
  }

  material(name: QuoteMaterial, bars: readonly Bar[]): Float64Array {
    const view = this.totalsView();
    const read = QUOTE_VALUE[name];
    return Float64Array.from(bars, (bar) => {
      const point = view?.at(bar.t);
      return point ? read(point) : Number.NaN;
    });
  }

  depthView(id: string): QuoteView<QuoteDepthPoint> | undefined {
    if (this.depthOverrides !== null) return this.depthOverrides.get(id);
    return this.depthFeeds.get(id);
  }

  totalsRow(
    config: IndicatorConfig,
    time: UnixSeconds | null,
    tokens: ThemeTokens,
    panel: IndicatorRow["panel"],
  ): IndicatorRow {
    const side = signedTokens(tokens, config.style.sign);
    if (!config.visible || !isQuoteTotals(config.spec)) return { id: config.id, name: specName(config.spec), color: side.down, values: [], state: "hidden", panel };
    const view = this.totalsView();
    const pt = time !== null && view ? view.at(time) : undefined;
    const qState = view?.state ?? "loading";
    if (qState === "loading" && !pt) return { id: config.id, name: specName(config.spec), color: side.down, values: [], state: "pending", panel };
    const statusText = quoteStateMessage(qState);
    let values: LegendValue[];
    if (statusText !== null) {
      values = [{ text: statusText, color: side.text2 }];
    } else if (pt) {
      values = config.spec.view !== "split" ? netTotalsLegend(config.spec, pt, side) : splitTotalsLegend(config.spec, pt, side);
    } else {
      values = [{ text: "—", color: side.text2 }];
    }
    return { id: config.id, name: specName(config.spec), color: side.down, values, state: "ok", panel };
  }

  ratioRow(
    config: IndicatorConfig,
    time: UnixSeconds | null,
    tokens: ThemeTokens,
    panel: IndicatorRow["panel"],
  ): IndicatorRow {
    const askColor = resolvePartColor(config, "ask", tokens);
    const bidColor = resolvePartColor(config, "bid", tokens);
    if (!config.visible || !isQuoteRatio(config.spec)) {
      return { id: config.id, name: specName(config.spec), color: askColor, values: [], state: "hidden", panel };
    }
    const view = this.totalsView();
    const pt = time !== null && view ? view.at(time) : undefined;
    const qState = view?.state ?? "loading";
    if (qState === "loading" && !pt) {
      return { id: config.id, name: specName(config.spec), color: askColor, values: [], state: "pending", panel };
    }
    const statusText = quoteStateMessage(qState);
    if (statusText !== null) {
      return { id: config.id, name: specName(config.spec), color: askColor, values: [{ text: statusText, color: tokens.text2 }], state: "ok", panel };
    }
    const reading = readQuoteRatio(pt);
    const value = quoteRatioLegendValue(reading, askColor, bidColor, tokens.text2);
    const bidLeads = reading.kind === "noAsk" || (reading.kind === "value" && reading.ratio < 1);
    return { id: config.id, name: specName(config.spec), color: bidLeads ? bidColor : askColor, values: value === null ? [] : [value], state: "ok", panel };
  }

  depthRow(config: IndicatorConfig, time: UnixSeconds | null, tokens: ThemeTokens): IndicatorRow {
    if (!isQuoteDepth(config.spec)) {
      return { id: config.id, name: specName(config.spec), color: tokens.down, values: [], state: "hidden", panel: null };
    }
    const askColor = resolvePartColor(config, "ask", tokens);
    const bidColor = resolvePartColor(config, "bid", tokens);
    if (!config.visible) return { id: config.id, name: specName(config.spec), color: askColor, values: [], state: "hidden", panel: null };
    if (visitorRealtimeClosed()) return loginNeededRow(config, askColor, tokens.text2);
    const view = this.depthView(config.id);
    const pt = time !== null && view ? view.at(time) : undefined;
    const qState = view?.state ?? "loading";
    if (qState === "loading" && !pt) return { id: config.id, name: specName(config.spec), color: askColor, values: [], state: "pending", panel: null };
    const statusText = quoteStateMessage(qState);
    const values: LegendValue[] = statusText !== null
      ? [{ text: statusText, color: tokens.text2 }]
      : pt
        ? [{ text: formatDepthLevel(thickestLevel(pt.asks)), color: askColor }, { text: formatDepthLevel(thickestLevel(pt.bids)), color: bidColor }]
        : [{ text: "—", color: askColor }, { text: "—", color: bidColor }];
    return { id: config.id, name: specName(config.spec), color: askColor, values, state: "ok", panel: null };
  }

  depthPriceLegend(config: IndicatorConfig, display: readonly Bar[]): PriceLegendValues {
    if (!config.visible) return { id: config.id, slots: [] };
    if (visitorRealtimeClosed()) return { id: config.id, slots: [[LOGIN_NEEDED_TEXT]] };
    const view = this.depthView(config.id);
    const qState = view?.state ?? "loading";
    const statusText = quoteStateMessage(qState);
    if (statusText !== null) return { id: config.id, slots: [[statusText]] };
    if (qState === "loading") return { id: config.id, slots: [] };
    const legend = this.depthLegend(config.id);
    if (legend.dirty) this.rebuildDepthLegend(legend, view, display);
    return { id: config.id, slots: [legend.asks.values, legend.bids.values] };
  }

  markDepthLegendsDirty(): void {
    for (const legend of this.depthLegends.values()) legend.dirty = true;
  }

  clearDepthLegends(): void {
    for (const legend of this.depthLegends.values()) {
      legend.asks.clear();
      legend.bids.clear();
      legend.lastT = null;
      legend.dirty = true;
    }
  }

  removeDepthLegend(id: string): void {
    this.depthLegends.delete(id);
  }

  advanceDepthLegends(configs: readonly IndicatorConfig[], bar: Bar): void {
    for (const config of configs) {
      if (!config.visible || !isQuoteDepth(config.spec)) continue;
      const legend = this.depthLegends.get(config.id);
      if (!legend || legend.dirty) continue;
      const view = this.depthView(config.id);
      if (!view || view.state !== "ready") continue;
      const pt = view.at(bar.t);
      const ask = formatDepthLevel(pt ? thickestLevel(pt.asks) : null);
      const bid = formatDepthLevel(pt ? thickestLevel(pt.bids) : null);
      if (legend.lastT === bar.t && legend.asks.values.length > 0) {
        legend.asks.setAt(legend.asks.values.length - 1, ask);
        legend.bids.setAt(legend.bids.values.length - 1, bid);
      } else if (legend.lastT === null || bar.t > legend.lastT) {
        legend.asks.push(ask);
        legend.bids.push(bid);
        legend.lastT = bar.t;
      } else {
        legend.dirty = true;
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopAccessWatch();
    for (const feed of this.wallFeeds.values()) feed.dispose();
    this.wallFeeds.clear();
    if (this.mainSeries !== null) {
      this.mainSeries.detachPrimitive(this.heatmap);
      this.mainSeries.detachPrimitive(this.wallOverlay);
      this.mainSeries = null;
    }
    this.totalsFeed.dispose();
    for (const feed of this.depthFeeds.values()) feed.dispose();
    this.depthFeeds.clear();
    this.depthLegends.clear();
  }

  private depthLayers(): QuoteDepthLayer[] {
    const out: QuoteDepthLayer[] = [];
    for (const config of this.host.configs()) {
      if (!config.visible || !isQuoteDepth(config.spec)) continue;
      const view = this.depthView(config.id);
      if (view) {
        out.push({ spec: config.spec, style: config.style, view });
      }
    }
    return out;
  }

  private depthLegend(id: string): DepthLegend {
    let legend = this.depthLegends.get(id);
    if (!legend) {
      legend = { asks: new TrackedValues(), bids: new TrackedValues(), dirty: true, lastT: null };
      this.depthLegends.set(id, legend);
    }
    return legend;
  }

  private rebuildDepthLegend(legend: DepthLegend, view: QuoteView<QuoteDepthPoint> | undefined, display: readonly Bar[]): void {
    const asks: string[] = [];
    const bids: string[] = [];
    for (let i = 0; i < display.length; i++) {
      const pt = view?.at(display[i]!.t);
      asks.push(formatDepthLevel(pt ? thickestLevel(pt.asks) : null));
      bids.push(formatDepthLevel(pt ? thickestLevel(pt.bids) : null));
    }
    if (asks.length === 0) {
      asks.push("—");
      bids.push("—");
    }
    legend.asks.syncAll(asks);
    legend.bids.syncAll(bids);
    legend.lastT = display.at(-1)?.t ?? null;
    legend.dirty = false;
  }
}
