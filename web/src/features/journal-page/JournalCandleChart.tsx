import { synthesizeDemoBars } from "./demoBars";
import {
  CandlestickSeries,
  type AutoscaleInfo,
  createChart,
  CrosshairMode,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  LineStyle,
  type MouseEventParams,
  type TickMarkType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchBarsPage, fetchJumpPage } from "../../api/bars";
import { withReadRetry } from "../../api/retry";
import type { Period } from "../../api/generated/Period";
import type { Venue } from "../../api/generated/Venue";
import { axisPriceFormat } from "../../chart/axisFormat";
import { displayBars, type History } from "../../chart/barFeed";
import { DaySeparators } from "../../chart/daySeparators";
import { JumpableFeed } from "../../chart/jumpFeed";
import { olderCover } from "../../chart/olderCover";
import { readThemeTokens, type ThemeTokens } from "../../chart/theme";
import { formatBarTime, formatTickMark, fromChartTime, isIntraday, toChartTime } from "../../lib/time";
import { PendingScroll } from "../../chart/timeAxis";
import { attachChartPageZoomGuard } from "../../chart/wheelZoomGuard";
import { subscribeTheme } from "../../persist/theme";
import { type BarFillCluster, buildBarFillClusters, findBarIndexForFill, JournalTradeOverlay } from "./journalChartOverlay";
import {
  dayShortLabel,
  formatMinutes,
  formatPct,
  formatWon,
  resolveTradesVenue,
  toneClass,
} from "./journalEngine";
import { toJournalBars } from "./journalBars";
import { JOURNAL_TFS, TF_TO_PERIOD, type JournalBar, type JournalFill, type JournalTf, type JournalTrade } from "./journalTypes";

const MAX_INITIAL_OLDER_PAGES = 10;
const RIGHT_OFFSET_BARS = 12;
export const JOURNAL_MARKER_HIT_RADIUS_PX = 44;

export interface ClusterScreenPoint {
  readonly cluster: BarFillCluster;
  readonly x: number;
  readonly y: number;
}

export function pickBarFillClustersAtPoint(
  allClusters: readonly BarFillCluster[],
  exactBarIdx: number,
  point: { readonly x: number; readonly y: number } | null,
  markerPoints: readonly ClusterScreenPoint[],
  hitRadiusPx = JOURNAL_MARKER_HIT_RADIUS_PX,
): readonly BarFillCluster[] {
  if (allClusters.length === 0) return [];
  if (exactBarIdx >= 0) {
    const exact = allClusters.filter((cluster) => cluster.barIdx === exactBarIdx);
    if (exact.length > 0) return exact;
  }
  if (point === null) return [];
  let bestBarIdx = -1;
  let bestDistSq = hitRadiusPx * hitRadiusPx;
  for (const marker of markerPoints) {
    const dx = marker.x - point.x;
    const dy = marker.y - point.y;
    const distSq = dx * dx + dy * dy;
    if (distSq <= bestDistSq) {
      bestDistSq = distSq;
      bestBarIdx = marker.cluster.barIdx;
    }
  }
  if (bestBarIdx < 0) return [];
  return allClusters.filter((cluster) => cluster.barIdx === bestBarIdx);
}

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly tf: JournalTf;
  readonly today: string;
  readonly afterCost: boolean;
  readonly highlightFill: JournalFill | null;
  readonly resetTick: number;
  readonly onPickFills?: (clusters: readonly BarFillCluster[], bar: JournalBar | null) => void;
  readonly replayCutTime?: number | null;
  readonly replayTrade?: JournalTrade | null;
  readonly onBars?: (bars: readonly JournalBar[]) => void;
}

interface LegendState {
  readonly dateLabel: string;
  readonly o: number;
  readonly h: number;
  readonly l: number;
  readonly c: number;
  readonly chgPct: number;
  readonly fillNote: string;
}

function findBarIndexByTime(bars: readonly JournalBar[], t: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const midT = bars[mid]!.t;
    if (midT === t) return mid;
    if (midT < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

function buildLegendState(
  bar: JournalBar,
  trades: readonly JournalTrade[],
  tf: JournalTf,
  bars: readonly JournalBar[],
  idx: number,
): LegendState {
  const chgPct = bar.o > 0 ? ((bar.c - bar.o) / bar.o) * 100 : 0;
  const dateLabel = tf === "D" ? dayShortLabel(bar.day) : `${dayShortLabel(bar.day)} ${formatMinutes(bar.minutes)}`;
  const clusters = buildBarFillClusters(bars, trades, tf).filter((c) => c.barIdx === idx);
  const notes: string[] = [];
  for (const cl of clusters) {
    const arrow = cl.side === "sell" ? "▼" : "▲";
    if (cl.count === 1) {
      notes.push(`${arrow} ${formatWon(cl.fills[0]!.price, false)}×${cl.totalQty}`);
    } else {
      notes.push(`${arrow} ${cl.count}건 · ${cl.totalQty}주 (${formatWon(cl.vwap, false)})`);
    }
  }
  return { dateLabel, o: bar.o, h: bar.h, l: bar.l, c: bar.c, chgPct, fillNote: notes.join("  ") };
}

function chartOptionsOf(tokens: ThemeTokens, period: Period) {
  const crossLine = { color: tokens.crosshair, style: LineStyle.Dashed, width: 1 as const, labelBackgroundColor: tokens.raised };
  return {
    layout: {
      background: { color: tokens.chartBg || tokens.raised },
      textColor: tokens.text2,
      fontFamily: tokens.fontFamily,
      fontSize: tokens.fontSize,
      attributionLogo: false,
    },
    grid: {
      vertLines: { visible: true, color: tokens.grid },
      horzLines: { visible: true, color: tokens.gridH },
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: crossLine,
      horzLine: crossLine,
    },
    rightPriceScale: {
      minimumWidth: 68,
      alignLabels: true,
      entireTextOnly: true,
      borderColor: tokens.line,
      scaleMargins: { top: 0.14, bottom: 0.22 },
    },
    timeScale: {
      borderColor: tokens.line,
      rightOffset: RIGHT_OFFSET_BARS,
      fixLeftEdge: false,
      fixRightEdge: false,
      timeVisible: isIntraday(period),
      secondsVisible: false,
      tickMarkFormatter: (time: Time, type: TickMarkType) => formatTickMark(time as UTCTimestamp, type, period),
    },
    handleScroll: {
      mouseWheel: true,
      pressedMouseMove: true,
      horzTouchDrag: true,
      vertTouchDrag: true,
    },
    handleScale: {
      axisPressedMouseMove: { time: true, price: true },
      axisDoubleClickReset: { time: true, price: true },
      mouseWheel: true,
      pinch: true,
    },
    localization: {
      locale: "ko-KR",
      timeFormatter: (time: Time) => formatBarTime(fromChartTime(time as UTCTimestamp), period),
    },
  };
}

interface ChartNotice {
  readonly kind: "empty" | "error";
  readonly message: string;
}

function computeTradeFocusRange(
  bars: readonly JournalBar[],
  trades: readonly JournalTrade[],
  tf: JournalTf,
): { from: number; to: number } {
  const n = bars.length;
  if (n === 0 || trades.length === 0) return { from: 0, to: 1 };
  let lo = Infinity;
  let hi = -Infinity;
  for (const trade of trades) {
    const firstBuy = trade.buys[0];
    const lastSell = trade.sells[trade.sells.length - 1];
    const rawEntry = firstBuy ? findBarIndexForFill(bars, firstBuy, tf) : -1;
    const rawExit = lastSell ? findBarIndexForFill(bars, lastSell, tf) : -1;
    if (rawEntry >= 0) {
      if (rawEntry < lo) lo = rawEntry;
      if (rawEntry > hi) hi = rawEntry;
    }
    if (rawExit >= 0) {
      if (rawExit < lo) lo = rawExit;
      if (rawExit > hi) hi = rawExit;
    }
  }
  const safeLo = Number.isFinite(lo) ? Math.max(0, lo) : 0;
  const safeHi = Number.isFinite(hi) ? Math.max(safeLo, hi) : n - 1;
  if (tf === "D") {
    const pad = Math.max(18, Math.round((safeHi - safeLo) * 0.8));
    return { from: safeLo - pad, to: safeHi + Math.max(10, Math.round(pad * 0.4)) };
  }
  const span = safeHi - safeLo;
  const pad = Math.max(20, Math.round(span * 0.6));
  let from = safeLo - pad;
  let to = safeHi + pad + 1;
  if (to - from < 60) {
    const mid = (from + to) / 2;
    from = mid - 30;
    to = mid + 30;
  }
  return { from, to };
}

function defaultLegendIndex(bars: readonly JournalBar[], trades: readonly JournalTrade[], tf: JournalTf): number {
  const lastTrade = trades[trades.length - 1];
  const lastSell = lastTrade?.sells[lastTrade.sells.length - 1];
  const idx = lastSell ? findBarIndexForFill(bars, lastSell, tf) : bars.length - 1;
  return idx >= 0 ? idx : bars.length - 1;
}

export function JournalCandleChart({ trades, tf, today, afterCost, highlightFill, resetTick, onPickFills, replayCutTime = null, replayTrade = null, onBars }: Props) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const overlayRef = useRef<JournalTradeOverlay | null>(null);
  const daySepsRef = useRef<DaySeparators | null>(null);
  const feedRef = useRef<JumpableFeed | null>(null);
  const pendingScrollRef = useRef<PendingScroll | null>(null);
  const barsRef = useRef<readonly JournalBar[]>([]);
  const barsTfRef = useRef<JournalTf | null>(null);
  const dataGenRef = useRef(0);
  const layoutSettledRef = useRef(false);
  const settingDataRef = useRef(false);
  const hasOlderRef = useRef(false);
  const reachingEntryRef = useRef(false);
  const tokensRef = useRef<ThemeTokens>(readThemeTokens());

  const shownTrades = useMemo(
    () => (replayCutTime === null ? trades : replayTrade === null ? [] : [replayTrade]),
    [trades, replayCutTime, replayTrade],
  );
  const propsRef = useRef({ trades, tf, today, afterCost, highlightFill, onPickFills, replayCutTime, shownTrades, onBars });
  propsRef.current = { trades, tf, today, afterCost, highlightFill, onPickFills, replayCutTime, shownTrades, onBars };

  const [legend, setLegend] = useState<LegendState | null>(null);
  const [chartNotice, setChartNotice] = useState<ChartNotice | null>(null);
  const [olderError, setOlderError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const primaryTrade = trades[0]!;
  const tradesKey = trades.map((t) => t.id).join("|");
  const minEntryDay = trades.reduce((min, t) => (t.entryDay < min ? t.entryDay : min), primaryTrade.entryDay);
  const maxExitDay = trades.reduce((max, t) => (t.exitDay > max ? t.exitDay : max), primaryTrade.exitDay);
  const period = TF_TO_PERIOD[tf];
  const venueParam: Venue = resolveTradesVenue(trades);
  const isDemo = trades.some((t) => t.demoSeed !== null);

  const updateLegendForIndex = (idx: number) => {
    const bars = barsRef.current;
    if (bars.length === 0) return;
    const { shownTrades: curTrades, tf: curTf, replayCutTime: cut } = propsRef.current;
    const shownCount = cut === null ? bars.length : bars.filter((b) => b.t <= cut).length;
    const clamped = Math.max(0, Math.min(shownCount - 1, idx));
    const bar = bars[clamped]!;
    setLegend(buildLegendState(bar, curTrades, curTf, bars, clamped));
  };

  const drawBars = (bars: readonly JournalBar[]) => {
    const candle = candleRef.current;
    const volume = volumeRef.current;
    if (!candle || !volume) return;
    const tokens = tokensRef.current;
    const cut = propsRef.current.replayCutTime;
    const hidden = (b: JournalBar) => cut !== null && b.t > cut;
    candle.applyOptions({ lastValueVisible: cut !== null });
    candle.setData(
      bars.map((b) => (hidden(b) ? { time: toChartTime(b.t) } : { time: toChartTime(b.t), open: b.o, high: b.h, low: b.l, close: b.c })),
    );
    volume.setData(
      bars.map((b) =>
        hidden(b)
          ? { time: toChartTime(b.t) }
          : { time: toChartTime(b.t), value: b.v, color: b.c >= b.o ? tokens.candleUpVol : tokens.candleDownVol },
      ),
    );
  };

  const ensureOlderCover = () => {
    const chart = chartRef.current;
    if (!chart || reachingEntryRef.current || !hostRef.current?.clientWidth) return;
    feedRef.current?.fillOlder(olderCover({
      scale: chart.timeScale(),
      bars: barsRef.current,
      hasOlder: hasOlderRef.current,
    }));
  };

  const clearChartData = () => {
    const candle = candleRef.current;
    const volume = volumeRef.current;
    const overlay = overlayRef.current;
    barsRef.current = [];
    barsTfRef.current = null;
    layoutSettledRef.current = false;
    hasOlderRef.current = false;
    if (candle && volume) {
      settingDataRef.current = true;
      try {
        candle.setData([]);
        volume.setData([]);
      } finally {
        settingDataRef.current = false;
      }
    }
    if (overlay) {
      const { trades: curTrades, tf: curTf, afterCost: curAfterCost, highlightFill: curHighlight } = propsRef.current;
      overlay.setState({ trades: curTrades, tf: curTf, bars: [], afterCost: curAfterCost, highlightFill: curHighlight });
    }
    daySepsRef.current?.sync();
    propsRef.current.onBars?.([]);
    setLegend(null);
    const box = boxRef.current;
    if (box) {
      box.dataset.barCount = "0";
      box.dataset.firstBarT = "";
      box.dataset.lastBarT = "";
      delete box.dataset.loadedTf;
      delete box.dataset.markerPoints;
    }
  };

  const computeMarkerPoints = (bars: readonly JournalBar[], curTrades: readonly JournalTrade[], curTf: JournalTf): readonly ClusterScreenPoint[] => {
    const chart = chartRef.current;
    const candle = candleRef.current;
    if (!chart || !candle || bars.length === 0) return [];
    const timeScale = chart.timeScale();
    const clusters = buildBarFillClusters(bars, curTrades, curTf);
    const points: ClusterScreenPoint[] = [];
    for (const cluster of clusters) {
      const bar = bars[cluster.barIdx];
      if (bar === undefined) continue;
      const x = timeScale.timeToCoordinate(toChartTime(bar.t));
      const isSell = cluster.side === "sell";
      const anchorY = candle.priceToCoordinate(isSell ? bar.h : bar.l);
      if (x === null || anchorY === null) continue;
      const y = isSell ? anchorY - 10 : anchorY + 10;
      points.push({ cluster, x, y });
    }
    return points;
  };

  const syncMarkerDataset = () => {
    const box = boxRef.current;
    if (!box) return;
    const { trades: curTrades, tf: curTf, onPickFills: curOnPickFills } = propsRef.current;
    if (curOnPickFills === undefined || !layoutSettledRef.current || barsTfRef.current !== curTf || barsRef.current.length === 0) {
      delete box.dataset.markerPoints;
      return;
    }
    const points = computeMarkerPoints(barsRef.current, curTrades, curTf).map((item) => ({
      barIdx: item.cluster.barIdx,
      side: item.cluster.side,
      x: Math.round(item.x),
      y: Math.round(item.y),
    }));
    box.dataset.markerPoints = JSON.stringify(points);
  };

  const applyBars = (bars: readonly JournalBar[], shiftLogicalBy: number | null) => {
    const chart = chartRef.current;
    const candle = candleRef.current;
    const volume = volumeRef.current;
    const overlay = overlayRef.current;
    if (!chart || !candle || !volume || !overlay) return;

    const { shownTrades: curTrades, tf: curTf, afterCost: curAfterCost, highlightFill: curHighlight } = propsRef.current;
    const gen = dataGenRef.current;
    const prevRange = shiftLogicalBy !== null ? chart.timeScale().getVisibleLogicalRange() : null;
    barsRef.current = bars;
    barsTfRef.current = curTf;
    layoutSettledRef.current = false;
    settingDataRef.current = true;
    try {
      drawBars(bars);
      if (prevRange !== null && shiftLogicalBy !== null && shiftLogicalBy > 0) {
        chart.timeScale().setVisibleLogicalRange({
          from: prevRange.from + shiftLogicalBy,
          to: prevRange.to + shiftLogicalBy,
        });
      }
    } finally {
      settingDataRef.current = false;
    }

    overlay.setState({ trades: curTrades, tf: curTf, bars, afterCost: curAfterCost, highlightFill: curHighlight });
    daySepsRef.current?.sync();
    propsRef.current.onBars?.(bars);

    const box = boxRef.current;
    if (box) {
      box.dataset.barCount = String(bars.length);
      box.dataset.firstBarT = String(bars[0]?.t ?? "");
      box.dataset.lastBarT = String(bars[bars.length - 1]?.t ?? "");
      box.dataset.loadedTf = curTf;
      delete box.dataset.markerPoints;
    }

    if (shiftLogicalBy === null && bars.length > 0) {
      const focus = computeTradeFocusRange(bars, curTrades, curTf);
      chart.timeScale().setVisibleLogicalRange(focus);
      updateLegendForIndex(defaultLegendIndex(bars, curTrades, curTf));
    }
    requestAnimationFrame(() => {
      if (chartRef.current !== chart || dataGenRef.current !== gen) return;
      layoutSettledRef.current = true;
      syncMarkerDataset();
      if (shiftLogicalBy !== 0) ensureOlderCover();
    });
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const tokens = readThemeTokens(host);
    tokensRef.current = tokens;
    const initialPeriod = TF_TO_PERIOD[propsRef.current.tf];
    const chart = createChart(host, { ...chartOptionsOf(tokens, initialPeriod), autoSize: true });
    chartRef.current = chart;

    const candle = chart.addSeries(CandlestickSeries, {
      priceFormat: axisPriceFormat("price", 1),
      lastValueVisible: false,
      priceLineVisible: false,
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const range = chart.timeScale().getVisibleLogicalRange();
        if (propsRef.current.replayCutTime === null || range === null) return original();
        const visible = barsRef.current.slice(Math.max(0, Math.floor(range.from)), Math.max(0, Math.ceil(range.to) + 1));
        if (visible.length === 0) return original();
        return { priceRange: { minValue: Math.min(...visible.map((b) => b.l)), maxValue: Math.max(...visible.map((b) => b.h)) } };
      },
      upColor: tokens.candleUp,
      downColor: tokens.candleDown,
      borderUpColor: tokens.candleUp,
      borderDownColor: tokens.candleDown,
      wickUpColor: tokens.candleUp,
      wickDownColor: tokens.candleDown,
    });
    candleRef.current = candle;

    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("volume").applyOptions({
      visible: false,
      scaleMargins: { top: 0.82, bottom: 0 },
    });
    volumeRef.current = volume;

    const overlay = new JournalTradeOverlay();
    candle.attachPrimitive(overlay);
    overlayRef.current = overlay;

    const daySeps = new DaySeparators(chart, {
      shown: () => isIntraday(TF_TO_PERIOD[propsRef.current.tf]),
      bars: () => barsRef.current,
      color: () => tokensRef.current.daySep,
    });
    daySepsRef.current = daySeps;

    const pendingScroll = new PendingScroll((callback) => requestAnimationFrame(callback));
    pendingScrollRef.current = pendingScroll;

    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.deltaY === 0) return;
      const timeScale = chart.timeScale();
      const focused = event.ctrlKey || event.metaKey;
      if (event.shiftKey && !focused) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 120 : 1;
        const shift = (event.deltaY * unit * 0.8) / Math.max(1, timeScale.options().barSpacing);
        pendingScroll.scrollByUser(timeScale, shift);
        return;
      }
      const rightBarStaysOnScroll = !focused;
      if (timeScale.options().rightBarStaysOnScroll !== rightBarStaysOnScroll) {
        timeScale.applyOptions({ rightBarStaysOnScroll });
      }
    };
    chart.chartElement().addEventListener("wheel", onWheel, { capture: true, passive: false });
    const detachWheelZoomGuard = boxRef.current ? attachChartPageZoomGuard(boxRef.current) : () => {};

    const onRangeChange = (range: { from: number; to: number } | null) => {
      if (boxRef.current && range !== null) {
        boxRef.current.dataset.visibleFrom = range.from.toFixed(1);
        boxRef.current.dataset.visibleTo = range.to.toFixed(1);
      }
      syncMarkerDataset();
      if (settingDataRef.current || range === null) return;
      ensureOlderCover();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRangeChange);

    const onCrosshair = (param: MouseEventParams<Time>) => {
      const bars = barsRef.current;
      if (bars.length === 0) return;
      if (param.time !== undefined && typeof param.time === "number") {
        const unixT = fromChartTime(param.time as UTCTimestamp);
        const idx = findBarIndexByTime(bars, unixT);
        if (idx >= 0) {
          updateLegendForIndex(idx);
          return;
        }
      }
      const { trades: curTrades, tf: curTf, replayCutTime: cut } = propsRef.current;
      updateLegendForIndex(cut === null ? defaultLegendIndex(bars, curTrades, curTf) : bars.length - 1);
    };
    chart.subscribeCrosshairMove(onCrosshair);

    const unsubTheme = subscribeTheme(() => {
      const nextTokens = readThemeTokens(host);
      tokensRef.current = nextTokens;
      chart.applyOptions(chartOptionsOf(nextTokens, TF_TO_PERIOD[propsRef.current.tf]));
      candle.applyOptions({
        upColor: nextTokens.candleUp,
        downColor: nextTokens.candleDown,
        borderUpColor: nextTokens.candleUp,
        borderDownColor: nextTokens.candleDown,
        wickUpColor: nextTokens.candleUp,
        wickDownColor: nextTokens.candleDown,
      });
      if (barsRef.current.length > 0) drawBars(barsRef.current);
      overlay.refreshTheme();
      daySeps.sync();
    });

    return () => {
      unsubTheme();
      chart.unsubscribeCrosshairMove(onCrosshair);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRangeChange);
      chart.chartElement().removeEventListener("wheel", onWheel, true);
      detachWheelZoomGuard();
      feedRef.current?.dispose();
      feedRef.current = null;
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      overlayRef.current = null;
      daySepsRef.current = null;
      pendingScrollRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    dataGenRef.current += 1;
    clearChartData();
    chart.applyOptions(chartOptionsOf(tokensRef.current, period));
    feedRef.current?.dispose();
    feedRef.current = null;
    setChartNotice(null);
    setOlderError(false);
    reachingEntryRef.current = false;

    if (isDemo) {
      applyBars(synthesizeDemoBars(propsRef.current.trades, tf), null);
      return;
    }

    let disposed = false;
    let initialPages = 0;

    const loadOlderToEntry = (feed: JumpableFeed) => {
      reachingEntryRef.current = true;
      void feed.olderUntil((h) => {
        initialPages += 1;
        const list = displayBars(h);
        if (list.length === 0 || initialPages >= MAX_INITIAL_OLDER_PAGES) return true;
        const firstDay = toJournalBars([list[0]!])[0]!.day;
        return firstDay <= minEntryDay;
      }).then(() => {
        if (disposed) return;
        reachingEntryRef.current = false;
        if (chartRef.current && barsRef.current.length > 0) {
          chartRef.current.timeScale().setVisibleLogicalRange(
            computeTradeFocusRange(barsRef.current, propsRef.current.trades, propsRef.current.tf),
          );
          requestAnimationFrame(() => {
            if (!disposed) ensureOlderCover();
          });
        }
      });
    };

    const jumpToExitDay = (feed: JumpableFeed) => {
      void feed.enterMode(maxExitDay).then((outcome) => {
        if (disposed || outcome === "entered" || outcome === "cancelled") return;
        clearChartData();
        setChartNotice({
          kind: outcome === "failed" ? "error" : "empty",
          message:
            outcome === "failed"
              ? `${maxExitDay} 분봉을 불러오지 못했습니다`
              : `${maxExitDay} 분봉 데이터가 없습니다`,
        });
      });
    };

    const handleHistory = (history: History, mode: "reset" | "prepended" | "jump", added = 0) => {
      if (disposed) return;
      hasOlderRef.current = history.nextBefore !== null;
      const raw = displayBars(history);
      if (raw.length === 0) {
        if (mode === "reset" && tf !== "D" && maxExitDay < today) {
          jumpToExitDay(feed);
          return;
        }
        if (mode === "reset" || mode === "jump") {
          clearChartData();
          setChartNotice({
            kind: "empty",
            message: mode === "jump" ? `${maxExitDay} 분봉 데이터가 없습니다` : "봉 데이터가 없습니다",
          });
        }
        return;
      }
      const converted = toJournalBars(raw);
      if (mode === "prepended") {
        setOlderError(false);
        applyBars(converted, added);
        return;
      }
      const earliestDay = converted[0]!.day;
      if (mode === "reset" && tf !== "D" && maxExitDay < earliestDay && maxExitDay < today) {
        jumpToExitDay(feed);
        return;
      }
      setChartNotice(null);
      applyBars(converted, null);

      if (minEntryDay < earliestDay && history.nextBefore !== null) {
        loadOlderToEntry(feed);
      }
    };

    const feed = new JumpableFeed(
      (q, signal) => withReadRetry((s) => fetchBarsPage(q, s ?? signal), signal),
      (q, signal) => withReadRetry((s) => fetchJumpPage(q, s ?? signal), signal),
      {
        reset: (history) => handleHistory(history, "reset"),
        jumpEntered: (history) => handleHistory(history, "jump"),
        prepended: (history, added) => handleHistory(history, "prepended", added),
        failed: () => {
          if (disposed) return;
          clearChartData();
          setChartNotice({ kind: "error", message: "봉 데이터를 불러오지 못했습니다" });
        },
        olderFailed: () => {
          if (!disposed) setOlderError(true);
        },
        live: () => {},
        confirmed: () => {},
        subError: () => {},
        modeChanged: () => {},
      },
    );
    feedRef.current = feed;
    feed.open({ symbol: primaryTrade.code, venue: venueParam, period });

    return () => {
      disposed = true;
      feed.dispose();
      if (feedRef.current === feed) feedRef.current = null;
    };
  }, [tradesKey, primaryTrade.code, maxExitDay, minEntryDay, venueParam, period, tf, isDemo, today, reloadTick]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || onPickFills === undefined) return;
    const element = chart.chartElement();
    let down: { readonly id: number; readonly x: number; readonly y: number } | null = null;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button > 0) return;
      down = { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const onPointerCancel = () => {
      down = null;
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = down;
      down = null;
      if (start === null || start.id !== event.pointerId) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return;
      const pick = propsRef.current.onPickFills;
      if (pick === undefined) return;
      const { trades: curTrades, tf: curTf } = propsRef.current;
      const bars = barsRef.current;
      if (bars.length === 0 || barsTfRef.current !== curTf) {
        pick([], null);
        return;
      }
      const rect = element.getBoundingClientRect();
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;
      const allClusters = buildBarFillClusters(bars, curTrades, curTf);
      const rawTime = chart.timeScale().coordinateToTime(localX);
      const exactBarIdx =
        rawTime !== null && typeof rawTime === "number"
          ? findBarIndexByTime(bars, fromChartTime(rawTime as UTCTimestamp))
          : -1;
      const markerPoints = computeMarkerPoints(bars, curTrades, curTf);
      const picked = pickBarFillClustersAtPoint(allClusters, exactBarIdx, { x: localX, y: localY }, markerPoints);
      const pickedBar = picked.length > 0 ? (bars[picked[0]!.barIdx] ?? null) : null;
      pick(picked, pickedBar);
    };
    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointerup", onPointerUp);
    element.addEventListener("pointercancel", onPointerCancel);
    return () => {
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [onPickFills]);

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || barsRef.current.length === 0 || barsTfRef.current !== tf) return;
    overlay.setState({ trades: shownTrades, tf, bars: barsRef.current, afterCost, highlightFill });
  }, [shownTrades, tf, afterCost, highlightFill]);

  useEffect(() => {
    const chart = chartRef.current;
    const bars = barsRef.current;
    if (!chart || bars.length === 0 || barsTfRef.current !== tf) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    settingDataRef.current = true;
    try {
      drawBars(bars);
      if (range !== null) chart.timeScale().setVisibleLogicalRange(range);
    } finally {
      settingDataRef.current = false;
    }
    updateLegendForIndex(replayCutTime === null ? defaultLegendIndex(bars, trades, tf) : bars.length - 1);
  }, [replayCutTime]);

  useEffect(() => {
    if (resetTick === 0 || !chartRef.current || barsRef.current.length === 0) return;
    chartRef.current.timeScale().setVisibleLogicalRange(computeTradeFocusRange(barsRef.current, trades, tf));
  }, [resetTick, trades, tf]);

  const tfName = JOURNAL_TFS.find((entry) => entry.tf === tf)?.label ?? tf;

  return (
    <div
      ref={boxRef}
      className="jrn-chart-box"
      data-testid="journal-candle-chart"
      data-tf={tf}
      data-period={period}
      data-trade-count={trades.length}
      data-marker-mode="minimal"
      onDoubleClick={() => {
        if (!chartRef.current || barsRef.current.length === 0) return;
        chartRef.current.timeScale().setVisibleLogicalRange(computeTradeFocusRange(barsRef.current, trades, tf));
      }}
    >
      <div ref={hostRef} className="jrn-chart-host" />
      {legend !== null && (
        <div className="jrn-chart-legend">
          <span>{tfName}</span>
          <span className="jrn-mono">{legend.dateLabel}</span>
          <span>시<b>{formatWon(legend.o, false)}</b></span>
          <span>고<b className="jrn-up">{formatWon(legend.h, false)}</b></span>
          <span>저<b className="jrn-dn">{formatWon(legend.l, false)}</b></span>
          <span>종<b className={toneClass(legend.chgPct) ? `jrn-${toneClass(legend.chgPct)}` : ""}>{formatWon(legend.c, false)}</b></span>
          <span className={toneClass(legend.chgPct) ? `jrn-${toneClass(legend.chgPct)}` : ""}>{formatPct(legend.chgPct)}</span>
          {legend.fillNote !== "" && <span className="jrn-chart-fill-note">{legend.fillNote}</span>}
        </div>
      )}
      {olderError && chartNotice === null && (
        <div className="jrn-chart-older-banner" data-testid="journal-chart-older-error">
          <span>과거 봉을 더 불러오지 못했습니다</span>
          <button
            type="button"
            className="jrn-txt-btn"
            onClick={() => {
              setOlderError(false);
              feedRef.current?.retryOlder();
            }}
          >
            다시 시도
          </button>
        </div>
      )}
      {chartNotice !== null && (
        <div className="jrn-chart-notice" data-testid="journal-chart-notice" data-kind={chartNotice.kind}>
          <span>{chartNotice.message}</span>
          <button type="button" className="jrn-txt-btn" onClick={() => setReloadTick((v) => v + 1)}>
            다시 시도
          </button>
        </div>
      )}
    </div>
  );
}
