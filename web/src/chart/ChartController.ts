import {
  createChart,
  TrackingModeExitMode,
  type IChartApi,
  PriceScaleMode,
  type UTCTimestamp,
} from "lightweight-charts";
import { AxisLabelCache } from "./axisLabelCache";
import { PriceAlertLines } from "./priceAlertLines";
import { invalidateAxisMeasureCache } from "./axisFormat";
import { AxisSizer } from "./axisSizer";
import { SavedMode } from "./savedMode";
import { useOutageStore } from "../api/outage/outageStore";
import { serverNow, useServerClock } from "../api/serverClock";
import { isPublicMode, useServerCalendarStore } from "../api/serverMode";
import { fetchDaySummary } from "../api/userData";
import { type BarsQuery, effectiveRegularHours, fetchBarsPage, fetchJumpPage, type SeriesKey } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { FinancialsPage } from "../api/generated/FinancialsPage";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import type { Quote } from "../api/generated/Quote";
import type { SubErrorCode } from "../api/generated/SubErrorCode";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { ApiRequestError } from "../api/http";
import { withReadRetry } from "../api/retry";
import { formatPrice } from "../lib/format";
import { isIndexCode, minutePeriodMinutes, PERIOD_LABEL, symbolSub } from "../lib/symbol";
import { venueLabel } from "../lib/venue";
import { type ShownRejection, shownRejection } from "../feed/shownRejection";
import { keepSeriesLive } from "../feed/keptLive";
import { seriesReadByAlerts } from "./indicators/alertJudge";
import { preservesTickReplay } from "../features/tick-replay/scope";
import { copyDisplayBars, displayLength, type FetchPage, filterRegularHistory, type History } from "./barFeed";
import { type JumpAnchor, type JumpOutcome } from "./barJump";
import { ChartMatchedDay } from "./chartMatchedDay";
import { type ChartMoment, drawsRealtime, followsMarket, hidesToday, showsNow } from "./chartMoment";
import { ChartTickReplay } from "./chartTickReplay";
import { ChartTimeTravel } from "./chartTimeTravel";
import { ChartMicroFeeds } from "./microFeeds";
import {
  barIndexAfter,
  barIndexAt,
  barIndexAtOrAfter,
  type CellStatus,
  type CellView,
  type ChartBarsView,
  type ChartTickReplayConfig,
  type ChartViewportSnapshot,
  type ControllerDeps,
  type HistoryEnd,
  type HoverBar,
  type JumpRequest,
  type QuotePreviousClose,
} from "./chartTypes";
import { compareEntries, LegendScheduler } from "./legendScheduler";
import { CompareLayer, compareVenue } from "./compare";
import { CompareLegend } from "./compareLegend";
import { CrosshairMarker } from "./crosshairMarker";
import { type BarInterval, barInterval, crosshairVisible, matchingBarTime, type PointedBar, type PointedBarListener } from "./crosshairSync";
import { DayLevelsFeed } from "./dayLevelsFeed";
import { DaySeparators } from "./daySeparators";
import { PaneLeftAxes } from "./paneLeftAxis";
import { cutHistory } from "./dayCutoff";
import { ohlcSource } from "./drawings/magnet";
import type { DrawingTarget } from "./drawings/panelTarget";
import { EXTREME_LANE_PX, type ExtremeBox, extremeChange, type ExtremeTag, ExtremeTags, MARK_LANE_PX } from "./extremeTags";
import { FineBars } from "./fineBars";
import type { JumpBadgeState } from "./jumpBadge";
import { type FetchJump, JumpableFeed } from "./jumpFeed";
import { type Extreme, findExtremes } from "./extremes";
import { openIndicatorPort } from "./indicators/client";
import { cutFinancialsPage } from "./indicators/financialFamily";
import { IndicatorLayer } from "./indicators/layer";
import type { ChartScriptInputs } from "./indicators/protocol";
import { materialsIn } from "./indicators/materials";
import { PanelControls } from "./panelControls";
import { PanelDnd } from "./panelDnd";
import { IndicatorLegend, type PaneBounds } from "./indicators/legendRows";
import { chartIndicators, chartPanels } from "./indicators/shown";
import { hasCustomIndicator } from "./indicators/custom";
import { followCustomIndicators, useCustomIndicators } from "../stores/customIndicators";
import { isHistoryTailChange } from "./indicators/sync";
import { Legend, legendParts } from "./legend";
import { samePriceLine } from "./priceLine";
import { expectedPriceOverride, lastDataOf, type LastPriceOverride } from "./lastPriceTag";
import { addMainSeries, applyMainColors, type BarColors, type MainSeries, priceFormat, repainted, setMainData, updateMainBar } from "./series";
import { type PriceScale, shownScale } from "./settings";
import { composeSnapshot, snapshotFileName } from "./snapshot";
import { sameSign } from "./indicators/signLook";
import { type ThemeTokens, withCandleColors } from "./theme";
import { tradingHoursForTime } from "../lib/marketSession";
import { fromChartTime, isIntraday, isRegularHoursBar, toChartTime } from "../lib/time";
import type { ChartExtension, ExtensionFactory } from "./extensions";
import { ChartViewport } from "./chartViewport";
import { ShownBars } from "./shownBars";
import { minuteBarsFitting } from "./initialRange";
import { effectiveRightOffset, showsWholeHistory } from "./rightOffset";
import { attachChartPageZoomGuard } from "./wheelZoomGuard";
import { readTimeScaleCoords } from "./timeScaleCoords";
import { TickReplayOverlay } from "./tickReplayOverlay";

export type { CellStatus, CellView, ChartBarsView, ChartTickReplayConfig, ChartViewportSnapshot, ControllerDeps, HistoryEnd, JumpRequest };

const USER_MOVE_STARTS = ["mousedown", "touchstart"] as const;
const USER_MOVE_ENDS = ["mouseup", "touchend", "touchcancel"] as const;
const STATUS_INTERVAL_MS = 250;

const SUB_ERROR_TEXT: Record<ShownRejection, string> = {
  realtime_limit: "실시간 한도 초과: 조회 값만 보입니다",
  unknown_symbol: "실시간 시세가 없는 종목: 조회 값만 보입니다",
  bad_request: "실시간 구독 실패: 조회 값만 보입니다",
};

const nowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

const PRICE_MODE: Record<PriceScale, PriceScaleMode> = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Percentage,
};

function sameBarList(a: readonly Bar[], b: readonly Bar[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** 칸 하나의 차트 엔진 래퍼(frontend.md §5.4). React 밖의 명령형 객체다. */
const LEGEND_VALUES_ON_HOVER_QUERY = "(width >= 48rem) and (hover: hover) and (pointer: fine)";

export class ChartController {
  private readonly el: HTMLElement;
  private readonly chart: IChartApi;
  private readonly axisLabels: AxisLabelCache;
  private readonly axisCovers = new Map<symbol, readonly number[]>();
  private coveredAxisTops: readonly number[] = [];
  private axisFrame = 0;
  private main: MainSeries;
  private readonly indicators: IndicatorLayer;
  private readonly panelControls: PanelControls;
  private readonly panelDnd: PanelDnd;
  private readonly indicatorLegend: IndicatorLegend;
  private readonly compare: CompareLayer;
  private readonly compareLegend: CompareLegend;
  private readonly legend: Legend;
  private readonly extremeTags: ExtremeTags;
  private readonly dayLevels: DayLevelsFeed;
  private readonly daySeparators: DaySeparators;
  private readonly paneLeftAxes: PaneLeftAxes;
  private readonly crosshairMarker: CrosshairMarker;
  private readonly pointedListeners = new Set<PointedBarListener>();
  private readonly hoverBarListeners = new Set<(hover: HoverBar | null) => void>();
  private shownHoverBar: HoverBar | null = null;
  private readonly barClickListeners = new Set<(bar: { readonly t: UnixSeconds; readonly period: Period }) => void>();
  private pendingBarClick: { readonly pointerId: number; readonly clientX: number; readonly clientY: number } | null = null;
  private readonly drawingTargetListeners = new Set<() => void>();
  private pointerOwnsCrosshair = false;
  private elVisible = false;
  private elHeight = 0;
  private hovered = false;
  get venueAnchor(): HTMLElement { return this.legend.venueAnchor; }
  get symbolAnchor(): HTMLElement { return this.legend.symbolAnchor; }
  get headElement(): HTMLElement { return this.legend.head; }
  get sourceAnchor(): HTMLElement { return this.legend.sourceAnchor; }
  get reasonAnchor(): HTMLElement { return this.legend.reasonAnchor; }
  private readonly feed: JumpableFeed;
  private userMove: { readonly from: number } | null = null;
  private rawFinancials: { readonly page: FinancialsPage | null; readonly message?: string } | null = null;
  private readonly fineBars: FineBars;
  private readonly onStatus: (s: CellStatus) => void;
  private theme: ThemeTokens;
  private tokens: ThemeTokens;
  private view: CellView | null = null;
  private readonly shown = new ShownBars();
  private readonly viewportListeners = new Set<() => void>();
  private readonly viewport: ChartViewport;
  private disposed = false;
  private extensions = new Set<ChartExtension>();
  private readonly pendingDraw = new Map<UnixSeconds, Bar>();
  private pendingViewportNotify = false;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStatusAt = 0;
  private realtimeSeen = false;
  private lastSubError: SubErrorCode | null = null;
  private readonly unwatch: () => void;
  private readonly unwatchCalendar: () => void;
  private readonly unwatchCustomIndicators: () => void;
  private readonly detachWheelZoomGuard: () => void;
  private readonly microFeeds: ChartMicroFeeds;
  private microFeedsActive = true;
  private readonly tickReplay: ChartTickReplay;
  private readonly tickReplayOverlay: TickReplayOverlay;
  private readonly timeTravel: ChartTimeTravel;
  private readonly matchedDayCoordinator: ChartMatchedDay;
  private readonly resize: ResizeObserver;
  private readonly hostResize: ResizeObserver;
  private readonly axisSizer: AxisSizer;
  private readonly legendScheduler: LegendScheduler;
  private readonly onCorner: ControllerDeps["onCorner"];
  private readonly savedMode: SavedMode;

  constructor(el: HTMLElement, deps: ControllerDeps) {
    this.el = el;
    this.el.dataset.chartHover = "false";
    this.onCorner = deps.onCorner;
    this.theme = deps.tokens;
    this.tokens = deps.tokens;
    this.onStatus = (status) => deps.onStatus(status.kind === "ready" ? { ...status, pastView: this.timeTravel.isPastView() } : status);
    this.elVisible = crosshairVisible(el);
    this.elHeight = el.clientHeight;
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
      bars: () => this.shown.bars,
      history: () => this.shown.history,
      hoverIndex: () => this.shown.hoverIndex,
      expectedQuote: () => this.shownExpectedQuote(),
      quotePreviousClose: () => this.shownPreviousClose(),
      defaultLegendIndex: () => this.tickReplay.defaultLegendIndex(this.shown.bars),
      isFutureBar: (t) => this.tickReplay.isFutureBar(t),
      financialHoverTime: () => this.shown.hoverTime,
      realtimeSeen: () => this.realtimeSeen,
      disposed: () => this.disposed,
      notifyHoverBar: () => this.notifyHoverBar(),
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
      lastPriceOverride: () => this.lastPriceOverride(),
      lastPriceGlow: deps.lastPriceGlow,
      view: () => this.view,
      tokens: () => this.tokens,
      period: () => this.period(),
      viewport: () => this.viewport,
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
      shown: this.shown,
      setRealtimeSeen: (seen) => { this.realtimeSeen = seen; },
      regularFilterActive: () => this.regularIntradayFilterActive(),
      deriveHistory: (raw) => this.deriveHistory(raw),
      setBars: (bars, owned) => this.setBars(bars, owned),
      prependBars: (bars, h) => this.prependBars(bars, h),
      clearPendingDraw: () => {
        this.pendingDraw.clear();
        this.pendingViewportNotify = false;
      },
      exposeBarsToE2e: () => this.exposeBarsToE2e(),
      syncFinancials: () => this.syncFinancials(),
      syncCompare: () => this.syncCompare(),
      syncMicroFeeds: () => this.syncMicroFeeds(),
      notifyViewport: () => this.notifyViewport(),
      onStatus: (status) => this.onStatus(status),
      onJumpBadge: deps.onJumpBadge,
      liveFocus: () => this.matchedDayCoordinator,
      onNotice: deps.onNotice,
      feed: () => this.feed,
      viewport: () => this.viewport,
      savedMode: () => this.savedMode,
      indicators: () => this.indicators,
      compare: () => this.compare,
      axisSizer: () => this.axisSizer,
      legendScheduler: () => this.legendScheduler,
      tickReplay: () => this.tickReplay,
    });
    this.tickReplayOverlay = new TickReplayOverlay();
    this.tickReplay = new ChartTickReplay({
      el,
      chart: () => this.chart,
      disposed: () => this.disposed,
      view: () => this.view,
      tokens: () => this.tokens,
      seriesKey: (view) => this.seriesKey(view),
      shown: this.shown,
      regularFilterActive: () => this.regularIntradayFilterActive(),
      clearPendingKeep: () => this.timeTravel.clearPendingKeep(),
      clearPendingDraw: () => {
        this.pendingDraw.clear();
        this.pendingViewportNotify = false;
      },
      queuePendingDraw: (t, bar) => { this.pendingDraw.set(t, bar); },
      exposeBarsToE2e: () => this.exposeBarsToE2e(),
      setBars: (bars) => this.setBars(bars),
      hideOlderLoading: () => this.timeTravel.hideOlderLoading(),
      emitReady: () => this.emitReady(),
      refreshReady: () => this.refreshReady(),
      updateHistoryEnd: () => this.timeTravel.updateHistoryEnd(),
      onStatus: (status) => this.onStatus(status),
      onGoCursorChange: deps.onReplayGoCursor,
      viewport: () => this.viewport,
      feed: () => this.feed,
      fineBars: () => this.fineBars,
      indicators: () => this.indicators,
      compare: () => this.compare,
      daySeparators: () => this.daySeparators,
      overlay: () => this.tickReplayOverlay,
      legendScheduler: () => this.legendScheduler,
      syncCompare: () => this.syncCompare(),
      syncMicroFeeds: () => this.syncMicroFeeds(),
      stopMicroFeeds: () => this.stopMicroFeeds(),
      renderBadge: () => this.timeTravel.renderBadge(),
    });
    this.viewport = new ChartViewport({
      scale: () => this.chart.timeScale(),
      size: () => ({ width: el.clientWidth, height: el.clientHeight }),
      bars: () => this.shown.bars,
      period: () => this.period(),
      visibleBars: () => this.view?.settings.visibleBars ?? null,
      narrow: () => this.axisSizer.narrow,
      rightOffset: () => this.axisSizer.rightOffset(),
      endShown: () => {
        if (this.timeTravel.isPastView()) this.timeTravel.renderBadge();
      },
      afterNextPaint: (callback) => requestAnimationFrame(callback),
    });
    this.hostResize = new ResizeObserver(() => this.viewport.hostResized());
    this.hostResize.observe(el);
    this.chart = createChart(el, {
      ...this.axisSizer.chartOptions(),
      autoSize: true,
      ...(deps.crosshairExitsOnTouchEnd ? { trackingMode: { exitMode: TrackingModeExitMode.OnTouchEnd } } : {}),
    });
    this.axisLabels = new AxisLabelCache(
      this.chart,
      () => this.legendScheduler.scheduleFrame(),
      (series) => series === this.main.api,
      (series, lastPrice) => (series === this.main.api ? this.lastPriceOverride()?.price ?? lastPrice : lastPrice),
      (pane) => (this.coveredAxisTops.length > 0 && pane.getHTMLElement() === this.main.api.getPane().getHTMLElement() ? this.coveredAxisTops : []),
    );
    this.chart.chartElement().addEventListener("wheel", this.onWheel, { capture: true, passive: false });
    for (const type of USER_MOVE_STARTS) this.chart.chartElement().addEventListener(type, this.startUserMove, { capture: true, passive: true });
    for (const type of USER_MOVE_ENDS) window.addEventListener(type, this.endUserMove, true);
    this.detachWheelZoomGuard = attachChartPageZoomGuard(el);
    // 주 시리즈를 바꿔 붙이는 동안 가격 pane이 비어도 라이브러리가 지우지 않게 한다. 지우면 지표 패널이 0번이 된다.
    this.chart.panes()[0]?.setPreserveEmptyPane(true);
    this.main = addMainSeries(this.chart, "candle", this.tokens, false, this.axisSizer.lastPriceHost, this.axisSizer.priceAxisGeometry());
    this.main.api.attachPrimitive(this.tickReplayOverlay);
    this.matchedDayCoordinator = new ChartMatchedDay(
      {
        disposed: () => this.disposed,
        chart: () => this.chart,
        view: () => this.view,
        period: () => this.period(),
        bars: () => this.shown.bars,
        history: () => this.shown.history,
        ready: () => this.shown.ready,
        feed: () => this.feed,
        viewport: () => this.viewport,
        timeTravel: () => this.timeTravel,
        axisSizer: () => this.axisSizer,
        compare: () => this.compare,
        legendScheduler: () => this.legendScheduler,
        notifyViewport: () => this.notifyViewport(),
        onMatchedDay: deps.onMatchedDay,
      },
      this.tokens,
    );
    this.matchedDayCoordinator.attach(this.main.api);
    this.crosshairMarker = new CrosshairMarker({ element: el, chart: this.chart, bars: () => this.shown.bars, period: () => this.period(), visible: () => this.canShowCrosshair(), height: () => this.elHeight });
    el.addEventListener("pointerenter", this.onPointerEnter);
    el.addEventListener("pointermove", this.onPointerMove, { passive: true });
    el.addEventListener("pointerleave", this.onPointerLeave);
    el.addEventListener("pointerdown", this.onBarPointerDown);
    el.addEventListener("pointerup", this.onBarPointerUp);
    el.addEventListener("pointercancel", this.onBarPointerCancel);
    this.legend = new Legend(el, {
      projectRows: (tier) => [this.indicatorLegend.projection(tier), this.compareLegend.projection()],
      readViewport: () => ({
        pricePane: this.legendScheduler.paneBounds()[0] ?? null,
        axisWidth: this.chart.priceScale("right").width(),
      }),
      applyTier: (tier) => this.indicatorLegend.setTier(tier),
      onAvoidChange: () => {
        if (this.disposed) return;
        this.syncPriceMargins();
        this.renderExtremes();
      },
    });
    this.extremeTags = new ExtremeTags(el);
    this.daySeparators = new DaySeparators(this.chart, {
      shown: () => this.view !== null && this.view.settings.showDaySeparators && isIntraday(this.view.period),
      bars: () => this.shown.bars,
      color: () => this.tokens.daySep,
      archiveTag: () => this.tickReplay.archiveTag(),
    }, el);
    const fetchLatest = deps.fetchPage ?? fetchBarsPage;
    const fetchAuxiliaryPage: FetchPage = (q, signal) => withReadRetry((s) => fetchLatest(q, s ?? signal), signal);
    this.indicators = new IndicatorLayer(
      {
        chart: this.chart,
        tokens: () => this.tokens,
        isIndex: () => this.view !== null && isIndexCode(this.view.symbol),
        isPercentScale: () => this.view !== null && shownScale(this.view.settings) === "percent",
        period: () => this.period(),
        regularHoursOnly: () => this.regularIntradayFilterActive(),
        alertHits: (hits) => {
          const shown = hits.filter((hit) => this.judgesBar(hit.t));
          if (shown.length > 0) deps.onIndicatorAlerts?.(shown);
        },
        candlesOnTop: () => this.view?.settings.candlesOnTop ?? false,
        scalePriceOnly: () => this.view?.settings.scalePriceOnly ?? false,
        priceAxisGeometry: () => this.axisSizer.priceAxisGeometry(),
        requestFrame: () => this.legendScheduler.requestLegendSources("indicators"),
        guard: (draw) => this.viewport.silently(draw),
        paintBars: (colors) => this.paintBars(colors),
        preserve: (draw) => this.viewport.keep(() => this.chart.batchData(draw)),
        axisFormatted: (pane) => this.axisLabels.record(pane),
        axisCoordinates: (pane) => this.axisLabels.lastCoordinates(pane),
        axisFailed: (pane, error) => this.axisLabels.failed(pane, error),
        seriesKey: (period) => this.view && this.seriesKey({ ...this.view, period }),
      },
      deps.indicators ?? openIndicatorPort,
      {
        fetchQuoteTotals: deps.fetchQuoteTotals,
        fetchQuoteDepth: deps.fetchQuoteDepth,
        ...(deps.socket ? { subscribeFeed: (request, handler) => deps.socket!.subscribeFeed(request, handler) } : {}),
        now: nowSeconds,
      },
      { fetchTickCvd: deps.fetchTickCvd, fetchProgramSeries: deps.fetchProgramSeries },
      { fetchInvestorNetShares: deps.fetchInvestorNetShares },
      { fetchPage: fetchAuxiliaryPage, socket: deps.socket, now: nowSeconds },
    );
    this.paneLeftAxes = new PaneLeftAxes(this.chart, {
      contentAt: (paneIndex) => {
        const axis = this.indicators.leftAxisAt(paneIndex);
        return axis && { series: axis.series, legendBottom: this.indicatorLegend.openPanelExtents().get(axis.panelId)?.bottom ?? 0 };
      },
      tokens: () => this.tokens,
    });
    this.indicators.attachMainSeries(this.main.api);
    this.microFeeds = new ChartMicroFeeds(deps.socket, this.indicators, () => this.disposed);
    this.indicatorLegend = new IndicatorLegend(
      el,
      (id, command, anchor, field) => {
        if (command === "moveUp" || command === "moveDown") {
          const place = this.indicatorLegend.reorderPlaceForStep(id, command === "moveUp" ? -1 : 1);
          if (place) deps.onPriceIndicatorReorder?.(id, place);
          return;
        }
        deps.onIndicatorCommand?.(id, command, anchor, field);
      },
      () => this.legend.fit("content"),
      deps.cellId,
      deps.indicatorScrub,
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
      priceRows: () => this.indicatorLegend.priceRowBoxes(el.getBoundingClientRect()),
      onMerge: (indicatorId, targetPanelId) => deps.onIndicatorMerge?.(indicatorId, targetPanelId),
      onSplit: (indicatorId, insertAt) => deps.onIndicatorSplit?.(indicatorId, insertAt),
      onReorderPrice: (indicatorId, place) => deps.onPriceIndicatorReorder?.(indicatorId, place),
    });
    this.dayLevels = new DayLevelsFeed({
      chart: this.chart,
      el,
      fetchPage: fetchAuxiliaryPage,
      fetchDaySummary: deps.fetchDaySummary ?? fetchDaySummary,
      now: deps.now ?? (() => Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000)),
      regularDailyActive: (view) => this.regularDailyActiveFor(view),
      suppressed: () => hidesToday(this.moment()),
      tokens: this.tokens,
    });
    this.dayLevels.reattach(this.main.api);
    const fetchFirstFitting: FetchPage = (q, signal) => fetchLatest(this.withFirstPageLimit(q), signal);
    const fetchJump = deps.fetchJump ?? fetchJumpPage;
    const fetchJumpFirstFitting: FetchJump = (q, signal) => fetchJump(this.withFirstPageLimit(q), signal);
    this.savedMode = new SavedMode({
      container: el,
      series: () => this.main.api,
      bars: () => this.shown.bars,
      coordinateOf: (t) => this.chart.timeScale().timeToCoordinate(toChartTime(t)),
      axisHeight: () => this.chart.timeScale().height(),
      lineColor: () => this.tokens.text2,
      probe: (signal) => {
        const view = this.view;
        return view ? fetchLatest(this.seriesKey(view), signal) : Promise.reject(new ApiRequestError("internal", "열린 봉 열이 없습니다"));
      },
      replace: () => {
        if (this.disposed || !followsMarket(this.moment()) || this.view === null) {
          this.savedMode.replaceFailed();
          return;
        }
        this.feed.reload();
      },
      onSource: (source) => {
        this.legend.setClosed(source !== null);
        this.legendScheduler.scheduleLegendPaint();
        deps.onSource?.(source);
      },
    });
    this.feed = new JumpableFeed(
      this.savedMode.observe(fetchFirstFitting),
      fetchJumpFirstFitting,
      {
        reset: (h) => {
          this.timeTravel.onReset(h);
          this.dayLevels.sync(this.view, this.tokens);
        },
        jumpEntered: (h) => {
          this.timeTravel.onJumpEntered(h);
          this.dayLevels.sync(this.view, this.tokens);
        },
        modeChanged: () => {
          this.timeTravel.onModeChanged();
          this.dayLevels.sync(this.view, this.tokens);
        },
        prepended: (h, added, more) => this.timeTravel.onPrepended(h, added, more),
        failed: (e) => this.timeTravel.onFailed(e),
        olderFailed: (e) => this.timeTravel.onOlderFailed(e),
        olderLoading: () => this.timeTravel.onOlderLoading(),
        reloadCoverFrom: () => this.timeTravel.reloadCoverFrom(),
        live: (h, bar) => this.onRealtime(h, bar, "live"),
        confirmed: (h, bar) => this.onRealtime(h, bar, "confirmed"),
        closing: (bar) => {
          if (this.judgesBar(bar.t)) this.indicators.noteBarEnded(bar.t);
        },
        closed: (_history, bar) => this.onBarClosed(bar),
        subError: (code) => {
          this.lastSubError = code;
          this.syncNotice();
        },
      },
      deps.socket,
    );
    this.compare = new CompareLayer(
      {
        chart: this.chart,
        tokens: () => this.tokens,
        requestFrame: () => this.legendScheduler.requestLegendSources("compare"),
        guard: (draw) => this.viewport.silently(draw),
      },
      fetchAuxiliaryPage,
      deps.socket,
    );
    this.fineBars = new FineBars(fetchAuxiliaryPage, deps.socket);
    this.unwatch = deps.socket?.watch(() => this.onConnection()) ?? (() => {});
    this.unwatchCustomIndicators = useCustomIndicators.subscribe((state, prev) => {
      if (state.entries === prev.entries || !this.view || !hasCustomIndicator(this.view.settings.indicators)) return;
      this.applyIndicatorConfigs(this.view);
      this.syncMicroFeeds();
      this.legendScheduler.scheduleFrame();
    });
    this.unwatchCalendar = useServerCalendarStore.subscribe((state, prev) => {
      if (state.tradingHours === prev.tradingHours) return;
      this.refilterForTradingHours();
      this.indicators.refreshTradingHours();
    });

    this.chart.subscribeCrosshairMove((p) => {
      const changed = this.shown.pointAt(typeof p.time === "number" ? fromChartTime(p.time) : null);
      if (changed) this.legendScheduler.scheduleLegendPaint();
      if (p.sourceEvent) this.pointerOwnsCrosshair = true;
      if (this.pointedListeners.size === 0 || !this.pointerOwnsCrosshair) return;
      const bar = this.shown.hoverIndex === null ? undefined : this.shown.bars[this.shown.hoverIndex];
      const onChart = p.point !== undefined && this.canShowCrosshair();
      if (onChart && bar !== undefined) this.emitPointedBar(barInterval(bar.t, this.period()), bar.c);
      else this.emitPointedBar(null, null, onChart && p.point !== undefined && this.isAfterLastBar(p.point.x));
    });
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      const r = this.viewport.rangeChanged();
      if (r === "own") return;
      if (r && this.userMove !== null && r.from < this.userMove.from) this.viewport.markSoughtPast();
      this.tickReplay.onUserRangeChange(this.userMove !== null);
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
        this.chart.applyOptions({ layout: { fontFamily: this.tokens.fontFamily } });
        this.legendScheduler.scheduleFrame();
      }
    });
  }

  /** 칸의 설정을 맞춘다. 바뀐 부분만 반영한다. */
  apply(next: CellView): void {
    const prev = this.view;
    this.view = next;
    if (!sameSign(prev?.settings.candleColors, next.settings.candleColors)) this.setTheme(this.theme);
    if (prev?.symbol !== next.symbol) {
      this.lastSubError = null;
      this.matchedDayCoordinator.clearState();
    } else if (isIntraday(next.period)) {
      this.matchedDayCoordinator.clearState();
    }
    const isIndex = isIndexCode(next.symbol);
    const prevRegular = prev !== null && this.regularSeriesActiveFor(prev);
    const nextRegular = this.regularSeriesActiveFor(next);
    const regularChanged = prev !== null && prevRegular !== nextRegular;
    const prevUnsupported = prev !== null && this.regularCalendarUnsupportedFor(prev);
    const nextUnsupported = this.regularCalendarUnsupportedFor(next);
    this.legend.setHead({
      name: next.info?.name ?? next.symbol,
      sub: symbolSub(next.symbol, next.info),
      regularHoursOnly: nextRegular,
    });

    if (prev?.settings.style !== next.settings.style) this.recreateMain(isIndex);
    const scale = shownScale(next.settings);
    if (!prev || shownScale(prev.settings) !== scale) {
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
    const reopenSeries = targetChanged || (regularChanged && !this.tickReplay.isActive());
    if ((prev !== null && targetChanged) || !next.settings.showLegend) this.indicatorLegend.closeFold();
    const preserveTickReplay = this.tickReplay.isActive() && targetChanged && preservesTickReplay(prev, next);
    if (reopenSeries) {
      const wasArchiveTickReplay = this.tickReplay.isArchive();
      if (this.tickReplay.isActive() && !preserveTickReplay) {
        this.tickReplay.detach();
      }
      if (!preserveTickReplay) {
        this.matchedDayCoordinator.captureVisibleSpan();
        const directJumpDate = this.timeTravel.prepareTargetChange(prev, next, wasArchiveTickReplay);
        if (prev && isIndexCode(prev.symbol) !== isIndex) {
          this.main.api.applyOptions({ priceFormat: priceFormat(isIndex, this.axisSizer.priceAxisGeometry()) });
          this.indicators.refreshPriceFormat();
        }
        this.clearPointedBar();
        this.crosshairMarker.show(null);
        this.shown.rawHistory = null;
        this.shown.history = null;
        this.viewport.release();
        this.shown.ready = null;
        this.lastSubError = null;
        this.legend.setNotice(null);
        this.savedMode.reset();
        this.main.painted = undefined;
        this.setBars([], true);
        this.indicators.clear();
        this.onStatus({ kind: "loading" });
        const key = this.seriesKey(next);
        this.feed.open(key, directJumpDate ? { date: directJumpDate } : undefined);
        this.fineBars.open(key);
      } else {
        this.clearPointedBar();
        this.crosshairMarker.show(null);
        this.shown.clearHover();
      }
    }
    if (reopenSeries || prev?.regularClosed !== next.regularClosed || prevUnsupported !== nextUnsupported) this.syncNotice();
    const configsChanged = prev?.period !== next.period || (prev !== null && isIndexCode(prev.symbol) !== isIndex) || prev?.settings.indicators !== next.settings.indicators || prev?.settings.panels !== next.settings.panels;
    if (targetChanged) {
      this.indicators.setQuoteTarget({ symbol: next.symbol, venue: next.venue, period: next.period }, !configsChanged);
      this.indicators.setMicroTarget({ symbol: next.symbol, period: next.period }, !configsChanged);
      this.indicators.setInvestorTarget({ symbol: next.symbol, period: next.period }, !configsChanged);
    }
    this.indicators.setGhost(next.ghost ?? null);
    if (configsChanged) {
      if (hasCustomIndicator(next.settings.indicators)) void followCustomIndicators();
      this.applyIndicatorConfigs(next);
    }
    if (prev !== null && prev.settings.candlesOnTop !== next.settings.candlesOnTop) this.indicators.syncPriceOrder();
    if (prev !== null && prev.settings.scalePriceOnly !== next.settings.scalePriceOnly) this.indicators.syncPriceScale();
    if (targetChanged || configsChanged) this.syncMicroFeeds();
    if (preserveTickReplay && this.tickReplay.isActive()) {
      this.tickReplay.onPeriodSwitch();
    } else if (!targetChanged && regularChanged && isIntraday(next.period) && this.tickReplay.isActive()) {
      this.tickReplay.reloadPriorBars();
    } else if (!reopenSeries && prev && prev.settings.visibleBars !== next.settings.visibleBars) {
      this.viewport.refit();
      this.timeTravel.coverNextFrame();
    } else if (
      !reopenSeries
      && prev
      && !this.tickReplay.isActive()
      && !this.timeTravel.isPastView()
      && !showsWholeHistory(next.period, next.settings.visibleBars)
      && prev.settings.rightOffset !== next.settings.rightOffset
      && effectiveRightOffset(prev.settings) !== effectiveRightOffset(next.settings)
    ) {
      this.viewport.refitRightOffset();
      this.timeTravel.coverNextFrame();
    }
    if (prev?.settings.showExtremes !== next.settings.showExtremes || prev?.settings.extremeBasis !== next.settings.extremeBasis) this.legendScheduler.scheduleFrame();
    this.indicators.setPreview(next.previewIndicator ?? null);
    const ghostLines = this.indicators.ghostLineCount();
    if (ghostLines > 0) this.el.dataset.indicatorGhost = String(ghostLines);
    else delete this.el.dataset.indicatorGhost;
    this.indicators.setFocus(next.focusedIndicator ?? null);
    const midScrub = !targetChanged && next.focusedIndicator != null && prev?.focusedIndicator === next.focusedIndicator;
    this.legend.holdMeasure(midScrub);
    this.syncCompare();
    this.timeTravel.renderBadge();
    this.dayLevels.sync(next, this.tokens);
    if (prev !== null && !samePriceLine(prev.settings.priceLine, next.settings.priceLine)) this.main.api.applyOptions({});
    this.daySeparators.sync();
    this.paneLeftAxes.sync();
    this.legend.setDisplay(next.settings);
    if (midScrub) this.legendScheduler.requestLegendSources("indicators", "compare");
    else this.legendScheduler.requestLegendSources("base", "indicators", "compare");
    this.legendScheduler.renderLegend();
  }

  private syncNotice(): void {
    const rejection = shownRejection(this.lastSubError, { publicMode: isPublicMode(), feedClosed: this.view?.regularClosed === true });
    if (rejection !== null) {
      this.legend.setNotice(SUB_ERROR_TEXT[rejection]);
      return;
    }
    this.legend.setNotice(this.view !== null && this.regularCalendarUnsupportedFor(this.view) ? "일봉 이상 정규장 미적용" : null);
  }

  subscribePointedBar(listener: PointedBarListener): () => void {
    if (this.pointedListeners.size === 0) this.pointerOwnsCrosshair = false;
    this.pointedListeners.add(listener);
    return () => {
      this.pointedListeners.delete(listener);
      if (this.pointedListeners.size === 0) this.pointerOwnsCrosshair = false;
    };
  }

  subscribeHoverBar(listener: (hover: HoverBar | null) => void): () => void {
    this.hoverBarListeners.add(listener);
    return () => {
      this.hoverBarListeners.delete(listener);
    };
  }

  private hoveredBar(): HoverBar | null {
    const index = this.shown.hoverIndex;
    const bar = index === null ? undefined : this.shown.bars[index];
    if (index === null || bar === undefined || bar.t !== this.shown.hoverTime) return null;
    return { bar, previousClose: this.shown.bars[index - 1]?.c ?? null };
  }

  private notifyHoverBar(): void {
    const next = this.hoveredBar();
    const shown = this.shownHoverBar;
    if (next?.bar === shown?.bar && next?.previousClose === shown?.previousClose) return;
    this.shownHoverBar = next;
    for (const listener of this.hoverBarListeners) listener(next);
  }

  subscribeBarClick(listener: (bar: { readonly t: UnixSeconds; readonly period: Period }) => void): () => void {
    this.barClickListeners.add(listener);
    return () => {
      this.barClickListeners.delete(listener);
    };
  }

  canShowCrosshair(): boolean {
    return this.elVisible && this.el.isConnected;
  }

  showSyncedCrosshair(bar: PointedBar): void {
    this.crosshairMarker.show(bar);
  }

  snapCrosshair(symbol: SymbolCode, bar: BarInterval): boolean {
    if (!this.view || this.view.symbol !== symbol || this.shown.ready === null) return false;
    const target = matchingBarTime(bar, { bars: this.shown.bars, period: this.period() });
    if (target !== null) {
      const targetIndex = barIndexAt(this.shown.bars, target);
      const timeScale = this.chart.timeScale();
      const range = timeScale.getVisibleLogicalRange();
      if (targetIndex >= 0 && range !== null) {
        const x = timeScale.timeToCoordinate(toChartTime(target));
        const width = timeScale.width();
        const offscreen = x === null || !Number.isFinite(x) || x < 0 || x > width;
        if (targetIndex < range.from || targetIndex > range.to || offscreen) {
          const span = Math.max(10, range.to - range.from);
          const half = span / 2;
          const maxFrom = Math.max(0, this.shown.bars.length - 1 + this.axisSizer.rightOffset() - span);
          const from = Math.max(0, Math.min(targetIndex - half, maxFrom));
          this.viewport.showRange({ from, to: from + span });
        }
      }
    }
    this.crosshairMarker.show(bar);
    this.legendScheduler.scheduleFrame();
    return true;
  }

  private emitPointedBar(bar: PointedBar, close: number | null, afterLastBar = false): void {
    for (const listener of this.pointedListeners) listener(bar, close, afterLastBar);
  }

  private isAfterLastBar(x: number): boolean {
    const last = this.shown.bars.at(-1);
    if (last === undefined) return false;
    const lastX = this.chart.timeScale().timeToCoordinate(toChartTime(last.t));
    return lastX !== null && x > lastX;
  }

  private legendValuesShown(): boolean {
    return this.hovered || !matchMedia(LEGEND_VALUES_ON_HOVER_QUERY).matches;
  }

  private setHovered(hovered: boolean): void {
    if (this.hovered === hovered) return;
    this.hovered = hovered;
    this.el.dataset.chartHover = hovered ? "true" : "false";
    this.renderExtremes();
  }

  private readonly onPointerEnter = (event: PointerEvent): void => {
    if (event.pointerType !== "touch") this.setHovered(true);
    this.refreshVisibility();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.hovered && event.pointerType !== "touch") this.setHovered(true);
  };

  private readonly onPointerLeave = (): void => {
    this.setHovered(false);
    this.clearPointedBar();
  };

  releasePointer(): void {
    if (!this.hovered) return;
    this.setHovered(false);
    this.clearPointedBar();
    this.chart.clearCrosshairPosition();
  }

  private isChartControlTarget(event: PointerEvent): boolean {
    for (const target of event.composedPath()) {
      if (target instanceof Element && target.matches("[data-chart-control], button, a, input, select, textarea")) {
        return true;
      }
    }
    return false;
  }

  private plotPointOf(event: PointerEvent): { readonly x: number; readonly y: number } | null {
    const rect = this.el.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const timeScale = this.chart.timeScale();
    const plotHeight = rect.height - timeScale.height();
    if (x < 0 || x > timeScale.width() || y < 0 || y >= plotHeight) return null;
    return { x, y };
  }

  private readonly onBarPointerDown = (event: PointerEvent): void => {
    this.pendingBarClick = null;
    if (
      this.barClickListeners.size === 0 ||
      event.button !== 0 ||
      event.defaultPrevented ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      !this.view ||
      this.shown.ready === null ||
      this.isChartControlTarget(event)
    ) {
      return;
    }
    if (this.plotPointOf(event) === null) return;
    this.pendingBarClick = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY };
  };

  private readonly onBarPointerUp = (event: PointerEvent): void => {
    const down = this.pendingBarClick;
    if (!down || event.pointerId !== down.pointerId) return;
    this.pendingBarClick = null;
    if (event.defaultPrevented || !this.view || this.shown.ready === null || this.isChartControlTarget(event)) return;
    if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) >= 5) return;
    const point = this.plotPointOf(event);
    if (point === null) return;
    const logical = this.chart.timeScale().coordinateToLogical(point.x);
    if (logical === null || !Number.isFinite(logical)) return;
    const bar = this.shown.bars[Math.round(logical)];
    if (!bar) return;
    const payload = { t: bar.t, period: this.period() };
    for (const listener of [...this.barClickListeners]) listener(payload);
  };

  private readonly onBarPointerCancel = (event: PointerEvent): void => {
    if (this.pendingBarClick && event.pointerId === this.pendingBarClick.pointerId) {
      this.pendingBarClick = null;
    }
  };

  private readonly refreshVisibility = (): void => {
    this.elVisible = crosshairVisible(this.el);
    this.elHeight = this.el.clientHeight;
    if (!this.elVisible) {
      this.setHovered(false);
      this.clearPointedBar();
    }
  };

  private readonly clearPointedBar = (): void => {
    this.pointerOwnsCrosshair = false;
    this.emitPointedBar(null, null);
  };

  setFinancials(page: FinancialsPage | null, message?: string): void {
    this.rawFinancials = { page, message };
    this.viewport.keep(() => this.indicators.setFinancials(this.visibleFinancials(), message));
    this.legendScheduler.requestLegendSources("indicators");
    this.legendScheduler.renderLegend();
  }

  setViTimes(times: readonly UnixSeconds[]): void {
    this.viewport.keep(() => this.indicators.setViTimes(times));
    this.legendScheduler.requestLegendSources("indicators");
    this.legendScheduler.renderLegend();
  }

  private expectedQuote: Quote | null = null;

  setExpectedQuote(quote: Quote | null): void {
    if (this.disposed || quote === this.expectedQuote) return;
    this.expectedQuote = quote;
    const last = lastDataOf(this.main.api);
    if (last !== null) this.main.api.update(last);
    this.legendScheduler.scheduleLegendPaint();
  }

  private previousClose: QuotePreviousClose | null = null;

  setPreviousClose(previousClose: QuotePreviousClose | null): void {
    if (this.disposed) return;
    this.previousClose = previousClose;
    this.legendScheduler.scheduleLegendPaint();
  }

  private moment(): ChartMoment {
    return {
      bars: this.tickReplay.isActive() ? "replay" : this.savedMode?.active ? "saved" : "live",
      past: this.timeTravel.isPastView(),
      cutoffHeld: this.timeTravel.isCutoffBlockingRealtime(),
      jumped: this.feed.activeDate !== null,
    };
  }

  private showsLiveQuoteOf(symbol: SymbolCode): boolean {
    return symbol === this.view?.symbol && showsNow(this.moment());
  }

  private shownExpectedQuote(): Quote | null {
    const quote = this.expectedQuote;
    return quote !== null && this.showsLiveQuoteOf(quote.symbol) ? quote : null;
  }

  private shownPreviousClose(): number | null {
    const { previousClose } = this;
    return previousClose !== null && this.showsLiveQuoteOf(previousClose.symbol) ? previousClose.price : null;
  }

  private lastPriceOverride(): LastPriceOverride | null {
    if (this.tickReplay.isActive()) return this.tickReplay.lastPriceOverride(this.tokens);
    const quote = this.shownExpectedQuote();
    return quote === null ? null : expectedPriceOverride(quote, this.tokens);
  }

  private readonly priceAlertLines = new PriceAlertLines();

  setPriceAlerts(prices: readonly number[]): void {
    if (this.disposed) return;
    this.priceAlertLines.setPrices(prices, this.main.api, this.tokens.accent, this.el);
  }

  /** 같은 봉 열을 처음부터 다시 받는다(오류 뒤 `다시 시도`). */
  reload(options?: { readonly preserveMicro?: boolean }): void {
    if (!this.view) return;
    if (this.tickReplay.reload(this.view.period)) return;
    this.timeTravel.onReloadReset(options?.preserveMicro === true && isIntraday(this.view.period));
    this.shown.ready = null;
    this.onStatus({ kind: "loading" });
    this.feed.reload();
    this.compare.reload();
    this.dayLevels.reload();
  }

  /** 실패한 과거 페이지를 다시 받는다(과거 봉 오류의 `다시 시도`). */
  retryOlder(): void {
    this.timeTravel.retryOlder();
  }

  snapshot(takenAt: number): { canvas: HTMLCanvasElement; fileName: string } | null {
    const view = this.view;
    if (!view) return null;
    const shot = this.chart.takeScreenshot(true, false);
    const n = this.shown.bars.length;
    const bar = this.shown.bars[n - 1];
    const head = {
      name: view.info?.name ?? view.symbol,
      sub: symbolSub(view.symbol, view.info),
      venue: venueLabel(view.symbol, view.venue),
      period: PERIOD_LABEL[view.period],
      takenAt,
      legend: bar
        ? legendParts({ bar, prev: this.shown.bars[n - 2] ?? null, isCurrent: false, isIndex: isIndexCode(view.symbol), period: view.period }, this.shownPreviousClose())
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
    this.compare.flush(this.shown.bars);
    this.indicators.flush();
    this.theme = tokens;
    this.tokens = withCandleColors(tokens, this.view?.settings.candleColors);
    invalidateAxisMeasureCache();
    this.indicatorLegend.invalidatePanelLayout();
    this.legendScheduler.markPaneLayoutDirty();
    this.chart.applyOptions(this.axisSizer.chartOptions(false));
    applyMainColors(this.main, this.tokens);
    if (this.tickReplay.isActive()) {
      setMainData(this.main, this.shown.bars, this.tokens, this.tickReplay.dimAfterT());
      this.tickReplay.syncOverlay();
    }
    this.indicators.setTheme();
    this.compare.setTheme();
    this.dayLevels.setTheme(this.tokens);
    this.daySeparators.sync();
    this.matchedDayCoordinator.setTheme(this.tokens);
    this.priceAlertLines.sync(this.main.api, this.tokens.accent, this.el);
    this.legendScheduler.requestLegendSources("indicators", "compare");
    this.legendScheduler.renderLegend();
  }

  setTickReplay(config: ChartTickReplayConfig | null): void {
    this.tickReplay.setTickReplay(config);
    this.dayLevels.sync(this.view, this.tokens);
  }

  jumpToReplayCursor(): void {
    this.tickReplay.jumpToReplayCursor();
  }

  isTickReplayActive(): boolean {
    return this.tickReplay.isActive();
  }

  dispose(): void {
    this.disposed = true;
    this.dayLevels.dispose();
    this.matchedDayCoordinator.dispose(this.main.api);
    this.main.api.detachPrimitive(this.tickReplayOverlay);
    this.daySeparators.dispose();
    this.timeTravel.dispose();
    this.rawFinancials = null;
    this.tickReplay.detach();
    this.axisSizer.dispose();
    this.viewport.dispose();
    this.clearPointedBar();
    this.pointedListeners.clear();
    this.hoverBarListeners.clear();
    this.barClickListeners.clear();
    this.pendingBarClick = null;
    this.el.removeEventListener("pointerenter", this.onPointerEnter);
    this.el.removeEventListener("pointermove", this.onPointerMove);
    this.el.removeEventListener("pointerleave", this.onPointerLeave);
    this.el.removeEventListener("pointerdown", this.onBarPointerDown);
    this.el.removeEventListener("pointerup", this.onBarPointerUp);
    this.el.removeEventListener("pointercancel", this.onBarPointerCancel);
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
    this.unwatchCalendar();
    this.unwatchCustomIndicators();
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
    keepSeriesLive(this, []);
  }

  attach(factory: ExtensionFactory): () => void {
    const cover = Symbol("axisCover");
    const coverAxis = (tops: readonly number[]) => {
      if (tops.length === 0) this.axisCovers.delete(cover);
      else this.axisCovers.set(cover, tops);
      this.coveredAxisTops = [...this.axisCovers.values()].flat();
      this.legendScheduler.scheduleFrame();
    };
    const ext = factory({
      el: this.el,
      chart: this.chart,
      series: () => this.main.api,
      bars: () => this.shown.bars,
      view: () => this.view,
      fineBars: this.fineBars,
      drawingTargets: () => this.drawingTargets(),
      onDrawingTargets: (listener) => this.onDrawingTargets(listener),
      coverAxis,
      lastPricePlace: () => this.main.lastTag?.place() ?? null,
      marksMoved: () => this.legendScheduler.scheduleFrame(),
    });
    this.extensions.add(ext);
    return () => {
      if (!this.extensions.delete(ext)) return;
      ext.dispose();
      if (this.axisCovers.has(cover)) coverAxis([]);
      this.legendScheduler.scheduleFrame();
    };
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

  barsView(): ChartBarsView | null {
    return this.disposed ? null : this.readBarsView();
  }

  scriptInputs(series: readonly string[]): ChartScriptInputs | null {
    if (this.disposed || this.view === null) return null;
    return { period: this.view.period, symbol: this.view.symbol, ...this.indicators.scriptInputs(materialsIn(series)) };
  }

  private readBarsView(): ChartBarsView {
    return {
      bars: this.shown.bars,
      hasOlderBars: this.shown.history?.nextBefore !== null && this.shown.history?.nextBefore !== undefined,
      symbol: this.view?.symbol ?? null,
      period: this.view?.period ?? null,
    };
  }

  viewportSnapshot(): ChartViewportSnapshot | null {
    if (this.disposed) return null;
    const pane = this.legendScheduler.firstNotifiedPaneBounds() ?? { top: 0, height: this.chart.panes()[0]?.getHeight() ?? 0 };
    const timeScale = this.chart.timeScale();
    const { barSpacing, logicalToX } = readTimeScaleCoords(timeScale);
    return {
      ...this.readBarsView(),
      venue: this.view?.venue ?? null,
      ready: this.shown.ready !== null,
      plotRect: {
        left: 0,
        top: pane.top,
        width: Math.max(0, timeScale.width()),
        height: pane.height,
      },
      barSpacing,
      xToLogical: (plotX) => {
        const logical = timeScale.coordinateToLogical(plotX);
        return logical !== null && Number.isFinite(logical) ? logical : null;
      },
      logicalToX,
    };
  }

  focusVisibleRange(from: number, to: number): void {
    if (this.disposed) return;
    this.timeTravel.onFocusVisibleRange();
    this.viewport.showRange({ from, to });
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
      magnet: ohlcSource(this.shown.bars),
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
      this.viewport.scrollByUser(shift);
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

  private recreateMain(isIndex: boolean): void {
    this.indicators.flush();
    this.viewport.keep(() => {
      const replaced = this.main;
      this.indicators.detachMainSeries(replaced.api);
      this.matchedDayCoordinator.detach(replaced.api);
      replaced.api.detachPrimitive(this.tickReplayOverlay);
      this.main = addMainSeries(this.chart, this.view?.settings.style ?? "candle", this.tokens, isIndex, this.axisSizer.lastPriceHost, this.axisSizer.priceAxisGeometry());
      this.main.painted = replaced.painted;
      this.dayLevels.reattach(this.main.api);
      this.chart.removeSeries(replaced.api);
      this.indicators.attachMainSeries(this.main.api);
      this.matchedDayCoordinator.attach(this.main.api);
      this.main.api.attachPrimitive(this.tickReplayOverlay);
      this.tickReplay.syncOverlay();
      this.priceAlertLines.reattach(this.main.api, this.tokens.accent, this.el);
      this.extensions.forEach((ext) => ext.reattach());
      this.notifyDrawingTargets();
      this.shown.redraw((bars, owned) => this.setBars(bars, owned));
    });
  }

  private paintBars(colors: BarColors): void {
    const before = this.main.painted;
    if (colors === before) return;
    this.main.painted = colors;
    if (this.main.style !== "candle" && this.main.style !== "bar") return;
    const changed = repainted(before, colors).filter((t) => !this.pendingDraw.has(t));
    if (changed.length === 0) return;
    const last = this.shown.bars.at(-1);
    const dimAfterT = this.tickReplay.dimAfterT();
    this.viewport.silently(() => {
      if (last && changed.length === 1 && changed[0] === last.t) updateMainBar(this.main, last, this.tokens, dimAfterT);
      else setMainData(this.main, this.shown.bars, this.tokens, dimAfterT);
    });
  }

  private prependBars(bars: Bar[], h: History): void {
    this.viewport.keep(() => this.chart.batchData(() => {
      this.drawBars(bars, true);
      this.indicators.prepend(h);
    }));
  }

  private setBars(bars: Bar[], owned = false): void {
    this.drawBars(bars, owned);
    this.notifyViewport();
  }

  private drawBars(bars: Bar[], owned: boolean): void {
    this.shown.show(bars, owned);
    this.legendScheduler.requestLegendSources("base", "indicators", "compare");
    this.pendingDraw.clear();
    this.pendingViewportNotify = false;
    setMainData(this.main, bars, this.tokens, this.tickReplay.dimAfterT());
    this.compare.realign(bars);
    this.exposeBarsToE2e();
    this.matchedDayCoordinator.refreshBandIfActive();
    this.savedMode?.sync();
  }

  private exposeBarsToE2e(): void {
    const d = this.el.dataset;
    const last = this.shown.bars[this.shown.bars.length - 1];
    d.barCount = String(this.shown.bars.length);
    d.firstBarT = String(this.shown.bars[0]?.t ?? "");
    d.lastBarT = String(last?.t ?? "");
    d.lastClose = String(last?.c ?? "");
    d.lastHigh = String(last?.h ?? "");
    d.lastLow = String(last?.l ?? "");
    d.lastVolume = String(last?.v ?? "");
  }

  private regularDailyActiveFor(view: CellView): boolean {
    return effectiveRegularHours(view.venue, view.settings.regularHoursOnly) && view.regularCalendarSupported !== false;
  }

  private regularSeriesActiveFor(view: CellView): boolean {
    return effectiveRegularHours(view.venue, view.settings.regularHoursOnly) && (isIntraday(view.period) || view.regularCalendarSupported !== false);
  }

  private regularCalendarUnsupportedFor(view: CellView): boolean {
    return effectiveRegularHours(view.venue, view.settings.regularHoursOnly) && !isIntraday(view.period) && view.regularCalendarSupported === false;
  }

  private seriesKey(view: CellView): SeriesKey {
    return {
      symbol: view.symbol,
      venue: view.venue,
      period: view.period,
      ...(this.regularSeriesActiveFor(view) ? { regularHours: true } : {}),
    };
  }

  private regularIntradayFilterActive(): boolean {
    return this.view !== null && this.regularSeriesActiveFor(this.view) && isIntraday(this.view.period);
  }

  private visibleFinancials(): FinancialsPage | null {
    if (this.rawFinancials === null) return null;
    const cutoff = this.timeTravel.activeCutoff();
    if (cutoff === null) return this.rawFinancials.page;
    const maxTime = this.shown.bars.at(-1)?.t ?? cutoff.end - 1;
    return cutFinancialsPage(this.rawFinancials.page, maxTime);
  }

  private syncFinancials(): void {
    if (this.rawFinancials === null) return;
    this.indicators.setFinancials(this.visibleFinancials(), this.rawFinancials.message);
  }

  private deriveHistory(raw: History): History {
    const base = this.regularIntradayFilterActive()
      ? filterRegularHistory(
          raw,
          useServerCalendarStore.getState().tradingHours,
          minutePeriodMinutes(this.view!.period) ?? 1,
        )
      : raw;
    return this.view?.period === "D" ? cutHistory(base, this.timeTravel.activeCutoff()) : base;
  }

  private refilterForTradingHours(): void {
    if (this.disposed || !this.regularIntradayFilterActive()) return;
    if (this.tickReplay.isActive()) {
      this.tickReplay.applyCurrentFrame(false, true);
      return;
    }
    if (this.shown.rawHistory === null) return;
    const h = this.deriveHistory(this.shown.rawHistory);
    if (this.shown.history !== null && sameBarList(this.shown.history.bars, h.bars) && this.shown.history.current === h.current) return;
    const prevLen = this.shown.bars.length;
    const display = copyDisplayBars(h);
    this.shown.history = h;
    const applyDisplay = () => {
      this.setBars(display, true);
      this.indicators.refilter(h);
      this.syncFinancials();
    };
    if (prevLen > 0 && display.length > 0) {
      this.viewport.silently(() => this.viewport.keep(applyDisplay));
    } else {
      this.viewport.silently(() => {
        applyDisplay();
        if (prevLen === 0 && display.length > 0 && !this.timeTravel.isAwaitingKeep()) this.viewport.showLatest();
      });
    }
    this.shown.refindHover();
    this.daySeparators.sync();
    if (!this.timeTravel.isAwaitingKeep()) {
      if (display.length > 0) {
        this.refreshReady();
      } else if (h.nextBefore !== null) {
        this.shown.ready = null;
        this.onStatus({ kind: "loading" });
        this.feed.needOlder();
      } else {
        this.shown.ready = null;
        this.onStatus({ kind: "error", error: new ApiRequestError("internal", "받은 봉이 없습니다") });
      }
    }
    this.legendScheduler.requestLegendSources("base", "indicators", "compare");
    this.legendScheduler.renderLegend();
  }

  private onRealtime(raw: History, bar: Bar, kind: "live" | "confirmed"): void {
    const moment = this.moment();
    if (moment.bars === "saved") {
      useOutageStore.getState().noteRecovery();
      return;
    }
    this.shown.rawHistory = raw;
    if (moment.bars === "replay") {
      this.tickReplay.onRealtime(raw);
      return;
    }
    useOutageStore.getState().noteServed();
    if (!drawsRealtime(moment) || this.outsideRegularView(bar.t)) {
      this.realtimeSeen = true;
      return;
    }
    const h = this.deriveHistory(raw);
    const prev = this.shown.bars;
    const prevLen = prev.length;
    const prevLastT = prev[prevLen - 1]?.t;
    const prevRealtimeSeen = this.realtimeSeen;
    this.shown.history = h;
    this.realtimeSeen = true;
    const tail = prevLen > 0 && isHistoryTailChange(prev, h, bar);
    const awaitingKeep = this.timeTravel.isAwaitingKeep();
    if (tail) {
      const nextLen = displayLength(h);
      const appendedBar = nextLen !== prevLen || prevLastT !== bar.t;
      this.shown.putLast(bar, nextLen > prevLen);
      this.pendingDraw.set(bar.t, bar);
      if (appendedBar) this.pendingViewportNotify = true;
    } else {
      this.viewport.silently(() => {
        this.setBars(copyDisplayBars(h), true);
        if (prevLen === 0 && !awaitingKeep) this.viewport.showLatest();
      });
    }
    this.indicators.advance(h, bar, kind);
    this.dayLevels.noteIntradayBar(bar);
    if (tail && prevRealtimeSeen === this.realtimeSeen) {
      this.legendScheduler.requestTailLegendSources(this.shown.bars.length - 1);
    } else {
      this.legendScheduler.requestLegendSources("base", "indicators", "compare");
    }
    if (!awaitingKeep) this.refreshReady();
    if (!tail && prevLen === 0 && this.shown.bars.length > 0 && !awaitingKeep) this.notifyViewport();
  }

  private outsideRegularView(t: UnixSeconds): boolean {
    return this.regularIntradayFilterActive() && !isRegularHoursBar(
      t,
      minutePeriodMinutes(this.view!.period) ?? 1,
      tradingHoursForTime(t, useServerCalendarStore.getState().tradingHours),
    );
  }

  private judgesBar(t: UnixSeconds): boolean {
    return drawsRealtime(this.moment()) && !this.outsideRegularView(t);
  }

  private onBarClosed(bar: Bar): void {
    const view = this.view;
    if (view && this.judgesBar(bar.t)) this.indicators.judgeClosedBar({ symbol: view.symbol, venue: view.venue, period: view.period }, bar.t);
  }

  private onConnection(): void {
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

  rightEdgeT(): UnixSeconds | null {
    return this.timeTravel.rightEdgeT();
  }

  jumpAnchor(): JumpAnchor | null {
    return this.timeTravel.jumpAnchor();
  }

  jumpTo(request: JumpRequest): Promise<JumpOutcome> {
    return this.timeTravel.jumpTo(request);
  }

  loadDate(date: KstDate): Promise<JumpOutcome> {
    return this.timeTravel.loadDate(date);
  }

  jumpToDate(date: KstDate): Promise<JumpOutcome | "live"> {
    return this.timeTravel.jumpToDate(date);
  }

  stepJumpDate(dir: -1 | 1): Promise<{ readonly date: KstDate; readonly outcome: JumpOutcome | "live" | "noop" }> {
    return this.timeTravel.stepJumpDate(dir);
  }

  matchedDay(): KstDate | null {
    return this.matchedDayCoordinator.matchedDay();
  }

  visibleLastBarTime(): UnixSeconds | null {
    return this.matchedDayCoordinator.visibleLastBarTime();
  }

  focusMatchedDay(day: KstDate): Promise<void> {
    return this.matchedDayCoordinator.focusMatchedDay(day);
  }

  clearMatchedDay(opts?: { returnToLatest?: boolean }): void {
    this.matchedDayCoordinator.clearMatchedDay(opts);
  }

  setActive(active: boolean, microFeedsActive = active): void {
    if (!active) this.setHovered(false);
    this.refreshVisibility();
    const renderChanged = this.legendScheduler.isActive() !== active;
    const microChanged = this.microFeedsActive !== microFeedsActive;
    if (!renderChanged && !microChanged) return;
    this.microFeedsActive = microFeedsActive;
    if (renderChanged) this.legendScheduler.setActive(active);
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
    this.compare.flush(this.shown.bars);
    this.indicators.flush();
    if (this.axisLabels.refresh(++this.axisFrame, time)) this.legendScheduler.scheduleFrame();
    this.legendScheduler.renderLegend();
    this.legend.flushPresentation();
    this.syncPriceMargins();
    this.renderExtremes();
    this.crosshairMarker.refresh();
    this.daySeparators.syncArchiveTag();
  }

  private syncPriceMargins(): void {
    const extremeLane = this.view?.settings.showExtremes ? EXTREME_LANE_PX + (this.markBoxes().length > 0 ? MARK_LANE_PX : 0) : 0;
    this.axisSizer.syncPriceMargins(this.legend.ohlcBottom, this.chart.panes()[0]?.getHeight() ?? 0, extremeLane);
  }

  private markBoxes(): readonly ExtremeBox[] {
    return [...this.extensions].flatMap((ext) => ext.markBoxes?.() ?? []);
  }

  private renderExtremes(): void {
    const view = this.view;
    const range = this.chart.timeScale().getVisibleLogicalRange();
    const info = view?.settings.showExtremes && this.shown.bars.length && range ? this.main.api.barsInLogicalRange(range) : null;
    const paneWidth = this.chart.timeScale().width();
    const xOf = (index: number) => this.chart.timeScale().timeToCoordinate(toChartTime(this.shown.bars[index]!.t));
    const onScreen = (index: number) => { const x = xOf(index); return x !== null && x >= 0 && x <= paneWidth; };
    let first = 0;
    let lastIndex = -1;
    if (info && typeof info.from === "number" && typeof info.to === "number") {
      const fromIndex = barIndexAtOrAfter(this.shown.bars, fromChartTime(info.from as UTCTimestamp));
      const afterTo = barIndexAfter(this.shown.bars, fromChartTime(info.to as UTCTimestamp));
      first = fromIndex >= 0 ? fromIndex : this.shown.bars.length;
      lastIndex = afterTo === -1 ? this.shown.bars.length - 1 : afterTo - 1;
    }
    while (first <= lastIndex && !onScreen(first)) first++;
    while (lastIndex >= first && !onScreen(lastIndex)) lastIndex--;
    const found = first <= lastIndex ? findExtremes(this.shown.bars, first, lastIndex) : null;
    const last = found ? this.shown.bars[lastIndex] : undefined;
    const paneHeight = this.chart.panes()[0]?.getHeight() ?? 0;
    const surface = { paneWidth, paneHeight, marks: found ? this.markBoxes() : [], legend: this.legendValuesShown() ? this.legend.avoidBoxes : this.legend.quietAvoidBoxes };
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
    const lastDisplayedT = this.shown.bars[this.shown.bars.length - 1]?.t;
    const dimAfterT = this.tickReplay.dimAfterT();
    this.viewport.silently(() => {
      for (const b of this.pendingDraw.values()) {
        const historicalUpdate = lastDisplayedT !== undefined && b.t < lastDisplayedT;
        updateMainBar(this.main, b, this.tokens, dimAfterT, historicalUpdate);
      }
    });
    this.pendingDraw.clear();
    this.exposeBarsToE2e();
    if (notifyViewport) this.notifyViewport();
  }

  private refreshReady(): void {
    const latest = this.shown.bars[this.shown.bars.length - 1];
    if (!latest) return;
    this.shown.ready = {
      kind: "ready",
      latest,
      prev: this.shown.bars[this.shown.bars.length - 2] ?? null,
      isCurrent: this.shown.history?.current?.t === latest.t,
      olderError: this.shown.ready?.olderError ?? null,
      olderLoading: this.shown.ready?.olderLoading ?? false,
      historyEnd: this.shown.ready?.historyEnd ?? null,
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
    if (this.shown.ready) this.onStatus(this.shown.ready);
  }

  private withFirstPageLimit<Q extends BarsQuery>(q: Q): Q {
    const settings = this.view?.settings;
    if (q.before !== undefined || q.limit !== undefined || !settings || settings.visibleBars !== null || this.tickReplay.isActive() || !isIntraday(q.period)) return q;
    const measured = this.el.clientWidth;
    return { ...q, limit: minuteBarsFitting(measured > 0 ? measured : window.innerWidth) };
  }

  private stopMicroFeeds(): void {
    this.microFeeds.stop();
  }

  private applyIndicatorConfigs(view: CellView): void {
    const stock = !isIndexCode(view.symbol);
    this.legendScheduler.markPaneLayoutDirty();
    const configs = chartIndicators(view.settings, view.period, stock);
    const panels = chartPanels(view.settings, view.period, stock);
    this.viewport.silently(() => this.viewport.keep(() => this.indicators.setConfigs(configs, panels)));
    this.notifyDrawingTargets();
  }

  private syncMicroFeeds(): void {
    const live = followsMarket(this.moment());
    this.microFeeds.sync(this.view, this.microFeedsActive, live);
    const view = live ? this.view : null;
    keepSeriesLive(this, view ? seriesReadByAlerts(chartIndicators(view.settings, view.period, !isIndexCode(view.symbol)), this.seriesKey(view)) : []);
  }

  private syncCompare(): void {
    const view = this.view;
    if (!view) return;
    const shown = followsMarket(this.moment()) ? compareEntries(view) : [];
    this.compare.setCodes(shown, { period: view.period, venueFor: (code) => compareVenue(code, view), regularHours: this.regularSeriesActiveFor(view) });
  }
}
