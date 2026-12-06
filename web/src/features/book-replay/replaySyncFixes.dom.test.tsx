// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TODAY_REFETCH_MS } from "../../api/bookReplay";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { BookReplayProgramDay } from "../../api/generated/BookReplayProgramDay";
import type { BookReplayTrades } from "../../api/generated/BookReplayTrades";
import type { BrokerDay } from "../../api/generated/BrokerDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { DEFAULT_CHART_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { DEFAULT_PLAYBACK_PREFS, useTickReplayStore } from "../../stores/tickReplay";
import { useUiStore } from "../../stores/ui";
import { installMockWebSocket, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { BrokersWindow } from "../brokers/BrokersWindow";
import { OrderWindow } from "../order/OrderWindow";
import { BASE, ORDER_BOOK, setupOrderEnv } from "../order/orderTestHarness";
import { TradesWindow } from "../trades/TradesWindow";
import { REPLAY_REASON } from "./replay";
import { useProgramReplay } from "./useProgramReplay";
import { useTradesReplay } from "./useTradesReplay";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

const CODE = "005930" as SymbolCode;
const TODAY = "20261123";
const PAST_A = "20261120";
const PAST_B = "20261119";
const PAST_C = "20261118";

const unixKst = (isoDate: string, clock: string) => Date.parse(`${isoDate}T${clock}+09:00`) / 1000;
const secAt = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;

function pointedCursor(isoDate: string, compactDate: string, barHour: number, barMinute: number, isToday: boolean, close = 71_200): WorkspaceReplayCursor {
  const bar = barInterval(unixKst(isoDate, `${String(barHour).padStart(2, "0")}:${String(barMinute).padStart(2, "0")}:00`), "5m");
  const at = bar.end - 1;
  const endMinute = barMinute + 4;
  return {
    kind: "pointed",
    symbol: CODE,
    bar,
    date: compactDate,
    today: TODAY,
    at,
    secondOfDay: secAt(barHour, endMinute, 59),
    minute: barHour * 60 + endMinute,
    isToday,
    close,
  };
}

function ProgramProbe({ cursor }: { cursor: WorkspaceReplayCursor }) {
  const view = useProgramReplay(CODE, cursor);
  if (view.kind === "past") {
    return <div data-testid="program-probe" data-kind="past" data-count={String(view.rowCount)} data-latest={view.latest?.time ?? ""} />;
  }
  return <div data-testid="program-probe" data-kind={view.kind} data-reason={view.kind === "none" ? view.reason : ""} />;
}

function TradesProbe({ cursor, venue = "combined", minWon = 0 }: { cursor: WorkspaceReplayCursor; venue?: "combined" | "krx" | "nxt"; minWon?: number }) {
  const view = useTradesReplay(CODE, cursor, venue, minWon);
  if (view.kind === "past") {
    return (
      <div
        data-testid="trades-probe"
        data-kind="past"
        data-vol={String(view.cumVolume)}
        data-entries={String(view.entries.length)}
        data-venue={view.venue}
      />
    );
  }
  return <div data-testid="trades-probe" data-kind={view.kind} data-reason={view.kind === "none" ? view.reason : ""} />;
}

afterEach(() => {
  vi.useRealTimers();
  useBookReplayStore.getState().clear();
  useTickReplayStore.getState().stop();
  useTickReplayStore.setState({ playbackPrefs: DEFAULT_PLAYBACK_PREFS });
  useServerClock.setState({ serverTimeOrigin: null });
  marketSocket.stop();
});

resetDomAfterEach();

test("useProgramReplay refetches today after TODAY_REFETCH_MS when hovering a newer bar past the last fetched row", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));

  let fetchCount = 0;
  stubFetch(({ pathname }) => {
    if (pathname === `/api/symbols/${CODE}/book-replay/program`) {
      fetchCount += 1;
      const body: BookReplayProgramDay = {
        symbol: CODE,
        date: TODAY,
        coverage: "collected",
        previousClose: 70_000,
        gaps: [],
        rows:
          fetchCount === 1
            ? [{ secondOfDay: secAt(9, 5, 0), price: 71_000, buyQty: 100, sellQty: 20, netQty: 80, netQtyChange: 80, netAmountMillionWon: 500 }]
            : [
                { secondOfDay: secAt(9, 5, 0), price: 71_000, buyQty: 100, sellQty: 20, netQty: 80, netQtyChange: 80, netAmountMillionWon: 500 },
                { secondOfDay: secAt(9, 12, 0), price: 71_400, buyQty: 300, sellQty: 50, netQty: 250, netQtyChange: 170, netAmountMillionWon: 1700 },
              ],
      };
      return { body };
    }
    return { body: {} };
  });

  const bar0900 = pointedCursor("2026-11-23", TODAY, 9, 0, true);
  const view = renderWithProviders(<ProgramProbe cursor={bar0900} />);

  await waitFor(() => expect(screen.getByTestId("program-probe").getAttribute("data-kind")).toBe("past"));
  expect(screen.getByTestId("program-probe").getAttribute("data-count")).toBe("0");
  expect(fetchCount).toBe(1);

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 1_000);
  });
  expect(fetchCount).toBe(1);

  const bar0910 = pointedCursor("2026-11-23", TODAY, 9, 10, true);
  view.rerender(
    <QueryClientProvider client={view.client}>
      <ProgramProbe cursor={bar0910} />
    </QueryClientProvider>,
  );

  await waitFor(() => expect(fetchCount).toBe(2));
  await waitFor(() => expect(screen.getByTestId("program-probe").getAttribute("data-latest")).toBe("09:12:00"));
  expect(screen.getByTestId("program-probe").getAttribute("data-count")).toBe("2");
  view.client.clear();
});

test("useProgramReplay refetches today after TODAY_REFETCH_MS when hovered bar is in a transient gap", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));

  let fetchCount = 0;
  stubFetch(({ pathname }) => {
    if (pathname === `/api/symbols/${CODE}/book-replay/program`) {
      fetchCount += 1;
      const body: BookReplayProgramDay = {
        symbol: CODE,
        date: TODAY,
        coverage: "collected",
        previousClose: 70_000,
        gaps: fetchCount === 1 ? [[unixKst("2026-11-23", "09:10:00"), unixKst("2026-11-23", "09:16:00")]] : [],
        rows: [
          { secondOfDay: secAt(9, 12, 0), price: 71_400, buyQty: 300, sellQty: 50, netQty: 250, netQtyChange: 250, netAmountMillionWon: 1700 },
          { secondOfDay: secAt(9, 20, 0), price: 71_500, buyQty: 400, sellQty: 50, netQty: 350, netQtyChange: 100, netAmountMillionWon: 2400 },
        ],
      };
      return { body };
    }
    return { body: {} };
  });

  const bar0910 = pointedCursor("2026-11-23", TODAY, 9, 10, true);
  const view = renderWithProviders(<ProgramProbe cursor={bar0910} />);

  await waitFor(() => expect(screen.getByTestId("program-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.gap));
  expect(fetchCount).toBe(1);

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 100);
  });

  await waitFor(() => expect(fetchCount).toBe(2));
  await waitFor(() => expect(screen.getByTestId("program-probe").getAttribute("data-kind")).toBe("past"));
  expect(screen.getByTestId("program-probe").getAttribute("data-latest")).toBe("09:12:00");
  view.client.clear();
});

test("useTradesReplay refetches today after TODAY_REFETCH_MS when hovered bar is in a transient gap and collector recovers", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));

  let fetchCount = 0;
  stubFetch(({ pathname }) => {
    if (pathname === `/api/symbols/${CODE}/book-replay/trades`) {
      fetchCount += 1;
      const body: BookReplayTrades = {
        symbol: CODE,
        date: TODAY,
        coverage: "collected",
        previousClose: 70_000,
        venue: "combined",
        gaps: fetchCount === 1 ? [[unixKst("2026-11-23", "09:10:00"), unixKst("2026-11-23", "09:16:00")]] : [],
        cumVolume: 500,
        cumBuyQty: 350,
        cumSellQty: 150,
        strength: 233.33,
        trades: [{ secondOfDay: secAt(9, 12, 0), price: 71_300, quantity: 50, side: "buy", venue: "krx" }],
      };
      return { body };
    }
    return { body: {} };
  });

  const bar0910 = pointedCursor("2026-11-23", TODAY, 9, 10, true);
  const view = renderWithProviders(<TradesProbe cursor={bar0910} />);

  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.gap));
  expect(fetchCount).toBe(1);

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 100);
  });

  await waitFor(() => expect(fetchCount).toBe(2));
  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-kind")).toBe("past"));
  expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("500");
  view.client.clear();
});

test("useTradesReplay does not leak placeholder data across untilSec, venue, or minWon changes and refetches today when newer rows are missing", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));

  let resolveBar2: ((reply: { body: BookReplayTrades }) => void) | null = null;
  let resolveKrx: ((reply: { body: BookReplayTrades }) => void) | null = null;
  let bar0910Fetches = 0;

  stubFetch(({ pathname, url }) => {
    if (pathname === `/api/symbols/${CODE}/book-replay/trades`) {
      const untilSec = Number(url.searchParams.get("untilSec"));
      const venue = (url.searchParams.get("venue") ?? "combined") as "combined" | "krx" | "nxt";
      const minWon = Number(url.searchParams.get("minWon") ?? "0");
      if (untilSec === secAt(9, 4, 59) && venue === "combined" && minWon === 0) {
        const body: BookReplayTrades = {
          symbol: CODE,
          date: TODAY,
          coverage: "collected",
          previousClose: 70_000,
          venue: "combined",
          gaps: [],
          cumVolume: 100,
          cumBuyQty: 100,
          cumSellQty: 0,
          strength: 300,
          trades: [{ secondOfDay: secAt(9, 4, 59), price: 71_000, quantity: 100, side: "buy", venue: "krx" }],
        };
        return { body };
      }
      if (untilSec === secAt(9, 14, 59) && venue === "combined" && minWon === 0) {
        bar0910Fetches += 1;
        if (bar0910Fetches === 1) {
          return new Promise<{ body: BookReplayTrades }>((resolve) => {
            resolveBar2 = resolve;
          });
        }
        const body: BookReplayTrades = {
          symbol: CODE,
          date: TODAY,
          coverage: "collected",
          previousClose: 70_000,
          venue: "combined",
          gaps: [],
          cumVolume: 650,
          cumBuyQty: 500,
          cumSellQty: 150,
          strength: 333.33,
          trades: [
            { secondOfDay: secAt(9, 14, 59), price: 71_500, quantity: 150, side: "buy", venue: "krx" },
            { secondOfDay: secAt(9, 12, 0), price: 71_300, quantity: 500, side: "buy", venue: "krx" },
          ],
        };
        return { body };
      }
      if (untilSec === secAt(9, 14, 59) && venue === "krx") {
        return new Promise<{ body: BookReplayTrades }>((resolve) => {
          resolveKrx = resolve;
        });
      }
    }
    return { body: {} };
  });

  const bar0900 = pointedCursor("2026-11-23", TODAY, 9, 0, true);
  const bar0910 = pointedCursor("2026-11-23", TODAY, 9, 10, true);
  const view = renderWithProviders(<TradesProbe cursor={bar0900} />);

  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("100"));

  view.rerender(
    <QueryClientProvider client={view.client}>
      <TradesProbe cursor={bar0910} />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("trades-probe").getAttribute("data-kind")).toBe("none");
  expect(screen.getByTestId("trades-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.loading);

  await act(async () => {
    vi.advanceTimersByTime(100);
  });
  await waitFor(() => expect(resolveBar2).not.toBeNull());
  expect(screen.getByTestId("trades-probe").getAttribute("data-kind")).toBe("none");

  await act(async () => {
    resolveBar2!({
      body: {
        symbol: CODE,
        date: TODAY,
        coverage: "collected",
        previousClose: 70_000,
        venue: "combined",
        gaps: [],
        cumVolume: 500,
        cumBuyQty: 350,
        cumSellQty: 150,
        strength: 233.33,
        trades: [{ secondOfDay: secAt(9, 12, 0), price: 71_300, quantity: 500, side: "buy", venue: "krx" }],
      },
    });
  });
  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("500"));

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 100);
  });
  await waitFor(() => expect(bar0910Fetches).toBe(2));
  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("650"));

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 1_000);
  });
  expect(bar0910Fetches).toBe(2);

  view.rerender(
    <QueryClientProvider client={view.client}>
      <TradesProbe cursor={bar0910} venue="krx" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(resolveKrx).not.toBeNull());
  expect(screen.getByTestId("trades-probe").getAttribute("data-kind")).toBe("none");
  expect(screen.getByTestId("trades-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.loading);

  await act(async () => {
    resolveKrx!({
      body: {
        symbol: CODE,
        date: TODAY,
        coverage: "collected",
        previousClose: 70_000,
        venue: "krx",
        gaps: [],
        cumVolume: 400,
        cumBuyQty: 300,
        cumSellQty: 100,
        strength: 300,
        trades: [{ secondOfDay: secAt(9, 14, 59), price: 71_500, quantity: 400, side: "buy", venue: "krx" }],
      },
    });
  });
  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-venue")).toBe("krx"));
  expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("400");
  view.client.clear();
});

test("BrokersWindow shows loading across past-day switches, hides cards with EmptyState during gap, and uses BrokerDay.coverage", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));
  useServerClock.setState({ serverTimeOrigin: null });

  useUiStore.setState({
    prefs: {
      ...DEFAULT_UI_PREFS,
      bookReplay: true,
    },
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("brokers-0"), link: "a", kind: "brokers" },
      ],
    },
  }));

  let resolvePastB: ((reply: { body: BrokerDay }) => void) | null = null;
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const date = url.searchParams.get("date");
      if (date === PAST_A) {
        const body: BrokerDay = {
          symbol: CODE,
          date: PAST_A,
          source: "store",
          coverage: "collected",
          snapshots: [
            {
              t: unixKst("2026-11-20", "09:04:00"),
              buys: [{ code: "151", name: "키움", qty: 500, qtyChange: 500 }],
              sells: [{ code: "141", name: "삼성", qty: 200, qtyChange: 200 }],
            },
          ],
          gaps: [[unixKst("2026-11-20", "09:20:00"), unixKst("2026-11-20", "09:26:00")]],
          live: false,
          cursor: "s:0",
          reset: true,
        };
        return { body };
      }
      if (date === PAST_B) {
        return new Promise<{ body: BrokerDay }>((resolve) => {
          resolvePastB = resolve;
        });
      }
      if (date === PAST_C) {
        const body: BrokerDay = {
          symbol: CODE,
          date: PAST_C,
          source: "none",
          coverage: "day_not_collected",
          snapshots: [],
          gaps: [],
          live: false,
          cursor: "",
          reset: true,
        };
        return { body };
      }
    }
    return { body: {} };
  });
  installMockWebSocket(marketSocket, { serverTime: unixKst("2026-11-23", "10:00:00") });

  useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-20", "09:00:00"), "5m"), 71_200);
  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);

  await waitFor(() => expect(screen.getByTestId("brokers-window").getAttribute("data-replay")).toBe("past"));
  expect(screen.getAllByTestId("broker-card").length).toBeGreaterThan(0);

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-20", "09:20:00"), "5m"), 71_300);
  });
  await waitFor(() => expect(screen.getByTestId("brokers-window").getAttribute("data-replay")).toBe("none"));
  expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.gap);
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  expect(screen.getAllByText(REPLAY_REASON.gap).length).toBeGreaterThanOrEqual(2);

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-19", "09:00:00"), "5m"), 70_900);
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.loading));
  expect(screen.getByRole("status", { name: "거래원 불러오는 중" })).toBeTruthy();
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");

  await act(async () => {
    vi.advanceTimersByTime(150);
  });
  await waitFor(() => expect(resolvePastB).not.toBeNull());
  await act(async () => {
    resolvePastB!({
      body: {
        symbol: CODE,
        date: PAST_B,
        source: "none",
        coverage: "symbol_not_collected",
        snapshots: [],
        gaps: [],
        live: false,
        cursor: "",
        reset: true,
      },
    });
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.symbolNotCollected));
  expect(screen.getAllByText(REPLAY_REASON.symbolNotCollected).length).toBeGreaterThanOrEqual(2);

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-18", "09:00:00"), "5m"), 70_500);
    vi.advanceTimersByTime(150);
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.dayNotCollected));
  expect(screen.getAllByText(REPLAY_REASON.dayNotCollected).length).toBeGreaterThanOrEqual(2);
  view.client.clear();
});

test("BookWindow renders ErrorState instead of stale pre-replay OrderBook when replay turns off and order-book refetch fails", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  const env = setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("book"), link: "a", kind: "book" },
      ],
    },
  }));

  let failOrderBook = false;
  const replayDay: BookReplayDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: BASE,
    covered: [[540, 545]],
    books: [
      {
        minute: 540,
        asks: [[71_200, 120]],
        bids: [[71_100, 150]],
        totalAsk: 120,
        totalBid: 150,
      },
    ],
    trades: [],
  };

  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}/book-replay`) return { body: replayDay };
    if (pathname === `/api/symbols/${CODE}/order-book`) {
      if (failOrderBook) return { status: 500, body: { error: { code: "internal", message: "boom", reason: null, retryAt: null, manualActionRequired: false } } };
      return { body: ORDER_BOOK };
    }
    if (pathname === `/api/symbols/${CODE}/trades`) return { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/day-summary`) {
      return {
        body: {
          symbol: CODE,
          venue: url.searchParams.get("venue") ?? "combined",
          price: BASE,
          open: BASE,
          high: BASE + 500,
          low: BASE - 500,
          volume: 1000,
          tradeValueWon: 70_000_000,
          previousClose: BASE,
          t: unixKst("2026-11-09", "10:00:00"),
        },
      };
    }
    return { body: {} };
  });

  const view = renderWithProviders(<BookWindow id={windowId("book")} />);
  await screen.findByTestId("price-ladder");
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) {
      env.socket.emit({
        type: "feed_book",
        sub,
        book: {
          t: unixKst("2026-11-09", "09:59:55"),
          asks: [{ price: BASE + 100, qty: 99 }],
          bids: [{ price: BASE, qty: 88 }],
          totalAskQty: 99,
          totalBidQty: 88,
          expected: null,
        },
      });
    }
  });

  await act(async () => {
    useUiStore.getState().setBookReplay(true);
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 71_100);
  });
  await waitFor(() => expect(screen.getByTestId("book-window").getAttribute("data-replay")).toBe("past"));

  failOrderBook = true;
  await act(async () => {
    useUiStore.getState().setBookReplay(false);
    useBookReplayStore.getState().clear();
  });

  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("호가를 불러오지 못했습니다"));
  expect(screen.queryByTestId("price-ladder")).toBeNull();
  view.client.clear();
});

const OHL_REPLAY_DAY: BookReplayDay = {
  symbol: CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: BASE,
  covered: [[540, 560]],
  books: [
    {
      minute: 540,
      asks: [[71_200, 120], [71_300, 100], [71_400, 90], [71_500, 80]],
      bids: [[71_100, 150], [71_000, 140], [70_900, 130], [70_800, 120]],
      totalAsk: 390,
      totalBid: 540,
    },
    {
      minute: 545,
      asks: [[71_300, 110], [71_400, 95], [71_500, 80], [71_600, 70]],
      bids: [[71_200, 130], [71_100, 120], [71_000, 110], [70_900, 100], [70_800, 90]],
      totalAsk: 355,
      totalBid: 550,
    },
  ],
  trades: [
    [540, secAt(9, 0, 5), 71_100, 10],
    [542, secAt(9, 2, 10), 71_200, 15],
    [543, secAt(9, 3, 15), 71_000, -12],
    [546, secAt(9, 6, 5), 71_400, 20],
    [547, secAt(9, 7, 10), 70_800, -18],
  ],
};

function dayTagPricesIn(root: ParentNode) {
  const priceOf = (kind: "open" | "high" | "low"): string | null =>
    root.querySelector(`[data-testid="ladder-day-tag-${kind}"]`)?.closest(".mw-px")?.querySelector(".mw-px-num")?.textContent?.trim() ?? null;
  return { open: priceOf("open"), high: priceOf("high"), low: priceOf("low") };
}

function setupOhlReplayEnv() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  setupOrderEnv();
  const baseFetch = globalThis.fetch;
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay`) return { body: OHL_REPLAY_DAY };
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) {
      return {
        body: {
          symbol: CODE,
          venue: call.url.searchParams.get("venue") ?? "combined",
          price: BASE,
          open: 70_000,
          high: 70_200,
          low: 69_800,
          volume: 1_230_000,
          tradeValueWon: 86_000_000_000,
          previousClose: BASE,
          t: unixKst("2026-11-09", "10:00:00"),
        },
      };
    }
    return baseFetch(call.url.href, { method: call.method, headers: call.headers, body: call.rawBody ?? undefined });
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("book"), link: "a", kind: "book" },
        { id: windowId("order"), link: "a", kind: "order", venue: "krx" },
      ],
    },
  }));
}

test("BookWindow and OrderWindow display cursor running O/H/L badges during replay and update on forward and backward seek", async () => {
  setupOhlReplayEnv();
  const view = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <OrderWindow id={windowId("order")} />
    </>,
  );

  await waitFor(() => {
    expect(dayTagPricesIn(screen.getByTestId("book-window"))).toEqual({ open: "70,000", high: "70,200", low: "69,800" });
    expect(dayTagPricesIn(screen.getByTestId("order-window"))).toEqual({ open: "70,000", high: "70,200", low: "69,800" });
  });

  await act(async () => {
    useUiStore.getState().setBookReplay(true);
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 71_000);
  });

  await waitFor(() => {
    expect(screen.getByTestId("book-window").getAttribute("data-replay")).toBe("past");
    expect(screen.getByTestId("order-window").getAttribute("data-replay")).toBe("past");
    expect(dayTagPricesIn(screen.getByTestId("book-window"))).toEqual({ open: "71,100", high: "71,200", low: "71,000" });
    expect(dayTagPricesIn(screen.getByTestId("order-window"))).toEqual({ open: "71,100", high: "71,200", low: "71,000" });
  });

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-09", "09:05:00"), "5m"), 70_800);
  });

  await waitFor(() => {
    expect(dayTagPricesIn(screen.getByTestId("book-window"))).toEqual({ open: "71,100", high: "71,400", low: "70,800" });
    expect(dayTagPricesIn(screen.getByTestId("order-window"))).toEqual({ open: "71,100", high: "71,400", low: "70,800" });
  });

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 71_000);
  });

  await waitFor(() => {
    expect(dayTagPricesIn(screen.getByTestId("book-window"))).toEqual({ open: "71,100", high: "71,200", low: "71,000" });
    expect(dayTagPricesIn(screen.getByTestId("order-window"))).toEqual({ open: "71,100", high: "71,200", low: "71,000" });
  });

  view.client.clear();
});

test("복기 모드에서도 체결창·10호가창·호가주문창 체결 행에 같은 data-hl이 붙고 끄면 사라지며 복기 중에는 소리가 울리지 않는다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  const env = setupOrderEnv();
  const baseFetch = globalThis.fetch;
  const replayDay: BookReplayDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: BASE,
    covered: [[540, 550]],
    books: [
      {
        minute: 540,
        asks: [[100_100, 120]],
        bids: [[100_000, 150]],
        totalAsk: 120,
        totalBid: 150,
      },
    ],
    trades: [
      [540, secAt(9, 0, 1), 100_000, 100],
      [540, secAt(9, 0, 2), 100_000, 300],
      [540, secAt(9, 0, 3), 100_000, -1_000],
      [540, secAt(9, 0, 4), 100_000, 3_000],
    ],
  };
  const replayTrades: BookReplayTrades = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: BASE,
    venue: "combined",
    gaps: [],
    cumVolume: 4_400,
    cumBuyQty: 3_400,
    cumSellQty: 1_000,
    strength: 340,
    trades: [
      { secondOfDay: secAt(9, 0, 4), price: 100_000, quantity: 3_000, side: "buy", venue: "krx" },
      { secondOfDay: secAt(9, 0, 3), price: 100_000, quantity: 1_000, side: "sell", venue: "krx" },
      { secondOfDay: secAt(9, 0, 2), price: 100_000, quantity: 300, side: "buy", venue: "krx" },
      { secondOfDay: secAt(9, 0, 1), price: 100_000, quantity: 100, side: "buy", venue: "krx" },
    ],
  };
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay`) return { body: replayDay };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/trades`) return { body: replayTrades };
    return baseFetch(call.url.href, { method: call.method, headers: call.headers, body: call.rawBody ?? undefined });
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("book"), link: "a", kind: "book" },
        { id: windowId("order"), link: "a", kind: "order", venue: "krx" },
        { id: windowId("trades"), link: "a", kind: "trades" },
      ],
    },
  }));

  const view = renderWithProviders(
    <>
      <TradesWindow id={windowId("trades")} />
      <BookWindow id={windowId("book")} />
      <OrderWindow id={windowId("order")} />
    </>,
  );

  await act(async () => {
    useUiStore.getState().setBookReplay(true);
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 100_000);
  });

  const hlOf = (root: HTMLElement, testId: string) =>
    Array.from(root.querySelectorAll(`[data-testid="${testId}"]`)).map((el) => el.getAttribute("data-hl"));

  await waitFor(() => {
    expect(screen.getByTestId("trades-window").getAttribute("data-replay")).toBe("past");
    expect(screen.getByTestId("book-window").getAttribute("data-replay")).toBe("past");
    expect(screen.getByTestId("order-window").getAttribute("data-replay")).toBe("past");
    expect(hlOf(screen.getByTestId("trades-window"), "trade-row")).toEqual(["", "", "", null]);
    expect(hlOf(screen.getByTestId("book-window"), "ladder-trade")).toEqual(["", "", "", null]);
    expect(hlOf(screen.getByTestId("order-window"), "ladder-trade")).toEqual(["", "", "", null]);
  });

  let audioState: AudioContextState = "running";
  let oscillatorCount = 0;
  const fakeContext = {
    get state() {
      return audioState;
    },
    currentTime: 1,
    destination: {},
    resume: () => Promise.resolve(),
    createOscillator() {
      oscillatorCount += 1;
      return {
        type: "sine" as OscillatorType,
        frequency: { setValueAtTime() {} },
        onended: null as (() => void) | null,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
    },
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        disconnect() {},
      };
    },
  };
  vi.stubGlobal("AudioContext", function AudioContextStub() {
    return fakeContext;
  });

  try {
    await act(async () => {
      useUiStore.getState().setTradeHighlight({ enabled: true, thresholdWon: 30_000_000, sound: true });
    });
    const unsubOther = marketSocket.subscribeFeed({ symbol: CODE, kind: "trades" }, () => {});
    const liveSub = env.socket.subsOf("trades", CODE).at(-1);
    expect(liveSub).toBeDefined();
    env.socket.emit({
      type: "feed_trades",
      sub: liveSub!,
      seq: 99,
      trades: [{ t: Date.now() / 1_000, price: 100_000, qty: 3_000, venue: "krx", strength: 120 }],
    });
    unsubOther();
    expect(oscillatorCount).toBe(0);

    await act(async () => {
      useUiStore.getState().setTradeHighlight({ enabled: false, thresholdWon: 30_000_000, sound: false });
    });
    expect(hlOf(screen.getByTestId("trades-window"), "trade-row")).toEqual([null, null, null, null]);
    expect(hlOf(screen.getByTestId("book-window"), "ladder-trade")).toEqual([null, null, null, null]);
    expect(hlOf(screen.getByTestId("order-window"), "ladder-trade")).toEqual([null, null, null, null]);
  } finally {
    audioState = "closed";
    vi.unstubAllGlobals();
  }

  view.client.clear();
});

test("다른 연동 색에서 틱 복기가 실행 중이면 같은 종목의 10호가창은 실시간을 유지하면서 하단에 안내를 표시한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-25T10:00:00+09:00"));
  setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-a"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("cell-b"), link: "b", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("book-a"), link: "a", kind: "book" },
        { id: windowId("book-b"), link: "b", kind: "book" },
      ],
    },
  }));

  const view = renderWithProviders(
    <>
      <BookWindow id={windowId("book-a")} />
      <BookWindow id={windowId("book-b")} />
    </>,
  );

  await waitFor(() => expect(screen.getAllByTestId("price-ladder")).toHaveLength(2));
  const windows = screen.getAllByTestId("book-window");
  const bookA = windows[0]!;
  const bookB = windows[1]!;
  expect(bookB.querySelector('[data-testid="replay-strip"]')).toBeNull();

  await act(async () => {
    useTickReplayStore.getState().start({
      cellId: windowId("cell-a"),
      symbol: CODE,
      link: "a",
      date: "20261125",
      start: { kind: "dayStart" },
      autoPlay: false,
    });
  });

  await waitFor(() => {
    expect(bookA.getAttribute("data-replay")).toBe("none");
    expect(bookB.getAttribute("data-replay")).toBeNull();
    const stripB = bookB.querySelector('[data-testid="replay-strip"]');
    expect(stripB?.getAttribute("data-kind")).toBe("live");
    expect(stripB?.getAttribute("data-tone")).toBe("info");
    expect(stripB?.textContent).toBe("실시간 · 다른 연동 색에서 틱 복기 중");
  });
  expect(bookB.querySelector('[data-testid="price-ladder"]')).not.toBeNull();

  await act(async () => {
    useTickReplayStore.getState().stop();
  });

  await waitFor(() => {
    expect(bookB.querySelector('[data-testid="replay-strip"]')).toBeNull();
  });
  view.client.clear();
});

test("BrokersWindow renders TickReplay empty and error states in the body matching the top strip", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));
  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-23T10:00:00+09:00") - performance.now() });

  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("brokers-0"), link: "a", kind: "brokers" },
      ],
    },
  }));

  stubFetch(({ pathname }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      return { body: { symbol: CODE, days: [PAST_A] } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const body: BrokerDay = {
        symbol: CODE,
        date: PAST_A,
        source: "store",
        coverage: "collected",
        snapshots: [
          {
            t: unixKst("2026-11-20", "09:04:00"),
            buys: [{ code: "151", name: "키움", qty: 500, qtyChange: 500 }],
            sells: [{ code: "141", name: "삼성", qty: 200, qtyChange: 200 }],
          },
        ],
        gaps: [],
        live: false,
        cursor: "s:0",
        reset: true,
      };
      return { body };
    }
    return { body: {} };
  });
  installMockWebSocket(marketSocket, { serverTime: unixKst("2026-11-23", "10:00:00") });

  const runId = useTickReplayStore.getState().start({
    cellId: windowId("cell-0"),
    symbol: CODE,
    link: "a",
    date: PAST_A,
    start: { kind: "atSec", sec: secAt(9, 4, 0) },
    autoPlay: false,
  });

  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);

  await waitFor(() => expect(screen.getAllByTestId("broker-card").length).toBeGreaterThan(0));

  const tickEdge = {
    kind: "before_earliest" as const,
    title: "이 날짜 이전 자료는 없습니다" as const,
    detail: "11/21부터 있습니다",
  };
  await act(async () => {
    useTickReplayStore.getState().setLoad(runId, {
      kind: "empty",
      reason: "이 날짜 이전 자료는 없습니다 · 11/21부터 있습니다",
      edge: tickEdge,
      programEdge: tickEdge,
    });
  });

  const brokersWin = screen.getByTestId("brokers-window");
  await waitFor(() => expect(brokersWin.getAttribute("data-replay")).toBe("none"));
  expect(screen.getByTestId("replay-strip").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/21부터 있습니다");
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
  expect(brokersWin.querySelector(".ui-state-body")?.textContent).toBe("11/21부터 있습니다");
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  expect(screen.getByTestId("brokers-time").textContent).toBe("");
  expect(screen.getByTestId("brokers-price").textContent).toBe("-");

  await act(async () => {
    useTickReplayStore.getState().setLoad(runId, {
      kind: "error",
      message: REPLAY_REASON.failed,
    });
  });

  await waitFor(() => expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.failed));
  expect(brokersWin.getAttribute("data-replay")).toBe("none");
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe(REPLAY_REASON.failed);
  expect(brokersWin.querySelector(".ui-state")?.getAttribute("data-kind")).toBe("failed");
  expect(screen.queryAllByTestId("broker-card")).toHaveLength(0);
  view.client.clear();
});

test("BrokersWindow drops past strip to none when grid.times is empty despite source !== none", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));
  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-23T10:00:00+09:00") - performance.now() });

  useUiStore.setState({
    prefs: {
      ...DEFAULT_UI_PREFS,
      bookReplay: true,
    },
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: DEFAULT_CHART_SETTINGS },
        { id: windowId("brokers-0"), link: "a", kind: "brokers" },
      ],
    },
  }));

  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}`) {
      return { body: { code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled: true } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers/days`) {
      return { body: { symbol: CODE, days: ["20261121", "20261122"] } };
    }
    if (pathname === `/api/symbols/${CODE}/brokers`) {
      const date = url.searchParams.get("date") ?? TODAY;
      const body: BrokerDay = {
        symbol: CODE,
        date,
        source: "store",
        coverage: "collected",
        snapshots: [],
        gaps: [],
        live: false,
        cursor: "s:0",
        reset: true,
      };
      return { body };
    }
    return { body: {} };
  });
  installMockWebSocket(marketSocket, { serverTime: unixKst("2026-11-23", "10:00:00") });

  useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-20", "09:00:00"), "5m"), 71_200);
  const view = renderWithProviders(<BrokersWindow id={windowId("brokers-0")} />);

  const brokersWin = screen.getByTestId("brokers-window");
  await waitFor(() => {
    expect(brokersWin.getAttribute("data-replay")).toBe("none");
    expect(screen.getByTestId("replay-strip").textContent).toBe("이 날짜 이전 자료는 없습니다 · 11/21부터 있습니다");
  });
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe("이 날짜 이전 자료는 없습니다");
  expect(brokersWin.querySelector(".ui-state-body")?.textContent).toBe("11/21부터 있습니다");

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(unixKst("2026-11-23", "09:00:00"), "5m"), 71_500);
  });

  await waitFor(() => {
    expect(brokersWin.getAttribute("data-replay")).toBe("none");
    expect(screen.getByTestId("replay-strip").textContent).toBe("거래원 스냅샷을 기다리는 중입니다");
  });
  expect(brokersWin.querySelector(".ui-state-title")?.textContent).toBe("거래원 스냅샷을 기다리는 중입니다");
  view.client.clear();
});
