// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GlobalIndicesSnapshot } from "../../api/generated/GlobalIndicesSnapshot";
import type { HubFeed } from "../../feed/client";
import type { HubEvent, StreamRef } from "../../feed/protocol";
import { publicWatchRoute } from "../../feed/quotes";
import { browserSeatWantsDeps, SeatWants } from "../../feed/seats";
import { GLOBAL_INDICES_QUERY_KEY } from "../../api/globalIndices";
import type { UsIndexFuturesSnapshot } from "../../api/generated/UsIndexFuturesSnapshot";
import { US_INDEX_FUTURES_QUERY_KEY } from "../../api/usIndexFutures";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { marketSocket } from "../../stores/realtime";
import { createTestQueryClient, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { IndexTicker } from "./IndexTicker";
import { DOMESTIC_INDEX_SYMBOLS, TICKER_ROTATE_MS, TICKER_SLIDE_MS } from "./indexTicker";
import { wantedSymbols } from "../../vault/symbolDemand";

resetDomAfterEach();

const FULL_GLOBAL: GlobalIndicesSnapshot = {
  updatedAt: 1_795_000_000,
  items: [
    { id: "usd_krw", price: 1385.5, change: 4.2, changeRate: 0.3, asOf: 1_795_000_000 },
    { id: "nasdaq", price: 19450.25, change: 215.4, changeRate: 1.12, asOf: 1_795_000_000 },
    { id: "sp500", price: 6012.8, change: -18.3, changeRate: -0.3, asOf: 1_795_000_000 },
    { id: "dow", price: 43800.0, change: 0, changeRate: 0, asOf: 1_795_000_000 },
    { id: "sox", price: 5120.4, change: 95.1, changeRate: 1.89, asOf: 1_795_000_000 },
    { id: "russell2000", price: 2340.15, change: -12.5, changeRate: -0.53, asOf: 1_795_000_000 },
    { id: "vix", price: 15.2, change: -0.8, changeRate: -5.0, asOf: 1_795_000_000 },
  ],
};

const FULL_FUTURES: UsIndexFuturesSnapshot = {
  updatedAt: 1_795_000_000,
  items: [
    { id: "nasdaq100", price: 28122, change: 3.75, changeRate: 0.0133, asOf: 1_795_000_000 },
    { id: "sp500", price: 7370.25, change: -1.75, changeRate: -0.0237, asOf: 1_795_000_000 },
    { id: "dow", price: 49972, change: -31, changeRate: -0.062, asOf: 1_795_000_000 },
    { id: "russell2000", price: 2705.2, change: -2.2, changeRate: -0.0813, asOf: 1_795_000_000 },
  ],
};

const US_SESSION = Date.parse("2026-11-18T11:00:00-05:00") / 1000;
const atAsOf = <T extends { readonly items: readonly { readonly asOf: number }[] }>(snapshot: T, asOf: number): T => ({
  ...snapshot,
  items: snapshot.items.map((item) => ({ ...item, asOf })),
});

const EMPTY_FUTURES: UsIndexFuturesSnapshot = { updatedAt: null, items: [] };

const shownIds = (ticker: HTMLElement) => [...ticker.querySelectorAll("[data-ticker-item]")].map((n) => n.getAttribute("data-ticker-item"));

function stubMatchMedia(reduced: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: reduced && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })),
  });
}

beforeEach(() => {
  stubMatchMedia(false);
  stubFetch(({ pathname }) => {
    if (pathname === "/api/market-overview/global-indices") return { body: FULL_GLOBAL };
    if (pathname === "/api/market-overview/us-index-futures") return { body: EMPTY_FUTURES };
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });
});

afterEach(() => {
  marketSocket.routeWatch(null);
  useKeyPresenceStore.getState().setEngine("off");
  vi.useRealTimers();
});

test("국내와 미국 그룹을 8초마다 번갈아 보이고 마우스를 올리면 멈추며 툴팁·버튼이 없다", () => {
  vi.useFakeTimers();
  const client = createTestQueryClient();
  client.setQueryData(GLOBAL_INDICES_QUERY_KEY, FULL_GLOBAL);
  const { container } = renderWithProviders(<IndexTicker />, { client });

  const ticker = screen.getByTestId("status-index-ticker");
  expect(ticker.dataset.group).toBe("domestic");
  expect([...ticker.querySelectorAll("[data-ticker-item]")].map((n) => n.getAttribute("data-ticker-item"))).toEqual([
    "kospi",
    "kosdaq",
    "kospi200",
    "usd_krw",
  ]);
  expect(ticker.textContent).toContain("코스피");
  expect(ticker.textContent).toContain("—");
  expect(container.querySelector("[title]")).toBeNull();
  expect(container.querySelector("button, a")).toBeNull();

  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS);
  });
  expect(ticker.dataset.group).toBe("us");
  expect(ticker.querySelector(".status-ticker-exit")).not.toBeNull();
  expect([...ticker.querySelectorAll("[data-ticker-item]")].map((n) => n.getAttribute("data-ticker-item"))).toEqual([
    "nasdaq",
    "sp500",
    "dow",
    "sox",
    "russell2000",
    "vix",
  ]);

  act(() => {
    vi.advanceTimersByTime(TICKER_SLIDE_MS);
  });
  expect(ticker.querySelector(".status-ticker-exit")).toBeNull();

  fireEvent.mouseEnter(ticker);
  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS * 2);
  });
  expect(ticker.dataset.group).toBe("us");

  fireEvent.mouseLeave(ticker);
  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS);
  });
  expect(ticker.dataset.group).toBe("domestic");
  client.clear();
});

test("미국 지수가 비어 있으면 원/달러도 숨기고 순환하지 않는다", () => {
  vi.useFakeTimers();
  const client = createTestQueryClient();
  client.setQueryData(GLOBAL_INDICES_QUERY_KEY, { updatedAt: null, items: [] } satisfies GlobalIndicesSnapshot);
  renderWithProviders(<IndexTicker />, { client });

  const ticker = screen.getByTestId("status-index-ticker");
  expect(ticker.dataset.group).toBe("domestic");
  expect([...ticker.querySelectorAll("[data-ticker-item]")].map((n) => n.getAttribute("data-ticker-item"))).toEqual([
    "kospi",
    "kosdaq",
    "kospi200",
  ]);

  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS * 3);
  });
  expect(ticker.dataset.group).toBe("domestic");
  client.clear();
});

test("prefers-reduced-motion이 켜지면 슬라이드 레이어 없이 즉시 전환한다", () => {
  vi.useFakeTimers();
  const client = createTestQueryClient();
  client.setQueryData(GLOBAL_INDICES_QUERY_KEY, FULL_GLOBAL);
  renderWithProviders(<IndexTicker />, { client });
  stubMatchMedia(true);

  const ticker = screen.getByTestId("status-index-ticker");
  expect(ticker.dataset.group).toBe("domestic");
  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS);
  });
  expect(ticker.dataset.group).toBe("us");
  expect(ticker.querySelector(".status-ticker-exit")).toBeNull();
  expect(ticker.querySelector(".status-ticker-enter")).toBeNull();
  client.clear();
});

test("국내 지수 3종을 구독해도 직결 seats.size는 변하지 않고 허브가 IDX:001·IDX:101·IDX:201을 구독한다", async () => {
  const hubSubs: StreamRef[] = [];
  const directSubs: StreamRef[] = [];
  const sentWants: (readonly string[])[] = [];
  const hub: Pick<HubFeed, "subscribe"> = {
    subscribe: (ref: StreamRef, _handler: (event: HubEvent) => void) => {
      hubSubs.push(ref);
      return () => {};
    },
  };
  const wants = new SeatWants((demand) => sentWants.push(wantedSymbols(demand)), browserSeatWantsDeps);
  const presenceState = useKeyPresenceStore.getState();
  presenceState.setEngine("ready");
  presenceState.receiveEvent({ type: "seats", subscribe: [["005930", "A".repeat(43)]], release: [], overflow: [], pool: { type: "running" } });
  expect(useKeyPresenceStore.getState().seats.size).toBe(1);

  const route = publicWatchRoute({
    hub,
    direct: {
      feed: {
        subscribe: (ref) => {
          directSubs.push(ref);
          return () => {};
        },
      },
      presence: {
        direct: (symbol) => useKeyPresenceStore.getState().seats.has(symbol),
        subscribe: (listener) => useKeyPresenceStore.subscribe(listener),
      },
      wants,
    },
  });
  marketSocket.routeWatch(route);

  const client = createTestQueryClient();
  client.setQueryData(GLOBAL_INDICES_QUERY_KEY, { updatedAt: null, items: [] } satisfies GlobalIndicesSnapshot);
  const { unmount } = renderWithProviders(<IndexTicker />, { client });

  await waitFor(() => {
    expect(hubSubs).toEqual(DOMESTIC_INDEX_SYMBOLS.map((symbol) => ({ channel: "index", venue: "combined", symbol })));
  });
  expect(useKeyPresenceStore.getState().seats.size).toBe(1);
  expect(wants.list()).toEqual([]);
  expect(sentWants).toEqual([]);
  expect(directSubs).toEqual([]);

  unmount();
  client.clear();
});

test("선물이 있으면 국내 → 미국 → 미국 선물 순서로 돌고 선물 묶음에만 「미국 선물」과 「10분 지연」을 붙인다", () => {
  vi.useFakeTimers();
  vi.setSystemTime(US_SESSION * 1000);
  const client = createTestQueryClient();
  client.setQueryData(GLOBAL_INDICES_QUERY_KEY, atAsOf(FULL_GLOBAL, US_SESSION));
  client.setQueryData(US_INDEX_FUTURES_QUERY_KEY, atAsOf(FULL_FUTURES, US_SESSION));
  renderWithProviders(<IndexTicker />, { client });

  const ticker = screen.getByTestId("status-index-ticker");
  const visibleNotes = () => [...ticker.querySelectorAll(".status-ticker-track:not([aria-hidden]) .status-ticker-note")].map((n) => n.textContent);
  expect(ticker.dataset.group).toBe("domestic");
  expect(visibleNotes()).toEqual([]);

  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS + TICKER_SLIDE_MS);
  });
  expect(ticker.dataset.group).toBe("us");
  expect(visibleNotes()).toEqual(["15분 지연"]);
  expect(ticker.querySelector('[data-ticker-item="vix"]')?.textContent).toContain("15분 지연");

  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS + TICKER_SLIDE_MS);
  });
  expect(ticker.dataset.group).toBe("futures");
  expect(shownIds(ticker)).toEqual(["nasdaq100_futures", "sp500_futures", "dow_futures", "russell2000_futures"]);
  expect(visibleNotes()).toEqual(["미국 선물", "10분 지연"]);
  expect(ticker.textContent).toContain("28,122.00");

  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS + TICKER_SLIDE_MS);
  });
  expect(ticker.dataset.group).toBe("domestic");
  client.clear();
});

test("미국 지수가 없고 선물만 있으면 국내와 미국 선물만 번갈아 보인다", () => {
  vi.useFakeTimers();
  const client = createTestQueryClient();
  client.setQueryData(GLOBAL_INDICES_QUERY_KEY, { updatedAt: null, items: [] } satisfies GlobalIndicesSnapshot);
  client.setQueryData(US_INDEX_FUTURES_QUERY_KEY, FULL_FUTURES);
  renderWithProviders(<IndexTicker />, { client });

  const ticker = screen.getByTestId("status-index-ticker");
  expect(ticker.dataset.group).toBe("domestic");
  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS);
  });
  expect(ticker.dataset.group).toBe("futures");
  act(() => {
    vi.advanceTimersByTime(TICKER_ROTATE_MS);
  });
  expect(ticker.dataset.group).toBe("domestic");
  client.clear();
});

const notesOf = (ticker: HTMLElement) =>
  [...ticker.querySelectorAll(".status-ticker-track:not([aria-hidden]) .status-ticker-note")].map((n) => n.textContent);

function renderTickerAt(now: string, asOf: string) {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse(now));
  const client = createTestQueryClient();
  client.setQueryData(GLOBAL_INDICES_QUERY_KEY, atAsOf(FULL_GLOBAL, Date.parse(asOf) / 1000));
  client.setQueryData(US_INDEX_FUTURES_QUERY_KEY, atAsOf(FULL_FUTURES, Date.parse(asOf) / 1000));
  renderWithProviders(<IndexTicker />, { client });
  const ticker = screen.getByTestId("status-index-ticker");
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  return { client, ticker, advance };
}

test("휴장 중에는 미국과 미국 선물 묶음에 마감일을 보이고 VIX 지연 문구는 없다", () => {
  const { client, ticker, advance } = renderTickerAt("2026-12-26T13:20:00+09:00", "2026-12-24T13:00:00-05:00");

  advance(TICKER_ROTATE_MS + TICKER_SLIDE_MS);
  expect(ticker.dataset.group).toBe("us");
  expect(notesOf(ticker)).toEqual(["12월 24일 마감"]);

  advance(TICKER_ROTATE_MS + TICKER_SLIDE_MS);
  expect(ticker.dataset.group).toBe("futures");
  expect(notesOf(ticker)).toEqual(["미국 선물", "12월 24일 마감"]);
  client.clear();
});

test("자료가 그대로여도 시간이 지나면 안내 문구가 바뀐다", () => {
  const { client, ticker, advance } = renderTickerAt("2026-12-23T11:00:00-05:00", "2026-12-23T11:00:00-05:00");
  advance(TICKER_ROTATE_MS + TICKER_SLIDE_MS);
  fireEvent.mouseEnter(ticker);
  expect(notesOf(ticker)).toEqual(["15분 지연"]);

  advance(31 * 60_000);
  expect(notesOf(ticker)).toEqual(["12월 23일 마감"]);

  fireEvent.mouseLeave(ticker);
  advance(TICKER_ROTATE_MS + TICKER_SLIDE_MS);
  fireEvent.mouseEnter(ticker);
  expect(notesOf(ticker)).toEqual(["미국 선물", "10분 지연"]);

  advance(2 * 60 * 60_000);
  expect(notesOf(ticker)).toEqual(["미국 선물", "12월 23일 마감"]);
  client.clear();
});
