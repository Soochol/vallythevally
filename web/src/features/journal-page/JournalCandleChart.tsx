import { computeTradeFocusRange, dayFocusRange, RIGHT_OFFSET_BARS, withDayOpen } from "./journalFocusRange";
import { cutIndexAt, dayStartOf, fillsInOrder } from "./replay/moments";
import { markText, StudioTradeOverlay } from "./studioOverlay";
import { synthesizeDemoBars } from "./demoBars";
import {
  CandlestickSeries,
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
import { useEffect, useRef, useState } from "react";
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
import { usePointerTip } from "../overlay/usePointerTip";
import { buildBarFillClusters, findBarIndexForFill, JournalTradeOverlay } from "./journalChartOverlay";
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

const MAX_SINGLE_UPDATES = 240;
const STUDIO_PRICE_MARGINS = { top: 0.14, bottom: 0.16 };
const STUDIO_VOLUME_MARGINS = { top: 0.88, bottom: 0 };
const REGULAR_OPEN_SECOND = 9 * 3600;
const CLICK_SLOP_PX = 8;
const DOUBLE_CLICK_MS = 250;

export interface ChartMoment {
  readonly at: number;
  readonly growing: JournalBar | null;
  readonly unborn: boolean;
}

export interface ChartStudio {
  readonly moment: ChartMoment | null;
  readonly onSeek: (at: number) => void;
  readonly onSeekFill: (fill: JournalFill) => void;
  readonly focus: readonly JournalTrade[];
  readonly days: readonly [from: string, to: string];
  readonly replayDay: string | null;
  readonly picked: JournalTrade | null;
  readonly pickedFill: JournalFill | null;
  readonly highlighted: readonly JournalFill[] | null;
}

interface Props {
  readonly trades: readonly JournalTrade[];
  readonly tf: JournalTf;
  readonly today: string;
  readonly afterCost: boolean;
  readonly highlightFill: JournalFill | null;
  readonly resetTick: number;
  readonly studio?: ChartStudio;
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
  readonly fromAverage: number | null;
}

function positivePriceFormat() {
  const base = axisPriceFormat("price", 1);
  return {
    ...base,
    formatter: (value: number) => (value > 0 ? base.formatter(value) : ""),
    tickmarksFormatter: (values: number[]) => base.tickmarksFormatter(values).map((label, index) => (values[index]! > 0 ? label : "")),
  };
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
  picked: JournalTrade | null,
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
  const average = picked?.avgBuy ?? (trades.length === 1 ? trades[0]!.avgBuy : 0);
  return {
    dateLabel,
    o: bar.o,
    h: bar.h,
    l: bar.l,
    c: bar.c,
    chgPct,
    fillNote: notes.join("  "),
    fromAverage: average > 0 ? (bar.c / average - 1) * 100 : null,
  };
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

function defaultLegendIndex(bars: readonly JournalBar[], trades: readonly JournalTrade[], tf: JournalTf): number {
  const lastTrade = trades[trades.length - 1];
  const lastSell = lastTrade?.sells[lastTrade.sells.length - 1];
  const idx = lastSell ? findBarIndexForFill(bars, lastSell, tf) : bars.length - 1;
  return idx >= 0 ? idx : bars.length - 1;
}

export function JournalCandleChart({ trades, tf, today, afterCost, highlightFill, resetTick, studio, onBars }: Props) {
  const inStudio = studio !== undefined;
  const moment = studio?.moment ?? null;
  const boxRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const overlayRef = useRef<JournalTradeOverlay | null>(null);
  const studioOverlayRef = useRef<StudioTradeOverlay | null>(null);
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
  const drawnCutRef = useRef<number | null>(null);
  const tokensRef = useRef<ThemeTokens>(readThemeTokens());

  const propsRef = useRef({ trades, tf, today, afterCost, highlightFill, studio, moment, onBars });
  propsRef.current = { trades, tf, today, afterCost, highlightFill, studio, moment, onBars };

  const { tip, showTip, hideTip } = usePointerTip();
  const [legend, setLegend] = useState<LegendState | null>(null);
  const [chartNotice, setChartNotice] = useState<ChartNotice | null>(null);
  const [olderError, setOlderError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const jumpedToRef = useRef<string | null>(null);
  const reachEntryRef = useRef<(() => void) | null>(null);

  const primaryTrade = trades[0]!;
  const tradesKey = trades.map((t) => t.id).join("|");
  const minuteDays = studio !== undefined && tf !== "D" ? studio.days : null;
  const minEntryDay = minuteDays?.[0] ?? trades.reduce((min, t) => (t.entryDay < min ? t.entryDay : min), primaryTrade.entryDay);
  const lastDayOf = (trade: JournalTrade) => (trade.held === undefined ? trade.exitDay : today);
  const maxExitDay = minuteDays?.[1] ?? trades.reduce((max, t) => (lastDayOf(t) > max ? lastDayOf(t) : max), lastDayOf(primaryTrade));
  const period = TF_TO_PERIOD[tf];
  const venueParam: Venue = resolveTradesVenue(trades);
  const isDemo = trades.some((t) => t.demoSeed !== null);
  const openKey = !inStudio ? `${tradesKey}|${minEntryDay}|${maxExitDay}` : isDemo ? tradesKey : "";
  const wantedRef = useRef({ from: minEntryDay, to: maxExitDay });
  wantedRef.current = { from: minEntryDay, to: maxExitDay };

  const updateLegendForIndex = (idx: number) => {
    const bars = barsRef.current;
    if (bars.length === 0) return;
    const { trades: curTrades, tf: curTf, moment: now } = propsRef.current;
    const clamped = Math.max(0, Math.min(bars.length - 1, idx));
    const growing = now !== null && clamped === cutIndexAt(bars, now.at, curTf) ? now.growing : null;
    const bar = growing ?? bars[clamped]!;
    setLegend(buildLegendState(bar, curTrades, curTf, bars, clamped, propsRef.current.studio?.picked ?? null));
  };

  const cutOf = (bars: readonly JournalBar[]): number | null => {
    const { moment: now, tf: curTf } = propsRef.current;
    return now === null ? null : cutIndexAt(bars, now.at, curTf) - (now.unborn ? 1 : 0);
  };

  const restingLegendIndex = (bars: readonly JournalBar[]): number => {
    const { trades: curTrades, tf: curTf } = propsRef.current;
    return cutOf(bars) ?? defaultLegendIndex(bars, curTrades, curTf);
  };

  const candleAt = (bars: readonly JournalBar[], index: number, cut: number | null) => {
    const bar = (index === cut ? propsRef.current.moment?.growing : null) ?? bars[index]!;
    const tokens = tokensRef.current;
    const dim = bar.c >= bar.o ? tokens.candleUpDim : tokens.candleDownDim;
    return {
      time: toChartTime(bar.t),
      open: bar.o,
      high: bar.h,
      low: bar.l,
      close: bar.c,
      ...(cut !== null && index > cut ? { color: dim, borderColor: dim, wickColor: dim } : {}),
    };
  };

  const volumeAt = (bars: readonly JournalBar[], index: number, cut: number | null) => {
    const bar = (index === cut ? propsRef.current.moment?.growing : null) ?? bars[index]!;
    const tokens = tokensRef.current;
    const ahead = cut !== null && index > cut;
    const rising = ahead ? tokens.candleUpVolDim : tokens.candleUpVol;
    const falling = ahead ? tokens.candleDownVolDim : tokens.candleDownVol;
    return { time: toChartTime(bar.t), value: bar.v, color: bar.c >= bar.o ? rising : falling };
  };

  const drawBars = (bars: readonly JournalBar[]) => {
    const cut = cutOf(bars);
    candleRef.current?.setData(bars.map((_, index) => candleAt(bars, index, cut)));
    volumeRef.current?.setData(bars.map((_, index) => volumeAt(bars, index, cut)));
    drawnCutRef.current = cut;
  };

  const moveCut = (bars: readonly JournalBar[]) => {
    const cut = cutOf(bars);
    const drawn = drawnCutRef.current;
    if (cut === null || drawn === null || Math.abs(cut - drawn) > MAX_SINGLE_UPDATES) {
      drawBars(bars);
      return;
    }
    for (let index = Math.max(0, Math.min(cut, drawn)); index <= Math.max(cut, drawn); index += 1) {
      candleRef.current?.update(candleAt(bars, index, cut), true);
      volumeRef.current?.update(volumeAt(bars, index, cut), true);
    }
    drawnCutRef.current = cut;
  };

  const syncOverlay = (bars: readonly JournalBar[]) => {
    const { trades: curTrades, tf: curTf, afterCost: curAfterCost, highlightFill: curHighlight, moment: now } = propsRef.current;
    overlayRef.current?.setState({ trades: curTrades, tf: curTf, bars, afterCost: curAfterCost, highlightFill: curHighlight });
    studioOverlayRef.current?.setState({
      trades: curTrades,
      tf: curTf,
      bars,
      at: now?.at ?? null,
      highlighted: propsRef.current.studio?.highlighted ?? null,
      picked: propsRef.current.studio?.picked ?? null,
      pickedFill: propsRef.current.studio?.pickedFill ?? null,
      replaying: (propsRef.current.studio?.replayDay ?? null) !== null,
    });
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

  const followCut = (bars: readonly JournalBar[], before: number | null) => {
    const timeScale = chartRef.current?.timeScale();
    const range = timeScale?.getVisibleLogicalRange() ?? null;
    const cut = cutOf(bars);
    if (timeScale === undefined || range === null || cut === null || before === null || cut === before) return;
    const width = range.to - range.from;
    if (cut >= range.from && cut <= range.to - width * 0.08) return;
    const from = cut === before + 1 ? range.from + 1 : cut - width / 3;
    timeScale.setVisibleLogicalRange({ from, to: from + width });
  };

  const focusTrades = () => {
    const chart = chartRef.current;
    if (!chart || barsRef.current.length === 0) return;
    const { trades: curTrades, tf: curTf, studio: curStudio } = propsRef.current;
    const bars = barsRef.current;
    const replayDay = curTf === "D" ? null : (curStudio?.replayDay ?? null);
    const dayRange = replayDay === null ? null : dayFocusRange(bars, fillsInOrder(curTrades), replayDay, curTf);
    const focus = curStudio === undefined || curTf === "D" ? curTrades : curStudio.focus;
    const range = dayRange ?? computeTradeFocusRange(bars, focus, curTf, hasOlderRef.current);
    chart.timeScale().setVisibleLogicalRange(curStudio === undefined || dayRange !== null ? range : withDayOpen(range, bars, focus, curTf));
  };

  const clearChartData = () => {
    const candle = candleRef.current;
    const volume = volumeRef.current;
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
    drawnCutRef.current = null;
    syncOverlay([]);
    hideTip();
    daySepsRef.current?.sync();
    propsRef.current.onBars?.([]);
    setLegend(null);
    const box = boxRef.current;
    if (box) {
      box.dataset.barCount = "0";
      box.dataset.firstBarT = "";
      box.dataset.lastBarT = "";
      delete box.dataset.loadedTf;
    }
  };

  const applyBars = (bars: readonly JournalBar[], shiftLogicalBy: number | null) => {
    const chart = chartRef.current;
    const candle = candleRef.current;
    const volume = volumeRef.current;
    if (!chart || !candle || !volume) return;

    const curTf = propsRef.current.tf;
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

    syncOverlay(bars);
    daySepsRef.current?.sync();
    propsRef.current.onBars?.(bars);

    const box = boxRef.current;
    if (box) {
      box.dataset.barCount = String(bars.length);
      box.dataset.firstBarT = String(bars[0]?.t ?? "");
      box.dataset.lastBarT = String(bars[bars.length - 1]?.t ?? "");
      box.dataset.loadedTf = curTf;
    }

    if (shiftLogicalBy === null && bars.length > 0) {
      focusTrades();
      updateLegendForIndex(restingLegendIndex(bars));
    }
    requestAnimationFrame(() => {
      if (chartRef.current !== chart || dataGenRef.current !== gen) return;
      layoutSettledRef.current = true;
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
    if (propsRef.current.studio !== undefined) chart.priceScale("right").applyOptions({ scaleMargins: STUDIO_PRICE_MARGINS });
    chartRef.current = chart;

    const candle = chart.addSeries(CandlestickSeries, {
      priceFormat: positivePriceFormat(),
      lastValueVisible: false,
      priceLineVisible: false,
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
      scaleMargins: propsRef.current.studio === undefined ? { top: 0.82, bottom: 0 } : STUDIO_VOLUME_MARGINS,
    });
    volumeRef.current = volume;

    const overlay = propsRef.current.studio === undefined ? new JournalTradeOverlay() : new StudioTradeOverlay();
    candle.attachPrimitive(overlay);
    if (overlay instanceof StudioTradeOverlay) studioOverlayRef.current = overlay;
    else overlayRef.current = overlay;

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
      if (settingDataRef.current || range === null) return;
      ensureOlderCover();
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRangeChange);

    const onCrosshair = (param: MouseEventParams<Time>) => {
      const bars = barsRef.current;
      if (bars.length === 0) return;
      const { point } = param;
      const mark = point === undefined ? null : (studioOverlayRef.current?.markAt(point.x, point.y) ?? null);
      host.dataset.overFill = mark === null ? "false" : "true";
      if (mark === null || point === undefined) hideTip();
      else {
        const { left, top } = host.getBoundingClientRect();
        showTip({ clientX: left + point.x, clientY: top + point.y }, `${mark.cluster.barIdx}|${mark.cluster.side}|${propsRef.current.tf}`, () => markText(mark.cluster));
      }
      if (param.time !== undefined && typeof param.time === "number") {
        const unixT = fromChartTime(param.time as UTCTimestamp);
        const idx = findBarIndexByTime(bars, unixT);
        if (idx >= 0) {
          updateLegendForIndex(idx);
          return;
        }
      }
      updateLegendForIndex(restingLegendIndex(bars));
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
      studioOverlayRef.current = null;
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
    jumpedToRef.current = null;
    reachEntryRef.current = null;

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
        return firstDay <= wantedRef.current.from;
      }).then(() => {
        if (disposed) return;
        reachingEntryRef.current = false;
        if (chartRef.current && barsRef.current.length > 0) {
          focusTrades();
          requestAnimationFrame(() => {
            if (!disposed) ensureOlderCover();
          });
        }
      });
    };

    const jumpToExitDay = (feed: JumpableFeed) => {
      const exitDay = wantedRef.current.to;
      jumpedToRef.current = exitDay;
      void feed.enterMode(exitDay).then((outcome) => {
        if (disposed || outcome === "entered" || outcome === "cancelled") return;
        clearChartData();
        setChartNotice({
          kind: outcome === "failed" ? "error" : "empty",
          message:
            outcome === "failed"
              ? `${exitDay} 분봉을 불러오지 못했습니다`
              : `${exitDay} 분봉 데이터가 없습니다`,
        });
      });
    };

    const handleHistory = (history: History, mode: "reset" | "prepended" | "jump", added = 0) => {
      if (disposed) return;
      hasOlderRef.current = history.nextBefore !== null;
      const { from: entryDay, to: exitDay } = wantedRef.current;
      const raw = displayBars(history);
      if (raw.length === 0) {
        if (mode === "reset" && tf !== "D" && exitDay < today) {
          jumpToExitDay(feed);
          return;
        }
        if (mode === "reset" || mode === "jump") {
          clearChartData();
          setChartNotice({
            kind: "empty",
            message: mode === "jump" ? `${exitDay} 분봉 데이터가 없습니다` : "봉 데이터가 없습니다",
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
      if (mode === "reset" && tf !== "D" && exitDay < earliestDay && exitDay < today) {
        jumpToExitDay(feed);
        return;
      }
      setChartNotice(null);
      applyBars(converted, null);

      if (entryDay < earliestDay && history.nextBefore !== null) {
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
    reachEntryRef.current = () => loadOlderToEntry(feed);
    feed.open({ symbol: primaryTrade.code, venue: venueParam, period });

    return () => {
      disposed = true;
      feed.dispose();
      if (feedRef.current === feed) feedRef.current = null;
    };
  }, [openKey, primaryTrade.code, venueParam, period, tf, isDemo, today, reloadTick]);

  useEffect(() => {
    const bars = barsRef.current;
    const first = bars[0];
    const last = bars[bars.length - 1];
    if (!inStudio) return;
    if (first === undefined || last === undefined || barsTfRef.current !== tf) {
      if (jumpedToRef.current !== null && jumpedToRef.current !== maxExitDay) setReloadTick((tick) => tick + 1);
      return;
    }
    const reachesExit = jumpedToRef.current === null || last.day >= maxExitDay;
    const reachesEntry = first.day <= minEntryDay || !hasOlderRef.current;
    if (isDemo || (reachesExit && reachesEntry)) focusTrades();
    else if (reachesExit && tf === "D") reachEntryRef.current?.();
    else setReloadTick((tick) => tick + 1);
  }, [inStudio, minEntryDay, maxExitDay]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !inStudio) return;
    const element = chart.chartElement();
    let down: { readonly id: number; readonly x: number; readonly y: number } | null = null;
    let waiting: ReturnType<typeof setTimeout> | null = null;
    let doubled = false;
    const onPointerDown = (event: PointerEvent) => {
      doubled = waiting !== null;
      if (waiting !== null) clearTimeout(waiting);
      waiting = null;
      down = event.button > 0 ? null : { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const onPointerCancel = () => {
      down = null;
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = down;
      down = null;
      if (start === null || start.id !== event.pointerId) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP_PX) return;
      const { studio: curStudio, tf: curTf } = propsRef.current;
      const bars = barsRef.current;
      if (curStudio === undefined || bars.length === 0 || barsTfRef.current !== curTf) return;
      const rect = element.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const mark = studioOverlayRef.current?.markAt(x, event.clientY - rect.top) ?? null;
      if (mark !== null) {
        curStudio.onSeekFill(mark.cluster.fills[0]!);
        return;
      }
      if (doubled || x > chart.timeScale().width()) return;
      const time = chart.timeScale().coordinateToTime(x);
      const bar = typeof time === "number" ? bars[findBarIndexByTime(bars, fromChartTime(time as UTCTimestamp))] : undefined;
      if (bar === undefined) return;
      const at = curTf === "D" ? dayStartOf(bar.day) + REGULAR_OPEN_SECOND : bar.t;
      waiting = setTimeout(() => {
        waiting = null;
        propsRef.current.studio?.onSeek(at);
      }, DOUBLE_CLICK_MS);
    };
    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointerup", onPointerUp);
    element.addEventListener("pointercancel", onPointerCancel);
    return () => {
      if (waiting !== null) clearTimeout(waiting);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [inStudio, tradesKey]);

  useEffect(() => {
    if (barsRef.current.length > 0 && barsTfRef.current === tf) syncOverlay(barsRef.current);
  }, [trades, tf, afterCost, highlightFill, studio?.highlighted, studio?.picked, studio?.pickedFill, studio?.replayDay]);

  useEffect(() => {
    const bars = barsRef.current;
    if (!inStudio || bars.length === 0 || barsTfRef.current !== tf) return;
    const before = drawnCutRef.current;
    settingDataRef.current = true;
    try {
      moveCut(bars);
      followCut(bars, before);
    } finally {
      settingDataRef.current = false;
    }
    syncOverlay(bars);
    updateLegendForIndex(restingLegendIndex(bars));
  }, [inStudio, moment, tf]);

  useEffect(() => {
    if (resetTick !== 0) focusTrades();
  }, [resetTick, tradesKey, tf]);

  const tfName = JOURNAL_TFS.find((entry) => entry.tf === tf)?.label ?? tf;

  return (
    <div
      ref={boxRef}
      className="jrn-chart-box"
      data-testid="journal-candle-chart"
      data-tf={tf}
      data-period={period}
      data-trade-count={trades.length}
      data-replay-at={moment === null ? undefined : Math.floor(moment.at)}
      onDoubleClick={focusTrades}
    >
      <div ref={hostRef} className="jrn-chart-host" onMouseLeave={hideTip} />
      {tip}
      {legend !== null && (
        <div className="jrn-chart-legend">
          <span>{tfName}</span>
          <span>{legend.dateLabel}</span>
          <span>시<b>{formatWon(legend.o, false)}</b></span>
          <span>고<b className="jrn-up">{formatWon(legend.h, false)}</b></span>
          <span>저<b className="jrn-dn">{formatWon(legend.l, false)}</b></span>
          <span>종<b className={toneClass(legend.chgPct) ? `jrn-${toneClass(legend.chgPct)}` : ""}>{formatWon(legend.c, false)}</b></span>
          <span className={toneClass(legend.chgPct) ? `jrn-${toneClass(legend.chgPct)}` : ""}>{formatPct(legend.chgPct)}</span>
          {inStudio && legend.fromAverage !== null && (
            <span>
              평균 매수가보다
              <b className={toneClass(legend.fromAverage) ? `jrn-${toneClass(legend.fromAverage)}` : ""}>{formatPct(legend.fromAverage)}</b>
            </span>
          )}
          {!inStudio && legend.fillNote !== "" && <span className="jrn-chart-fill-note">{legend.fillNote}</span>}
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
