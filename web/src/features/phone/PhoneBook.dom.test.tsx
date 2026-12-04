// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { BookReplayTrades } from "../../api/generated/BookReplayTrades";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { barInterval } from "../../chart/crosshairSync";
import { DEFAULT_CHART_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { type ChartWindowState, useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useSelectionStore } from "../../stores/selection";
import { useServerClock } from "../../stores/serverClock";
import { type ActiveTickReplayState, DEFAULT_PLAYBACK_PREFS, useTickReplayStore } from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { CODE, ORDER_BOOK, setupOrderEnv } from "../order/orderTestHarness";
import type { ReplayEngine, ReplayEngineFrame } from "../replay-core/replayEngine";
import { kstMidnightUnix, type ReplaySession } from "../replay-core/replayModel";
import { REPLAY_REASON } from "../book-replay/replay";
import { REPLAY_LIVE_TEXT } from "../book-replay/ReplayStrip";
import { PhoneBook } from "./PhoneBook";

const unixKst = (isoDate: string, clock: string) => Date.parse(`${isoDate}T${clock}+09:00`) / 1000;
const secAt = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;

const CELL: ChartWindowState = {
  id: windowId("cell-0"),
  link: "a",
  kind: "chart",
  symbol: CODE,
  period: "5m",
  chartSettings: DEFAULT_CHART_SETTINGS,
};

const INFO: SymbolInfo = {
  code: CODE,
  name: "삼성전자",
  market: "kospi",
  kind: "common",
  nxtEnabled: true,
};

const REPLAY_DAY: BookReplayDay = {
  symbol: CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: 70_000,
  covered: [[540, 560]],
  books: [
    {
      minute: 540,
      asks: [[71_200, 120], [71_300, 230]],
      bids: [[71_100, 150], [71_000, 260]],
      totalAsk: 1_200,
      totalBid: 2_400,
    },
  ],
  trades: [
    [540, secAt(9, 1, 10), 71_100, -15],
    [540, secAt(9, 2, 20), 71_200, 25],
  ],
};

const REPLAY_TRADES: BookReplayTrades = {
  symbol: CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: 70_000,
  venue: "combined",
  gaps: [],
  cumVolume: 40,
  cumBuyQty: 25,
  cumSellQty: 15,
  strength: 166.7,
  trades: [
    { secondOfDay: secAt(9, 2, 20), price: 71_200, quantity: 25, side: "buy", venue: "krx" },
    { secondOfDay: secAt(9, 1, 10), price: 71_100, quantity: 15, side: "sell", venue: "krx" },
  ],
};

afterEach(() => {
  vi.useRealTimers();
  useBookReplayStore.getState().clear();
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
  useSelectionStore.getState().closeDialog();
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.stop();
});

resetDomAfterEach();

test("PhoneBook connects to book-replay explore mode and renders live guidance, past ladder/trades, and uncollected states", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  setupOrderEnv();
  const baseFetch = globalThis.fetch;
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay`) {
      if (call.url.searchParams.get("date") === "20261108") {
        return {
          body: {
            symbol: CODE,
            date: "20261108",
            coverage: "day_not_collected",
            previousClose: null,
            covered: [],
            books: [],
            trades: [],
          } satisfies BookReplayDay,
        };
      }
      return { body: REPLAY_DAY };
    }
    if (call.pathname === `/api/symbols/${CODE}/book-replay/trades`) return { body: REPLAY_TRADES };
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return { body: ORDER_BOOK };
    return baseFetch(call.url.href, { method: call.method, headers: call.headers, body: call.rawBody ?? undefined });
  });

  useLayoutStore.setState((s) => ({
    ...s,
    layout: { ...s.layout, windows: [CELL] },
  }));
  useUiStore.getState().setBookReplay(true);
  useSelectionStore.getState().openPhoneBook();

  const view = renderWithProviders(<PhoneBook cell={CELL} info={INFO} />);
  const dialog = await screen.findByRole("dialog", { name: "삼성전자 호가" });

  await waitFor(() => {
    expect(within(dialog).getByTestId("replay-strip").textContent).toBe(REPLAY_LIVE_TEXT);
    expect(within(dialog).getByTestId("phone-book-ladder").textContent).toContain("70,100");
  });

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 71_200, CELL.id);
  });

  await waitFor(() => {
    expect(within(dialog).getByTestId("phone-book-body").getAttribute("data-replay")).toBe("past");
    expect(within(dialog).getByTestId("replay-strip").textContent).toContain("수집 호가 · 11/09 09:04:59");
    expect(within(dialog).getByTestId("phone-book-ladder").textContent).toContain("71,200");
    expect(within(dialog).getByTestId("phone-book-totals").textContent).toContain("1,200");
    expect(within(dialog).getByTestId("phone-book-totals").textContent).toContain("2,400");
  });

  fireEvent.click(within(dialog).getByRole("tab", { name: "체결" }));
  await waitFor(() => {
    expect(within(dialog).getByTestId("phone-book-trades").textContent).toContain("71,200");
    expect(within(dialog).getByTestId("replay-strip").textContent).toContain("수집 체결 · 11/09 09:04:59");
  });

  fireEvent.click(within(dialog).getByRole("tab", { name: "호가" }));
  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-08", "09:00:00"), "5m"), 70_000, CELL.id);
  });

  await waitFor(() => {
    expect(within(dialog).getByTestId("phone-book-body").getAttribute("data-replay")).toBe("none");
    expect(within(dialog).getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.dayNotCollected);
    expect(dialog.textContent).toContain(REPLAY_REASON.dayNotCollected);
  });

  view.client.clear();
});

test("PhoneBook shows tick replay book and strip even when Kiwoom is disconnected", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-25T10:00:00+09:00"));
  setupOrderEnv();
  const prevLink = useKiwoomLinkStore.getState().status!;
  useKiwoomLinkStore.getState().receivePush({
    ...prevLink,
    state: "disconnected",
    message: "연결 안 됨",
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: { ...s.layout, windows: [CELL] },
  }));
  stubFetch(({ pathname }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    return { body: {} };
  });

  const frame: ReplayEngineFrame = {
    cursorMs: (540 * 60 + 10) * 1_000,
    deltaMs: 250,
    playing: false,
    buffering: false,
    resolution: "tick",
    price: 71_100,
    dayOpen: 71_000,
    dayHigh: 71_100,
    dayLow: 71_000,
    cumVol: 900,
    cumVal: 63_980_000,
    vwap: 71_088,
    strength: 180,
    programBuyQty: 0,
    programSellQty: 0,
    programNetQty: 0,
    programNetAmtMillion: 0,
    recentProgramRows: [],
    programTrend: [],
    inGap: false,
    singlePrice: false,
    formingBar: null,
    ladder: {
      rows: [
        { side: "ask", price: 72_500, quantity: 900, delta: 0, ratio: 0.5, rate: 3.57, wall: false, current: false, lastHit: null, tags: [], dimmed: false },
        { side: "bid", price: 72_400, quantity: 1_900, delta: 0, ratio: 1, rate: 3.43, wall: false, current: true, lastHit: "buy", tags: [], dimmed: false },
      ],
      totalAsk: 900,
      totalBid: 1_900,
      totalAskDelta: 0,
      totalBidDelta: 0,
      askPct: 32,
      bidPct: 68,
      obi: 0.36,
      spreadTicks: 1,
      spreadWon: 100,
      singlePrice: false,
      inGap: false,
    },
    cellFlashes: new Map(),
    hitRow: null,
    tradeSummary: { rows: [], totalMatching: 0, net1mQty: 0, whaleBuy: 0, whaleSell: 0 },
    recentTrades: [],
    tradesVersion: 1,
    tradesResetVersion: 0,
    tradesAddedSeq: 0,
    tradesBackfilling: false,
    tradesScannedFromMin: null,
    hasMoreTrades: false,
    skipNotice: null,
    loadedSpans: [540],
  };
  const fakeEngine = {
    getFrame: () => frame,
    subscribeFrame: (listener: (next: ReplayEngineFrame) => void) => {
      listener(frame);
      return () => {};
    },
    dispose: vi.fn(),
  } as unknown as ReplayEngine;
  const activeTick: ActiveTickReplayState = {
    kind: "active",
    runId: 1,
    target: {
      cellId: CELL.id,
      symbol: CODE as SymbolCode,
      link: "a",
      date: "20261125",
      start: { kind: "atSec", sec: 540 * 60 + 10 },
      autoPlay: false,
    },
    load: { kind: "ready" },
    session: {
      date: "20261125",
      dayStartUnix: kstMidnightUnix("20261125"),
      sessionStartSec: 540 * 60,
      sessionEndSec: 930 * 60,
      previousClose: 70_000,
      coveragePct: 100,
      tickStepOf: () => 100,
      books: [],
      frames: [],
      minutes: [],
      spans: [],
      gapWindows: [],
      singlePriceWindows: [],
    } as ReplaySession,
    engine: fakeEngine,
    isArchive: false,
    control: {
      playing: false,
      buffering: false,
      mode: { kind: "time", speed: 1, skipIdleMs: null },
      activeSecond: 540 * 60 + 10,
      loadedSpanCount: 1,
    },
  };

  useTickReplayStore.setState({ state: activeTick });
  useSelectionStore.getState().openPhoneBook();

  const view = renderWithProviders(<PhoneBook cell={CELL} info={INFO} />);
  const dialog = await screen.findByRole("dialog", { name: "삼성전자 호가" });

  await waitFor(() => {
    expect(within(dialog).getByTestId("phone-book-body").getAttribute("data-replay")).toBe("past");
    expect(within(dialog).getByTestId("replay-strip").textContent).toContain("수집 호가 · 11/25 09:00:10");
    expect(within(dialog).getByTestId("phone-book-ladder").textContent).toContain("72,500");
    expect(within(dialog).getByTestId("phone-book-totals").textContent).toContain("900");
    expect(within(dialog).getByTestId("phone-book-totals").textContent).toContain("1,900");
  });

  view.client.clear();
});
