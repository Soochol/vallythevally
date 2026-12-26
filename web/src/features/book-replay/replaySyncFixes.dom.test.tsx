// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TODAY_REFETCH_MS } from "../../api/bookReplay";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { BookReplayProgramDay } from "../../api/generated/BookReplayProgramDay";
import type { BookReplayTradesDay } from "../../api/generated/BookReplayTradesDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { barInterval } from "../../chart/crosshairSync";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useServerClock } from "../../api/serverClock";
import { useUiStore } from "../../stores/ui";
import { renderWithProviders, stubFetch } from "../../test/domHarness";
import { pointForTest, resetReplayStores, startTickForTest, unpointAllForTest } from "../../test/replayFixtures";
import { resetDomAfterEach } from "../../test/domSetup";
import { BookWindow } from "../book/BookWindow";
import { OrderWindow } from "../order/OrderWindow";
import { BASE, ORDER_BOOK, setupOrderEnv } from "../order/orderTestHarness";
import { TradesWindow } from "../trades/TradesWindow";
import { REPLAY_REASON } from "./replay";
import { useBookReplay } from "./useBookReplay";
import { useProgramReplay } from "./useProgramReplay";
import { useTodayReplayRefetch } from "./useTodayReplayRefetch";
import { useTradesReplay } from "./useTradesReplay";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

const CODE = "005930" as SymbolCode;
const TODAY = "20261123";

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
  unpointAllForTest();
  resetReplayStores();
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

  expect(screen.getByTestId("program-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.programLoading);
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

test("F13: useProgramReplay promotes day_not_collected to no_symbol_data for archive-only symbols", async () => {
  stubFetch(({ pathname }) => {
    if (pathname === `/api/symbols/${CODE}/book-replay/days`) {
      return { body: { symbol: CODE, days: ["20261102"], archiveDays: ["20261102"] } };
    }
    if (pathname === `/api/symbols/${CODE}/book-replay/program`) {
      const body: BookReplayProgramDay = {
        symbol: CODE,
        date: "20261104",
        coverage: "day_not_collected",
        previousClose: null,
        gaps: [],
        rows: [],
      };
      return { body };
    }
    return { body: {} };
  });

  const cursor = pointedCursor("2026-11-04", "20261104", 9, 0, false);
  const view = renderWithProviders(<ProgramProbe cursor={cursor} />);

  await waitFor(() => {
    expect(screen.getByTestId("program-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.symbolNotCollected);
  });
  view.client.clear();
});

test("useTradesReplay refetches today after TODAY_REFETCH_MS when hovered bar is in a transient gap and collector recovers", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));

  let fetchCount = 0;
  stubFetch(({ pathname }) => {
    if (pathname === `/api/symbols/${CODE}/book-replay/trades-day`) {
      fetchCount += 1;
      const body: BookReplayTradesDay = {
        symbol: CODE,
        date: TODAY,
        coverage: "collected",
        previousClose: 70_000,
        nxtEnabled: true,
        gaps: fetchCount === 1 ? [[unixKst("2026-11-23", "09:10:00"), unixKst("2026-11-23", "09:16:00")]] : [],
        trades: [[secAt(9, 12, 0), 71_300, 500, 1, 1]],
      };
      return { body };
    }
    return { body: {} };
  });

  const bar0910 = pointedCursor("2026-11-23", TODAY, 9, 10, true);
  const view = renderWithProviders(<TradesProbe cursor={bar0910} />);

  expect(screen.getByTestId("trades-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.tradesLoading);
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

test("useTradesReplay slices cursor, venue, and minWon locally with 0 extra requests and refetches today when newer rows are missing", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));

  let fetches = 0;

  stubFetch(({ pathname }) => {
    if (pathname === `/api/symbols/${CODE}/book-replay/trades-day`) {
      fetches += 1;
      const body: BookReplayTradesDay =
        fetches === 1
          ? {
              symbol: CODE,
              date: TODAY,
              coverage: "collected",
              previousClose: 70_000,
              nxtEnabled: true,
              gaps: [],
              trades: [
                [secAt(9, 4, 59), 71_000, 100, 1, 1],
                [secAt(9, 12, 0), 71_300, 400, 1, 1],
                [secAt(9, 12, 10), 71_350, 150, -1, 2],
              ],
            }
          : {
              symbol: CODE,
              date: TODAY,
              coverage: "collected",
              previousClose: 70_000,
              nxtEnabled: true,
              gaps: [],
              trades: [
                [secAt(9, 4, 59), 71_000, 100, 1, 1],
                [secAt(9, 12, 0), 71_300, 400, 1, 1],
                [secAt(9, 12, 10), 71_350, 150, -1, 2],
                [secAt(9, 14, 59), 71_500, 200, 1, 1],
              ],
            };
      return { body };
    }
    return { body: {} };
  });

  const bar0900 = pointedCursor("2026-11-23", TODAY, 9, 0, true);
  const bar0910 = pointedCursor("2026-11-23", TODAY, 9, 10, true);
  const view = renderWithProviders(<TradesProbe cursor={bar0900} />);

  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("100"));
  expect(fetches).toBe(1);

  view.rerender(
    <QueryClientProvider client={view.client}>
      <TradesProbe cursor={bar0910} />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("trades-probe").getAttribute("data-kind")).toBe("past");
  expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("650");
  expect(fetches).toBe(1);

  view.rerender(
    <QueryClientProvider client={view.client}>
      <TradesProbe cursor={bar0910} venue="krx" />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("trades-probe").getAttribute("data-venue")).toBe("krx");
  expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("500");
  expect(fetches).toBe(1);

  view.rerender(
    <QueryClientProvider client={view.client}>
      <TradesProbe cursor={bar0910} venue="combined" minWon={20_000_000} />
    </QueryClientProvider>,
  );
  expect(screen.getByTestId("trades-probe").getAttribute("data-entries")).toBe("1");
  expect(fetches).toBe(1);

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 100);
  });
  await waitFor(() => expect(fetches).toBe(2));
  await waitFor(() => expect(screen.getByTestId("trades-probe").getAttribute("data-vol")).toBe("850"));

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 1_000);
  });
  expect(fetches).toBe(2);
  view.client.clear();
});

test("TradesWindow keeps previous tape rows visible while loading a new day and shows 체결을 불러오는 중입니다 in status strip", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-10T10:00:00+09:00"));
  setupOrderEnv();
  const baseFetch = globalThis.fetch;
  let resolveDay2: ((reply: { body: BookReplayTradesDay }) => void) | null = null;
  const day1Body: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: BASE,
    nxtEnabled: true,
    gaps: [],
    trades: [[secAt(9, 0, 1), 100_000, 100, 1, 1]],
  };
  const day2Body: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261106",
    coverage: "collected",
    previousClose: BASE,
    nxtEnabled: true,
    gaps: [],
    trades: [
      [secAt(9, 0, 2), 101_000, 200, 1, 1],
      [secAt(9, 0, 3), 101_500, 300, -1, 1],
    ],
  };
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/trades-day`) {
      if (call.url.searchParams.get("date") === "20261109") return { body: day1Body };
      return new Promise<{ body: BookReplayTradesDay }>((resolve) => {
        resolveDay2 = resolve;
      });
    }
    return baseFetch(call.url.href, { method: call.method, headers: call.headers, body: call.rawBody ?? undefined });
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("trades"), link: "a", kind: "trades", figure: "cumulative" },
      ],
    },
  }));

  const view = renderWithProviders(<TradesWindow id={windowId("trades")} />);
  await act(async () => {
    useUiStore.getState().setBookReplay(true);
    pointForTest(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 100_000);
  });

  await waitFor(() => {
    expect(screen.getByTestId("trades-window").getAttribute("data-replay")).toBe("past");
    expect(screen.getAllByTestId("trade-row")).toHaveLength(1);
    expect(screen.getByTestId("trade-cumulative").textContent).toBe("100");
  });

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-06", "09:00:00"), "5m"), 101_000);
  });

  await waitFor(() => expect(resolveDay2).not.toBeNull());
  expect(screen.getByTestId("replay-strip").textContent).toBe(REPLAY_REASON.tradesLoading);
  expect(screen.getAllByTestId("trade-row")).toHaveLength(1);
  expect(screen.getByTestId("trade-cumulative").textContent).toBe("100");

  await act(async () => {
    resolveDay2!({ body: day2Body });
  });

  await waitFor(() => {
    expect(screen.getByTestId("trades-window").getAttribute("data-replay")).toBe("past");
    expect(screen.getAllByTestId("trade-row")).toHaveLength(2);
    expect(screen.getByTestId("trade-cumulative").textContent).toBe("500");
  });
  view.client.clear();
});

test("useBookReplay does not poll past-day failures every TODAY_REFETCH_MS but retries today failures", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));
  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-11-23T10:00:00+09:00") - performance.now() });
  useUiStore.setState({ prefs: { ...DEFAULT_UI_PREFS, bookReplay: true } });

  const callsByDate = new Map<string, number>();
  stubFetch(({ pathname, url }) => {
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}/book-replay/days`) return { body: { symbol: CODE, days: ["20261120", TODAY] } };
    if (pathname === `/api/symbols/${CODE}/book-replay/meta`) return { status: 404, body: {} };
    if (pathname === `/api/symbols/${CODE}/book-replay`) {
      const date = url.searchParams.get("date") ?? "";
      callsByDate.set(date, (callsByDate.get(date) ?? 0) + 1);
      return {
        status: 500,
        body: { error: { code: "internal", message: "boom", reason: null, retryAt: null, manualActionRequired: false } },
      };
    }
    return { body: {} };
  });

  function BookReplayProbe() {
    const view = useBookReplay(CODE, windowId("cell-0"));
    return <div data-testid="book-probe" data-kind={view.kind} data-reason={view.kind === "none" ? view.reason : ""} />;
  }

  pointForTest(CODE, barInterval(unixKst("2026-11-20", "09:00:00"), "5m"), 71_200);
  const view = renderWithProviders(<BookReplayProbe />);

  await waitFor(() => expect(screen.getByTestId("book-probe").getAttribute("data-reason")).toBe(REPLAY_REASON.failed));
  expect(callsByDate.get("20261120")).toBe(1);

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS * 2 + 1_000);
  });
  expect(callsByDate.get("20261120")).toBe(1);

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-23", "09:00:00"), "5m"), 71_500);
  });
  await waitFor(() => expect(callsByDate.get(TODAY)).toBe(1));

  await act(async () => {
    vi.advanceTimersByTime(TODAY_REFETCH_MS + 100);
  });
  await waitFor(() => expect(callsByDate.get(TODAY)).toBe(2));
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
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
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
    if (pathname === `/api/symbols/${CODE}/book-replay/meta`) return { status: 404, body: {} };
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
    pointForTest(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 71_100);
  });
  await waitFor(() => expect(screen.getByTestId("book-window").getAttribute("data-replay")).toBe("past"));

  failOrderBook = true;
  await act(async () => {
    useUiStore.getState().setBookReplay(false);
    unpointAllForTest();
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
    if (call.pathname === `/api/symbols/${CODE}/book-replay/meta`) return { status: 404, body: {} };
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
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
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
    pointForTest(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 71_000);
  });

  await waitFor(() => {
    expect(screen.getByTestId("book-window").getAttribute("data-replay")).toBe("past");
    expect(screen.getByTestId("order-window").getAttribute("data-replay")).toBe("past");
    expect(dayTagPricesIn(screen.getByTestId("book-window"))).toEqual({ open: "71,100", high: "71,200", low: "71,000" });
    expect(dayTagPricesIn(screen.getByTestId("order-window"))).toEqual({ open: "71,100", high: "71,200", low: "71,000" });
  });

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-09", "09:05:00"), "5m"), 70_800);
  });

  await waitFor(() => {
    expect(dayTagPricesIn(screen.getByTestId("book-window"))).toEqual({ open: "71,100", high: "71,400", low: "70,800" });
    expect(dayTagPricesIn(screen.getByTestId("order-window"))).toEqual({ open: "71,100", high: "71,400", low: "70,800" });
  });

  await act(async () => {
    pointForTest(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 71_000);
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
  const replayTradesDay: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: BASE,
    nxtEnabled: true,
    gaps: [],
    trades: [
      [secAt(9, 0, 1), 100_000, 100, 1, 1],
      [secAt(9, 0, 2), 100_000, 300, 1, 1],
      [secAt(9, 0, 3), 100_000, 1_000, -1, 1],
      [secAt(9, 0, 4), 100_000, 3_000, 1, 1],
    ],
  };
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/meta`) return { status: 404, body: {} };
    if (call.pathname === `/api/symbols/${CODE}/book-replay`) return { body: replayDay };
    if (call.pathname === `/api/symbols/${CODE}/book-replay/trades-day`) return { body: replayTradesDay };
    return baseFetch(call.url.href, { method: call.method, headers: call.headers, body: call.rawBody ?? undefined });
  });
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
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
    pointForTest(CODE, barInterval(unixKst("2026-11-09", "09:00:00"), "5m"), 100_000);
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

test("다른 연동 그룹에서 틱 복기가 실행 중이면 같은 종목의 10호가창은 실시간을 유지하면서 하단에 안내를 표시한다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-25T10:00:00+09:00"));
  setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-a"), link: "a", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("cell-b"), link: "b", kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: SAVED_CHART_BASE_SETTINGS },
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
    startTickForTest({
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
    expect(stripB?.textContent).toBe("실시간 · 다른 연동 그룹에서 틱 복기 중");
  });
  expect(bookB.querySelector('[data-testid="price-ladder"]')).not.toBeNull();

  await act(async () => {
    resetReplayStores();
  });

  await waitFor(() => {
    expect(bookB.querySelector('[data-testid="replay-strip"]')).toBeNull();
  });
  view.client.clear();
});

function ErroredTodayProbe({ refetch, errorUpdatedAt }: { refetch: () => Promise<unknown>; errorUpdatedAt: number }) {
  const cursor = pointedCursor("2026-11-23", TODAY, 9, 0, true);
  useTodayReplayRefetch(
    cursor.kind === "pointed" ? cursor : null,
    { data: undefined, isFetching: false, isError: true, dataUpdatedAt: 0, errorUpdatedAt, refetch },
    () => null,
  );
  return null;
}

function ClockJumpBeforeEffects({ ms }: { ms: number }) {
  useLayoutEffect(() => {
    vi.setSystemTime(Date.now() + ms);
  }, [ms]);
  return null;
}

test("useTodayReplayRefetch는 렌더와 타이머 설정 사이에 시계가 뛰면 타이머를 거는 시각 기준으로 다시 받는다", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-23T10:00:00+09:00"));
  const refetch = vi.fn(() => Promise.resolve());

  render(
    <>
      <ErroredTodayProbe refetch={refetch} errorUpdatedAt={Date.now()} />
      <ClockJumpBeforeEffects ms={TODAY_REFETCH_MS} />
    </>,
  );
  await act(async () => {
    vi.advanceTimersByTime(1_000);
  });

  expect(refetch).toHaveBeenCalled();
});
