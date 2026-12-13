import {
  createChart,
  type IChartApi,
  type IRange,
  type Logical,
  PriceScaleMode,
  type UTCTimestamp,
} from "lightweight-charts";
import { AxisLabelCache } from "./axisLabelCache";
import { PriceAlertLines } from "./priceAlertLines";
import { invalidateAxisMeasureCache } from "./axisFormat";
import { AxisSizer } from "./axisSizer";
import { SavedMode } from "./savedMode";
import { useOutageStore } from "../api/outage/outageStore";
import { type BarsQuery, fetchBarsPage, fetchJumpPage } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { FinancialsPage } from "../api/generated/FinancialsPage";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { ApiRequestError } from "../api/http";
import { formatPrice } from "../lib/format";
import type { Connection } from "../api/connection";
import type { MarketSocketLike } from "../feed/marketSocket";
import { isIndexCode, PERIOD_LABEL, symbolSub } from "../lib/symbol";
import { type ShownVenue, venueLabel } from "../lib/venue";
import { preservesTickReplay } from "../features/tick-replay/scope";
import { copyDisplayBars, displayLength, type FetchPage, filterRegularHistory, type History } from "./barFeed";
import type { JumpAnchor, JumpOutcome } from "./barJump";
import { ChartTickReplay } from "./chartTickReplay";
import { ChartTimeTravel } from "./chartTimeTravel";
import {
  barIndexAfter,
  barIndexAt,
  barIndexAtOrAfter,
  type CellStatus,
  type CellView,
  type ChartTickReplayConfig,
  type ChartViewportSnapshot,
  type ControllerDeps,
  type HistoryEnd,
  type JumpRequest,
  type ReadyStatus,
} from "./chartTypes";
import { compareEntries, LegendScheduler } from "./legendScheduler";
import { CompareLayer, compareVenue } from "./compare";
import { CompareLegend } from "./compareLegend";
import { CrosshairMarker } from "./crosshairMarker";
import { type BarInterval, barInterval, crosshairVisible, matchingBarTime, type PointedBar } from "./crosshairSync";
import { DaySeparators } from "./daySeparators";
import { cutHistory } from "./dayCutoff";
import { ohlcSource } from "./drawings/magnet";
import type { DrawingTarget } from "./drawings/panelTarget";
import { extremeChange, type ExtremeTag, ExtremeTags } from "./extremeTags";
import { FineBars } from "./fineBars";
import type { JumpBadgeState } from "./jumpBadge";
import { type FetchJump, JumpableFeed } from "./jumpFeed";
import { type Extreme, findExtremes } from "./extremes";
import { openIndicatorPort } from "./indicators/client";
import { cutFinancialsPage } from "./indicators/financialFamily";
import { isForeignBrokerFlow, isProgramFlow, isTapeVelocity, isTickCvd } from "./indicators/kinds";
import { IndicatorLayer } from "./indicators/layer";
import { PanelControls } from "./panelControls";
import { PanelDnd } from "./panelDnd";
import { IndicatorLegend, type PaneBounds } from "./indicators/legendRows";
import { chartIndicators, chartPanels } from "./indicators/shown";
import { isHistoryTailChange } from "./indicators/sync";
import { Legend, legendParts } from "./legend";
import { addMainSeries, applyMainColors, type MainSeries, priceFormat, setMainData, updateMainBar } from "./series";
import { type PriceScale, shownScale } from "./settings";
import { composeSnapshot, snapshotFileName } from "./snapshot";
import type { ThemeTokens } from "./theme";
import { PendingScroll, preserveInitialOrTimeRange } from "./timeAxis";
import { fromChartTime, isIntraday, isRegularHours, toChartTime } from "../lib/time";
import type { ChartExtension, ExtensionFactory } from "./extensions";
import { InitialRange, minuteBarsFitting, RIGHT_OFFSET } from "./initialRange";
import { attachChartPageZoomGuard } from "./wheelZoomGuard";

export type { CellStatus, CellView, ChartTickReplayConfig, ChartViewportSnapshot, ControllerDeps, HistoryEnd, JumpRequest };

const USER_MOVE_STARTS = ["mousedown", "touchstart"] as const;
const USER_MOVE_ENDS = ["mouseup", "touchend", "touchcancel"] as const;
const STATUS_INTERVAL_MS = 250;

const SUB_ERROR_TEXT: Record<SubErrorCode, string> = {
  realtime_limit: "실시간 한도 초과: 조회 값만 보입니다",
  kiwoom_unavailable: "시세를 잠시 받지 못합니다: 잠시 뒤 다시 시도합니다",
  unknown_symbol: "실시간 시세가 없는 종목: 조회 값만 보입니다",
  bad_request: "실시간 구독 실패: 조회 값만 보입니다",
};

const nowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

const PRICE_MODE: Record<PriceScale, PriceScaleMode> = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Percentage,
};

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
  get venueAnchor(): HTMLElement { return this.legend.venueAnchor; }
  get symbolAnchor(): HTMLElement { return this.legend.symbolAnchor; }
  get sourceAnchor(): HTMLElement { return this.legend.sourceAnchor; }
  private readonly feed: JumpableFeed;
  private userMove: { readonly from: number } | null = null;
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
  private readonly viewportListeners = new Set<() => void>();
  private ready: ReadyStatus | null = null;
  private settingData = false;
  private readonly initialRange: InitialRange;
  private readonly pendingScroll = new PendingScroll((callback) => requestAnimationFrame(callback));
  private disposed = false;
  private extensions = new Set<ChartExtension>();
  private readonly pendingDraw = new Map<UnixSeconds, Bar>();
  private pendingViewportNotify = false;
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
  private readonly tickReplay: ChartTickReplay;
  private readonly timeTravel: ChartTimeTravel;
  private readonly resize: ResizeObserver;
  private readonly hostResize: ResizeObserver;
  private readonly axisSizer: AxisSizer;
  private readonly legendScheduler: LegendScheduler;
  private readonly onCorner: ControllerDeps["onCorner"];
  private readonly savedMode: SavedMode;

  constructor(el: HTMLElement, deps: ControllerDeps) {
    this.el = el;
    this.socket = deps.socket;
    this.onCorner = deps.onCorner;
    this.tokens = deps.tokens;
    this.onStatus = deps.onStatus;
    this.elVisible = crosshairVisible(el);
    this.legendScheduler = new LegendScheduler({
      el,
      chart: () => this.chart,
      axisSizer: () => this.axisSizer,
      legend: () => this.legend,
      indicatorLegend: () => this.indicatorLegend,
      compareLegend: () => this.compareLegend,
      panelControls: () => this.panelControls,
      indicators: () => this.indicators,
      compare: () => this.compare,
      view: () => this.view,
      period: () => this.period(),
      bars: () => this.bars,
      history: () => this.history,
      hoverIndex: () => this.hoverIndex,
      financialHoverTime: () => this.financialHoverTime,
      realtimeSeen: () => this.realtimeSeen,
      stalledAt: () => this.stalledAt,
      disposed: () => this.disposed,
      drawFrame: (time) => this.drawFrame(time),
      notifyDrawingTargets: () => this.notifyDrawingTargets(),
      notifyViewport: () => this.notifyViewport(),
    });
    this.axisSizer = new AxisSizer({
      chart: () => this.chart,
      main: () => this.main,
      axisLabels: () => this.axisLabels,
      indicators: () => this.indicators,
      savedModeActive: () => this.savedMode?.active ?? false,
      view: () => this.view,
      tokens: () => this.tokens,
      period: () => this.period(),
      initialRangeHeld: () => this.initialRange.held,
      withDataGuard: (f) => this.withDataGuard(f),
      refitInitialRange: () => this.timeTravel.refitInitialRange(),
      markPaneLayoutDirty: () => this.legendScheduler.markPaneLayoutDirty(),
      scheduleFrame: () => this.legendScheduler.scheduleFrame(),
    });
    this.timeTravel = new ChartTimeTravel({
      el,
      disposed: () => this.disposed,
      chart: () => this.chart,
      main: () => this.main,
      view: () => this.view,
      period: () => this.period(),
      bars: () => this.bars,
      setBarsRef: (bars, owned) => {
        this.bars = bars;
        this.barsOwned = owned;
      },
      rawHistory: () => this.rawHistory,
      setRawHistory: (raw) => { this.rawHistory = raw; },
      history: () => this.history,
      setHistory: (h) => { this.history = h; },
      ready: () => this.ready,
      setReady: (ready) => { this.ready = ready; },
      setHoverIndex: (index) => { this.hoverIndex = index; },
      financialHoverTime: () => this.financialHoverTime,
      setFinancialHoverTime: (t) => { this.financialHoverTime = t; },
      setRealtimeSeen: (seen) => { this.realtimeSeen = seen; },
      realtimeLive: () => this.realtimeLive,
      clearStalledAt: () => { this.stalledAt = null; },
      regularFilterActive: () => this.regularFilterActive(),
      deriveHistory: (raw) => this.deriveHistory(raw),
      setBars: (bars, owned) => this.setBars(bars, owned),
      clearPendingDraw: () => {
        this.pendingDraw.clear();
        this.pendingViewportNotify = false;
      },
      exposeBarsToE2e: () => this.exposeBarsToE2e(),
      withDataGuard: (f) => this.withDataGuard(f),
      preserveTime: (change) => this.preserveTime(change),
      syncFinancials: () => this.syncFinancials(),
      syncCompare: () => this.syncCompare(),
      syncMicroFeeds: () => this.syncMicroFeeds(),
      notifyViewport: () => this.notifyViewport(),
      onStatus: (status) => this.onStatus(status),
      onJumpBadge: deps.onJumpBadge,
      onNotice: deps.onNotice,
      feed: () => this.feed,
      initialRange: () => this.initialRange,
      savedMode: () => this.savedMode,
      indicators: () => this.indicators,
      compare: () => this.compare,
      axisSizer: () => this.axisSizer,
      legendScheduler: () => this.legendScheduler,
      tickReplay: () => this.tickReplay,
    });
    this.tickReplay = new ChartTickReplay({
      el,
      disposed: () => this.disposed,
      view: () => this.view,
      bars: () => this.bars,
      setBarsRef: (bars, owned) => {
        this.bars = bars;
        this.barsOwned = owned;
      },
      rawHistory: () => this.rawHistory,
      history: () => this.history,
      setHistory: (h) => { this.history = h; },
      ready: () => this.ready,
      setReady: (ready) => { this.ready = ready; },
      setHoverIndex: (index) => { this.hoverIndex = index; },
      financialHoverTime: () => this.financialHoverTime,
      setFinancialHoverTime: (t) => { this.financialHoverTime = t; },
      regularFilterActive: () => this.regularFilterActive(),
      clearPendingKeep: () => this.timeTravel.clearPendingKeep(),
      clearPendingDraw: () => {
        this.pendingDraw.clear();
        this.pendingViewportNotify = false;
      },
      queuePendingDraw: (t, bar) => { this.pendingDraw.set(t, bar); },
      exposeBarsToE2e: () => this.exposeBarsToE2e(),
      withDataGuard: (f) => this.withDataGuard(f),
      preserveTime: (change) => this.preserveTime(change),
      setBars: (bars) => this.setBars(bars),
      fitInitialRange: () => this.timeTravel.fitInitialRange(),
      fitEndingAt: (endT) => this.timeTravel.fitEndingAt(endT),
      clearPendingEnd: () => this.timeTravel.clearPendingEnd(),
      hideOlderLoading: () => this.timeTravel.hideOlderLoading(),
      emitReady: () => this.emitReady(),
      refreshReady: () => this.refreshReady(),
      updateHistoryEnd: () => this.timeTravel.updateHistoryEnd(),
      onStatus: (status) => this.onStatus(status),
      initialRange: () => this.initialRange,
      feed: () => this.feed,
      fineBars: () => this.fineBars,
      indicators: () => this.indicators,
      compare: () => this.compare,
      daySeparators: () => this.daySeparators,
      legendScheduler: () => this.legendScheduler,
      syncCompare: () => this.syncCompare(),
      syncMicroFeeds: () => this.syncMicroFeeds(),
      stopMicroFeeds: () => this.stopMicroFeeds(),
      renderBadge: () => this.timeTravel.renderBadge(),
    });
    this.initialRange = new InitialRange(
      () => this.chart.timeScale(),
      () => ({ width: el.clientWidth, height: el.clientHeight }),
      (callback) => requestAnimationFrame(callback),
    );
    this.hostResize = new ResizeObserver(() => {
      this.initialRange.hostResized();
      if (this.timeTravel.hasPendingEnd()) requestAnimationFrame(() => this.timeTravel.flushPendingEnd());
    });
    this.hostResize.observe(el);
    this.chart = createChart(el, { ...this.axisSizer.chartOptions(), autoSize: true });
    this.axisLabels = new AxisLabelCache(this.chart, () => this.legendScheduler.scheduleFrame(), (series) => series === this.main.api);
    this.chart.chartElement().addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    for (const type of USER_MOVE_STARTS) this.chart.chartElement().addEventListener(type, this.startUserMove, { capture: true, passive: true });
    for (const type of USER_MOVE_ENDS) window.addEventListener(type, this.endUserMove, true);
    this.detachWheelZoomGuard = attachChartPageZoomGuard(el);
    // 주 시리즈를 바꿔 붙이는 동안 가격 pane이 비어도 라이브러리가 지우지 않게 한다. 지우면 지표 패널이 0번이 된다.
    this.chart.panes()[0]?.setPreserveEmptyPane(true);
    this.main = addMainSeries(this.chart, "candle", this.tokens, false, this.axisSizer.lastPriceHost, this.axisSizer.priceAxisGeometry());
    this.crosshairMarker = new CrosshairMarker({ element: el, chart: this.chart, bars: () => this.bars, period: () => this.period() });
    el.addEventListener("pointerenter", this.refreshVisibility);
    el.addEventListener("pointerleave", this.clearPointedBar);
    this.legend = new Legend(el, {
      projectRows: (tier) => [this.indicatorLegend.projection(tier), this.compareLegend.projection()],
      readViewport: () => ({
        pricePane: this.legendScheduler.paneBounds()[0] ?? null,
        axisWidth: this.chart.priceScale("right").width() + this.axisSizer.leftAxisWidth(),
      }),
      applyTier: (tier) => this.indicatorLegend.setTier(tier),
    });
    this.extremeTags = new ExtremeTags(el);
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
        priceAxisGeometry: () => this.axisSizer.priceAxisGeometry(),
        requestFrame: () => this.legendScheduler.requestLegendSources("indicators"),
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
      this.legendScheduler.markPaneLayoutDirty();
      this.refreshVisibility();
      this.crosshairMarker.refresh();
      this.axisSizer.applyAxisWidth();
      this.indicators.applyStretch();
      this.notifyDrawingTargets();
      this.reportCorner();
      this.legendScheduler.scheduleFrame();
    });
    this.resize.observe(el);
    this.panelControls = new PanelControls(el, this.chart, () => {
      this.legendScheduler.markPaneLayoutDirty();
      this.notifyDrawingTargets();
      this.legendScheduler.scheduleFrame();
    }, () => {
      this.legendScheduler.markPaneLayoutDirty();
      const shown = this.indicators.stretches();
      const drawn = this.view ? chartPanels(this.view.settings, this.view.period, !isIndexCode(this.view.symbol)) : [];
      let n = 0;
      const now = (this.view?.settings.panels ?? []).map((p) => drawn.some((d) => d.id === p.id) ? shown[n++] ?? p.stretch : p.stretch);
      deps.onPanelStretch?.(now);
      this.notifyDrawingTargets();
      this.legendScheduler.scheduleFrame();
    });
    this.panelDnd = new PanelDnd(el, {
      panes: () => this.legendScheduler.paneBounds(),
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
        return x === null ? null : x + this.axisSizer.plotLeftOffset();
      },
      axisHeight: () => this.chart.timeScale().height(),
      lineColor: () => this.tokens.text2,
      probe: (signal) => {
        const view = this.view;
        return view ? fetchLatest({ symbol: view.symbol, venue: view.venue, period: view.period }, signal) : Promise.reject(new ApiRequestError("internal", "열린 봉 열이 없습니다"));
      },
      replace: () => {
        if (this.disposed || this.tickReplay.isActive() || this.feed.activeDate !== null || this.view === null) {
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
        reset: (h) => this.timeTravel.onReset(h),
        jumpEntered: (h) => this.timeTravel.onJumpEntered(h),
        modeChanged: () => this.timeTravel.onModeChanged(),
        prepended: (h, added, more) => this.timeTravel.onPrepended(h, added, more),
        failed: (e) => this.timeTravel.onFailed(e),
        olderFailed: (e) => this.timeTravel.onOlderFailed(e),
        olderLoading: () => this.timeTravel.onOlderLoading(),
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
        requestFrame: () => this.legendScheduler.requestLegendSources("compare"),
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
      if (changed) this.legendScheduler.scheduleLegendPaint();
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
      if (r && this.userMove !== null && r.from < this.userMove.from) this.timeTravel.markSoughtPast();
      this.timeTravel.ensureOlderCover();
      this.timeTravel.updateHistoryEnd();
      if (this.timeTravel.isPastView()) this.timeTravel.renderBadge();
      this.compare.coverFrom(this.legendScheduler.leftT());
      if (this.view?.settings.compare.length) this.legendScheduler.renderLegend();
      this.notifyViewport();
      this.legendScheduler.scheduleFrame();
    });
    this.chart.timeScale().subscribeSizeChange(() => {
      this.notifyViewport();
      this.legendScheduler.scheduleFrame();
    });
    // 캔버스 글자는 글꼴을 다 받은 뒤 다시 그려야 Pretendard로 보인다.
    void document.fonts?.ready.then(() => {
      if (!this.disposed) {
        invalidateAxisMeasureCache();
        this.indicatorLegend.invalidatePanelLayout();
        this.legendScheduler.markPaneLayoutDirty();
        this.axisSizer.resetAxisFloors();
        this.chart.applyOptions({ layout: { fontFamily: this.tokens.fontFamily } });
        this.legendScheduler.scheduleFrame();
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
      if (prev) this.axisSizer.resetAxisFloors();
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
    const preserveTickReplay = this.tickReplay.isActive() && preservesTickReplay(prev, next);
    if (targetChanged) {
      const wasArchiveTickReplay = this.tickReplay.isArchive();
      if (this.tickReplay.isActive() && !preserveTickReplay) {
        this.tickReplay.detach();
      }
      if (!preserveTickReplay) {
        const directJumpDate = this.timeTravel.prepareTargetChange(prev, next, wasArchiveTickReplay);
        if (prev && prev.symbol !== next.symbol) this.axisSizer.resetAxisFloors();
        if (prev && isIndexCode(prev.symbol) !== isIndex) {
          this.main.api.applyOptions({ priceFormat: priceFormat(isIndex, this.axisSizer.priceAxisGeometry()) });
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
        this.timeTravel.clearPendingEnd();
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
      this.legendScheduler.markPaneLayoutDirty();
      this.axisSizer.resetAxisFloors();
      const configs = chartIndicators(next.settings, next.period, !isIndex);
      const panels = chartPanels(next.settings, next.period, !isIndex);
      this.withDataGuard(() => {
        this.preserveTime(() => this.indicators.setConfigs(configs, panels));
        this.axisSizer.syncLeftPriceScale();
      });
      this.notifyDrawingTargets();
    }
    if (prev !== null && prev.settings.candlesOnTop !== next.settings.candlesOnTop) this.indicators.syncPriceOrder();
    if (prev !== null && prev.settings.scalePriceOnly !== next.settings.scalePriceOnly) this.indicators.syncPriceScale();
    if (targetChanged || configsChanged) this.syncMicroFeeds();
    if (preserveTickReplay && this.tickReplay.isActive()) {
      this.tickReplay.applyCurrentFrame(true);
    } else if (!targetChanged && prev !== null && prev.settings.regularHoursOnly !== next.settings.regularHoursOnly && isIntraday(next.period)) {
      if (this.tickReplay.isActive()) {
        this.tickReplay.applyCurrentFrame(true);
      } else if (this.rawHistory !== null) {
        this.reapplyHistory();
      }
    } else if (!targetChanged && prev && prev.settings.visibleBars !== next.settings.visibleBars) {
      this.timeTravel.refitInitialRange();
      this.timeTravel.coverNextFrame();
    }
    if (prev?.settings.showExtremes !== next.settings.showExtremes || prev?.settings.extremeBasis !== next.settings.extremeBasis) this.legendScheduler.scheduleFrame();
    this.indicators.setPreview(next.previewIndicator ?? null);
    this.syncCompare();
    this.timeTravel.renderBadge();
    this.daySeparators.sync();
    this.legend.setDisplay(next.settings);
    this.legendScheduler.requestLegendSources("base", "indicators", "compare");
    this.legendScheduler.renderLegend();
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
    this.legendScheduler.scheduleFrame();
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
    this.legendScheduler.requestLegendSources("indicators");
    this.legendScheduler.renderLegend();
  }

  setViTimes(times: readonly UnixSeconds[]): void {
    this.preserveTime(() => this.indicators.setViTimes(times), true);
    this.legendScheduler.requestLegendSources("indicators");
    this.legendScheduler.renderLegend();
  }

  private readonly priceAlertLines = new PriceAlertLines();

  setPriceAlerts(prices: readonly number[]): void {
    if (this.disposed) return;
    this.priceAlertLines.setPrices(prices, this.main.api, this.tokens.accent, this.el);
  }

  /** 같은 봉 열을 처음부터 다시 받는다(오류 뒤 `다시 시도`). */
  reload(): void {
    if (!this.view) return;
    if (this.tickReplay.reload(this.view.period)) return;
    this.timeTravel.onReloadReset();
    this.ready = null;
    this.onStatus({ kind: "loading" });
    this.feed.reload();
    this.compare.reload();
  }

  /** 실패한 과거 페이지를 다시 받는다(과거 봉 오류의 `다시 시도`). */
  retryOlder(): void {
    this.timeTravel.retryOlder();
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
    this.axisSizer.resetAxisFloors();
    this.legendScheduler.markPaneLayoutDirty();
    this.chart.applyOptions(this.axisSizer.chartOptions(false));
    applyMainColors(this.main, tokens);
    this.indicators.setTheme();
    this.compare.setTheme();
    this.daySeparators.sync();
    this.priceAlertLines.sync(this.main.api, this.tokens.accent, this.el);
    this.legendScheduler.requestLegendSources("indicators", "compare");
    this.legendScheduler.renderLegend();
  }

  setTickReplay(config: ChartTickReplayConfig | null): void {
    this.tickReplay.setTickReplay(config);
  }

  isTickReplayActive(): boolean {
    return this.tickReplay.isActive();
  }

  dispose(): void {
    this.disposed = true;
    this.timeTravel.dispose();
    this.rawFinancials = null;
    this.tickReplay.detach();
    this.axisSizer.dispose();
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
    this.legendScheduler.dispose();
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.resize.disconnect();
    this.hostResize.disconnect();
    this.unwatch();
    this.stopMicroFeeds();
    this.feed.dispose();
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
    const pane = this.legendScheduler.firstNotifiedPaneBounds() ?? { top: 0, height: this.chart.panes()[0]?.getHeight() ?? 0 };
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
        left: this.axisSizer.plotLeftOffset(),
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
    this.timeTravel.onFocusVisibleRange();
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
      bounds: bounds ?? this.legendScheduler.paneBounds()[0] ?? { top: 0, height: this.el.clientHeight },
      state: "shown",
      format: (value: number) => formatPrice(value, isIndexCode(this.view?.symbol ?? "")),
      magnet: ohlcSource(this.bars),
      label: "가격",
    };
  }

  private drawingTargets(): readonly DrawingTarget[] {
    const bounds = this.legendScheduler.paneBounds();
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

  applyAxisWidth(): void {
    this.axisSizer.applyAxisWidth();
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
      refit ? () => this.timeTravel.refitInitialRange() : null,
    ));
  }

  private recreateMain(isIndex: boolean): void {
    this.indicators.flush();
    this.preserveTime(() => {
      const replaced = this.main;
      this.indicators.detachMainSeries(replaced.api);
      this.main = addMainSeries(this.chart, this.view?.settings.style ?? "candle", this.tokens, isIndex, this.axisSizer.lastPriceHost, this.axisSizer.priceAxisGeometry());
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
    this.legendScheduler.requestLegendSources("base", "indicators", "compare");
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

  private visibleFinancials(): FinancialsPage | null {
    if (this.rawFinancials === null) return null;
    const cutoff = this.timeTravel.activeCutoff();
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
    return this.view?.period === "D" ? cutHistory(base, this.timeTravel.activeCutoff()) : base;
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
      if (bars.length > 0) this.timeTravel.fitInitialRange();
    });
    this.compare.coverFrom(this.legendScheduler.leftT());
    const latest = bars[bars.length - 1];
    if (latest) {
      this.timeTravel.publishReady({
        kind: "ready",
        latest,
        prev: bars[bars.length - 2] ?? null,
        isCurrent: h.current !== null && latest.t === h.current.t,
        olderError: this.ready?.olderError ?? null,
        olderLoading: this.ready?.olderLoading ?? false,
        historyEnd: null,
      });
      this.timeTravel.updateHistoryEnd();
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
    if (!this.tickReplay.isActive() && this.savedMode.active) {
      useOutageStore.getState().noteRecovery();
      return;
    }
    this.rawHistory = raw;
    if (this.tickReplay.isActive()) return;
    useOutageStore.getState().noteServed();
    if (this.timeTravel.isCutoffBlockingRealtime()) {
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
        if (prevLen === 0) this.timeTravel.fitInitialRange();
      });
    }
    this.indicators.advance(h, bar, kind);
    if (tail && prevRealtimeSeen === this.realtimeSeen && prevStalledAt === this.stalledAt) {
      this.legendScheduler.requestTailLegendSources(this.bars.length - 1);
    } else {
      this.legendScheduler.requestLegendSources("base", "indicators", "compare");
    }
    this.refreshReady();
    if (!tail && prevLen === 0 && this.bars.length > 0) this.notifyViewport();
  }

  private onConnection(c: Connection): void {
    const previousStalledAt = this.stalledAt;
    const live = c.socket === "open" && c.status.realtime === "live";
    if (this.realtimeLive && !live && this.stalledAt === null) this.stalledAt = this.lastRealtimeAt ?? nowSeconds();
    this.realtimeLive = live;
    if (previousStalledAt !== this.stalledAt) this.legendScheduler.requestLegendSources("base");
    this.legendScheduler.scheduleFrame();
  }

  private reportedCorner = { width: 0, height: 0 };

  setCellId(cellId: string): void {
    this.indicatorLegend.setCellId(cellId);
  }

  endJumpMode(): void {
    this.timeTravel.endJumpMode();
  }

  returnToLive(): void {
    this.timeTravel.returnToLive();
  }

  jumpBadgeState(): JumpBadgeState | null {
    return this.timeTravel.jumpBadgeState();
  }

  jumpAnchor(): JumpAnchor | null {
    return this.timeTravel.jumpAnchor();
  }

  jumpTo(request: JumpRequest): Promise<JumpOutcome> {
    return this.timeTravel.jumpTo(request);
  }

  loadDailyDate(date: KstDate): Promise<JumpOutcome> {
    return this.timeTravel.loadDailyDate(date);
  }

  jumpToDate(date: KstDate): Promise<JumpOutcome | "live"> {
    return this.timeTravel.jumpToDate(date);
  }

  stepJumpDate(dir: -1 | 1): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    return this.timeTravel.stepJumpDate(dir);
  }

  fitRangeEndingAt(endT: UnixSeconds): IRange<number> | null {
    return this.timeTravel.fitRangeEndingAt(endT);
  }

  setActive(active: boolean): void {
    this.refreshVisibility();
    if (this.legendScheduler.isActive() === active) return;
    if (!this.legendScheduler.setActive(active)) {
      this.stopMicroFeeds();
      return;
    }
    this.syncMicroFeeds();
  }
  private reportCorner(): void {
    const width = this.chart.priceScale("right").width();
    const height = this.chart.timeScale().height();
    if (width === this.reportedCorner.width && height === this.reportedCorner.height) return;
    this.reportedCorner = { width, height };
    this.onCorner?.(this.reportedCorner);
  }

  private drawFrame(time: number): void {
    this.flushPendingDraw();
    this.compare.flush(this.bars);
    this.indicators.flush();
    this.axisSizer.fitAxisWidth();
    if (this.axisLabels.refresh(++this.axisFrame, time)) this.legendScheduler.scheduleFrame();
    this.legendScheduler.renderLegend();
    this.renderExtremes();
    this.crosshairMarker.refresh();
  }

  private renderExtremes(): void {
    const view = this.view;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const info = view?.settings.showExtremes && this.bars.length && range ? this.main.api.barsInLogicalRange(range) : null;
    const paneLeft = this.axisSizer.plotLeftOffset();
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

  private withFirstPageLimit<Q extends BarsQuery>(q: Q): Q {
    const settings = this.view?.settings;
    if (q.before !== undefined || q.limit !== undefined || !settings || settings.visibleBars !== null || this.tickReplay.isActive() || !isIntraday(q.period)) return q;
    const measured = this.el.clientWidth;
    return { ...q, limit: minuteBarsFitting(measured > 0 ? measured : window.innerWidth) };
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
    const liveAllowed = this.feed.activeDate === null && !this.tickReplay.isActive();
    this.indicators.setMicroLive(liveAllowed);
    const eligible = this.legendScheduler.isActive() && liveAllowed && view !== null && socket !== undefined && !isIndexCode(view.symbol) && isIntraday(view.period);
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
    const shown = this.feed.activeDate === null && !this.tickReplay.isActive() ? compareEntries(view) : [];
    this.compare.setCodes(shown, { period: view.period, venueFor: (code) => compareVenue(code, view) });
  }
}
