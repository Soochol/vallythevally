import {
  type ChartOptions,
  createChart,
  CrosshairMode,
  type DeepPartial,
  type IChartApi,
  type IRange,
  LineStyle,
  type Logical,
  MismatchDirection,
  PriceScaleMode,
  type TickMarkType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { AxisLabelCache } from "./axisLabelCache";
import { PriceAlertLines } from "./priceAlertLines";
import { AXIS_WIDTH, axisPriceFormat, invalidateAxisMeasureCache, priceAxisWidth, snapAxisWidth, type AxisGeometry } from "./axisFormat";
import type { LastPriceHost } from "./lastPriceTag";
import { SavedMode } from "./savedMode";
import { useOutageStore } from "../api/outage/outageStore";
import type { ChartSource } from "../api/savedSource";
import { type BarsQuery, fetchBarsPage, fetchJumpPage } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { DayHistory } from "../api/generated/DayHistory";
import type { FinancialsPage } from "../api/generated/FinancialsPage";
import type { InvestorNetSharesDay } from "../api/generated/InvestorNetSharesDay";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import type { ProgramSeriesPage } from "../api/generated/ProgramSeriesPage";
import type { QuoteDepthPage } from "../api/generated/QuoteDepthPage";
import type { QuoteTotalsPage } from "../api/generated/QuoteTotalsPage";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolInfo } from "../api/generated/SymbolInfo";
import type { TickCvdPage } from "../api/generated/TickCvdPage";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import type { MicroRange } from "../api/microSeries";
import { ApiRequestError } from "../api/http";
import { formatPrice } from "../lib/format";
import type { Connection } from "../api/connection";
import type { MarketSocketLike } from "../feed/marketSocket";
import { isIndexCode, isMinutePeriod, type MinutePeriod, PERIOD_LABEL, symbolSub } from "../lib/symbol";
import { type ShownVenue, venueLabel } from "../lib/venue";
import type { ReplayEngine, ReplayEngineFrame } from "../replay/replayEngine";
import type { ReplaySession } from "../replay/replayModel";
import { planTickReplayTransition, projectTickReplayBars } from "../replay/chartBars";
import { preservesTickReplay } from "../features/tick-replay/scope";
import { copyDisplayBars, displayBars, displayLength, type FetchPage, filterRegularHistory, type History } from "./barFeed";
import { barAtRightEdge, type JumpAnchor, jumpAnchor, jumpHeld, type JumpOutcome, jumpRoute, kstDateOf, lastBarBefore, type PeriodKeepAnchor, periodKeepAnchor, periodKeepNotice } from "./barJump";
import { type CompareEntry, CompareLayer, compareVenue } from "./compare";
import { CompareLegend } from "./compareLegend";
import { CrosshairMarker } from "./crosshairMarker";
import { type BarInterval, barInterval, crosshairVisible, matchingBarTime, PERIOD_ORDER, type PointedBar } from "./crosshairSync";
import { DaySeparators } from "./daySeparators";
import { cutHistory, cutoffAt, type DayCutoff, stepCutoff } from "./dayCutoff";
import { ohlcSource } from "./drawings/magnet";
import type { DrawingTarget } from "./drawings/panelTarget";
import { extremeChange, type ExtremeTag, ExtremeTags } from "./extremeTags";
import { FineBars } from "./fineBars";
import { jumpBadgeEqual, type JumpBadgeState } from "./jumpBadge";
import { dayInterval, stepTradingWeekday } from "./jumpDate";
import { type FetchJump, JumpableFeed } from "./jumpFeed";
import { type Extreme, findExtremes } from "./extremes";
import { type OpenPort, openIndicatorPort } from "./indicators/client";
import { cutFinancialsPage } from "./indicators/financialFamily";
import { isForeignBrokerFlow, isProgramFlow, isTapeVelocity, isTickCvd } from "./indicators/kinds";
import { IndicatorLayer } from "./indicators/layer";
import { olderCover } from "./olderCover";
import { OlderFillSchedule } from "./olderFillSchedule";
import { PanelControls } from "./panelControls";
import { PanelDnd } from "./panelDnd";
import { type IndicatorCommand, IndicatorLegend, type PaneBounds } from "./indicators/legendRows";
import { chartIndicators, chartPanels } from "./indicators/shown";
import { isHistoryTailChange, isTailChange } from "./indicators/sync";
import type { QuoteKey, QuoteRange } from "./quotes/feed";
import { Legend, type LegendBar, legendParts } from "./legend";
import { addMainSeries, applyMainColors, type MainSeries, priceFormat, setMainData, updateMainBar } from "./series";
import { type ChartSettings, type Panel, type PriceScale, shownScale } from "./settings";
import { composeSnapshot, snapshotFileName } from "./snapshot";
import type { ThemeTokens } from "./theme";
import { chartTimeProjection, PendingScroll, preserveInitialOrTimeRange } from "./timeAxis";
import { formatBarTime, formatTickMark, fromChartTime, isIntraday, isRegularHours, toChartTime } from "../lib/time";
import type { ChartExtension, ExtensionFactory } from "./extensions";
import { InitialRange, minuteBarsFitting, RIGHT_OFFSET, type FitInput } from "./initialRange";
import { attachChartPageZoomGuard } from "./wheelZoomGuard";

const USER_MOVE_STARTS = ["mousedown", "touchstart"] as const;
const USER_MOVE_ENDS = ["mouseup", "touchend", "touchcancel"] as const;
const MAX_JUMP_PRESERVE_PAGES = 12;
const PRICE_TOP_MARGIN = 0.08;
const PRICE_BOTTOM_MARGIN = 0.08;
const STATUS_INTERVAL_MS = 250;

const SUB_ERROR_TEXT: Record<SubErrorCode, string> = {
  realtime_limit: "실시간 한도 초과: 조회 값만 보입니다",
  kiwoom_unavailable: "시세를 잠시 받지 못합니다: 잠시 뒤 다시 시도합니다",
  unknown_symbol: "실시간 시세가 없는 종목: 조회 값만 보입니다",
  bad_request: "실시간 구독 실패: 조회 값만 보입니다",
};

const nowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

function barIndexAtOrAfter(bars: readonly Bar[], t: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo < bars.length ? lo : -1;
}

function barIndexAt(bars: readonly Bar[], t: UnixSeconds): number {
  const index = barIndexAtOrAfter(bars, t);
  return index >= 0 && bars[index]!.t === t ? index : -1;
}

function barIndexAfter(bars: readonly Bar[], t: UnixSeconds): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid]!.t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo < bars.length ? lo : -1;
}

const PRICE_MODE: Record<PriceScale, PriceScaleMode> = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Percentage,
};

export interface JumpRequest {
  date: KstDate;
  interval: BarInterval;
  forceMode?: boolean;
}

export interface ChartTickReplayConfig {
  readonly session: ReplaySession;
  readonly engine: ReplayEngine;
  readonly isArchive: boolean;
}

interface ActiveChartTickReplay extends ChartTickReplayConfig {
  readonly priorBars: readonly Bar[];
  readonly priorPeriod: MinutePeriod | null;
  readonly unsub: () => void;
}

export interface CellView {
  symbol: SymbolCode;
  venue: ShownVenue | null;
  period: Period;
  settings: ChartSettings;
  info: SymbolInfo | undefined;
  previewIndicator?: string | null;
  compareNames?: Readonly<Partial<Record<SymbolCode, string>>>;
  keepDateOnPeriodChange?: boolean;
}

export type HistoryEnd = "intraday" | "longer";

/** React가 그리는 칸 상태: 불러오는 중, 오류, 또는 마지막 봉(휴대폰 머리용). */
export type CellStatus =
  | { kind: "loading" }
  | {
      kind: "ready";
      latest: Bar;
      prev: Bar | null;
      isCurrent: boolean;
      olderError: ApiRequestError | null;
      olderLoading: boolean;
      refreshError?: ApiRequestError | null;
      historyEnd: HistoryEnd | null;
    }
  | { kind: "error"; error: ApiRequestError };

type ReadyStatus = Extract<CellStatus, { kind: "ready" }>;

type DayCutoffState =
  | { readonly kind: "live" }
  | { readonly kind: "pendingLoad"; readonly date: KstDate }
  | { readonly kind: "entering"; readonly date: KstDate; readonly previous: DayCutoff | null }
  | { readonly kind: "active"; readonly cutoff: DayCutoff };

const LIVE_DAY_CUTOFF: DayCutoffState = { kind: "live" };

function activeCutoffOf(state: DayCutoffState): DayCutoff | null {
  switch (state.kind) {
    case "active": return state.cutoff;
    case "entering": return state.previous;
    case "live":
    case "pendingLoad":
      return null;
  }
}

function targetDateOf(state: DayCutoffState): KstDate | null {
  switch (state.kind) {
    case "active": return state.cutoff.date;
    case "entering":
    case "pendingLoad":
      return state.date;
    case "live":
      return null;
  }
}

function enteringDateOf(state: DayCutoffState): KstDate | null {
  switch (state.kind) {
    case "entering":
    case "pendingLoad":
      return state.date;
    case "active":
    case "live":
      return null;
  }
}

export interface ControllerDeps {
  cellId?: string;
  tokens: ThemeTokens;
  onStatus: (s: CellStatus) => void;
  fetchPage?: FetchPage;
  fetchJump?: FetchJump;
  fetchQuoteTotals?: (key: QuoteKey, range: QuoteRange, signal: AbortSignal) => Promise<QuoteTotalsPage>;
  fetchQuoteDepth?: (key: QuoteKey, range: QuoteRange, signal: AbortSignal) => Promise<QuoteDepthPage>;
  fetchTickCvd?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<TickCvdPage>;
  fetchProgramSeries?: (symbol: SymbolCode, period: Period, range: MicroRange, signal: AbortSignal) => Promise<ProgramSeriesPage>;
  fetchInvestorNetShares?: (symbol: SymbolCode, from: KstDate, to: KstDate, signal: AbortSignal) => Promise<DayHistory<InvestorNetSharesDay>>;
  /** 없으면 실시간 없이 조회한 봉만 그린다. */
  socket?: MarketSocketLike;
  indicators?: OpenPort;
  onIndicatorCommand?: (id: string, command: IndicatorCommand, anchor: HTMLElement, field?: string) => void;
  onIndicatorMerge?: (indicatorId: string, targetPanelId: "price" | Panel["id"]) => void;
  onIndicatorSplit?: (indicatorId: string, insertAt: number) => void;
  onPanelStretch?: (stretches: Panel["stretch"][]) => void;
  onCompareRemove?: (code: SymbolCode) => void;
  onCorner?: (corner: { width: number; height: number }) => void;
  onJumpBadge?: (state: JumpBadgeState | null) => void;
  onNotice?: (message: string) => void;
  onSource?: (source: ChartSource | null) => void;
}

export interface ChartViewportSnapshot {
  readonly bars: readonly Bar[];
  readonly hasOlderBars: boolean;
  readonly venue: ShownVenue | null;
  readonly symbol: SymbolCode | null;
  readonly period: Period | null;
  readonly ready: boolean;
  readonly plotRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly barSpacing: number;
  readonly xToLogical: (plotX: number) => number | null;
  readonly logicalToX: (index: number) => number | null;
}

/** 칸 하나의 차트 엔진 래퍼(frontend.md §5.4). React 밖의 명령형 객체다. */
export class ChartController {
  private readonly el: HTMLElement;
  private readonly chart: IChartApi;
  private readonly axisLabels: AxisLabelCache;
  private axisFrame = 0;
  private main: MainSeries;
  private financialHoverTime: number | null = null;
  private readonly indicators: IndicatorLayer;
  private readonly panelControls: PanelControls;
  private readonly panelDnd: PanelDnd;
  private readonly indicatorLegend: IndicatorLegend;
  private readonly compare: CompareLayer;
  private readonly compareLegend: CompareLegend;
  private readonly legend: Legend;
  private readonly extremeTags: ExtremeTags;
  private readonly daySeparators: DaySeparators;
  private readonly crosshairMarker: CrosshairMarker;
  private readonly pointedListeners = new Set<(bar: PointedBar, close: number | null) => void>();
  private readonly drawingTargetListeners = new Set<() => void>();
  private pointerOwnsCrosshair = false;
  private elVisible = false;
  private pendingPaneLayout: { panes: PaneBounds[]; axisWidth: number; leftAxisWidth: number } | null = null;
  private indicatorRowsDirty = true;
  private lastIndicatorRowTime: UnixSeconds | null = null;
  private leftAxisVisible = false;
  private lastLeftAxisWidth = 0;
  get venueAnchor(): HTMLElement { return this.legend.venueAnchor; }
  get symbolAnchor(): HTMLElement { return this.legend.symbolAnchor; }
  get sourceAnchor(): HTMLElement { return this.legend.sourceAnchor; }
  private readonly feed: JumpableFeed;
  private readonly onJumpBadge?: (state: JumpBadgeState | null) => void;
  private readonly onNotice?: (message: string) => void;
  private lastJumpBadge: JumpBadgeState | null = null;
  private jumpToken = 0;
  private jumpInterval: BarInterval | null = null;
  private enteringJump: { date: KstDate; interval: BarInterval; forceMode: boolean } | null = null;
  private exitingJump: number | null = null;
  private returningToLive = false;
  private extendingJump = false;
  private pendingKeep: PeriodKeepAnchor | null = null;
  private settlingKeep = false;
  private readonly olderFill = new OlderFillSchedule(
    () => {
      this.updateHistoryEnd();
      this.ensureOlderCover();
    },
    () => {
      if (this.feed.filling) this.patchReady({ olderLoading: true });
    },
  );
  private userMove: { readonly from: number } | null = null;
  private soughtPast = false;
  private pendingEnd: UnixSeconds | null = null;
  private fittedEnd: UnixSeconds | null = null;
  private dayCutoffState: DayCutoffState = LIVE_DAY_CUTOFF;
  private rawFinancials: { readonly page: FinancialsPage | null; readonly message?: string } | null = null;
  private readonly fineBars: FineBars;
  private readonly onStatus: (s: CellStatus) => void;
  private tokens: ThemeTokens;
  private view: CellView | null = null;
  private rawHistory: History | null = null;
  private history: History | null = null;
  private bars: Bar[] = [];
  private barsOwned = true;
  private hoverIndex: number | null = null;
  private pendingBase: "full" | number | null = "full";
  private readonly pendingLegendSources = new Set<"indicators" | "compare">(["indicators", "compare"]);
  private readonly viewportListeners = new Set<() => void>();
  private legendLeftT: UnixSeconds | null = null;
  private ready: ReadyStatus | null = null;
  private settingData = false;
  private readonly initialRange: InitialRange;
  private readonly pendingScroll = new PendingScroll((callback) => requestAnimationFrame(callback));
  private disposed = false;
  private extensions = new Set<ChartExtension>();
  private readonly pendingDraw = new Map<UnixSeconds, Bar>();
  private pendingViewportNotify = false;
  private frame: number | null = null;
  private legendFrame: number | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStatusAt = 0;
  private realtimeSeen = false;
  private realtimeLive = false;
  private lastRealtimeAt: UnixSeconds | null = null;
  private stalledAt: UnixSeconds | null = null;
  private readonly unwatch: () => void;
  private readonly detachWheelZoomGuard: () => void;
  private readonly socket: MarketSocketLike | undefined;
  private tradeFeedSub: { symbol: SymbolCode; venue: ShownVenue | null; stop: () => void } | null = null;
  private programFeedSub: { symbol: SymbolCode; stop: () => void } | null = null;
  private brokerFeedSub: { symbol: SymbolCode; stop: () => void } | null = null;
  private tickReplay: ActiveChartTickReplay | null = null;
  private readonly resize: ResizeObserver;
  private readonly hostResize: ResizeObserver;
  private readonly narrowMedia: MediaQueryList;
  private narrow: boolean;
  private paneLayoutDirty = true;
  private lastAxisWidth = -1;
  private lastPaneHeights: number[] = [];
  private lastNotifiedPaneBounds: PaneBounds[] = [];
  private lastAxisCeil: number | null = null;
  private lastAxisFontSize: number | null = null;
  private readonly onCorner: ControllerDeps["onCorner"];
  private readonly savedMode: SavedMode;
  private readonly onNarrowChange = (): void => {
    this.narrow = this.narrowMedia.matches;
    this.paneLayoutDirty = true;
    this.resetAxisFloors();
    this.applyAxisWidth();
    this.scheduleFrame();
  };

  constructor(el: HTMLElement, deps: ControllerDeps) {
    this.el = el;
    this.socket = deps.socket;
    this.onCorner = deps.onCorner;
    this.tokens = deps.tokens;
    this.onStatus = deps.onStatus;
    this.elVisible = crosshairVisible(el);
    this.narrowMedia = matchMedia("(max-width: 767px)");
    this.narrow = this.narrowMedia.matches;
    this.narrowMedia.addEventListener("change", this.onNarrowChange);
    this.initialRange = new InitialRange(
      () => this.chart.timeScale(),
      () => ({ width: el.clientWidth, height: el.clientHeight }),
      (callback) => requestAnimationFrame(callback),
    );
    this.hostResize = new ResizeObserver(() => {
      this.initialRange.hostResized();
      if (this.pendingEnd !== null) requestAnimationFrame(() => this.flushPendingEnd());
    });
    this.hostResize.observe(el);
    this.chart = createChart(el, { ...this.chartOptions(), autoSize: true });
    this.axisLabels = new AxisLabelCache(this.chart, () => this.scheduleFrame(), (series) => series === this.main.api);
    this.chart.chartElement().addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    for (const type of USER_MOVE_STARTS) this.chart.chartElement().addEventListener(type, this.startUserMove, { capture: true, passive: true });
    for (const type of USER_MOVE_ENDS) window.addEventListener(type, this.endUserMove, true);
    this.detachWheelZoomGuard = attachChartPageZoomGuard(el);
    // 주 시리즈를 바꿔 붙이는 동안 가격 pane이 비어도 라이브러리가 지우지 않게 한다. 지우면 지표 패널이 0번이 된다.
    this.chart.panes()[0]?.setPreserveEmptyPane(true);
    this.main = addMainSeries(this.chart, "candle", this.tokens, false, this.lastPriceHost, this.priceAxisGeometry());
    this.crosshairMarker = new CrosshairMarker({ element: el, chart: this.chart, bars: () => this.bars, period: () => this.period() });
    el.addEventListener("pointerenter", this.refreshVisibility);
    el.addEventListener("pointerleave", this.clearPointedBar);
    this.legend = new Legend(el, {
      projectRows: (tier) => [this.indicatorLegend.projection(tier), this.compareLegend.projection()],
      readViewport: () => ({
        pricePane: this.paneBounds()[0] ?? null,
        axisWidth: this.chart.priceScale("right").width() + this.leftAxisWidth(),
      }),
      applyTier: (tier) => this.indicatorLegend.setTier(tier),
    });
    this.extremeTags = new ExtremeTags(el);
    this.onJumpBadge = deps.onJumpBadge;
    this.onNotice = deps.onNotice;
    this.daySeparators = new DaySeparators(this.chart, {
      shown: () => this.view !== null && this.view.settings.showDaySeparators && isIntraday(this.view.period),
      bars: () => this.bars,
      color: () => this.tokens.daySeparator,
    });
    this.indicators = new IndicatorLayer(
      {
        chart: this.chart,
        tokens: () => this.tokens,
        isIndex: () => this.view !== null && isIndexCode(this.view.symbol),
        isPercentScale: () => this.view !== null && shownScale(this.view.settings) === "percent",
        period: () => this.period(),
        regularHoursOnly: () => this.regularFilterActive(),
        candlesOnTop: () => this.view?.settings.candlesOnTop ?? false,
        scalePriceOnly: () => this.view?.settings.scalePriceOnly ?? false,
        priceAxisGeometry: () => this.priceAxisGeometry(),
        requestFrame: () => this.requestLegendSources("indicators"),
        guard: (draw) => this.withDataGuard(draw),
        preserve: (draw) => this.preserveTime(draw),
        axisFormatted: (pane, side) => this.axisLabels.record(pane, side),
        axisCoordinates: (pane, side) => this.axisLabels.lastCoordinates(pane, side),
        axisFailed: (pane, error, side) => this.axisLabels.failed(pane, error, side),
      },
      deps.indicators ?? openIndicatorPort,
      { fetchQuoteTotals: deps.fetchQuoteTotals, fetchQuoteDepth: deps.fetchQuoteDepth, now: nowSeconds },
      { fetchTickCvd: deps.fetchTickCvd, fetchProgramSeries: deps.fetchProgramSeries },
      { fetchInvestorNetShares: deps.fetchInvestorNetShares },
    );
    this.indicators.attachMainSeries(this.main.api);
    this.indicatorLegend = new IndicatorLegend(
      el,
      (id, command, anchor, field) => deps.onIndicatorCommand?.(id, command, anchor, field),
      () => this.legend.fit("content"),
      deps.cellId,
    );
    this.compareLegend = new CompareLegend((code) => deps.onCompareRemove?.(code));
    this.legend.body.append(this.indicatorLegend.priceBox, this.compareLegend.box);
    this.resize = new ResizeObserver(() => {
      this.paneLayoutDirty = true;
      this.refreshVisibility();
      this.crosshairMarker.refresh();
      this.applyAxisWidth();
      this.indicators.applyStretch();
      this.notifyDrawingTargets();
      this.reportCorner();
      this.scheduleFrame();
    });
    this.resize.observe(el);
    this.panelControls = new PanelControls(el, this.chart, () => {
      this.paneLayoutDirty = true;
      this.notifyDrawingTargets();
      this.scheduleFrame();
    }, () => {
      this.paneLayoutDirty = true;
      const shown = this.indicators.stretches();
      const drawn = this.view ? chartPanels(this.view.settings, this.view.period, !isIndexCode(this.view.symbol)) : [];
      let n = 0;
      const now = (this.view?.settings.panels ?? []).map((p) => drawn.some((d) => d.id === p.id) ? shown[n++] ?? p.stretch : p.stretch);
      deps.onPanelStretch?.(now);
      this.notifyDrawingTargets();
      this.scheduleFrame();
    });
    this.panelDnd = new PanelDnd(el, {
      panes: () => this.paneBounds(),
      panels: () => this.view ? chartPanels(this.view.settings, this.period(), !isIndexCode(this.view.symbol)) : [],
      configs: () => this.view ? chartIndicators(this.view.settings, this.period(), !isIndexCode(this.view.symbol)) : [],
      tokens: () => this.tokens,
      onMerge: (indicatorId, targetPanelId) => deps.onIndicatorMerge?.(indicatorId, targetPanelId),
      onSplit: (indicatorId, insertAt) => deps.onIndicatorSplit?.(indicatorId, insertAt),
    });
    const fetchLatest = deps.fetchPage ?? fetchBarsPage;
    const fetchFirstFitting: FetchPage = (q, signal) => fetchLatest(this.withFirstPageLimit(q), signal);
    const fetchJump = deps.fetchJump ?? fetchJumpPage;
    const fetchJumpFirstFitting: FetchJump = (q, signal) => fetchJump(this.withFirstPageLimit(q), signal);
    this.savedMode = new SavedMode({
      container: el,
      series: () => this.main.api,
      bars: () => this.bars,
      coordinateOf: (t) => {
        const x = this.chart.timeScale().timeToCoordinate(toChartTime(t));
        return x === null ? null : x + this.plotLeftOffset();
      },
      axisHeight: () => this.chart.timeScale().height(),
      lineColor: () => this.tokens.text2,
      probe: (signal) => {
        const view = this.view;
        return view ? fetchLatest({ symbol: view.symbol, venue: view.venue, period: view.period }, signal) : Promise.reject(new ApiRequestError("internal", "열린 봉 열이 없습니다"));
      },
      replace: () => {
        if (this.disposed || this.tickReplay !== null || this.feed.activeDate !== null || this.view === null) {
          this.savedMode.replaceFailed();
          return;
        }
        this.feed.reload();
      },
      onSource: (source) => {
        this.legend.setClosed(source !== null);
        deps.onSource?.(source);
      },
    });
    this.feed = new JumpableFeed(
      this.savedMode.observe(fetchFirstFitting),
      fetchJumpFirstFitting,
      {
        reset: (h) => this.onReset(h),
        jumpEntered: (h) => this.onJumpEntered(h),
        modeChanged: () => this.onModeChanged(),
        prepended: (h, added, more) => this.onPrepended(h, added, more),
        failed: (e) => this.onFailed(e),
        olderFailed: (e) => {
          this.olderFill.cancelLoading();
          if (this.settlingKeep || this.enteringJump !== null) return;
          if (this.ready === null) {
            if (this.extendingJump && this.bars.length > 0) return;
            this.onFailed(e, false);
          } else {
            this.patchReady({ olderError: e, olderLoading: false });
          }
        },
        olderLoading: () => {
          this.patchReady({ olderError: null });
          if (!this.ready?.olderLoading) this.olderFill.showLoadingLater();
        },
        live: (h, bar) => this.onRealtime(h, bar, "live"),
        confirmed: (h, bar) => this.onRealtime(h, bar, "confirmed"),
        subError: (code) => this.legend.setNotice(code === null ? null : SUB_ERROR_TEXT[code]),
      },
      deps.socket,
    );
    this.compare = new CompareLayer(
      {
        chart: this.chart,
        tokens: () => this.tokens,
        requestFrame: () => this.requestLegendSources("compare"),
        guard: (draw) => this.withDataGuard(draw),
      },
      deps.fetchPage ?? fetchBarsPage,
      deps.socket,
    );
    this.fineBars = new FineBars(deps.fetchPage ?? fetchBarsPage, deps.socket);
    this.unwatch = deps.socket?.watch((c) => this.onConnection(c)) ?? (() => {});

    this.chart.subscribeCrosshairMove((p) => {
      const n = this.bars.length;
      const nextTime = typeof p.time === "number" ? fromChartTime(p.time) : null;
      const nextIndex =
        nextTime !== null && n > 0
          ? (this.hoverIndex !== null && this.bars[this.hoverIndex]?.t === nextTime ? this.hoverIndex : barIndexAt(this.bars, nextTime))
          : null;
      const changed = nextTime !== this.financialHoverTime || nextIndex !== this.hoverIndex;
      this.financialHoverTime = nextTime;
      this.hoverIndex = nextIndex;
      if (changed) this.scheduleLegendPaint();
      if (p.sourceEvent) this.pointerOwnsCrosshair = true;
      if (this.pointedListeners.size === 0 || !this.pointerOwnsCrosshair) return;
      const bar = this.hoverIndex === null ? undefined : this.bars[this.hoverIndex];
      const visible = p.point !== undefined && bar !== undefined && this.elVisible && this.el.isConnected;
      this.emitPointedBar(visible ? barInterval(bar.t, this.period()) : null, visible ? bar.c : null);
    });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      if (this.settingData) return;
      const r = this.chart.timeScale().getVisibleLogicalRange();
      this.initialRange.rangeChanged(r);
      if (r && this.userMove !== null && r.from < this.userMove.from) this.soughtPast = true;
      this.ensureOlderCover();
      this.updateHistoryEnd();
      if (this.isPastView()) this.renderBadge();
      this.compare.coverFrom(this.leftT());
      if (this.view?.settings.compare.length) this.renderLegend();
      this.notifyViewport();
      this.scheduleFrame();
    });
    this.chart.timeScale().subscribeSizeChange(() => {
      this.notifyViewport();
      this.scheduleFrame();
    });
    // 캔버스 글자는 글꼴을 다 받은 뒤 다시 그려야 Pretendard로 보인다.
    void document.fonts?.ready.then(() => {
      if (!this.disposed) {
        invalidateAxisMeasureCache();
        this.indicatorLegend.invalidatePanelLayout();
        this.paneLayoutDirty = true;
        this.resetAxisFloors();
        this.chart.applyOptions({ layout: { fontFamily: this.tokens.fontFamily } });
        this.scheduleFrame();
      }
    });
  }

  /** 칸의 설정을 맞춘다. 바뀐 부분만 반영한다. */
  apply(next: CellView): void {
    const prev = this.view;
    this.view = next;
    const isIndex = isIndexCode(next.symbol);
    this.legend.setHead({
      name: next.info?.name ?? next.symbol,
      sub: symbolSub(next.symbol, next.info),
      period: PERIOD_LABEL[next.period],
      regularHoursOnly: next.settings.regularHoursOnly && isIntraday(next.period),
    });

    if (prev?.settings.style !== next.settings.style) this.recreateMain(isIndex);
    const scale = shownScale(next.settings);
    if (!prev || shownScale(prev.settings) !== scale) {
      if (prev) this.resetAxisFloors();
      this.chart.priceScale("right").applyOptions({ mode: PRICE_MODE[scale] });
      this.el.dataset.priceScale = scale;
      if (prev && scale === "percent") this.indicators.refreshPriceOverlays();
    }
    if (prev?.period !== next.period) this.chart.applyOptions({ timeScale: { timeVisible: isIntraday(next.period) } });
    if (!prev || prev.settings.showHorzGrid !== next.settings.showHorzGrid || prev.settings.showVertGrid !== next.settings.showVertGrid) {
      this.chart.applyOptions({
        grid: {
          vertLines: { visible: next.settings.showVertGrid },
          horzLines: { visible: next.settings.showHorzGrid },
        },
      });
    }
    const targetChanged = prev?.symbol !== next.symbol || prev.venue !== next.venue || prev.period !== next.period;
    if ((prev !== null && targetChanged) || !next.settings.showLegend) this.indicatorLegend.closeFold();
    const preserveTickReplay = this.tickReplay !== null && preservesTickReplay(prev, next);
    if (targetChanged) {
      const wasArchiveTickReplay = this.tickReplay !== null && this.tickReplay.isArchive;
      if (this.tickReplay !== null && !preserveTickReplay) {
        this.detachTickReplayState();
      }
      if (!preserveTickReplay) {
        const prevPendingKeep = this.pendingKeep;
        const prevJumpInterval = this.jumpInterval;
        const prevEnteringJump = this.enteringJump;
        const prevDayState = this.dayCutoffState;
        const wasSettlingKeep = this.settlingKeep;
        const wasExtendingJump = this.extendingJump;
        const wasReturningToLive = this.returningToLive || this.exitingJump !== null;
        this.jumpToken++;
        this.enteringJump = null;
        this.exitingJump = null;
        this.returningToLive = false;
        this.extendingJump = false;
        this.pendingKeep = null;
        this.settlingKeep = false;
        this.dayCutoffState = LIVE_DAY_CUTOFF;
        const periodOnly = prev !== null && prev.symbol === next.symbol && prev.venue === next.venue && prev.period !== next.period;
        const wasInJumpMode = this.feed.activeDate !== null;
        const today = kstDateOf(nowSeconds());
        const prevDayDate = !wasReturningToLive ? targetDateOf(prevDayState) : null;
        const minuteModeDate = !wasReturningToLive ? (this.feed.activeDate ?? (prevEnteringJump?.forceMode ? prevEnteringJump.date : null)) : null;
        const intradayPair = periodOnly && isIntraday(prev.period) && isIntraday(next.period);
        const carryDayToIntraday = periodOnly && prev.period === "D" && isIntraday(next.period) && prevDayDate !== null && prevDayDate < today;
        const carryIntradayToDay = periodOnly && isIntraday(prev.period) && next.period === "D" && minuteModeDate !== null && minuteModeDate < today;
        const pendingDirectEnter = !wasReturningToLive && intradayPair && prevEnteringJump !== null && prevEnteringJump.forceMode ? prevEnteringJump : null;
        const keepsJump = wasInJumpMode && intradayPair && !wasReturningToLive;
        const keepEnabled = periodOnly && !wasReturningToLive && !carryIntradayToDay && (Boolean(next.keepDateOnPeriodChange) || intradayPair || carryDayToIntraday);
        const liveAtEnd = (!wasInJumpMode && activeCutoffOf(prevDayState) === null && !wasArchiveTickReplay) || keepsJump;
        const prevDayFallback = prevDayDate !== null ? { date: prevDayDate, interval: dayInterval(prevDayDate) } : null;
        const awaitingDayTarget = prevDayState.kind === "pendingLoad" || prevDayState.kind === "entering";
        const preservedKeep = pendingDirectEnter !== null
          ? { date: pendingDirectEnter.date, interval: pendingDirectEnter.interval }
          : periodOnly && keepEnabled && (this.bars.length === 0 || wasSettlingKeep || wasExtendingJump || awaitingDayTarget)
            ? prevPendingKeep ?? (prevJumpInterval !== null ? { date: kstDateOf(prevJumpInterval.end - 1), interval: prevJumpInterval } : prevDayFallback)
            : null;
        const keep = wasReturningToLive
          ? null
          : preservedKeep ?? (keepEnabled ? periodKeepAnchor(this.bars, this.rightEdgeT(prev.period), prev.period, liveAtEnd) : null);
        const directJumpDate = pendingDirectEnter !== null
          ? pendingDirectEnter.date
          : carryDayToIntraday
            ? prevDayDate
            : !keepsJump && keepEnabled && keep !== null && isIntraday(next.period) && keep.date < today
              ? keep.date
              : undefined;
        const carriedPendingKeep = prevPendingKeep ?? (wasSettlingKeep ? preservedKeep : null);
        if (carryIntradayToDay) {
          this.dayCutoffState = { kind: "pendingLoad", date: minuteModeDate };
          this.jumpInterval = null;
          this.pendingKeep = null;
        } else if (carryDayToIntraday) {
          const carriedInterval = keep?.interval ?? dayInterval(prevDayDate);
          this.jumpInterval = carriedInterval;
          this.pendingKeep = { date: prevDayDate, interval: carriedInterval };
        } else {
          this.jumpInterval = keep?.interval ?? null;
          this.pendingKeep = !keepEnabled ? null : keepsJump ? carriedPendingKeep : keep;
        }
        if (prev && prev.symbol !== next.symbol) this.resetAxisFloors();
        if (prev && isIndexCode(prev.symbol) !== isIndex) {
          this.main.api.applyOptions({ priceFormat: priceFormat(isIndex, this.priceAxisGeometry()) });
          this.indicators.refreshPriceFormat();
        }
        this.clearPointedBar();
        this.crosshairMarker.show(null);
        this.rawHistory = null;
        this.history = null;
        this.initialRange.release();
        this.ready = null;
        this.legend.setNotice(null);
        this.savedMode.reset();
        this.setBars([], true);
        this.indicators.clear();
        this.onStatus({ kind: "loading" });
        this.pendingEnd = null;
        this.feed.open({ symbol: next.symbol, venue: next.venue, period: next.period }, directJumpDate ? { date: directJumpDate } : undefined);
        this.fineBars.open({ symbol: next.symbol, venue: next.venue, period: next.period });
      } else {
        this.clearPointedBar();
        this.crosshairMarker.show(null);
        this.hoverIndex = null;
        this.financialHoverTime = null;
      }
    }
    const configsChanged = prev?.period !== next.period || (prev !== null && isIndexCode(prev.symbol) !== isIndex) || prev?.settings.indicators !== next.settings.indicators || prev?.settings.panels !== next.settings.panels;
    if (targetChanged) {
      this.indicators.setQuoteTarget({ symbol: next.symbol, venue: next.venue, period: next.period }, !configsChanged);
      this.indicators.setMicroTarget({ symbol: next.symbol, period: next.period }, !configsChanged);
      this.indicators.setInvestorTarget({ symbol: next.symbol, period: next.period }, !configsChanged);
    }
    if (configsChanged) {
      this.paneLayoutDirty = true;
      this.resetAxisFloors();
      const configs = chartIndicators(next.settings, next.period, !isIndex);
      const panels = chartPanels(next.settings, next.period, !isIndex);
      this.withDataGuard(() => {
        this.preserveTime(() => this.indicators.setConfigs(configs, panels));
        this.syncLeftPriceScale();
      });
      this.notifyDrawingTargets();
    }
    if (prev !== null && prev.settings.candlesOnTop !== next.settings.candlesOnTop) this.indicators.syncPriceOrder();
    if (prev !== null && prev.settings.scalePriceOnly !== next.settings.scalePriceOnly) this.indicators.syncPriceScale();
    if (targetChanged || configsChanged) this.syncMicroFeeds();
    if (preserveTickReplay && this.tickReplay !== null) {
      this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), true);
    } else if (!targetChanged && prev !== null && prev.settings.regularHoursOnly !== next.settings.regularHoursOnly && isIntraday(next.period)) {
      if (this.tickReplay !== null) {
        this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), true);
      } else if (this.rawHistory !== null) {
        this.reapplyHistory();
      }
    } else if (!targetChanged && prev && prev.settings.visibleBars !== next.settings.visibleBars) {
      this.refitInitialRange();
      this.olderFill.coverNextFrame();
    }
    if (prev?.settings.showExtremes !== next.settings.showExtremes || prev?.settings.extremeBasis !== next.settings.extremeBasis) this.scheduleFrame();
    this.indicators.setPreview(next.previewIndicator ?? null);
    this.syncCompare();
    this.renderBadge();
    this.daySeparators.sync();
    this.legend.setDisplay(next.settings);
    this.requestLegendSources("base", "indicators", "compare");
    this.renderLegend();
  }

  subscribePointedBar(listener: (bar: PointedBar, close: number | null) => void): () => void {
    if (this.pointedListeners.size === 0) this.pointerOwnsCrosshair = false;
    this.pointedListeners.add(listener);
    return () => {
      this.pointedListeners.delete(listener);
      if (this.pointedListeners.size === 0) this.pointerOwnsCrosshair = false;
    };
  }

  showSyncedCrosshair(bar: PointedBar): void {
    this.crosshairMarker.show(bar);
  }

  snapCrosshair(symbol: SymbolCode, bar: BarInterval): boolean {
    if (!this.view || this.view.symbol !== symbol || this.ready === null) return false;
    const target = matchingBarTime(bar, { bars: this.bars, period: this.period() });
    if (target !== null) {
      const targetIndex = barIndexAt(this.bars, target);
      const timeScale = this.chart.timeScale();
      const range = timeScale.getVisibleLogicalRange();
      if (targetIndex >= 0 && range !== null) {
        const x = timeScale.timeToCoordinate(toChartTime(target));
        const width = timeScale.width();
        const offscreen = x === null || !Number.isFinite(x) || x < 0 || x > width;
        if (targetIndex < range.from || targetIndex > range.to || offscreen) {
          const span = Math.max(10, range.to - range.from);
          const half = span / 2;
          const maxFrom = Math.max(0, this.bars.length - 1 + RIGHT_OFFSET - span);
          const from = Math.max(0, Math.min(targetIndex - half, maxFrom));
          this.initialRange.release();
          timeScale.setVisibleLogicalRange({ from, to: from + span });
        }
      }
    }
    this.crosshairMarker.show(bar);
    this.scheduleFrame();
    return true;
  }

  private emitPointedBar(bar: PointedBar, close: number | null): void {
    for (const listener of this.pointedListeners) listener(bar, close);
  }

  private readonly refreshVisibility = (): void => {
    this.elVisible = crosshairVisible(this.el);
    if (!this.elVisible) this.clearPointedBar();
  };

  private readonly clearPointedBar = (): void => {
    this.pointerOwnsCrosshair = false;
    this.emitPointedBar(null, null);
  };

  setFinancials(page: FinancialsPage | null, message?: string): void {
    this.rawFinancials = { page, message };
    this.preserveTime(() => this.indicators.setFinancials(this.visibleFinancials(), message), true);
    this.requestLegendSources("indicators");
    this.renderLegend();
  }

  setViTimes(times: readonly UnixSeconds[]): void {
    this.preserveTime(() => this.indicators.setViTimes(times), true);
    this.requestLegendSources("indicators");
    this.renderLegend();
  }

  private readonly priceAlertLines = new PriceAlertLines();

  setPriceAlerts(prices: readonly number[]): void {
    if (this.disposed) return;
    this.priceAlertLines.setPrices(prices, this.main.api, this.tokens.accent, this.el);
  }

  /** 같은 봉 열을 처음부터 다시 받는다(오류 뒤 `다시 시도`). */
  reload(): void {
    if (!this.view) return;
    if (this.tickReplay !== null) {
      if (!isMinutePeriod(this.view.period)) return;
      const reloadPrior = !this.tickReplay.isArchive && this.tickReplay.priorBars.length === 0;
      if (reloadPrior) {
        this.feed.reload();
      }
      this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), false, true);
      if (this.ready === null && (reloadPrior || this.tickReplay.isArchive)) {
        this.onStatus({ kind: "loading" });
      }
      return;
    }
    this.jumpToken++;
    this.enteringJump = null;
    this.exitingJump = null;
    this.returningToLive = false;
    this.extendingJump = false;
    const activeCutoff = activeCutoffOf(this.dayCutoffState);
    this.dayCutoffState = activeCutoff !== null ? { kind: "active", cutoff: activeCutoff } : LIVE_DAY_CUTOFF;
    this.pendingKeep = null;
    this.settlingKeep = false;
    this.ready = null;
    this.onStatus({ kind: "loading" });
    this.feed.reload();
    this.compare.reload();
  }

  /** 실패한 과거 페이지를 다시 받는다(과거 봉 오류의 `다시 시도`). */
  retryOlder(): void {
    this.patchReady({ olderError: null });
    this.feed.retryOlder();
  }

  snapshot(takenAt: number): { canvas: HTMLCanvasElement; fileName: string } | null {
    const view = this.view;
    if (!view) return null;
    const shot = this.chart.takeScreenshot(true, false);
    const n = this.bars.length;
    const bar = this.bars[n - 1];
    const head = {
      name: view.info?.name ?? view.symbol,
      sub: symbolSub(view.symbol, view.info),
      venue: venueLabel(view.symbol, view.venue),
      period: PERIOD_LABEL[view.period],
      takenAt,
      legend: bar
        ? legendParts({ bar, prev: this.bars[n - 2] ?? null, isCurrent: false, stalledAt: this.stalledAt, isIndex: isIndexCode(view.symbol), period: view.period })
        : null,
      indicators: this.indicators
        .rows(bar?.t ?? null)
        .filter((r) => r.state === "ok")
        .map((r) => ({ name: r.name, color: r.color, values: r.values })),
    };
    const cssWidth = this.chart.chartElement().querySelector("table")?.clientWidth || this.el.clientWidth;
    return {
      canvas: composeSnapshot(shot, head, this.tokens, shot.width / Math.max(1, cssWidth)),
      fileName: snapshotFileName(view.symbol, view.venue, view.period, takenAt),
    };
  }

  setTheme(tokens: ThemeTokens): void {
    this.flushPendingDraw();
    this.reportCorner();
    this.compare.flush(this.bars);
    this.indicators.flush();
    this.tokens = tokens;
    invalidateAxisMeasureCache();
    this.indicatorLegend.invalidatePanelLayout();
    this.resetAxisFloors();
    this.paneLayoutDirty = true;
    this.chart.applyOptions(this.chartOptions(false));
    applyMainColors(this.main, tokens);
    this.indicators.setTheme();
    this.compare.setTheme();
    this.daySeparators.sync();
    this.priceAlertLines.sync(this.main.api, this.tokens.accent, this.el);
    this.requestLegendSources("indicators", "compare");
    this.renderLegend();
  }

  setTickReplay(config: ChartTickReplayConfig | null): void {
    if (this.disposed) return;
    if (config === null) {
      if (this.tickReplay === null) return;
      this.detachTickReplayState();
      const view = this.view;
      if (!view) return;
      this.hoverIndex = null;
      this.financialHoverTime = null;
      this.pendingKeep = null;
      this.initialRange.release();
      this.ready = null;
      this.pendingDraw.clear();
      this.pendingViewportNotify = false;
      this.onStatus({ kind: "loading" });
      this.feed.open({ symbol: view.symbol, venue: view.venue, period: view.period });
      this.fineBars.open({ symbol: view.symbol, venue: view.venue, period: view.period });
      this.syncCompare();
      this.syncMicroFeeds();
      this.renderBadge();
      this.daySeparators.sync();
      return;
    }

    if (
      this.tickReplay !== null
      && this.tickReplay.engine === config.engine
    ) {
      if (this.tickReplay.session !== config.session || this.tickReplay.isArchive !== config.isArchive) {
        this.tickReplay = { ...this.tickReplay, session: config.session, isArchive: config.isArchive };
        this.applyTickReplayFrame(config.engine.getFrame(), false);
      }
      return;
    }

    const priorBars = this.tickReplay !== null
      ? this.tickReplay.priorBars
      : this.view !== null && isMinutePeriod(this.view.period)
        ? (this.rawHistory ? displayBars(this.rawHistory) : [...this.bars])
        : [];
    const priorPeriod = this.tickReplay !== null
      ? this.tickReplay.priorPeriod
      : this.view !== null && isMinutePeriod(this.view.period)
        ? this.view.period
        : null;

    if (this.tickReplay !== null) {
      this.tickReplay.unsub();
    }

    this.el.dataset.tickReplay = "active";
    this.stopMicroFeeds();
    this.indicators.setReplayCursor(config.session.dayStartUnix * 1000 + config.engine.getFrame().cursorMs);
    let initialApplied = false;
    const active: ActiveChartTickReplay = {
      ...config,
      priorBars,
      priorPeriod,
      unsub: () => {},
    };
    this.tickReplay = active;
    this.syncCompare();
    this.syncMicroFeeds();
    this.renderBadge();
    const unsub = config.engine.subscribeFrame((frame) => {
      const refit = !initialApplied;
      initialApplied = true;
      this.applyTickReplayFrame(frame, refit);
    });
    if (this.tickReplay === active) {
      this.tickReplay = { ...active, unsub };
      if (config.isArchive && this.ready === null && this.view !== null && isMinutePeriod(this.view.period)) {
        this.onStatus({ kind: "loading" });
      }
    } else {
      unsub();
    }
  }

  isTickReplayActive(): boolean {
    return this.tickReplay !== null;
  }

  private detachTickReplayState(): void {
    if (this.tickReplay === null) return;
    this.tickReplay.unsub();
    this.tickReplay = null;
    this.indicators.setReplayCursor(null);
    delete this.el.dataset.tickReplay;
  }

  private tickReplayCanLoadPrior(): boolean {
    const tr = this.tickReplay;
    const view = this.view;
    if (!tr || !view || tr.isArchive || !isMinutePeriod(view.period)) return false;
    const sourceMins = tr.priorPeriod !== null ? PERIOD_ORDER[tr.priorPeriod] : PERIOD_ORDER[view.period];
    const targetMins = PERIOD_ORDER[view.period];
    return targetMins >= sourceMins && targetMins % sourceMins === 0;
  }

  private tickReplayNextBefore(): UnixSeconds | null {
    return this.tickReplayCanLoadPrior() ? (this.rawHistory?.nextBefore ?? null) : null;
  }

  private applyTickReplayFrame(frame: ReplayEngineFrame, refit: boolean, preserveRange = false): void {
    const view = this.view;
    const tr = this.tickReplay;
    if (this.disposed || !view || !tr || !isMinutePeriod(view.period)) return;

    this.indicators.setReplayCursor(tr.session.dayStartUnix * 1000 + frame.cursorMs);

    const { bars, current } = projectTickReplayBars({
      session: tr.session,
      frame,
      period: view.period,
      priorBars: tr.priorBars,
      priorPeriod: tr.priorPeriod,
      regularHoursOnly: this.regularFilterActive(),
      isArchive: tr.isArchive,
    });
    const prev = this.bars;
    const plan = planTickReplayTransition({
      prevHistory: this.history,
      prevBars: prev,
      nextBars: bars,
      nextCurrent: current,
      nextBefore: this.tickReplayNextBefore(),
      refit,
      preserveRange,
    });
    this.history = plan.history;

    if (plan.kind === "noop") {
      return;
    }

    const next = plan.bars;
    const lastNext = next[next.length - 1];
    if (plan.kind === "tail") {
      this.bars = next;
      this.barsOwned = false;
      for (const bar of plan.drawBars) {
        this.pendingDraw.set(bar.t, bar);
      }
      this.exposeBarsToE2e();
      for (const step of plan.steps) {
        this.indicators.advance(step.history, step.bar, step.kind);
      }
      this.requestTailLegendSources(next.length - 1);
    } else if (plan.preserveRange) {
      this.preserveTime(() => {
        this.setBars(next);
        this.indicators.reset(plan.history);
      });
      if (this.financialHoverTime !== null) this.hoverIndex = barIndexAt(this.bars, this.financialHoverTime);
      this.renderLegend();
    } else {
      this.hoverIndex = null;
      this.financialHoverTime = null;
      this.withDataGuard(() => {
        this.setBars(next);
        this.indicators.reset(plan.history);
        if ((refit || prev.length === 0) && next.length > 0) this.fitInitialRange();
      });
      this.renderLegend();
    }

    this.daySeparators.sync();
    if (lastNext !== undefined) {
      const wasNull = this.ready === null;
      this.ready = {
        kind: "ready",
        latest: lastNext,
        prev: next[next.length - 2] ?? null,
        isCurrent: plan.history.current !== null && lastNext.t === plan.history.current.t,
        olderError: this.ready?.olderError ?? null,
        olderLoading: this.ready?.olderLoading ?? false,
        historyEnd: this.ready?.historyEnd ?? null,
      };
      if (wasNull) this.emitReady();
      else this.refreshReady();
    }
    this.updateHistoryEnd();
  }

  dispose(): void {
    this.disposed = true;
    this.olderFill.dispose();
    this.returningToLive = false;
    this.dayCutoffState = LIVE_DAY_CUTOFF;
    this.rawFinancials = null;
    this.detachTickReplayState();
    this.narrowMedia.removeEventListener("change", this.onNarrowChange);
    this.initialRange.forget();
    this.clearPointedBar();
    this.pointedListeners.clear();
    this.el.removeEventListener("pointerenter", this.refreshVisibility);
    this.el.removeEventListener("pointerleave", this.clearPointedBar);
    this.crosshairMarker.dispose();
    this.chart.chartElement().removeEventListener("wheel", this.onWheel, true);
    for (const type of USER_MOVE_STARTS) this.chart.chartElement().removeEventListener(type, this.startUserMove, true);
    for (const type of USER_MOVE_ENDS) window.removeEventListener(type, this.endUserMove, true);
    this.detachWheelZoomGuard();
    this.extensions.forEach((ext) => ext.dispose());
    this.extensions.clear();
    this.drawingTargetListeners.clear();
    this.viewportListeners.clear();
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.cancelLegendFrame();
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.resize.disconnect();
    this.hostResize.disconnect();
    this.unwatch();
    this.stopMicroFeeds();
    this.feed.dispose();
    if (this.lastJumpBadge !== null) {
      this.lastJumpBadge = null;
      this.onJumpBadge?.(null);
    }
    this.savedMode.dispose();
    this.fineBars.dispose();
    this.compare.dispose();
    this.indicators.dispose();
    this.indicatorLegend.dispose();
    this.panelControls.dispose();
    this.panelDnd.dispose();
    this.compareLegend.dispose();
    this.extremeTags.dispose();
    this.legend.dispose();
    this.chart.remove();
  }

  attach(factory: ExtensionFactory): () => void {
    const ext = factory({
      el: this.el,
      chart: this.chart,
      series: () => this.main.api,
      bars: () => this.bars,
      view: () => this.view,
      fineBars: this.fineBars,
      drawingTargets: () => this.drawingTargets(),
      onDrawingTargets: (listener) => this.onDrawingTargets(listener),
    });
    this.extensions.add(ext);
    return () => { if (this.extensions.delete(ext)) ext.dispose(); };
  }

  private notifyDrawingTargets(): void {
    for (const listener of this.drawingTargetListeners) listener();
  }

  private notifyViewport(): void {
    if (this.disposed) return;
    this.savedMode?.layout();
    for (const listener of this.viewportListeners) listener();
  }

  subscribeViewport(listener: () => void): () => void {
    if (this.disposed) return () => {};
    this.viewportListeners.add(listener);
    return () => {
      this.viewportListeners.delete(listener);
    };
  }

  viewportSnapshot(): ChartViewportSnapshot | null {
    if (this.disposed) return null;
    const pane = this.lastNotifiedPaneBounds[0] ?? { top: 0, height: this.chart.panes()[0]?.getHeight() ?? 0 };
    const timeScale = this.chart.timeScale();
    const spacing = timeScale.options().barSpacing;
    return {
      bars: this.bars,
      hasOlderBars: this.history?.nextBefore !== null && this.history?.nextBefore !== undefined,
      venue: this.view?.venue ?? null,
      symbol: this.view?.symbol ?? null,
      period: this.view?.period ?? null,
      ready: this.ready !== null,
      plotRect: {
        left: this.plotLeftOffset(),
        top: pane.top,
        width: Math.max(0, timeScale.width()),
        height: pane.height,
      },
      barSpacing: Number.isFinite(spacing) && spacing > 0 ? spacing : 8,
      xToLogical: (plotX) => {
        const logical = timeScale.coordinateToLogical(plotX);
        return logical !== null && Number.isFinite(logical) ? logical : null;
      },
      logicalToX: (index) => {
        const coord = timeScale.logicalToCoordinate(index as Logical);
        return coord !== null && Number.isFinite(coord) ? coord : null;
      },
    };
  }

  focusVisibleRange(from: number, to: number): void {
    if (this.disposed) return;
    this.jumpToken += 1;
    this.pendingKeep = null;
    this.settlingKeep = false;
    this.extendingJump = false;
    this.initialRange.release();
    this.chart.timeScale().setVisibleLogicalRange({ from, to });
    this.notifyViewport();
  }

  private priceDrawingTarget(bounds?: PaneBounds): DrawingTarget {
    return {
      key: "price",
      indicator: null,
      scale: null,
      paneIndex: 0,
      series: this.main.api,
      bounds: bounds ?? this.paneBounds()[0] ?? { top: 0, height: this.el.clientHeight },
      state: "shown",
      format: (value: number) => formatPrice(value, isIndexCode(this.view?.symbol ?? "")),
      magnet: ohlcSource(this.bars),
      label: "가격",
    };
  }

  private drawingTargets(): readonly DrawingTarget[] {
    const bounds = this.paneBounds();
    return [this.priceDrawingTarget(bounds[0]), ...this.indicators.drawingTargets(bounds)];
  }

  private onDrawingTargets(listener: () => void): () => void {
    this.drawingTargetListeners.add(listener);
    return () => {
      this.drawingTargetListeners.delete(listener);
    };
  }

  private readonly startUserMove = (): void => {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    this.userMove = range ? { from: range.from } : null;
  };

  private readonly endUserMove = (): void => {
    const ended = this.userMove;
    if (ended === null) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (this.userMove === ended) this.userMove = null;
    }));
  };

  private readonly onWheel = (event: WheelEvent): void => {
    if (event.defaultPrevented || event.deltaY === 0) return;
    this.startUserMove();
    this.endUserMove();
    const { handleScroll, handleScale } = this.chart.options();
    const wheelScroll = typeof handleScroll === "boolean" ? handleScroll : handleScroll.mouseWheel;
    const wheelScale = typeof handleScale === "boolean" ? handleScale : handleScale.mouseWheel;
    const timeScale = this.chart.timeScale();
    const focused = event.ctrlKey || event.metaKey;
    if (event.shiftKey && !focused) {
      if (!wheelScroll) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 120 : 1;
      const shift = event.deltaY * unit * 0.8 / timeScale.options().barSpacing;
      this.pendingScroll.scrollByUser(timeScale, shift);
      return;
    }
    if (!wheelScale) {
      if (focused) event.preventDefault();
      return;
    }
    const rightBarStaysOnScroll = !focused;
    if (timeScale.options().rightBarStaysOnScroll !== rightBarStaysOnScroll) timeScale.applyOptions({ rightBarStaysOnScroll });
  };

  private readonly lastPriceHost: LastPriceHost = {
    text: (price) => {
      if (this.view && shownScale(this.view.settings) === "percent") {
        const base = this.percentBase();
        if (base !== null) return axisPriceFormat("%", 0.01).formatter((price - base) / Math.abs(base) * 100);
      }
      return this.main.api.priceFormatter().format(price);
    },
    textColor: () => this.tokens.onData,
    hidden: () => this.savedMode?.active ?? false,
  };

  private percentBase(): number | null {
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const first = range ? this.main.api.dataByIndex(Math.floor(range.from), MismatchDirection.NearestRight) : null;
    const base = first && "close" in first ? first.close : first && "value" in first ? first.value : null;
    return typeof base === "number" ? base : null;
  }

  private priceAxisGeometry(percent = false): AxisGeometry {
    return {
      fontSize: () => this.chart.options().layout.fontSize,
      width: () => this.rightAxisWidth(),
      formatted: () => this.axisLabels.record(this.main.api.getPane()),
      failed: (error) => this.axisLabels.failed(this.main.api.getPane(), error),
      toCoordinate: (value) => {
        if (!percent) return this.main.api.priceToCoordinate(value);
        const base = this.percentBase();
        return base === null ? null : this.main.api.priceToCoordinate(base + value / 100 * Math.abs(base));
      },
      lastCoordinates: () => this.axisLabels.lastCoordinates(this.main.api.getPane()),
    };
  }

  private rightAxisFloor = 0;
  private leftAxisFloor = 0;
  private axisFloorsDirty = false;

  private baseAxisWidth(): number {
    return this.narrow ? 52 : AXIS_WIDTH;
  }

  private rightAxisWidth(): number {
    return Math.max(this.baseAxisWidth(), this.rightAxisFloor);
  }

  private leftAxisMinWidth(): number {
    return Math.max(this.baseAxisWidth(), this.leftAxisFloor);
  }

  private resetAxisFloors(): void {
    this.rightAxisFloor = 0;
    this.leftAxisFloor = 0;
    this.axisFloorsDirty = true;
    this.lastAxisCeil = null;
    this.lastAxisFontSize = null;
  }

  private leftAxisWidth(): number {
    if (!this.leftAxisVisible) return 0;
    try {
      return this.chart.priceScale("left").width();
    } catch {
      this.paneLayoutDirty = true;
      this.scheduleFrame();
      return this.leftAxisMinWidth();
    }
  }

  private applyAxisWidth(): void {
    const rightWidth = this.rightAxisWidth();
    const rightChanged = this.chart.options().rightPriceScale.minimumWidth !== rightWidth;
    const leftChanged = this.leftAxisVisible && this.chart.options().leftPriceScale.minimumWidth !== this.leftAxisMinWidth();
    if (!rightChanged && !leftChanged) return;
    this.paneLayoutDirty = true;
    const keepInitial = this.initialRange.held;
    this.withDataGuard(() => {
      if (rightChanged) this.chart.priceScale("right").applyOptions({ minimumWidth: rightWidth });
      if (leftChanged) this.syncLeftPriceScale();
      if (keepInitial) this.refitInitialRange();
    });
  }

  private syncLeftPriceScale(): void {
    const visible = this.indicators.usesLeftAxis();
    const changed = visible !== this.leftAxisVisible;
    this.leftAxisVisible = visible;
    if (!visible) this.leftAxisFloor = 0;
    const options = {
      visible,
      minimumWidth: this.leftAxisMinWidth(),
      alignLabels: true,
      entireTextOnly: true,
      borderColor: this.tokens.line,
    };
    this.chart.applyOptions({ leftPriceScale: options });
    for (const pane of this.chart.panes()) pane.priceScale("left").applyOptions(options);
    if (changed) this.paneLayoutDirty = true;
  }

  private rightOffset(): number {
    let offset = RIGHT_OFFSET;
    for (const config of this.view?.settings.indicators ?? []) {
      if (config.panel === "price" && config.visible && config.spec.kind === "ichimoku") {
        offset = Math.max(offset, Math.min(config.spec.displacement + 4, 32));
      }
    }
    return offset;
  }

  private chartOptions(includeRightOffset = true): DeepPartial<ChartOptions> {
    const t = this.tokens;
    const percentage = axisPriceFormat("%", 0.01, this.priceAxisGeometry(true));
    const crossLine = { color: t.crosshair, style: LineStyle.Dashed, width: 1 as const, labelBackgroundColor: t.raised };
    return {
      layout: {
        background: { color: t.chartBg },
        textColor: t.text2,
        fontFamily: t.fontFamily,
        fontSize: t.fontSize,
        attributionLogo: false,
        panes: { enableResize: false, separatorColor: t.line, separatorHoverColor: t.raised },
      },
      grid: {
        vertLines: { visible: this.view?.settings.showVertGrid ?? true, color: t.grid },
        horzLines: { visible: this.view?.settings.showHorzGrid ?? true, color: t.gridH },
      },
      crosshair: { mode: CrosshairMode.Normal, vertLine: crossLine, horzLine: crossLine },
      leftPriceScale: { visible: this.leftAxisVisible, minimumWidth: this.leftAxisMinWidth(), alignLabels: true, entireTextOnly: true, borderColor: t.line },
      rightPriceScale: { minimumWidth: this.rightAxisWidth(), alignLabels: true, entireTextOnly: true, borderColor: t.line, scaleMargins: { top: PRICE_TOP_MARGIN, bottom: PRICE_BOTTOM_MARGIN } },
      timeScale: {
        borderColor: t.line,
        ...(includeRightOffset ? { rightOffset: this.rightOffset() } : {}),
        timeVisible: isIntraday(this.period()),
        secondsVisible: false,
        tickMarkFormatter: (time: Time, type: TickMarkType) => formatTickMark(time as UTCTimestamp, type, this.period()),
      },
      localization: {
        locale: "ko-KR",
        percentageFormatter: percentage.formatter,
        tickmarksPercentageFormatter: percentage.tickmarksFormatter,
        timeFormatter: (time: Time) => formatBarTime(fromChartTime(time as UTCTimestamp), this.period()),
      },
    };
  }

  private period(): Period {
    return this.view?.period ?? "D";
  }

  private preserveTime(change: () => void, refitHeld = false): void {
    const refit = refitHeld ? this.initialRange.held : this.initialRange.pending;
    this.withDataGuard(() => preserveInitialOrTimeRange(
      this.chart.timeScale(),
      this.period(),
      this.pendingScroll,
      change,
      this.bars,
      refit ? () => this.refitInitialRange() : null,
    ));
  }

  private recreateMain(isIndex: boolean): void {
    this.indicators.flush();
    this.preserveTime(() => {
      const replaced = this.main;
      this.indicators.detachMainSeries(replaced.api);
      this.main = addMainSeries(this.chart, this.view?.settings.style ?? "candle", this.tokens, isIndex, this.lastPriceHost, this.priceAxisGeometry());
      this.chart.removeSeries(replaced.api);
      this.indicators.attachMainSeries(this.main.api);
      this.priceAlertLines.reattach(this.main.api, this.tokens.accent, this.el);
      this.extensions.forEach((ext) => ext.reattach());
      this.notifyDrawingTargets();
      this.setBars(this.bars, this.barsOwned);
    });
  }

  private setBars(bars: Bar[], owned = false): void {
    this.bars = bars;
    this.barsOwned = owned;
    this.requestLegendSources("base", "indicators", "compare");
    this.pendingDraw.clear();
    this.pendingViewportNotify = false;
    setMainData(this.main, bars);
    this.compare.realign(bars);
    this.exposeBarsToE2e();
    this.savedMode?.sync();
    this.notifyViewport();
  }

  private exposeBarsToE2e(): void {
    const d = this.el.dataset;
    const last = this.bars[this.bars.length - 1];
    d.barCount = String(this.bars.length);
    d.firstBarT = String(this.bars[0]?.t ?? "");
    d.lastBarT = String(last?.t ?? "");
    d.lastClose = String(last?.c ?? "");
    d.lastHigh = String(last?.h ?? "");
    d.lastLow = String(last?.l ?? "");
    d.lastVolume = String(last?.v ?? "");
  }

  private regularFilterActive(): boolean {
    return this.view !== null && this.view.settings.regularHoursOnly && isIntraday(this.view.period);
  }

  private isPastView(): boolean {
    return activeCutoffOf(this.dayCutoffState) !== null || this.feed.activeDate !== null;
  }

  private visibleFinancials(): FinancialsPage | null {
    if (this.rawFinancials === null) return null;
    const cutoff = activeCutoffOf(this.dayCutoffState);
    if (cutoff === null) return this.rawFinancials.page;
    const maxTime = this.bars.at(-1)?.t ?? cutoff.end - 1;
    return cutFinancialsPage(this.rawFinancials.page, maxTime);
  }

  private syncFinancials(): void {
    if (this.rawFinancials === null) return;
    this.indicators.setFinancials(this.visibleFinancials(), this.rawFinancials.message);
  }

  private deriveHistory(raw: History): History {
    const base = this.regularFilterActive() ? filterRegularHistory(raw) : raw;
    return this.view?.period === "D" ? cutHistory(base, activeCutoffOf(this.dayCutoffState)) : base;
  }

  private reapplyHistory(): void {
    const raw = this.rawHistory;
    if (!raw) return;
    const h = this.deriveHistory(raw);
    this.history = h;
    const bars = copyDisplayBars(h);
    this.hoverIndex = null;
    this.financialHoverTime = null;
    this.withDataGuard(() => {
      this.setBars(bars, true);
      this.indicators.refilter(h);
      if (bars.length > 0) this.fitInitialRange();
    });
    this.compare.coverFrom(this.leftT());
    const latest = bars[bars.length - 1];
    if (latest) {
      this.publishReady({
        kind: "ready",
        latest,
        prev: bars[bars.length - 2] ?? null,
        isCurrent: h.current !== null && latest.t === h.current.t,
        olderError: this.ready?.olderError ?? null,
        olderLoading: this.ready?.olderLoading ?? false,
        historyEnd: null,
      });
      this.updateHistoryEnd();
    } else if (h.nextBefore !== null) {
      this.ready = null;
      this.onStatus({ kind: "loading" });
      this.feed.retryOlder();
    } else {
      this.ready = null;
      this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
    }
  }

  private onRealtime(raw: History, bar: Bar, kind: "live" | "confirmed"): void {
    if (this.tickReplay === null && this.savedMode.active) {
      useOutageStore.getState().noteRecovery();
      return;
    }
    this.rawHistory = raw;
    if (this.tickReplay !== null) return;
    useOutageStore.getState().noteServed();
    if (this.dayCutoffState.kind !== "live") {
      this.realtimeSeen = true;
      this.lastRealtimeAt = nowSeconds();
      if (this.realtimeLive) this.stalledAt = null;
      return;
    }
    if (this.regularFilterActive() && !isRegularHours(bar.t)) {
      this.realtimeSeen = true;
      this.lastRealtimeAt = nowSeconds();
      return;
    }
    const h = this.deriveHistory(raw);
    const prev = this.bars;
    const prevLen = prev.length;
    const prevLastT = prev[prevLen - 1]?.t;
    const prevRealtimeSeen = this.realtimeSeen;
    const prevStalledAt = this.stalledAt;
    this.history = h;
    this.realtimeSeen = true;
    this.lastRealtimeAt = nowSeconds();
    if (this.realtimeLive) this.stalledAt = null;
    const tail = prevLen > 0 && isHistoryTailChange(prev, h, bar);
    if (tail) {
      const nextLen = displayLength(h);
      const appendedBar = nextLen !== prevLen || prevLastT !== bar.t;
      const target = this.barsOwned ? prev : prev.slice();
      this.bars = target;
      this.barsOwned = true;
      if (nextLen > prevLen) target.push(bar);
      else target[prevLen - 1] = bar;
      this.pendingDraw.set(bar.t, bar);
      if (appendedBar) this.pendingViewportNotify = true;
    } else {
      this.withDataGuard(() => {
        this.setBars(copyDisplayBars(h), true);
        if (prevLen === 0) this.fitInitialRange();
      });
    }
    this.indicators.advance(h, bar, kind);
    if (tail && prevRealtimeSeen === this.realtimeSeen && prevStalledAt === this.stalledAt) {
      this.requestTailLegendSources(this.bars.length - 1);
    } else {
      this.requestLegendSources("base", "indicators", "compare");
    }
    this.refreshReady();
    if (!tail && prevLen === 0 && this.bars.length > 0) this.notifyViewport();
  }

  private onConnection(c: Connection): void {
    const previousStalledAt = this.stalledAt;
    const live = c.socket === "open" && c.status.realtime === "live";
    if (this.realtimeLive && !live && this.stalledAt === null) this.stalledAt = this.lastRealtimeAt ?? nowSeconds();
    this.realtimeLive = live;
    if (previousStalledAt !== this.stalledAt) this.requestLegendSources("base");
    this.scheduleFrame();
  }

  private active = true;
  private dirtyWhileInactive = false;
  private reportedCorner = { width: 0, height: 0 };

  setCellId(cellId: string): void {
    this.indicatorLegend.setCellId(cellId);
  }

  endJumpMode(): void {
    if (this.dayCutoffState.kind !== "live") {
      this.jumpToken++;
      this.enteringJump = null;
      this.exitingJump = null;
      this.pendingKeep = null;
      this.settlingKeep = false;
      this.extendingJump = false;
      this.dayCutoffState = LIVE_DAY_CUTOFF;
      if (this.rawHistory !== null) {
        this.applyDayCutoff(null, "live");
      } else {
        this.renderBadge();
      }
      return;
    }
    if (this.feed.activeDate === null) {
      if (this.feed.mode === null || this.settlingKeep) return;
      this.jumpToken++;
      this.enteringJump = null;
      this.exitingJump = null;
      void this.feed.endMode();
      if (this.ready === null && this.bars.length > 0) {
        this.fitInitialRange();
        this.commitReady(false);
      }
      return;
    }
    this.jumpToken++;
    this.enteringJump = null;
    this.exitingJump = null;
    this.returningToLive = true;
    this.pendingKeep = null;
    this.settlingKeep = false;
    this.extendingJump = false;
    void this.feed.endMode();
  }

  returnToLive(): void {
    if (this.dayCutoffState.kind !== "live" || this.feed.mode !== null) {
      this.endJumpMode();
      return;
    }
    if (!this.settlingKeep && this.bars.length > 0) {
      this.pendingEnd = null;
      this.fitInitialRange();
    }
  }

  jumpBadgeState(): JumpBadgeState | null {
    return this.lastJumpBadge;
  }

  setActive(active: boolean): void {
    this.refreshVisibility();
    if (this.active === active) return;
    this.active = active;
    this.legend.setActive(active);
    this.indicators.setActive(active);
    if (!active) {
      this.indicatorLegend.closeFold();
      if (this.frame !== null) {
        cancelAnimationFrame(this.frame);
        this.frame = null;
        this.dirtyWhileInactive = true;
      }
      if (this.legendFrame !== null) {
        cancelAnimationFrame(this.legendFrame);
        this.legendFrame = null;
        this.dirtyWhileInactive = true;
      }
      this.stopMicroFeeds();
      return;
    }
    this.syncMicroFeeds();
    if (this.dirtyWhileInactive) {
      this.dirtyWhileInactive = false;
      this.scheduleFrame();
    }
  }
  private reportCorner(): void {
    const width = this.chart.priceScale("right").width();
    const height = this.chart.timeScale().height();
    if (width === this.reportedCorner.width && height === this.reportedCorner.height) return;
    this.reportedCorner = { width, height };
    this.onCorner?.(this.reportedCorner);
  }

  private scheduleFrame(): void {
    this.cancelLegendFrame();
    if (this.disposed) return;
    if (!this.active) {
      this.dirtyWhileInactive = true;
      return;
    }
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame((time) => {
      this.frame = null;
      this.drawFrame(time);
    });
  }

  private scheduleLegendPaint(): void {
    if (this.disposed) return;
    if (!this.active) {
      this.dirtyWhileInactive = true;
      return;
    }
    if (this.frame !== null || this.legendFrame !== null) return;
    this.legendFrame = requestAnimationFrame(() => {
      this.legendFrame = null;
      this.paintLegend();
    });
  }

  private cancelLegendFrame(): void {
    if (this.legendFrame === null) return;
    cancelAnimationFrame(this.legendFrame);
    this.legendFrame = null;
  }

  private drawFrame(time: number): void {
    this.flushPendingDraw();
    this.compare.flush(this.bars);
    this.indicators.flush();
    this.fitAxisWidth();
    if (this.axisLabels.refresh(++this.axisFrame, time)) this.scheduleFrame();
    this.renderLegend();
    this.renderExtremes();
    this.crosshairMarker.refresh();
  }

  private fitAxisWidth(): void {
    const base = this.baseAxisWidth();
    const resetting = this.axisFloorsDirty;
    this.axisFloorsDirty = false;
    let nextRight = Math.max(base, this.rightAxisFloor);
    if (!resetting) {
      const actualRight = this.chart.priceScale("right").width();
      if (actualRight > nextRight) nextRight = snapAxisWidth(actualRight, base);
    }

    const range = this.view && shownScale(this.view.settings) !== "percent" ? this.main.api.priceScale().getVisibleRange() : null;
    const maxPrice = range ? Math.max(Math.abs(range.from), Math.abs(range.to)) : Number.NaN;
    if (Number.isFinite(maxPrice)) {
      const ceil = Math.ceil(maxPrice);
      const fontSize = this.tokens.fontSize;
      if (ceil !== this.lastAxisCeil || fontSize !== this.lastAxisFontSize) {
        this.lastAxisCeil = ceil;
        this.lastAxisFontSize = fontSize;
        const priceNeeded = priceAxisWidth(maxPrice, fontSize, this.view !== null && isIndexCode(this.view.symbol));
        if (!this.narrow || priceNeeded > AXIS_WIDTH) {
          nextRight = Math.max(nextRight, priceNeeded);
        }
      }
    } else {
      this.lastAxisCeil = null;
    }

    if (nextRight > this.rightAxisFloor) this.rightAxisFloor = nextRight;

    if (this.leftAxisVisible) {
      let nextLeft = Math.max(base, this.leftAxisFloor);
      if (!resetting) {
        const actualLeft = this.leftAxisWidth();
        if (actualLeft > nextLeft) nextLeft = snapAxisWidth(actualLeft, base);
      }
      if (nextLeft > this.leftAxisFloor) this.leftAxisFloor = nextLeft;
    }

    this.applyAxisWidth();
    if (resetting) this.scheduleFrame();
  }

  private plotLeftOffset(): number {
    try {
      return this.chart.priceScale("left").width();
    } catch {
      return this.leftAxisWidth();
    }
  }

  private renderExtremes(): void {
    const view = this.view;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const info = view?.settings.showExtremes && this.bars.length && range ? this.main.api.barsInLogicalRange(range) : null;
    const paneLeft = this.plotLeftOffset();
    const paneWidth = this.chart.timeScale().width();
    const xOf = (index: number) => this.chart.timeScale().timeToCoordinate(toChartTime(this.bars[index]!.t));
    const onScreen = (index: number) => { const x = xOf(index); return x !== null && x >= 0 && x <= paneWidth; };
    let first = 0;
    let lastIndex = -1;
    if (info && typeof info.from === "number" && typeof info.to === "number") {
      const fromIndex = barIndexAtOrAfter(this.bars, fromChartTime(info.from as UTCTimestamp));
      const afterTo = barIndexAfter(this.bars, fromChartTime(info.to as UTCTimestamp));
      first = fromIndex >= 0 ? fromIndex : this.bars.length;
      lastIndex = afterTo === -1 ? this.bars.length - 1 : afterTo - 1;
    }
    while (first <= lastIndex && !onScreen(first)) first++;
    while (lastIndex >= first && !onScreen(lastIndex)) lastIndex--;
    const found = first <= lastIndex ? findExtremes(this.bars, first, lastIndex) : null;
    const last = found ? this.bars[lastIndex] : undefined;
    const paneHeight = this.chart.panes()[0]?.getHeight() ?? 0;
    const obstacles: { left: number; top: number; right: number; bottom: number }[] = [];
    if (found && last) {
      const firstX = xOf(first);
      const lastX = xOf(lastIndex);
      const barStep = lastIndex > first && firstX !== null && lastX !== null ? (lastX - firstX) / (lastIndex - first) : 12;
      const halfWidth = Math.max(2, Math.min(12, barStep * 0.36)) + 2;
      for (let i = first; i <= lastIndex; i++) {
        const bar = this.bars[i]!;
        const cx = xOf(i);
        const top = this.main.api.priceToCoordinate(bar.h);
        const bottom = this.main.api.priceToCoordinate(bar.l);
        if (cx === null || top === null || bottom === null) continue;
        obstacles.push({
          left: cx - halfWidth,
          right: cx + halfWidth,
          top: Math.min(top, bottom) - 2,
          bottom: Math.max(top, bottom) + 2,
        });
      }
    }
    const surface = { paneLeft, paneWidth, paneHeight, avoid: this.legend.avoid, obstacles };
    if (!view || !last || !found) return this.extremeTags.show(null, surface);
    const isIndex = isIndexCode(view.symbol);
    const tag = ({ index, price }: Extreme): ExtremeTag | null => {
      const x = xOf(index);
      const y = this.main.api.priceToCoordinate(price);
      if (x === null || y === null || y < 0 || y > paneHeight) return null;
      return { x, y, price: formatPrice(price, isIndex), change: extremeChange(price, last.c, view.settings.extremeBasis) };
    };
    this.extremeTags.show({ high: tag(found.high), low: tag(found.low) }, surface);
  }

  private flushPendingDraw(): void {
    if (this.pendingDraw.size === 0) return;
    const notifyViewport = this.pendingViewportNotify;
    this.pendingViewportNotify = false;
    this.withDataGuard(() => {
      for (const b of this.pendingDraw.values()) updateMainBar(this.main, b);
    });
    this.pendingDraw.clear();
    this.exposeBarsToE2e();
    if (notifyViewport) this.notifyViewport();
  }

  private refreshReady(): void {
    const latest = this.bars[this.bars.length - 1];
    if (!latest) return;
    this.ready = {
      kind: "ready",
      latest,
      prev: this.bars[this.bars.length - 2] ?? null,
      isCurrent: this.history?.current?.t === latest.t,
      olderError: this.ready?.olderError ?? null,
      olderLoading: this.ready?.olderLoading ?? false,
      historyEnd: this.ready?.historyEnd ?? null,
    };
    if (this.statusTimer !== null) return;
    const wait = this.lastStatusAt + STATUS_INTERVAL_MS - Date.now();
    if (wait <= 0) return this.emitReady();
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.emitReady();
    }, wait);
  }

  private emitReady(): void {
    this.lastStatusAt = Date.now();
    if (this.ready) this.onStatus(this.ready);
  }

  /** setData가 보이는 범위 변경을 일으켜 과거 페이지를 연달아 받지 않게 막는다. */
  private withDataGuard(f: () => void): void {
    const outer = this.settingData;
    this.settingData = true;
    try {
      f();
    } finally {
      this.settingData = outer;
    }
  }

  private onReset(raw: History): void {
    this.returningToLive = false;
    this.rawHistory = raw;
    if (this.tickReplay !== null) {
      if (this.tickReplay.priorBars.length === 0 && this.view !== null && isMinutePeriod(this.view.period)) {
        this.tickReplay = {
          ...this.tickReplay,
          priorBars: displayBars(raw),
          priorPeriod: this.tickReplay.priorPeriod ?? this.view.period,
        };
        this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), false, true);
      } else if (this.ready === null) {
        this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), false, true);
      } else {
        this.updateHistoryEnd();
      }
      return;
    }
    const fromExitingJump = this.exitingJump !== null && this.exitingJump === this.jumpToken;
    if (fromExitingJump) this.exitingJump = null;
    const pendingDayCutoff = this.dayCutoffState.kind === "pendingLoad" ? this.dayCutoffState.date : null;
    if (pendingDayCutoff !== null) this.dayCutoffState = LIVE_DAY_CUTOFF;
    const pendingKeep = this.pendingKeep;
    this.pendingKeep = null;
    this.pendingEnd = null;
    if (pendingDayCutoff !== null && this.view?.period === "D") {
      this.hoverIndex = null;
      this.financialHoverTime = null;
      this.realtimeSeen = false;
      if (this.realtimeLive) this.stalledAt = null;
      const rawBars = displayBars(raw);
      if (rawBars.length > 0) {
        const cutoff = cutoffAt(rawBars, pendingDayCutoff);
        if (cutoff !== null) {
          const end = lastBarBefore(rawBars, dayInterval(pendingDayCutoff));
          this.applyDayCutoff(cutoff, "cutoff");
          if (end && !end.inInterval) {
            const notice = periodKeepNotice("previous", pendingDayCutoff, "D");
            if (notice) this.onNotice?.(notice);
          }
          return;
        }
        if (raw.nextBefore !== null) {
          this.dayCutoffState = { kind: "entering", date: pendingDayCutoff, previous: null };
          this.ready = null;
          this.onStatus({ kind: "loading" });
          void this.settlePendingDayCutoff(pendingDayCutoff, this.jumpToken);
          return;
        }
        const notice = periodKeepNotice("empty", pendingDayCutoff, "D");
        if (notice) this.onNotice?.(notice);
      }
    }
    const replacing = this.savedMode.consumeReplace() && this.ready !== null && pendingKeep === null && !fromExitingJump;
    const h = this.deriveHistory(raw);
    this.history = h;
    this.hoverIndex = null;
    this.financialHoverTime = null;
    this.realtimeSeen = false;
    if (this.realtimeLive) this.stalledAt = null;
    const bars = copyDisplayBars(h);
    const applyBars = (): void => {
      this.setBars(bars, true);
      this.indicators.reset(h);
      this.syncFinancials();
    };
    if (replacing && bars.length > 0) {
      this.preserveTime(applyBars);
    } else {
      this.withDataGuard(() => {
        applyBars();
        if (bars.length > 0 && pendingKeep === null && !fromExitingJump) this.fitInitialRange();
      });
    }
    if (fromExitingJump) {
      this.ready = null;
      return;
    }
    const latest = bars[bars.length - 1];
    const activeCutoff = activeCutoffOf(this.dayCutoffState);
    if (latest) {
      if (pendingKeep !== null) {
        this.ready = null;
        this.onStatus({ kind: "loading" });
        void this.settleKeep(pendingKeep, this.jumpToken);
        return;
      }
      this.commitReady(this.isPastView());
      this.renderBadge();
    } else if (activeCutoff !== null && h.nextBefore !== null) {
      this.dayCutoffState = { kind: "entering", date: activeCutoff.date, previous: null };
      this.ready = null;
      this.onStatus({ kind: "loading" });
      void this.settlePendingDayCutoff(activeCutoff.date, this.jumpToken);
    } else if (this.regularFilterActive() && h.nextBefore !== null) {
      this.pendingKeep = pendingKeep;
      this.ready = null;
      this.onStatus({ kind: "loading" });
      this.feed.needOlder();
    } else {
      this.dayCutoffState = LIVE_DAY_CUTOFF;
      this.renderBadge();
      this.compare.coverFrom(this.leftT());
      this.renderLegend();
      this.ready = null;
      this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
    }
  }

  private refitInitialRange(): IRange<number> | null {
    return this.fittedEnd === null || !this.initialRange.held ? this.fitInitialRange() : this.fitRangeEndingAt(this.fittedEnd);
  }

  private fitInitialRange(): IRange<number> | null {
    this.fittedEnd = null;
    this.soughtPast = false;
    return this.initialRange.fit(this.fitInput(this.bars, this.rightOffset()));
  }

  private withFirstPageLimit<Q extends BarsQuery>(q: Q): Q {
    const settings = this.view?.settings;
    if (q.before !== undefined || q.limit !== undefined || !settings || settings.visibleBars !== null || this.tickReplay !== null || !isIntraday(q.period)) return q;
    const measured = this.el.clientWidth;
    return { ...q, limit: minuteBarsFitting(measured > 0 ? measured : window.innerWidth) };
  }

  private fitInput(bars: readonly Bar[], rightOffset: number): FitInput {
    return {
      bars,
      period: this.period(),
      visibleBars: this.view?.settings.visibleBars ?? null,
      narrow: this.narrow,
      rightOffset,
      replaying: this.tickReplay !== null,
    };
  }

  private barsThrough(endT: UnixSeconds | null): readonly Bar[] {
    const after = endT === null ? -1 : barIndexAfter(this.bars, endT);
    return after === -1 ? this.bars : this.bars.slice(0, after);
  }

  private rightEdgeT(period = this.period()): UnixSeconds | null {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    if (!r || this.bars.length === 0) return null;
    return chartTimeProjection(this.chart.timeScale(), period).toTime(Math.floor(r.to + 0.5 + 1e-6));
  }

  jumpAnchor(): JumpAnchor | null {
    return jumpAnchor(barAtRightEdge(this.bars, this.rightEdgeT()), this.period());
  }

  async jumpTo(request: JumpRequest): Promise<JumpOutcome> {
    const view = this.view;
    if (!view || this.disposed) return "cancelled";
    this.pendingKeep = null;
    this.settlingKeep = false;
    this.extendingJump = false;
    this.exitingJump = null;
    this.enteringJump = null;
    this.returningToLive = false;
    const hadDayCutoff = this.dayCutoffState.kind !== "live";
    this.dayCutoffState = LIVE_DAY_CUTOFF;
    if (hadDayCutoff && this.rawHistory !== null) {
      const h = this.deriveHistory(this.rawHistory);
      this.history = h;
      const bars = copyDisplayBars(h);
      this.withDataGuard(() => {
        this.setBars(bars, true);
        this.indicators.reset(h);
        this.syncFinancials();
      });
    }
    const token = ++this.jumpToken;
    this.feed.cancelEntering();
    this.renderBadge();
    const outcome = await this.moveTo(request, token);
    if (this.disposed || token !== this.jumpToken || outcome === "cancelled") return outcome;
    if (!this.extendingJump && this.ready === null) {
      if (this.bars.length > 0) {
        if (outcome === "empty" || outcome === "failed") this.fitInitialRange();
        this.commitReady(this.isPastView());
      } else if (outcome === "empty" && this.history !== null) {
        this.compare.coverFrom(this.leftT());
        this.renderLegend();
        this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
      }
    }
    return outcome;
  }

  async loadDailyDate(date: KstDate): Promise<JumpOutcome> {
    const view = this.view;
    if (!view || view.period !== "D" || this.disposed) return "cancelled";
    return this.jumpTo({ date, interval: dayInterval(date), forceMode: false });
  }

  async jumpToDate(date: KstDate): Promise<JumpOutcome | "live"> {
    const view = this.view;
    if (!view || this.disposed || this.tickReplay !== null) return "cancelled";
    const today = kstDateOf(nowSeconds());
    if (date >= today) {
      if (this.dayCutoffState.kind !== "live" || this.feed.mode !== null) this.endJumpMode();
      else if (this.bars.length > 0) this.fitInitialRange();
      return "live";
    }
    if (view.period === "D") return this.enterDayCutoff(date);
    return this.jumpTo({ date, interval: dayInterval(date), forceMode: isIntraday(view.period) });
  }

  async stepJumpDate(dir: -1 | 1): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    const today = kstDateOf(nowSeconds());
    const view = this.view;
    if (!view || this.disposed || this.tickReplay !== null) return { date: today, outcome: "cancelled" };
    const mode = this.feed.mode;
    if (mode === null) {
      if (view.period === "D") {
        return this.stepDayCutoff(dir, today);
      }
      if (!isIntraday(view.period)) {
        const rightBar = barAtRightEdge(this.bars, this.rightEdgeT());
        const idx = rightBar ? barIndexAt(this.bars, rightBar.t) : -1;
        if (dir > 0) {
          if (idx === -1 || idx >= this.bars.length - 1) return { date: today, outcome: "noop" };
          if (idx + 1 >= this.bars.length - 1) {
            this.pendingEnd = null;
            this.fitInitialRange();
            return { date: today, outcome: "live" };
          }
          const nextBar = this.bars[idx + 1]!;
          this.fitEndingAt(nextBar.t);
          return { date: kstDateOf(nextBar.t), outcome: "moved" };
        }
        if (idx > 0) {
          const prevBar = this.bars[idx - 1]!;
          this.fitEndingAt(prevBar.t);
          return { date: kstDateOf(prevBar.t), outcome: "moved" };
        }
        if (idx === 0) {
          const firstT = this.bars[0]!.t;
          this.pendingKeep = null;
          this.settlingKeep = false;
          const token = ++this.jumpToken;
          const reached = await this.extendToReach((bars) => bars.length > 0 && bars[0]!.t < firstT, token);
          if (this.disposed || token !== this.jumpToken || reached === "stale") {
            return { date: kstDateOf(firstT), outcome: "cancelled" };
          }
          const newIdx = barIndexAt(this.bars, firstT);
          if (newIdx > 0) {
            const prevBar = this.bars[newIdx - 1]!;
            this.fitEndingAt(prevBar.t);
            return { date: kstDateOf(prevBar.t), outcome: "moved" };
          }
          return { date: kstDateOf(firstT), outcome: reached === "failed" ? "failed" : "empty" };
        }
        return { date: today, outcome: "empty" };
      }
      const rightBar = barAtRightEdge(this.bars, this.rightEdgeT());
      const lastBar = this.bars.at(-1);
      const atLiveEnd = rightBar === null || lastBar === undefined || rightBar.t >= lastBar.t;
      if (dir > 0) {
        if (atLiveEnd) return { date: today, outcome: "noop" };
        const target = stepTradingWeekday(kstDateOf(rightBar.t), 1);
        if (target >= today) {
          this.pendingEnd = null;
          this.fitInitialRange();
          return { date: today, outcome: "live" };
        }
        return { date: target, outcome: await this.jumpToDate(target) };
      }
      const base = atLiveEnd ? today : kstDateOf(rightBar.t);
      const target = stepTradingWeekday(base, -1);
      return { date: target, outcome: await this.jumpToDate(target) };
    }
    const modeDate = mode.date;
    if (dir > 0) {
      const target = stepTradingWeekday(modeDate, 1);
      if (target >= today) {
        this.endJumpMode();
        return { date: today, outcome: "live" };
      }
      return { date: target, outcome: await this.jumpToDate(target) };
    }
    const lastBar = this.bars.at(-1);
    const lastDate = lastBar ? kstDateOf(lastBar.t) : null;
    const base = !mode.entering && this.feed.activeDate === modeDate && lastDate !== null && lastDate < modeDate ? lastDate : modeDate;
    const target = stepTradingWeekday(base, -1);
    return { date: target, outcome: await this.jumpToDate(target) };
  }

  private applyDayCutoff(next: DayCutoff | null, fit: "cutoff" | "live"): void {
    const raw = this.rawHistory;
    this.dayCutoffState = next === null ? LIVE_DAY_CUTOFF : { kind: "active", cutoff: next };
    if (!raw) {
      this.renderBadge();
      return;
    }
    const prev = this.bars;
    const h = this.deriveHistory(raw);
    const bars = displayBars(h);
    this.history = h;
    this.hoverIndex = null;
    this.financialHoverTime = null;
    const addedBar = bars.at(-1);
    const tail = next !== null && addedBar !== undefined && prev.length > 0 && isTailChange(prev, bars, addedBar);
    if (tail) {
      this.bars = bars;
      this.barsOwned = false;
      this.pendingDraw.clear();
      this.pendingViewportNotify = false;
      this.withDataGuard(() => {
        updateMainBar(this.main, addedBar);
        this.compare.realign(bars);
        this.exposeBarsToE2e();
        this.indicators.advance(h, addedBar, "confirmed");
        this.syncFinancials();
        this.fitEndingAt(addedBar.t);
      });
      this.requestTailLegendSources(bars.length - 1);
    } else {
      this.withDataGuard(() => {
        this.setBars(copyDisplayBars(h), true);
        this.indicators.reset(h);
        this.syncFinancials();
        if (bars.length > 0) {
          if (fit === "live") {
            this.pendingEnd = null;
            this.fitInitialRange();
          } else {
            this.fitEndingAt(bars[bars.length - 1]!.t);
          }
        }
      });
    }
    if (bars.length > 0) {
      this.commitReady(this.isPastView());
    } else if (this.ready === null) {
      this.compare.coverFrom(this.leftT());
      this.renderLegend();
      this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
    }
    this.renderBadge();
  }

  private restoreDayCutoffAfterCancel(previous: DayCutoff | null): void {
    const raw = this.rawHistory;
    if (this.ready === null && raw !== null) {
      this.applyDayCutoff(previous, previous !== null ? "cutoff" : "live");
      return;
    }
    this.dayCutoffState = previous !== null ? { kind: "active", cutoff: previous } : LIVE_DAY_CUTOFF;
    if (raw !== null) {
      const next = this.deriveHistory(raw);
      if (next !== this.history) {
        this.history = next;
        const bars = copyDisplayBars(next);
        this.hoverIndex = null;
        this.financialHoverTime = null;
        this.preserveTime(() => {
          this.setBars(bars, true);
          this.indicators.reset(next);
          this.syncFinancials();
        });
        if (bars.length > 0) {
          this.commitReady(this.isPastView());
        }
      }
    }
    this.renderBadge();
  }

  private async enterDayCutoff(date: KstDate): Promise<JumpOutcome> {
    const view = this.view;
    if (!view || view.period !== "D" || this.disposed || this.tickReplay !== null) return "cancelled";
    if (this.dayCutoffState.kind === "pendingLoad" && this.rawHistory === null) return "cancelled";
    const previous = activeCutoffOf(this.dayCutoffState);
    this.pendingKeep = null;
    this.settlingKeep = false;
    this.extendingJump = false;
    this.exitingJump = null;
    this.enteringJump = null;
    this.returningToLive = false;
    this.dayCutoffState = previous !== null ? { kind: "active", cutoff: previous } : LIVE_DAY_CUTOFF;
    const token = ++this.jumpToken;
    this.feed.cancelEntering();
    const interval = dayInterval(date);
    let rawBars = this.rawHistory ? displayBars(this.rawHistory) : [];
    let end = lastBarBefore(rawBars, interval);
    if (end === null) {
      if (!this.rawHistory || this.rawHistory.nextBefore === null) {
        this.restoreDayCutoffAfterCancel(previous);
        return "empty";
      }
      this.dayCutoffState = { kind: "entering", date, previous };
      this.renderBadge();
      const reached = await this.extendToReach((bars) => lastBarBefore(bars, interval) !== null, token, true);
      if (this.disposed || token !== this.jumpToken || reached === "stale") {
        if (token === this.jumpToken) {
          this.restoreDayCutoffAfterCancel(previous);
        }
        return "cancelled";
      }
      rawBars = this.rawHistory ? displayBars(this.rawHistory) : [];
      end = lastBarBefore(rawBars, interval);
      if (end === null) {
        this.restoreDayCutoffAfterCancel(previous);
        return reached === "failed" ? "failed" : "empty";
      }
    }
    const cutoff = cutoffAt(rawBars, date);
    if (!cutoff) {
      this.restoreDayCutoffAfterCancel(previous);
      return "empty";
    }
    this.applyDayCutoff(cutoff, "cutoff");
    return end.inInterval ? "moved" : "previous";
  }

  private async settlePendingDayCutoff(date: KstDate, token: number): Promise<void> {
    this.dayCutoffState = { kind: "entering", date, previous: null };
    this.renderBadge();
    const interval = dayInterval(date);
    const reached = await this.extendToReach((bars) => lastBarBefore(bars, interval) !== null, token, true);
    if (this.disposed || token !== this.jumpToken || reached === "stale") {
      if (token === this.jumpToken) {
        this.restoreDayCutoffAfterCancel(null);
      }
      return;
    }
    const rawBars = this.rawHistory ? displayBars(this.rawHistory) : [];
    const end = lastBarBefore(rawBars, interval);
    const cutoff = cutoffAt(rawBars, date);
    if (cutoff !== null && end !== null) {
      this.applyDayCutoff(cutoff, "cutoff");
      if (!end.inInterval) {
        const notice = periodKeepNotice("previous", date, "D");
        if (notice) this.onNotice?.(notice);
      }
      return;
    }
    const notice = periodKeepNotice(reached === "failed" ? "failed" : "empty", date, "D");
    if (notice) this.onNotice?.(notice);
    this.applyDayCutoff(null, "live");
  }

  private async stepDayCutoff(dir: -1 | 1, today: KstDate): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    if (this.dayCutoffState.kind === "pendingLoad") {
      return { date: this.dayCutoffState.date, outcome: "cancelled" };
    }
    const entering = enteringDateOf(this.dayCutoffState);
    if (entering !== null) {
      const target = stepTradingWeekday(entering, dir);
      if (dir > 0 && target >= today) {
        this.endJumpMode();
        return { date: today, outcome: "live" };
      }
      return { date: target, outcome: await this.enterDayCutoff(target) };
    }
    const raw = this.rawHistory ? displayBars(this.rawHistory) : [];
    if (raw.length === 0) return { date: today, outcome: "empty" };
    if (activeCutoffOf(this.dayCutoffState) === null) {
      const rightBar = barAtRightEdge(this.bars, this.rightEdgeT());
      const lastBar = raw[raw.length - 1]!;
      const atLiveEnd = rightBar === null || rightBar.t >= lastBar.t;
      if (dir > 0 && atLiveEnd) return { date: today, outcome: "noop" };
      const anchorCut = atLiveEnd
        ? raw
        : raw.slice(0, Math.max(0, barIndexAt(raw, rightBar.t) + 1));
      return this.applyStepDayCutoff(raw, anchorCut, dir, today);
    }
    return this.applyStepDayCutoff(raw, this.bars, dir, today);
  }

  private async applyStepDayCutoff(
    raw: readonly Bar[],
    cut: readonly Bar[],
    dir: -1 | 1,
    today: KstDate,
  ): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    const step = stepCutoff(raw, cut, dir, today);
    const activeCutoff = activeCutoffOf(this.dayCutoffState);
    if (step.kind === "live") {
      if (activeCutoff !== null) {
        this.endJumpMode();
      } else {
        this.pendingEnd = null;
        this.fitInitialRange();
      }
      return { date: today, outcome: "live" };
    }
    if (step.kind === "moved") {
      this.jumpToken++;
      this.pendingKeep = null;
      this.settlingKeep = false;
      this.extendingJump = false;
      this.applyDayCutoff(step.cutoff, "cutoff");
      return { date: step.cutoff.date, outcome: "moved" };
    }
    const firstBar = cut[0] ?? raw[0];
    if (!firstBar) return { date: today, outcome: "empty" };
    const firstT = firstBar.t;
    const firstDate = kstDateOf(firstT);
    this.pendingKeep = null;
    this.settlingKeep = false;
    if (activeCutoff === null) {
      this.dayCutoffState = { kind: "entering", date: stepTradingWeekday(firstDate, -1), previous: null };
    }
    const token = ++this.jumpToken;
    const reached = await this.extendToReach((bars) => bars.length > 0 && bars[0]!.t < firstT, token, true);
    if (this.disposed || token !== this.jumpToken || reached === "stale") {
      if (token === this.jumpToken) {
        this.restoreDayCutoffAfterCancel(activeCutoff);
      }
      return { date: firstDate, outcome: "cancelled" };
    }
    const updatedRaw = this.rawHistory ? displayBars(this.rawHistory) : [];
    const newIdx = barIndexAt(updatedRaw, firstT);
    if (newIdx > 0) {
      const prevBar = updatedRaw[newIdx - 1]!;
      const prevDate = kstDateOf(prevBar.t);
      this.applyDayCutoff({ date: prevDate, end: dayInterval(prevDate).end }, "cutoff");
      return { date: prevDate, outcome: "moved" };
    }
    this.restoreDayCutoffAfterCancel(activeCutoff);
    return { date: firstDate, outcome: reached === "failed" ? "failed" : "empty" };
  }

  private olderUntilCapped(reaches: (bars: readonly Bar[]) => boolean, raw = false) {
    let checks = 0;
    return this.feed.olderUntil((history) => {
      if (reaches(displayBars(raw ? history : this.deriveHistory(history)))) return true;
      checks += 1;
      return checks > MAX_JUMP_PRESERVE_PAGES;
    });
  }

  private async extendToReach(reaches: (bars: readonly Bar[]) => boolean, token: number, raw = false): Promise<"reached" | "exhausted" | "failed" | "stale"> {
    const held = raw ? (this.rawHistory ? displayBars(this.rawHistory) : []) : this.bars;
    if (reaches(held)) return "reached";
    this.extendingJump = true;
    if (this.ready === null) this.onStatus({ kind: "loading" });
    this.renderBadge();
    try {
      const reached = await this.olderUntilCapped(reaches, raw);
      if (this.disposed || token !== this.jumpToken) return "stale";
      return reached;
    } finally {
      if (token === this.jumpToken) {
        this.extendingJump = false;
        this.renderBadge();
      }
    }
  }

  private async moveTo(request: JumpRequest, token: number): Promise<JumpOutcome> {
    const view = this.view;
    if (!view || this.disposed || token !== this.jumpToken) return "cancelled";
    const today = kstDateOf(nowSeconds());
    const modeDate = this.feed.activeDate;
    const held = jumpHeld({ bars: this.bars, interval: request.interval, date: request.date, modeDate });
    const route = jumpRoute({ period: view.period, date: request.date, today, held, modeDate, forceMode: request.forceMode });
    if (route === "mode") {
      const pending = { date: request.date, interval: request.interval, forceMode: Boolean(request.forceMode) };
      this.enteringJump = pending;
      const entry = await this.feed.enterMode(request.date);
      if (entry !== "entered") {
        if (this.enteringJump === pending) this.enteringJump = null;
        return entry;
      }
      if (this.disposed || token !== this.jumpToken) return "cancelled";
      const reached = await this.extendToReach((bars) => lastBarBefore(bars, request.interval) !== null, token);
      if (reached === "stale" || token !== this.jumpToken) return "cancelled";
      if (lastBarBefore(this.bars, request.interval) === null) return reached === "failed" ? "failed" : "empty";
    } else {
      if (route === "view" && request.date >= today && modeDate !== null) {
        this.exitingJump = token;
        this.ready = null;
        this.onStatus({ kind: "loading" });
        const exit = await this.feed.endMode();
        if (this.exitingJump === token) this.exitingJump = null;
        if (this.disposed || token !== this.jumpToken || exit === "cancelled") return "cancelled";
        if (exit === "failed") return "failed";
      }
      const reaches = route === "extend"
        ? (bars: readonly Bar[]) => lastBarBefore(bars, request.interval) !== null
        : request.date >= today
          ? (bars: readonly Bar[]) => (bars[0]?.t ?? Infinity) <= request.interval.start
          : null;
      if (reaches) {
        const reached = await this.extendToReach(reaches, token);
        if (reached === "stale" || token !== this.jumpToken) return "cancelled";
        if (lastBarBefore(this.bars, request.interval) === null) return reached === "failed" ? "failed" : "empty";
      }
    }
    if (this.feed.activeDate === request.date) this.jumpInterval = request.interval;
    const outcome = this.endingOutcome(request.interval);
    if (outcome === "empty") return outcome;
    const end = lastBarBefore(this.bars, request.interval, view.period);
    if (end) this.fitEndingAt(this.bars[end.index]!.t);
    return outcome;
  }

  private commitReady(isJumpMode: boolean): void {
    const latest = this.bars[this.bars.length - 1];
    if (!latest || !this.history) return;
    this.publishReady({
      kind: "ready",
      latest,
      prev: this.bars[this.bars.length - 2] ?? null,
      isCurrent: !isJumpMode && this.history.current !== null && latest.t === this.history.current.t,
      olderError: null,
      olderLoading: false,
      historyEnd: null,
    });
    this.compare.coverFrom(this.leftT());
    this.renderLegend();
    this.updateHistoryEnd();
    this.notifyViewport();
  }

  private publishReady(ready: ReadyStatus): void {
    this.ready = ready;
    this.onStatus(ready);
    this.olderFill.coverNextFrame();
  }

  private fallbackPendingKeep(keep: PeriodKeepAnchor, outcome: "empty" | "failed"): void {
    this.pendingKeep = null;
    this.jumpInterval = null;
    const notice = periodKeepNotice(outcome, keep.date, this.period());
    if (notice) this.onNotice?.(notice);
    if (this.feed.activeDate !== null) {
      this.returningToLive = true;
      this.ready = null;
      this.onStatus({ kind: "loading" });
      void this.feed.endMode();
      return;
    }
    if (this.bars.length > 0) {
      this.fitInitialRange();
      this.commitReady(false);
      return;
    }
    this.compare.coverFrom(this.leftT());
    this.renderLegend();
    this.ready = null;
    this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
  }

  private async settleKeep(keep: PeriodKeepAnchor, token: number): Promise<void> {
    this.settlingKeep = true;
    try {
      const outcome = await this.moveTo({ date: keep.date, interval: keep.interval }, token);
      if (this.disposed || token !== this.jumpToken || outcome === "cancelled") return;
      if (outcome === "empty" || outcome === "failed") {
        this.fallbackPendingKeep(keep, outcome);
        return;
      }
      const notice = periodKeepNotice(outcome, keep.date, this.period());
      if (notice) this.onNotice?.(notice);
      this.commitReady(this.isPastView());
    } finally {
      if (token === this.jumpToken) {
        this.settlingKeep = false;
        this.extendingJump = false;
        this.renderBadge();
      }
    }
  }

  private endingOutcome(interval: BarInterval): JumpOutcome {
    const end = lastBarBefore(this.bars, interval, this.period());
    return end === null ? "empty" : end.inInterval ? "moved" : "previous";
  }

  private onJumpEntered(raw: History): void {
    this.returningToLive = false;
    this.rawHistory = raw;
    if (this.tickReplay !== null) {
      if (this.enteringJump !== null && this.enteringJump.date === this.feed.activeDate && this.feed.mode?.entering !== true) {
        this.jumpInterval = this.enteringJump.interval;
        this.enteringJump = null;
      }
      this.pendingEnd = null;
      this.tickReplay = { ...this.tickReplay, priorBars: displayBars(raw) };
      this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), false);
      const end = this.jumpInterval ? lastBarBefore(this.bars, this.jumpInterval) : null;
      if (end) this.fitEndingAt(this.bars[end.index]!.t);
      this.compare.coverFrom(this.leftT());
      this.updateHistoryEnd();
      return;
    }
    const fromEnterMode = this.enteringJump !== null && this.enteringJump.date === this.feed.activeDate && this.feed.mode?.entering !== true;
    if (fromEnterMode) {
      this.jumpInterval = this.enteringJump!.interval;
      this.enteringJump = null;
    }
    const pendingKeep = this.pendingKeep;
    this.pendingKeep = null;
    this.pendingEnd = null;
    this.initialRange.release();
    this.rawHistory = raw;
    const h = this.deriveHistory(raw);
    this.history = h;
    this.hoverIndex = null;
    this.financialHoverTime = null;
    this.realtimeSeen = false;
    this.stalledAt = null;
    this.syncMicroFeeds();
    const bars = copyDisplayBars(h);
    this.withDataGuard(() => {
      this.setBars(bars, true);
      this.indicators.reset(h);
    });
    if (fromEnterMode) {
      this.ready = null;
      return;
    }
    const latest = bars[bars.length - 1];
    if (latest) {
      if (pendingKeep !== null) {
        this.ready = null;
        this.extendingJump = true;
        this.onStatus({ kind: "loading" });
        this.renderBadge();
        void this.settleKeep(pendingKeep, this.jumpToken);
        return;
      }
      const end = this.jumpInterval ? lastBarBefore(bars, this.jumpInterval) : null;
      if (end === null && this.jumpInterval !== null && h.nextBefore !== null) {
        this.ready = null;
        this.extendingJump = true;
        this.onStatus({ kind: "loading" });
        this.renderBadge();
        void this.extendJumpToInterval(this.jumpInterval, this.jumpToken);
      } else {
        this.publishReady({ kind: "ready", latest, prev: bars[bars.length - 2] ?? null, isCurrent: false, olderError: null, olderLoading: false, historyEnd: null });
        if (end) this.fitEndingAt(bars[end.index]!.t);
        else this.fitInitialRange();
        if (this.feed.activeDate !== null) this.renderBadge();
      }
    } else if (this.regularFilterActive() && h.nextBefore !== null) {
      this.pendingKeep = pendingKeep;
      this.ready = null;
      this.onStatus({ kind: "loading" });
      this.feed.needOlder();
    } else if (pendingKeep !== null) {
      this.fallbackPendingKeep(pendingKeep, "empty");
      return;
    } else {
      this.ready = null;
      this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
    }
    this.compare.coverFrom(this.leftT());
    this.renderLegend();
    this.updateHistoryEnd();
    this.notifyViewport();
  }

  private async extendJumpToInterval(target: BarInterval, token: number): Promise<void> {
    try {
      const reached = await this.olderUntilCapped((bars) => lastBarBefore(bars, target) !== null);
      if (this.disposed || token !== this.jumpToken || reached === "stale" || this.feed.activeDate === null) return;
      const latest = this.bars[this.bars.length - 1];
      if (!latest) return;
      const end = lastBarBefore(this.bars, target);
      if (end) this.fitEndingAt(this.bars[end.index]!.t);
      else this.fitInitialRange();
      this.commitReady(true);
    } finally {
      if (token === this.jumpToken) {
        this.extendingJump = false;
        this.renderBadge();
      }
    }
  }

  private onModeChanged(): void {
    if (this.feed.mode === null) {
      this.jumpInterval = null;
      this.enteringJump = null;
      this.extendingJump = false;
    }
    this.syncCompare();
    this.syncMicroFeeds();
    this.renderBadge();
  }

  private stopMicroFeeds(): void {
    this.tradeFeedSub?.stop();
    this.tradeFeedSub = null;
    this.programFeedSub?.stop();
    this.programFeedSub = null;
    this.brokerFeedSub?.stop();
    this.brokerFeedSub = null;
  }

  private syncMicroFeeds(): void {
    const view = this.view;
    const socket = this.socket;
    const liveAllowed = this.feed.activeDate === null && this.tickReplay === null;
    this.indicators.setMicroLive(liveAllowed);
    const eligible = this.active && liveAllowed && view !== null && socket !== undefined && !isIndexCode(view.symbol) && isIntraday(view.period);
    const wantTrades = eligible && view.settings.indicators.some(
      (c) => c.visible && (isTickCvd(c.spec) || isTapeVelocity(c.spec) || (isProgramFlow(c.spec) && c.spec.showShare)),
    );
    const wantProgram = eligible && view.settings.indicators.some((c) => isProgramFlow(c.spec) && c.visible);
    const wantBrokers = eligible && view.settings.indicators.some((c) => isForeignBrokerFlow(c.spec) && c.visible);

    if (!wantTrades) {
      this.tradeFeedSub?.stop();
      this.tradeFeedSub = null;
    } else if (!this.tradeFeedSub || this.tradeFeedSub.symbol !== view.symbol || this.tradeFeedSub.venue !== view.venue) {
      this.tradeFeedSub?.stop();
      const symbol = view.symbol;
      const venue = view.venue;
      const stop = socket.subscribeFeed({ symbol, kind: "trades", venue: venue ?? "combined" }, (m) => {
        if (this.disposed || m.type !== "feed_trades") return;
        this.indicators.applyLiveTrades(symbol, m.trades);
      });
      this.tradeFeedSub = { symbol, venue, stop };
    }

    if (!wantProgram) {
      this.programFeedSub?.stop();
      this.programFeedSub = null;
    } else if (!this.programFeedSub || this.programFeedSub.symbol !== view.symbol) {
      this.programFeedSub?.stop();
      const symbol = view.symbol;
      const stop = socket.subscribeFeed({ symbol, kind: "program" }, (m) => {
        if (this.disposed || m.type !== "feed_program") return;
        this.indicators.applyLiveProgram(symbol, m.row);
      });
      this.programFeedSub = { symbol, stop };
    }

    if (!wantBrokers) {
      this.brokerFeedSub?.stop();
      this.brokerFeedSub = null;
    } else if (!this.brokerFeedSub || this.brokerFeedSub.symbol !== view.symbol) {
      this.brokerFeedSub?.stop();
      const symbol = view.symbol;
      const stop = socket.subscribeFeed({ symbol, kind: "brokers" }, (m) => {
        if (this.disposed || m.type !== "feed_brokers") return;
        this.indicators.applyLiveBrokers(symbol, m.brokers);
      });
      this.brokerFeedSub = { symbol, stop };
    }
  }

  private syncCompare(): void {
    const view = this.view;
    if (!view) return;
    const shown = this.feed.activeDate === null && this.tickReplay === null ? compareEntries(view) : [];
    this.compare.setCodes(shown, { period: view.period, venueFor: (code) => compareVenue(code, view) });
  }

  private renderBadge(): void {
    const mode = this.feed.mode;
    const view = this.view;
    let next: JumpBadgeState | null = null;
    if (view !== null && this.tickReplay === null) {
      const enteringDay = enteringDateOf(this.dayCutoffState);
      const activeCutoff = activeCutoffOf(this.dayCutoffState);
      if (mode !== null) {
        const rightBar = !mode.entering && this.feed.activeDate !== null && this.bars.length > 0
          ? barAtRightEdge(this.bars, this.rightEdgeT())
          : null;
        next = {
          date: mode.date,
          viewingDate: rightBar ? kstDateOf(rightBar.t) : null,
          receiving: mode.entering || this.extendingJump || this.ready?.olderLoading === true,
          unadjustedDays: mode.unadjustedDays,
          compareHidden: this.feed.activeDate !== null && compareEntries(view).length > 0,
        };
      } else if (enteringDay !== null) {
        next = {
          date: enteringDay,
          viewingDate: null,
          receiving: true,
          unadjustedDays: [],
          compareHidden: false,
        };
      } else if (activeCutoff !== null) {
        const rightBar = this.bars.length > 0 ? barAtRightEdge(this.bars, this.rightEdgeT()) : null;
        next = {
          date: activeCutoff.date,
          viewingDate: rightBar ? kstDateOf(rightBar.t) : null,
          receiving: this.extendingJump || this.ready?.olderLoading === true,
          unadjustedDays: [],
          compareHidden: false,
        };
      }
    }
    if (jumpBadgeEqual(this.lastJumpBadge, next)) return;
    this.lastJumpBadge = next;
    this.onJumpBadge?.(next);
  }

  private fitEndingAt(endT: UnixSeconds): void {
    this.pendingEnd = endT;
    this.flushPendingEnd();
  }

  private fitRangeEndingAt(endT: UnixSeconds): IRange<number> | null {
    const shown = barIndexAfter(this.bars, endT);
    this.fittedEnd = endT;
    this.soughtPast = false;
    return this.initialRange.fit(this.fitInput(this.barsThrough(endT), shown === -1 ? this.rightOffset() : 0));
  }

  private flushPendingEnd(): void {
    const endT = this.pendingEnd;
    if (endT === null || this.disposed || this.el.clientWidth === 0 || this.el.clientHeight === 0) return;
    this.pendingEnd = null;
    this.fitRangeEndingAt(endT);
    if (this.isPastView()) this.renderBadge();
  }

  private onPrepended(raw: History, added: number, more = false): void {
    this.rawHistory = raw;
    if (added > 0) this.olderFill.coverNextFrame();
    if (this.tickReplay !== null) {
      if (!more) this.hideOlderLoading();
      if (added === 0) {
        this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), false, true);
        return;
      }
      this.tickReplay = { ...this.tickReplay, priorBars: displayBars(raw) };
      this.applyTickReplayFrame(this.tickReplay.engine.getFrame(), false, true);
      this.compare.coverFrom(this.leftT());
      return;
    }
    if (this.dayCutoffState.kind === "pendingLoad" || this.dayCutoffState.kind === "entering") {
      return;
    }
    const wasLoadingEmpty = this.ready === null && this.bars.length === 0;
    const prevLen = this.bars.length;
    const h = this.deriveHistory(raw);
    this.history = h;
    const bars = copyDisplayBars(h);
    if (bars.length > prevLen) this.soughtPast = false;
    if (wasLoadingEmpty) {
      if (this.enteringJump !== null) return;
      if (this.extendingJump) {
        if (bars.length > 0) {
          this.withDataGuard(() => {
            this.setBars(bars, true);
            this.indicators.reset(h);
          });
        }
        return;
      }
      const pendingKeep = this.pendingKeep;
      const latest = bars[bars.length - 1];
      if (latest) {
        this.pendingKeep = null;
        this.withDataGuard(() => {
          this.setBars(bars, true);
          this.indicators.reset(h);
          if (pendingKeep === null) this.fitInitialRange();
        });
        if (pendingKeep !== null) {
          this.ready = null;
          this.onStatus({ kind: "loading" });
          void this.settleKeep(pendingKeep, this.jumpToken);
          return;
        }
        this.publishReady({
          kind: "ready",
          latest,
          prev: bars[bars.length - 2] ?? null,
          isCurrent: h.current !== null && latest.t === h.current.t,
          olderError: null,
          olderLoading: false,
          historyEnd: null,
        });
        if (this.feed.activeDate !== null && this.jumpInterval) {
          const end = lastBarBefore(bars, this.jumpInterval);
          if (end) this.fitEndingAt(bars[end.index]!.t);
        }
        this.compare.coverFrom(this.leftT());
        this.renderLegend();
        this.updateHistoryEnd();
      } else if (added > 0 && h.nextBefore !== null) {
        this.feed.needOlder();
      } else if (pendingKeep !== null) {
        this.fallbackPendingKeep(pendingKeep, "empty");
      } else {
        this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
      }
      return;
    }
    if (!more) this.hideOlderLoading();
    if (added === 0) return this.updateHistoryEnd();
    if (bars.length === prevLen) return this.updateHistoryEnd();
    this.preserveTime(() => {
      this.setBars(bars, true);
      this.indicators.prepend(h);
    });
    if (this.financialHoverTime !== null) this.hoverIndex = barIndexAt(this.bars, this.financialHoverTime);
    this.compare.coverFrom(this.leftT());
    this.renderLegend();
    this.updateHistoryEnd();
    this.notifyViewport();
  }

  private ensureOlderCover(): void {
    if (this.disposed || this.el.clientWidth === 0) return;
    if (this.enteringJump !== null || this.extendingJump || this.settlingKeep) return;
    if (this.dayCutoffState.kind === "pendingLoad" || this.dayCutoffState.kind === "entering") return;
    if (this.tickReplay !== null && !this.tickReplayCanLoadPrior()) return;
    const nextBefore = this.history?.nextBefore;
    this.feed.fillOlder(olderCover({
      scale: this.chart.timeScale(),
      bars: this.bars,
      hasOlder: nextBefore !== null && nextBefore !== undefined,
    }));
  }

  private hideOlderLoading(): void {
    this.olderFill.cancelLoading();
    this.patchReady({ olderLoading: false });
  }

  private patchReady(patch: Partial<Pick<ReadyStatus, "olderError" | "olderLoading" | "historyEnd" | "refreshError">>): void {
    if (!this.ready) return;
    this.ready = { ...this.ready, ...patch };
    this.onStatus(this.ready);
    this.renderBadge();
  }

  private updateHistoryEnd(): void {
    if (!this.ready || !this.view) return;
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const canHitEnd = this.tickReplay === null || this.tickReplayCanLoadPrior();
    const reached = this.soughtPast && canHitEnd && this.history?.nextBefore === null && r !== null && r.from < 0.5;
    const end: HistoryEnd | null = !reached ? null : isIntraday(this.view.period) ? "intraday" : "longer";
    if (end !== this.ready.historyEnd) this.patchReady({ historyEnd: end });
  }

  private onFailed(error: ApiRequestError, clearRaw = true): void {
    const leavingJump = this.returningToLive || this.exitingJump !== null;
    this.returningToLive = false;
    if (this.tickReplay !== null) {
      if (
        this.ready === null
        && !this.tickReplay.isArchive
        && this.tickReplay.priorBars.length === 0
        && this.view !== null
        && isMinutePeriod(this.view.period)
      ) {
        this.onStatus({ kind: "error", error });
      }
      return;
    }
    if (this.pendingKeep !== null && this.feed.activeDate !== null) {
      this.fallbackPendingKeep(this.pendingKeep, "failed");
      return;
    }
    if (this.savedMode.replaceFailed()) return;
    if (clearRaw && !leavingJump && this.keepsShownBars(error)) {
      this.keepShownBars(error);
      return;
    }
    this.dayCutoffState = LIVE_DAY_CUTOFF;
    this.pendingKeep = null;
    this.jumpInterval = null;
    this.initialRange.release();
    this.ready = null;
    if (clearRaw) this.rawHistory = null;
    this.history = null;
    this.setBars([]);
    this.indicators.clear();
    this.renderBadge();
    this.renderLegend();
    this.onStatus({ kind: "error", error });
  }

  private keepsShownBars(error: ApiRequestError): boolean {
    return this.pendingKeep === null && this.feed.activeDate === null && this.history !== null && this.bars.length > 0 && error.code !== "unknown_symbol";
  }

  private keepShownBars(error: ApiRequestError): void {
    const latest = this.bars[this.bars.length - 1]!;
    this.ready = {
      kind: "ready",
      latest,
      prev: this.bars[this.bars.length - 2] ?? null,
      isCurrent: false,
      olderError: null,
      olderLoading: false,
      historyEnd: this.ready?.historyEnd ?? null,
      refreshError: error,
    };
    this.onStatus(this.ready);
    this.renderBadge();
  }

  private paneBounds(): PaneBounds[] {
    const top = this.el.getBoundingClientRect().top;
    return this.chart.panes().map((p) => ({ top: (p.getHTMLElement()?.getBoundingClientRect().top ?? top) - top, height: p.getHeight() }));
  }

  /** Lightweight Charts는 % 축의 0%를 `floor(보이는 논리 범위 왼쪽)` 자리의 봉으로 잡는다. */
  private leftT(): UnixSeconds | null {
    const r = this.chart.timeScale().getVisibleLogicalRange();
    const n = this.bars.length;
    if (!r || n === 0) return null;
    return chartTimeProjection(this.chart.timeScale(), this.period()).toTime(Math.max(0, Math.floor(r.from)));
  }

  private requestLegendSources(...sources: ("base" | "indicators" | "compare")[]): void {
    for (const source of sources) {
      if (source === "base") this.pendingBase = "full";
      else this.pendingLegendSources.add(source);
      if (source === "indicators") this.indicatorRowsDirty = true;
    }
    this.scheduleFrame();
  }

  private requestTailLegendSources(from: number): void {
    if (this.pendingBase !== "full") {
      this.pendingBase = this.pendingBase === null ? from : Math.min(this.pendingBase, from);
    }
    this.pendingLegendSources.add("indicators");
    this.indicatorRowsDirty = true;
    this.pendingLegendSources.add("compare");
    this.scheduleFrame();
  }

  private legendBarAt(view: CellView, index: number): LegendBar {
    const bar = this.bars[index]!;
    return {
      bar,
      prev: this.bars[index - 1] ?? null,
      isCurrent: this.history?.current?.t === bar.t && !this.realtimeSeen,
      isIndex: isIndexCode(view.symbol),
      period: view.period,
      stalledAt: this.stalledAt,
    };
  }

  private refreshPendingLegendSources(): boolean {
    const left = this.leftT();
    const view = this.view;
    const compareLeftChanged = left !== this.legendLeftT && Boolean(view && compareEntries(view).length > 0);
    if (compareLeftChanged) this.pendingLegendSources.add("compare");
    this.legendLeftT = left;
    let changed = false;
    const base = this.pendingBase;
    this.pendingBase = null;
    if (base === "full") {
      this.legend.setLayoutBars(view ? this.bars.map((_, i) => this.legendBarAt(view, i)) : []);
      changed = true;
    } else if (base !== null) {
      if (!view || this.bars.length === 0) {
        this.legend.setLayoutBars([]);
        changed = true;
      } else {
        const tail: LegendBar[] = [];
        for (let i = base; i < this.bars.length; i++) tail.push(this.legendBarAt(view, i));
        if (this.legend.updateLayoutTail(base, tail)) changed = true;
      }
    }
    if (this.pendingLegendSources.has("indicators")) {
      if (this.indicatorLegend.setLayoutRows(this.indicators.rows(this.bars.at(-1)?.t ?? null), this.indicators.priceLegendValues())) changed = true;
    }
    if (this.pendingLegendSources.has("compare")) {
      if (this.compareLegend.setLayoutRows(this.compare.rows(left, null), this.compare.legendValues(left)) || compareLeftChanged) changed = true;
    }
    this.pendingLegendSources.clear();
    return changed;
  }

  private paneHeightsChanged(chartPanes: ReturnType<IChartApi["panes"]>): boolean {
    if (chartPanes.length !== this.lastPaneHeights.length) return true;
    for (let i = 0; i < chartPanes.length; i++) {
      if (chartPanes[i]!.getHeight() !== this.lastPaneHeights[i]) return true;
    }
    return false;
  }

  private paneBoundsChanged(panes: readonly PaneBounds[]): boolean {
    if (panes.length !== this.lastNotifiedPaneBounds.length) return true;
    for (let i = 0; i < panes.length; i++) {
      const prev = this.lastNotifiedPaneBounds[i]!;
      const next = panes[i]!;
      if (prev.top !== next.top || prev.height !== next.height) return true;
    }
    return false;
  }

  private syncPaneLayout(): boolean {
    const axisWidth = this.chart.priceScale("right").width();
    const leftAxisWidth = this.leftAxisWidth();
    const chartPanes = this.chart.panes();
    if (!this.paneLayoutDirty && axisWidth === this.lastAxisWidth && leftAxisWidth === this.lastLeftAxisWidth && !this.paneHeightsChanged(chartPanes)) return false;
    this.paneLayoutDirty = false;
    this.lastAxisWidth = axisWidth;
    this.lastLeftAxisWidth = leftAxisWidth;
    this.lastPaneHeights = chartPanes.map((pane) => pane.getHeight());
    const panes = this.paneBounds();
    const view = this.view;
    const panels = view ? chartPanels(view.settings, this.period(), !isIndexCode(view.symbol)) : [];
    this.panelControls.render(panels, panes.map((pane) => pane.top));
    this.legend.setLeftAxisWidth(leftAxisWidth);
    this.pendingPaneLayout = { panes, axisWidth, leftAxisWidth };
    if (this.paneBoundsChanged(panes)) {
      this.lastNotifiedPaneBounds = panes;
      this.notifyDrawingTargets();
      this.notifyViewport();
    }
    return true;
  }

  private renderLegend(): void {
    this.compare.flush(this.bars);
    this.indicators.flush();
    const sourcesChanged = this.refreshPendingLegendSources();
    const layoutUpdated = this.syncPaneLayout();
    this.paintLegend();
    if (sourcesChanged) this.legend.fit("content");
    else if (layoutUpdated) this.legend.fit("geometry");
  }

  private paintLegend(): void {
    this.cancelLegendFrame();
    const view = this.view;
    const i = this.hoverIndex ?? this.bars.length - 1;
    const bar = this.bars[i];
    const rowTime = this.financialHoverTime ?? bar?.t ?? null;
    const paneLayout = this.pendingPaneLayout;
    this.pendingPaneLayout = null;
    if (paneLayout) {
      this.indicatorRowsDirty = false;
      this.lastIndicatorRowTime = rowTime;
      this.indicatorLegend.render(this.indicators.rows(rowTime), paneLayout.panes, paneLayout.axisWidth, paneLayout.leftAxisWidth);
    } else if (this.indicatorRowsDirty || rowTime !== this.lastIndicatorRowTime) {
      this.indicatorRowsDirty = false;
      this.lastIndicatorRowTime = rowTime;
      this.indicatorLegend.render(this.indicators.rows(rowTime), null, undefined, this.lastLeftAxisWidth);
    }
    const compareLeft = view?.settings.compare.length ? this.leftT() : null;
    this.compareLegend.render(this.compare.rows(compareLeft, bar?.t ?? null));
    if (!view || !bar) this.legend.show(null);
    else this.legend.show({
      bar,
      prev: this.bars[i - 1] ?? null,
      isCurrent: this.history?.current?.t === bar.t && !this.realtimeSeen,
      isIndex: isIndexCode(view.symbol),
      period: view.period,
      stalledAt: this.stalledAt,
    }, this.hoverIndex !== null);
  }
}

function compareEntries(view: CellView): CompareEntry[] {
  return view.settings.compare.flatMap((code, i) =>
    code === view.symbol ? [] : [{ code, slot: (i + 1) as CompareEntry["slot"], name: view.compareNames?.[code] ?? code }],
  );
}
