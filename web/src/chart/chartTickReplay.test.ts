import { expect, test } from "vitest";
import type { SeriesKey } from "../api/bars";
import { shownVenue } from "../lib/venue";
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
    chart: () => ({ timeScale: () => ({ getVisibleLogicalRange: () => null }) }) as never,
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
