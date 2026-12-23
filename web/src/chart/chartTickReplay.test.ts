import { afterEach, expect, test, vi } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { SeriesKey } from "../api/bars";
import { shownVenue } from "../lib/venue";
import { kstMidnightUnix, type ReplayMinutePoint, type ReplaySession } from "../replay/replayModel";
import type { ReplayEngineFrame } from "../replay/replayEngine";
import type { History } from "./barFeed";
import { ChartTickReplay, type ChartTickReplayHost } from "./chartTickReplay";
import type { CellView } from "./chartTypes";
import { SAVED_CHART_BASE_SETTINGS } from "./settings";

test("setTickReplay(null)은 host.seriesKey(view)로 feed와 fineBars를 다시 열어 regularHours를 유지한다", () => {
  const feedOpened: SeriesKey[] = [];
  const fineOpened: SeriesKey[] = [];
  const el = { dataset: {} as Record<string, string | undefined> } as HTMLElement;
  const view: CellView = {
    symbol: "005930",
    venue: shownVenue("005930", "combined", undefined),
    period: "1m",
    settings: { ...SAVED_CHART_BASE_SETTINGS, regularHoursOnly: true },
    info: undefined,
  };
  let unsubscribed = false;
  const emptyFrame = {
    cursorMs: 9 * 60 * 60_000,
    lastBook: null,
    bookTsMs: null,
    price: null,
    inGap: false,
    inSession: false,
    bars1m: [],
    quoteTotals: { totalAsk: 0, totalBid: 0, programNetQty: null, programNetAmtMillion: null },
    tradeIndex: -1,
    recentTrades: [],
  };
  const host: ChartTickReplayHost = {
    el,
    chart: () => ({ timeScale: () => ({ getVisibleLogicalRange: () => null, applyOptions: () => {} }) }) as never,
    disposed: () => false,
    view: () => view,
    tokens: () => ({}) as never,
    seriesKey: (current) => ({
      symbol: current.symbol,
      venue: current.venue,
      period: current.period,
      ...(current.settings.regularHoursOnly ? { regularHours: true } : {}),
    }),
    bars: () => [],
    setBarsRef: () => {},
    rawHistory: () => null,
    history: () => null,
    setHistory: () => {},
    ready: () => null,
    setReady: () => {},
    setHoverIndex: () => {},
    financialHoverTime: () => null,
    setFinancialHoverTime: () => {},
    regularFilterActive: () => true,
    clearPendingKeep: () => {},
    clearPendingDraw: () => {},
    queuePendingDraw: () => {},
    exposeBarsToE2e: () => {},
    setBars: () => {},
    hideOlderLoading: () => {},
    emitReady: () => {},
    refreshReady: () => {},
    updateHistoryEnd: () => {},
    onStatus: () => {},
    viewport: () => ({ release: () => {} }) as never,
    feed: () => ({ open: (key: SeriesKey) => { feedOpened.push(key); } }) as never,
    fineBars: () => ({ open: (key: SeriesKey) => { fineOpened.push(key); } }) as never,
    indicators: () => ({ setReplayCursor: () => {}, setReplayFuture: () => {} }) as never,
    compare: () => ({}) as never,
    daySeparators: () => ({ sync: () => {}, syncArchiveTag: () => {} }) as never,
    overlay: () => ({ setState: () => {} }) as never,
    legendScheduler: () => ({}) as never,
    syncCompare: () => {},
    syncMicroFeeds: () => {},
    stopMicroFeeds: () => {},
    renderBadge: () => {},
  };

  const replay = new ChartTickReplay(host);
  replay.setTickReplay({
    session: {
      symbol: "005930",
      date: "20261109",
      dayStartUnix: 1_794_150_000,
      minutes: [],
      trades: [],
      books: [],
    } as never,
    engine: {
      getFrame: () => emptyFrame,
      subscribeFrame: () => () => { unsubscribed = true; },
    } as never,
    isArchive: false,
  });

  replay.setTickReplay(null);

  const expected: SeriesKey = { symbol: "005930", venue: "combined", period: "1m", regularHours: true };
  expect(unsubscribed).toBe(true);
  expect(feedOpened).toEqual([expected]);
  expect(fineOpened).toEqual([expected]);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function createFollowHarness(initialPeriod: "1m" | "5m" = "1m") {
  const dayStart = kstMidnightUnix("20261125");
  const minutes: ReplayMinutePoint[] = Array.from({ length: 40 }, (_, i) => ({
    minute: 540 + i,
    sec: (540 + i) * 60,
    open: 71_000 + i * 10,
    high: 71_100 + i * 10,
    low: 70_900 + i * 10,
    close: 71_050 + i * 10,
    volume: 500,
    vwap: 71_050 + i * 10,
    totalAsk: 1_000,
    totalBid: 1_000,
    obi: 0,
    strength: 100,
    programNetQty: null,
    programNetAmtMillion: null,
    inGap: false,
    singlePrice: false,
  }));
  const session: ReplaySession = {
    date: "20261125",
    dayStartUnix: dayStart,
    sessionStartSec: 540 * 60,
    sessionEndSec: 930 * 60,
    previousClose: 70_000,
    coveragePct: 100,
    tickStepOf: () => 100,
    books: [],
    frames: [],
    minutes,
    spans: [],
    gapWindows: [],
    singlePriceWindows: [],
  };

  let view: CellView = {
    symbol: "005930",
    venue: shownVenue("005930", "combined", undefined),
    period: initialPeriod,
    settings: { ...SAVED_CHART_BASE_SETTINGS, regularHoursOnly: false },
    info: undefined,
  };
  let bars: Bar[] = [];
  let history: History | null = null;
  let visibleRange: { from: number; to: number } = { from: 0, to: 20 };
  const shownRanges: { from: number; to: number }[] = [];
  let showLatestCalls = 0;
  const goCursorEvents: boolean[] = [];

  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafQueue.delete(id);
  });
  const flushRafLayer = () => {
    const batch = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of batch) cb(0);
  };

  let currentFrame: ReplayEngineFrame = {
    cursorMs: 550 * 60_000 + 30_000,
    deltaMs: 0,
    playing: true,
    buffering: false,
    resolution: "tick",
    price: 71_150,
    dayOpen: 71_000,
    dayHigh: 71_200,
    dayLow: 70_900,
    cumVol: 5_000,
    cumVal: 355_000_000,
    vwap: 71_100,
    strength: 100,
    programBuyQty: null,
    programSellQty: null,
    programNetQty: null,
    programNetAmtMillion: null,
    recentProgramRows: [],
    programTrend: [],
    inGap: false,
    singlePrice: false,
    formingBar: { minute: 550, open: 71_100, high: 71_180, low: 71_080, close: 71_150, volume: 200 },
    ladder: {
      rows: [],
      totalAsk: 0,
      totalBid: 0,
      totalAskDelta: 0,
      totalBidDelta: 0,
      askPct: 50,
      bidPct: 50,
      obi: 0,
      spreadTicks: null,
      spreadWon: null,
      singlePrice: false,
      inGap: false,
    },
    cellFlashes: new Map(),
    hitRow: null,
    tradeSummary: { rows: [], totalMatching: 0, net1mQty: 0, whaleBuy: 0, whaleSell: 0 },
    recentTrades: [],
    tradesVersion: 0,
    tradesResetVersion: 0,
    tradesAddedSeq: 0,
    tradesBackfilling: false,
    tradesScannedFromMin: null,
    hasMoreTrades: false,
    skipNotice: null,
    loadedSpans: [],
  };
  let listener: ((frame: ReplayEngineFrame) => void) | null = null;

  const el = { dataset: {} as Record<string, string | undefined> } as HTMLElement;
  const host: ChartTickReplayHost = {
    el,
    chart: () => ({ timeScale: () => ({ getVisibleLogicalRange: () => visibleRange, applyOptions: () => {} }) }) as never,
    disposed: () => false,
    view: () => view,
    tokens: () => ({ candleUp: "#f00", candleDown: "#00f", text2: "#888" }) as never,
    seriesKey: (current) => ({ symbol: current.symbol, venue: current.venue, period: current.period }),
    bars: () => bars,
    setBarsRef: (next) => { bars = next; },
    rawHistory: () => null,
    history: () => history,
    setHistory: (next) => { history = next; },
    ready: () => null,
    setReady: () => {},
    setHoverIndex: () => {},
    financialHoverTime: () => null,
    setFinancialHoverTime: () => {},
    regularFilterActive: () => false,
    clearPendingKeep: () => {},
    clearPendingDraw: () => {},
    queuePendingDraw: () => {},
    exposeBarsToE2e: () => {},
    setBars: (next) => { bars = next; },
    hideOlderLoading: () => {},
    emitReady: () => {},
    refreshReady: () => {},
    updateHistoryEnd: () => {},
    onStatus: () => {},
    onGoCursorChange: (visible) => { goCursorEvents.push(visible); },
    viewport: () => ({
      silently: (fn: () => void) => fn(),
      keep: (fn: () => void) => fn(),
      showRange: (range: { from: number; to: number }) => {
        visibleRange = range;
        shownRanges.push(range);
      },
      showLatest: () => { showLatestCalls += 1; },
      release: () => {},
      cancelWaitingEnd: () => {},
      showEndingAt: () => {},
    }) as never,
    feed: () => ({ activeDate: null, open: () => {} }) as never,
    fineBars: () => ({ open: () => {} }) as never,
    indicators: () => ({
      setReplayCursor: () => {},
      setReplayFuture: () => {},
      reset: () => {},
      advance: () => {},
    }) as never,
    compare: () => ({ coverFrom: () => {} }) as never,
    daySeparators: () => ({ sync: () => {}, syncArchiveTag: () => {} }) as never,
    overlay: () => ({ setState: () => {} }) as never,
    legendScheduler: () => ({
      renderLegend: () => {},
      requestTailLegendSources: () => {},
      leftT: () => null,
    }) as never,
    syncCompare: () => {},
    syncMicroFeeds: () => {},
    stopMicroFeeds: () => {},
    renderBadge: () => {},
  };

  const replay = new ChartTickReplay(host);
  replay.setTickReplay({
    session,
    engine: {
      getFrame: () => currentFrame,
      subscribeFrame: (cb: (frame: ReplayEngineFrame) => void) => {
        listener = cb;
        cb(currentFrame);
        return () => { listener = null; };
      },
    } as never,
    isArchive: false,
    futureBars: "dim",
  });

  return {
    replay,
    flushRafLayer,
    shownRanges,
    goCursorEvents,
    get showLatestCalls() { return showLatestCalls; },
    get visibleRange() { return visibleRange; },
    setVisibleRange(next: { from: number; to: number }) { visibleRange = next; },
    setPeriod(period: "1m" | "5m") { view = { ...view, period }; },
    emitFrame(patch: Partial<ReplayEngineFrame>) {
      currentFrame = { ...currentFrame, ...patch };
      listener?.(currentFrame);
    },
  };
}

test("programmatic range guard ignores async non-gesture range changes until RAF completes while real user gestures detach immediately", () => {
  const h = createFollowHarness();
  h.flushRafLayer();
  h.flushRafLayer();

  h.setVisibleRange({ from: 0, to: 11 });
  h.replay.jumpToReplayCursor();
  expect(h.shownRanges).toHaveLength(1);

  h.replay.onUserRangeChange(false);
  expect(h.goCursorEvents.at(-1)).toBeFalsy();

  h.flushRafLayer();
  h.replay.onUserRangeChange(false);
  expect(h.goCursorEvents.at(-1)).toBeFalsy();

  h.flushRafLayer();
  h.replay.onUserRangeChange(false);
  expect(h.goCursorEvents.at(-1)).toBe(true);

  h.replay.jumpToReplayCursor();
  expect(h.goCursorEvents.at(-1)).toBe(false);

  h.replay.onUserRangeChange(true);
  expect(h.goCursorEvents.at(-1)).toBe(true);
});

test("auto-follow pans with hysteresis buffer and onPeriodSwitch focuses around cursorBarT instead of showLatest", () => {
  const h = createFollowHarness("1m");
  h.flushRafLayer();
  h.flushRafLayer();
  const initialShowLatest = h.showLatestCalls;

  h.setVisibleRange({ from: 0, to: 11 });
  h.emitFrame({
    cursorMs: 550 * 60_000 + 40_000,
    formingBar: { minute: 550, open: 71_100, high: 71_190, low: 71_080, close: 71_160, volume: 250 },
  });
  expect(h.shownRanges).toHaveLength(1);
  expect(h.shownRanges[0]!.to).toBeCloseTo(10 + 11 * 0.2, 6);

  h.emitFrame({
    cursorMs: 550 * 60_000 + 45_000,
    formingBar: { minute: 550, open: 71_100, high: 71_190, low: 71_080, close: 71_170, volume: 260 },
  });
  expect(h.shownRanges).toHaveLength(1);

  h.setPeriod("5m");
  h.replay.onPeriodSwitch();
  expect(h.showLatestCalls).toBe(initialShowLatest);
  expect(h.shownRanges).toHaveLength(2);
  expect(h.visibleRange.from).toBeLessThanOrEqual(2);
  expect(h.visibleRange.to).toBeGreaterThanOrEqual(2);
});
