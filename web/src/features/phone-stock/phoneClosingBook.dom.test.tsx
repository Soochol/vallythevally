// @vitest-environment happy-dom
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useServerClock } from "../../api/serverClock";
import { barInterval } from "../../chart/crosshairSync";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { useBookReplayStore } from "../../stores/bookReplay";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { installMockWebSocket, renderWithProviders, stubFetch, type MockSocketController } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { LandscapeBookStrip } from "./LandscapeBookStrip";
import { StockBookSection } from "./StockBookSection";

const CODE = "005930" as SymbolCode;
const CELL = windowId("phone-stock-chart");
const BASE = 70_000;
const CLOSING_NOTE = "15:30 마감 호가";
const kst = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);

const CONNECTED_LINK: KiwoomLinkStatus = {
  environment: "real",
  state: "connected",
  atStart: "connects",
  keySource: "file",
  appKeyTail: "7Z2D",
  credentialId: null,
  tokenExpiresAt: null,
  message: "연결됨",
  problem: null,
  step: null,
  retryAt: null,
  needsAcknowledgement: false,
  registeredIp: null,
  realtimeRegistered: 1,
  symbolCount: 100,
};

const ORDER_BOOK: OrderBook = {
  symbol: CODE,
  asks: [
    { price: BASE + 100, quantity: 500 },
    { price: BASE + 200, quantity: 400 },
  ],
  bids: [
    { price: BASE, quantity: 600 },
    { price: BASE - 100, quantity: 300 },
  ],
  totalAskQuantity: 900,
  totalBidQuantity: 900,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: "10:00:00",
  expected: null,
};

const EMPTY_BOOK: OrderBook = {
  ...ORDER_BOOK,
  asks: [],
  bids: [],
  totalAskQuantity: 0,
  totalBidQuantity: 0,
  bookTime: null,
};

const REPLAY_DAY: BookReplayDay = {
  symbol: CODE,
  date: "20261109",
  coverage: "collected",
  previousClose: BASE,
  covered: [[540, 560]],
  books: [
    {
      minute: 540,
      asks: [[BASE + 100, 120], [BASE + 200, 230]],
      bids: [[BASE, 150], [BASE - 100, 260]],
      totalAsk: 350,
      totalBid: 410,
    },
  ],
  trades: [[540, 32_420, BASE + 100, 25]],
};

const symbolInfoOf = (nxtEnabled: boolean): SymbolInfo => ({
  code: CODE,
  name: "삼성전자",
  kind: "common",
  market: "kospi",
  nxtEnabled,
});

const depthFrame = (clock: string, scale: number) => ({
  t: kst(clock),
  asks: [{ price: BASE + 100, qty: 500 * scale }, { price: BASE + 200, qty: 400 * scale }],
  bids: [{ price: BASE, qty: 600 * scale }, { price: BASE - 100, qty: 300 * scale }],
  totalAskQty: 900 * scale,
  totalBidQty: 900 * scale,
  expected: null,
});

const zeroQuantities = (clock: string) => depthFrame(clock, 0);

const depthPoint = (clock: string, scale: number): QuoteDepthPoint => ({
  t: kst(clock),
  asks: [[BASE + 100, 500 * scale], [BASE + 200, 400 * scale]],
  bids: [[BASE, 600 * scale], [BASE - 100, 300 * scale]],
});

interface PhoneBookEnv {
  readonly socket: MockSocketController;
  readonly quoteDepthCalls: () => number;
  orderBook: OrderBook;
  quoteDepthPoints: QuoteDepthPoint[];
}

function setupPhoneBookEnv(clock: string, opts: { readonly nxtEnabled?: boolean; readonly bookReplay?: boolean } = {}): PhoneBookEnv {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse(`2026-11-09T${clock}+09:00`));
  useKiwoomLinkStore.setState({ status: CONNECTED_LINK });
  useUiStore.setState({
    prefs: {
      ...DEFAULT_UI_PREFS,
      bookReplay: opts.bookReplay ?? false,
    },
  });
  const nxtEnabled = opts.nxtEnabled ?? false;
  const state = {
    orderBook: ORDER_BOOK,
    quoteDepthPoints: [] as QuoteDepthPoint[],
  };
  const api = stubFetch(({ pathname, url }) => {
    if (pathname === `/api/symbols/${CODE}`) return { body: symbolInfoOf(nxtEnabled) };
    if (pathname === `/api/symbols/${CODE}/order-book`) return { body: state.orderBook };
    if (pathname === `/api/symbols/${CODE}/quote-depth`) {
      return {
        body: {
          available: true,
          venue: url.searchParams.get("venue") ?? "combined",
          source: url.searchParams.get("source") ?? "close",
          days: [],
          points: state.quoteDepthPoints,
        },
      };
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
          volume: 100_000,
          tradeValueWon: 7_000_000_000,
          previousClose: BASE,
          t: kst(clock),
        },
      };
    }
    if (pathname === `/api/symbols/${CODE}/fundamentals`) {
      return {
        body: {
          symbol: CODE,
          upperLimit: 91_000,
          lowerLimit: 49_000,
          marketCap: 82_400_000_000,
          listedShares: null,
          per: null,
          pbr: null,
          roe: null,
          eps: null,
          bps: null,
          foreignExhaustionRate: null,
          high52w: null,
          low52w: null,
        },
      };
    }
    if (pathname === "/api/book-replay/access") return { body: { available: true } };
    if (pathname === `/api/symbols/${CODE}/book-replay/days`) return { body: { days: ["20261109"] } };
    if (pathname === `/api/symbols/${CODE}/book-replay`) return { body: REPLAY_DAY };
    return { body: {} };
  });
  const socket = installMockWebSocket(marketSocket);
  return Object.assign(state, {
    socket,
    quoteDepthCalls: () => api.calls.filter((call) => call.pathname.endsWith("/quote-depth")).length,
  });
}

async function emitBook(env: PhoneBookEnv, book: ReturnType<typeof depthFrame>) {
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) env.socket.emit({ type: "feed_book", sub, book });
  });
}

const portraitQuantities = (): string[] =>
  [...screen.getByTestId("phone-book-ladder").querySelectorAll(".phone-stock-book-qty")].map((el) => el.textContent ?? "");

const landscapeQuantities = (): string[] =>
  [...screen.getByTestId("phone-stock-landscape-book").querySelectorAll("[data-land-book-row] span.relative")].map(
    (el) => el.textContent ?? "",
  );

afterEach(() => {
  vi.useRealTimers();
  useBookReplayStore.getState().clear();
  useServerClock.setState({ serverTimeOrigin: null });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useKiwoomLinkStore.setState({ status: null });
  marketSocket.stop();
  vi.restoreAllMocks();
});

resetDomAfterEach();

test("StockBookSection: 15:30 뒤 잔량 0 실시간 호가가 와도 앞 잔량과 마감 호가 안내를 유지한다", async () => {
  const env = setupPhoneBookEnv("15:29:30");
  const view = renderWithProviders(
    <StockBookSection cellId={CELL} code={CODE} info={symbolInfoOf(false)} liveActive depth={5} onToggleDepth={() => {}} />,
  );
  await screen.findByTestId("phone-book-ladder");
  await emitBook(env, depthFrame("15:29:58", 1));
  await waitFor(() => expect(portraitQuantities()).toContain("500"));
  expect(screen.queryByTestId("phone-book-status-slot")).toBeNull();

  await act(async () => {
    vi.advanceTimersByTime(33_000);
  });
  await emitBook(env, zeroQuantities("15:30:02"));
  expect(portraitQuantities()).toContain("500");
  expect(portraitQuantities()).toContain("600");
  await waitFor(() => expect(screen.getByTestId("closing-book").textContent).toBe(CLOSING_NOTE));
  view.client.clear();
  view.unmount();
});

test("StockBookSection: 15:30 뒤 빈 호가로 열면 서버 마감 호가를 채우고 15:31 뒤 새 호가가 오면 안내를 지운다", async () => {
  const env = setupPhoneBookEnv("15:40:00");
  env.orderBook = EMPTY_BOOK;
  env.quoteDepthPoints = [
    depthPoint("15:29:00", 2),
    { t: kst("15:30:00"), asks: [[BASE + 100, 0]], bids: [[BASE, 0]] },
    depthPoint("15:31:00", 9),
  ];
  const view = renderWithProviders(
    <StockBookSection cellId={CELL} code={CODE} info={symbolInfoOf(false)} liveActive depth={5} onToggleDepth={() => {}} />,
  );
  await screen.findByTestId("phone-book-ladder");
  await waitFor(() => expect(portraitQuantities()).toContain("1,000"));
  expect(portraitQuantities()).toContain("1,200");
  expect(portraitQuantities()).not.toContain("4,500");
  expect(screen.getByTestId("closing-book").textContent).toBe(CLOSING_NOTE);
  expect(env.quoteDepthCalls()).toBe(1);

  await emitBook(env, depthFrame("15:40:05", 3));
  await waitFor(() => expect(portraitQuantities()).toContain("1,500"));
  expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
  expect(screen.queryByTestId("phone-book-status-slot")).toBeNull();
  view.client.clear();
  view.unmount();
});

test("StockBookSection: 복기 실시간 모드에서는 복기 줄과 마감 호가 안내를 함께 보이고 과거 모드에서는 마감 안내를 숨긴다", async () => {
  const env = setupPhoneBookEnv("15:40:00", { bookReplay: true });
  env.orderBook = EMPTY_BOOK;
  env.quoteDepthPoints = [depthPoint("15:29:00", 2)];
  const view = renderWithProviders(
    <StockBookSection cellId={CELL} code={CODE} info={symbolInfoOf(false)} liveActive depth={5} onToggleDepth={() => {}} />,
  );
  await screen.findByTestId("phone-book-ladder");
  await waitFor(() => expect(screen.getByTestId("closing-book-note").textContent).toBe(CLOSING_NOTE));
  expect(screen.getByTestId("replay-strip").getAttribute("data-kind")).toBe("live");
  expect(screen.queryByTestId("closing-book")).toBeNull();

  await act(async () => {
    useBookReplayStore.getState().point(CODE, barInterval(kst("09:00:00"), "5m"), BASE + 100, CELL);
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").getAttribute("data-kind")).toBe("past"));
  expect(screen.queryByTestId("closing-book-note")).toBeNull();
  expect(screen.queryByTestId("closing-book")).toBeNull();
  view.client.clear();
  view.unmount();
});

test("StockBookSection: NXT 지원 종목이거나 15:30 전이면 마감 호가를 묻지 않고 상태 슬롯을 숨긴다", async () => {
  const nxtEnv = setupPhoneBookEnv("15:40:00", { nxtEnabled: true });
  nxtEnv.orderBook = EMPTY_BOOK;
  nxtEnv.quoteDepthPoints = [depthPoint("15:29:00", 1)];
  const nxtView = renderWithProviders(
    <StockBookSection cellId={CELL} code={CODE} info={symbolInfoOf(true)} liveActive depth={5} onToggleDepth={() => {}} />,
  );
  await screen.findByTestId("phone-book-ladder");
  await waitFor(() => expect(nxtEnv.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  expect(nxtEnv.quoteDepthCalls()).toBe(0);
  expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
  expect(screen.queryByTestId("phone-book-status-slot")).toBeNull();
  nxtView.client.clear();
  nxtView.unmount();
  marketSocket.stop();
  vi.useRealTimers();

  const regularEnv = setupPhoneBookEnv("15:00:00", { nxtEnabled: false });
  regularEnv.quoteDepthPoints = [depthPoint("14:59:00", 1)];
  const regularView = renderWithProviders(
    <StockBookSection cellId={CELL} code={CODE} info={symbolInfoOf(false)} liveActive depth={5} onToggleDepth={() => {}} />,
  );
  await screen.findByTestId("phone-book-ladder");
  await emitBook(regularEnv, depthFrame("15:00:01", 1));
  await waitFor(() => expect(portraitQuantities()).toContain("500"));
  expect(regularEnv.quoteDepthCalls()).toBe(0);
  expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
  expect(screen.queryByTestId("phone-book-status-slot")).toBeNull();
  regularView.client.clear();
  regularView.unmount();
});

test("LandscapeBookStrip: 15:30 뒤 잔량 0 실시간 호가가 와도 앞 잔량과 마감 호가 안내를 유지한다", async () => {
  const env = setupPhoneBookEnv("15:29:30");
  const view = renderWithProviders(<LandscapeBookStrip code={CODE} liveActive onPriceLongPress={() => {}} />);
  await waitFor(() => expect(landscapeQuantities()).toContain("500"));
  await emitBook(env, depthFrame("15:29:58", 1));
  expect(screen.queryByTestId("phone-land-closing-book")).toBeNull();

  await act(async () => {
    vi.advanceTimersByTime(33_000);
  });
  await emitBook(env, zeroQuantities("15:30:02"));
  expect(landscapeQuantities()).toContain("500");
  expect(landscapeQuantities()).toContain("600");
  await waitFor(() => expect(screen.getByTestId("phone-land-closing-book").textContent).toBe(CLOSING_NOTE));
  view.client.clear();
  view.unmount();
});

test("LandscapeBookStrip: 15:30 뒤 빈 호가로 열면 서버 마감 호가를 채우고 15:31 뒤 새 호가가 오면 안내를 지운다", async () => {
  const env = setupPhoneBookEnv("15:40:00");
  env.orderBook = EMPTY_BOOK;
  env.quoteDepthPoints = [depthPoint("15:29:00", 2), depthPoint("15:31:00", 9)];
  const view = renderWithProviders(<LandscapeBookStrip code={CODE} liveActive onPriceLongPress={() => {}} />);
  await waitFor(() => expect(landscapeQuantities()).toContain("1,000"));
  expect(landscapeQuantities()).toContain("1,200");
  expect(landscapeQuantities()).not.toContain("4,500");
  expect(screen.getByTestId("phone-land-closing-book").textContent).toBe(CLOSING_NOTE);
  expect(env.quoteDepthCalls()).toBe(1);

  await emitBook(env, depthFrame("15:40:05", 3));
  await waitFor(() => expect(landscapeQuantities()).toContain("1,500"));
  expect(screen.queryByTestId("phone-land-closing-book")).toBeNull();
  view.client.clear();
  view.unmount();
});

test("LandscapeBookStrip: 15:30 전이거나 NXT 지원 종목이면 마감 호가를 묻지 않고 안내를 숨긴다", async () => {
  const regularEnv = setupPhoneBookEnv("15:00:00", { nxtEnabled: false });
  regularEnv.quoteDepthPoints = [depthPoint("14:59:00", 1)];
  const regularView = renderWithProviders(<LandscapeBookStrip code={CODE} liveActive onPriceLongPress={() => {}} />);
  await waitFor(() => expect(landscapeQuantities()).toContain("500"));
  expect(regularEnv.quoteDepthCalls()).toBe(0);
  expect(screen.queryByTestId("phone-land-closing-book")).toBeNull();
  regularView.client.clear();
  regularView.unmount();
  marketSocket.stop();
  vi.useRealTimers();

  const nxtEnv = setupPhoneBookEnv("15:40:00", { nxtEnabled: true });
  nxtEnv.orderBook = EMPTY_BOOK;
  nxtEnv.quoteDepthPoints = [depthPoint("15:29:00", 1)];
  const nxtView = renderWithProviders(<LandscapeBookStrip code={CODE} liveActive onPriceLongPress={() => {}} />);
  await screen.findByTestId("phone-stock-landscape-book");
  await waitFor(() => expect(nxtEnv.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  expect(nxtEnv.quoteDepthCalls()).toBe(0);
  expect(screen.queryByTestId("phone-land-closing-book")).toBeNull();
  nxtView.client.clear();
  nxtView.unmount();
});
