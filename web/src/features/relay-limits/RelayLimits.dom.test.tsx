// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { BookReplayTradesDay } from "../../api/generated/BookReplayTradesDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { symbolInfoQuery } from "../../api/queries";
import { useSelectionStore } from "../../stores/selection";
import { useServerClock } from "../../api/serverClock";
import { useServerModeStore } from "../../api/serverMode";
import { barInterval } from "../../chart/crosshairSync";
import { SAVED_CHART_BASE_SETTINGS } from "../../chart/settings";
import { windowId } from "../../layout/kinds";
import type { WatchQuote } from "../../stores/quoteBook";
import { useKeyPresenceStore } from "../../stores/keyPresence";
import { usePersistStore } from "../../stores/persist";
import { DEFAULT_LAYOUT, useLayoutStore } from "../../stores/layout";
import { marketSocket } from "../../stores/realtime";
import { useRelayLimitsStore } from "../../stores/relayLimits";
import { createTestQueryClient, installMockWebSocket, renderWithProviders, stubFetch } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { pointForTest, resetReplayStores } from "../../test/replayFixtures";
import { BookWindow } from "../book/BookWindow";
import { TradesWindow } from "../trades/TradesWindow";
import { QuoteCells, quoteCellIds } from "../watch/QuoteCells";
import { RelayLimitChip } from "./RelayLimitChip";
import { RelayLimitNotice } from "./RelayLimitNotice";

const harnessState = vi.hoisted(() => ({
  keyless: true,
  directUsable: false,
  quotes: new Map<string, WatchQuote>(),
}));

const settingsMenu = vi.hoisted(() => ({ available: true }));
vi.mock("../../vault-client/config", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../vault-client/config")>()), brokerMenuAvailable: () => settingsMenu.available }));
vi.mock("./useKeylessRelay", () => ({ useKeylessRelay: () => harnessState.keyless }));
vi.mock("../../stores/keyPresence", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../stores/keyPresence")>();
  return { ...actual, useDirectUsable: () => harnessState.directUsable };
});
vi.mock("../../stores/watchQuote", () => ({
  useWatchQuote: (code: string): WatchQuote => harnessState.quotes.get(code) ?? { quote: undefined, limited: false, stale: false },
}));

resetDomAfterEach();

const SIGNED_IN_PHASE = usePersistStore.getState().phase;

beforeEach(() => {
  stubFetch(() => undefined);
  harnessState.keyless = true;
  harnessState.directUsable = false;
  harnessState.quotes.clear();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  useRelayLimitsStore.setState({ reasons: {}, visitorSymbols: null });
  usePersistStore.setState({ phase: SIGNED_IN_PHASE });
  useKeyPresenceStore.setState({ overflow: new Set() });
  settingsMenu.available = true;
  useSelectionStore.setState({ dialog: null });
});

afterEach(() => {
  marketSocket.stop();
  resetReplayStores();
  vi.useRealTimers();
});

test("키 없는 사용자의 상태 줄 칩은 한도를 보이고 누르면 설명과 키 등록 단추를 연다", () => {
  renderWithProviders(<RelayLimitChip />);
  const chip = screen.getByTestId("relay-limit-chip");
  expect(chip.textContent).toBe("실시간 100종목까지");
  expect(screen.queryByTestId("relay-limit-explanation")).toBeNull();
  fireEvent.click(chip);
  const explanation = screen.getByTestId("relay-limit-explanation");
  expect(explanation.textContent).toContain("거래대금 상위 약 760종목");
  expect(explanation.textContent).toContain("호가는 10단계까지");
  expect(explanation.textContent).toContain("처음 받은 값만 보여 줍니다");
  expect(explanation.textContent).toContain("증권사 키를 등록하면 모든 종목을 실시간으로 볼 수 있습니다");
  fireEvent.click(screen.getByRole("button", { name: "키 등록" }));
  expect(useSelectionStore.getState().dialog).toEqual({ kind: "system-settings", place: { at: "menu", menu: "kiwoom" } });
  expect(screen.queryByTestId("relay-limit-explanation")).toBeNull();
});

test("방문자는 허브가 알린 한도를 칩과 설명과 창 안내에서 본다", () => {
  usePersistStore.setState({ phase: { kind: "visitor" } });
  useServerModeStore.setState({ visitorAccess: "realtime" });
  useRelayLimitsStore.setState({ visitorSymbols: 2, reasons: { "005930": "over_quota" } });
  renderWithProviders(
    <>
      <RelayLimitChip />
      <RelayLimitNotice code="005930" />
    </>,
  );
  expect(screen.getByTestId("relay-limit-chip").textContent).toBe("실시간 2종목까지");
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("실시간 아님 · 실시간은 2종목까지입니다 · 처음 받은 값만 보입니다");
  fireEvent.click(screen.getByTestId("relay-limit-chip"));
  expect(screen.getByTestId("relay-limit-explanation").textContent).toContain("가운데 2종목까지입니다");
});

test("방문자 한도를 아직 모르면 칩은 숨기고 창 안내는 숫자 없이 말한다", () => {
  usePersistStore.setState({ phase: { kind: "visitor" } });
  useServerModeStore.setState({ visitorAccess: "realtime" });
  useRelayLimitsStore.setState({ reasons: { "005930": "over_quota" } });
  renderWithProviders(
    <>
      <RelayLimitChip />
      <RelayLimitNotice code="005930" />
    </>,
  );
  expect(screen.queryByTestId("relay-limit-chip")).toBeNull();
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("실시간 아님 · 실시간 종목 수를 넘었습니다 · 처음 받은 값만 보입니다");
});

test("방문자에게서 받은 한도는 로그인한 화면에 쓰지 않는다", () => {
  useRelayLimitsStore.setState({ visitorSymbols: 2 });
  renderWithProviders(<RelayLimitChip />);
  expect(screen.getByTestId("relay-limit-chip").textContent).toBe("실시간 100종목까지");
});

test("증권사 · 계좌 메뉴가 없으면 설명만 있고 키 등록 단추는 없다", () => {
  settingsMenu.available = false;
  renderWithProviders(<RelayLimitChip />);
  fireEvent.click(screen.getByTestId("relay-limit-chip"));
  expect(screen.getByTestId("relay-limit-explanation").textContent).toContain("거래대금 상위 약 760종목");
  expect(screen.queryByRole("button", { name: "키 등록" })).toBeNull();
});

test("키 사용자에게는 제한 없는 종목에 칩·배지·창 머리 문구가 보이지 않는다", () => {
  harnessState.keyless = false;
  harnessState.directUsable = true;
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  renderWithProviders(
    <>
      <RelayLimitChip />
      <RelayLimitNotice code="005930" />
    </>,
  );
  expect(screen.queryByTestId("relay-limit-chip")).toBeNull();
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
});

test("창 머리 문구는 실시간 제한이 있을 때만 이유와 함께 보인다", () => {
  const view = renderWithProviders(<RelayLimitNotice code="005930" />);
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
  useRelayLimitsStore.setState({ reasons: { "005930": "not_collected" } });
  view.rerender(<RelayLimitNotice code="005930" />);
  expect(screen.getByTestId("relay-limit-notice").textContent).toBe("실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다");
});

test("키 없는 사용자는 상태 줄 설명에서 실시간이 아닌 종목을 본다", async () => {
  stubFetch(({ pathname }) => (pathname === "/api/symbols/069500" ? { body: ETF_INFO } : undefined));
  useRelayLimitsStore.setState({ reasons: { "069500": "not_collected" } });
  renderWithProviders(<RelayLimitChip />);
  fireEvent.click(screen.getByTestId("relay-limit-chip"));
  await waitFor(() => expect(screen.getByTestId("limited-symbols").textContent).toBe("실시간이 아닌 종목 1개: KODEX 200"));
});

const ETF_INFO = { code: "069500", name: "KODEX 200", kind: "etf", market: "kospi", nxtEnabled: false } as const;
const NXT_STOCK_INFO = { code: "005930", name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } as const;

test("서버가 오늘을 휴장이라고 알린 날에는 NXT 종목이 거절을 받아도 안내 줄을 렌더하지 않는다", () => {
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery(NXT_STOCK_INFO.code).queryKey, NXT_STOCK_INFO);
  useServerModeStore.setState({ kind: "public", marketClosedToday: true });
  useRelayLimitsStore.setState({ reasons: { [NXT_STOCK_INFO.code]: "not_collected" } });
  renderWithProviders(<RelayLimitNotice code={NXT_STOCK_INFO.code} />, { client });
  expect(screen.queryByTestId("relay-limit-notice")).toBeNull();
});

test("장이 열린 날에는 NXT 종목에 거절 문구를 보이고 비NXT ETF는 정규장 마감 뒤 숨긴다", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-11-27T16:30:00+09:00"));
  const client = createTestQueryClient();
  client.setQueryData(symbolInfoQuery(NXT_STOCK_INFO.code).queryKey, NXT_STOCK_INFO);
  client.setQueryData(symbolInfoQuery(ETF_INFO.code).queryKey, ETF_INFO);
  useServerModeStore.setState({ kind: "public", marketClosedToday: false });
  useRelayLimitsStore.setState({ reasons: { [NXT_STOCK_INFO.code]: "not_collected", [ETF_INFO.code]: "not_collected" } });
  renderWithProviders(
    <>
      <RelayLimitNotice code={NXT_STOCK_INFO.code} />
      <RelayLimitNotice code={ETF_INFO.code} />
    </>,
    { client },
  );
  const notices = screen.getAllByTestId("relay-limit-notice");
  expect(notices).toHaveLength(1);
  expect(notices[0]!.textContent).toBe("실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다");
});

test("실시간 자리를 받지 못한 관심종목 줄도 배지·점 없이 평소 가격 색으로 보인다", () => {
  harnessState.quotes.set("069500", {
    quote: { symbol: "069500", price: 35_400, change: 400, changeRate: 1.14, volume: 2_500_000, t: 1_795_000_000, source: "polled", venue: "combined" },
    limited: true,
    stale: true,
  });
  useRelayLimitsStore.setState({ reasons: { "069500": "not_collected" } });
  const { container } = renderWithProviders(<QuoteCells code="069500" columns={[]} withChange={false} ids={quoteCellIds("row-069500")} />);
  expect(container.textContent).toContain("35,400");
  expect(container.textContent).not.toContain("실시간");
  expect(container.querySelector(".bg-warning")).toBeNull();
  expect(container.querySelector('[data-cell="price"] > span')?.className).toBe("text-text");
});

const REPLAY_CODE = "005930" as SymbolCode;
const unixKst = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;
const REPLAY_BOOK_DAY: BookReplayDay = {
  symbol: REPLAY_CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: 70_000,
  covered: [[540, 560]],
  books: [
    { minute: 540, asks: [[71_100, 100]], bids: [[71_000, 120]], totalAsk: 100, totalBid: 120 },
  ],
  trades: [[540, 540 * 60 + 10, 71_100, 10]],
};
const REPLAY_TRADES_DAY: BookReplayTradesDay = {
  symbol: REPLAY_CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: 70_000,
  nxtEnabled: true,
  gaps: [[unixKst("09:25:00"), unixKst("09:40:00")]],
  trades: [[541 * 60 + 5, 71_000, 100, 1, 1]],
};

test("호가창과 체결창은 과거 복기 모드에서 실시간 아님 안내를 숨기고 실시간으로 돌아오면 다시 보인다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  installMockWebSocket(marketSocket);
  useRelayLimitsStore.setState({ reasons: { [REPLAY_CODE]: "not_collected" } });
  stubFetch((call) => {
    if (call.pathname === "/api/book-replay/access") return { body: { available: true } };
    if (call.pathname === `/api/symbols/${REPLAY_CODE}`) {
      return { body: { code: REPLAY_CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } };
    }
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/fundamentals`) {
      return { body: { symbol: REPLAY_CODE, upperLimit: 91_000, lowerLimit: 49_000, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null } };
    }
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/order-book`) {
      return { body: { symbol: REPLAY_CODE, asks: [{ price: 71_100, quantity: 10 }], bids: [{ price: 71_000, quantity: 20 }], totalAskQuantity: 100, totalBidQuantity: 200, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } };
    }
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/trades`) {
      return { body: { symbol: REPLAY_CODE, venue: "combined", trades: [], skippedRows: 0 } };
    }
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/day-summary`) {
      return { body: { symbol: REPLAY_CODE, venue: "combined", price: 71_000, previousClose: 70_000, open: 70_500, high: 71_200, low: 70_300, volume: 100_000, tradeValueWon: 7_100_000_000, t: null } };
    }
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/book-replay/meta`) return { status: 404, body: {} };
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/book-replay/days`) return { body: { symbol: REPLAY_CODE, days: ["20261109"] } };
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/book-replay`) return { body: REPLAY_BOOK_DAY };
    if (call.pathname === `/api/symbols/${REPLAY_CODE}/book-replay/trades-day`) return { body: REPLAY_TRADES_DAY };
    return { body: {} };
  });

  useLayoutStore.setState({
    layout: {
      ...structuredClone(DEFAULT_LAYOUT),
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: REPLAY_CODE, period: "5m", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("book"), link: "a", kind: "book" },
        { id: windowId("trades"), link: "a", kind: "trades" },
      ],
    },
  });

  const view = renderWithProviders(
    <>
      <BookWindow id={windowId("book")} />
      <TradesWindow id={windowId("trades")} />
    </>,
  );

  const book = () => screen.getByTestId("book-window");
  const trades = () => screen.getByTestId("trades-window");
  const expectedLine = "실시간 아님 · 오늘 실시간 대상 종목이 아닙니다 · 처음 받은 값만 보입니다";

  await waitFor(() => {
    expect(within(book()).getByTestId("relay-limit-notice").textContent).toBe(expectedLine);
    expect(within(trades()).getByTestId("relay-limit-notice").textContent).toBe(expectedLine);
  });

  await act(async () => {
    pointForTest(REPLAY_CODE, barInterval(unixKst("09:00:00"), "5m"), null, windowId("cell-0"));
  });

  await waitFor(() => {
    expect(book().getAttribute("data-replay")).toBe("past");
    expect(trades().getAttribute("data-replay")).toBe("past");
  });
  expect(within(book()).queryByTestId("relay-limit-notice")).toBeNull();
  expect(within(trades()).queryByTestId("relay-limit-notice")).toBeNull();

  await act(async () => {
    pointForTest(REPLAY_CODE, barInterval(unixKst("09:30:00"), "5m"), null, windowId("cell-0"));
  });

  await waitFor(() => {
    expect(book().getAttribute("data-replay")).toBe("none");
    expect(trades().getAttribute("data-replay")).toBe("none");
  });
  expect(within(book()).queryByTestId("relay-limit-notice")).toBeNull();
  expect(within(trades()).queryByTestId("relay-limit-notice")).toBeNull();

  await act(async () => {
    resetReplayStores();
  });

  await waitFor(() => {
    expect(book().getAttribute("data-replay")).toBeNull();
    expect(trades().getAttribute("data-replay")).toBeNull();
    expect(within(book()).getByTestId("relay-limit-notice").textContent).toBe(expectedLine);
    expect(within(trades()).getByTestId("relay-limit-notice").textContent).toBe(expectedLine);
  });
  view.client.clear();
});
