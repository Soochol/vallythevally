// @vitest-environment happy-dom
import type { QueryClient } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookReplayDay } from "../../api/generated/BookReplayDay";
import type { ClientMessage } from "../../api/generated/ClientMessage";
import type { FeedBook } from "../../api/generated/FeedBook";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { QuoteDepthPoint } from "../../api/generated/QuoteDepthPoint";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useServerClock } from "../../api/serverClock";
import { barInterval } from "../../chart/crosshairSync";
import { windowId } from "../../layout/kinds";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { clearCallAuctionCache } from "../../stores/callAuctionSession";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { PHONE_SCOPE_KEY, useReplayStore } from "../../stores/replay";
import { marketSocket } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { installMockWebSocket, renderWithProviders, stubFetch, type MockSocketController } from "../../test/domHarness";
import { resetDomAfterEach } from "../../test/domSetup";
import { installPhoneSurfaceHooks, pointForTest, resetReplayStores, unpointAllForTest } from "../../test/replayFixtures";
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
    if (pathname === `/api/symbols/${CODE}/expected-history`) {
      return { body: { symbol: CODE, day: "2026-11-09", asOf: kst(clock), sessions: [] } };
    }
    if (pathname === `/api/symbols/${CODE}/order-book`) return { body: state.orderBook };
    if (pathname === `/api/symbols/${CODE}/trades`) {
      return { body: { symbol: CODE, venue: url.searchParams.get("venue") ?? "combined", trades: [], skippedRows: 0 } };
    }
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
    if (pathname === `/api/symbols/${CODE}/book-replay/trades-day`) {
      return {
        body: {
          symbol: CODE,
          date: "20261109",
          coverage: "collected",
          previousClose: BASE,
          nxtEnabled,
          gaps: [],
          trades: [[32_420, BASE + 100, 25, 1, 1]],
        },
      };
    }
    return { body: {} };
  });
  const socket = installMockWebSocket(marketSocket);
  return Object.assign(state, {
    socket,
    quoteDepthCalls: () => api.calls.filter((call) => call.pathname.endsWith("/quote-depth")).length,
  });
}

async function emitBook(env: PhoneBookEnv, book: FeedBook) {
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) env.socket.emit({ type: "feed_book", sub, book });
  });
}

let tradeSeq = 0;

function openTradesSubs(env: PhoneBookEnv): string[] {
  const closed = new Set(
    env.socket.sent
      .filter((message): message is Extract<ClientMessage, { type: "unsubscribe" }> => message.type === "unsubscribe")
      .map((message) => message.sub),
  );
  return env.socket.subsOf("trades", CODE).filter((sub) => !closed.has(sub));
}

async function emitTrade(env: PhoneBookEnv, clock: string, venue: "krx" | "nxt") {
  const subs = openTradesSubs(env);
  expect(subs.length).toBeGreaterThan(0);
  tradeSeq += 1;
  await act(async () => {
    for (const sub of subs) {
      env.socket.emit({
        type: "feed_trades",
        sub,
        seq: tradeSeq,
        trades: [{ t: kst(clock), price: BASE + 100, qty: 100, venue, strength: 100 }],
      });
    }
  });
}

const expectedHeadLabel = (): string | null => document.querySelector("button.od-xhead-main")?.getAttribute("aria-label") ?? null;

async function emitAfterHoursTotals(env: PhoneBookEnv, clock: string, askQty: number, bidQty: number) {
  await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  await act(async () => {
    for (const sub of env.socket.subsOf("book", CODE)) env.socket.emit({ type: "feed_after_hours", sub, totals: { t: kst(clock), askQty, bidQty } });
  });
}

const portraitTotal = (side: "매도" | "매수"): string | null =>
  screen
    .getByTestId(side === "매도" ? "phone-book-total-ask" : "phone-book-total-bid")
    .querySelector("strong")?.textContent ?? null;

const portraitQuantities = (): string[] =>
  [...screen.getByTestId("phone-book-ladder").querySelectorAll(".phone-stock-book-qty")].map((el) => el.textContent ?? "");

const landscapeQuantities = (): string[] =>
  [...screen.getByTestId("phone-stock-landscape-book").querySelectorAll("[data-land-book-qty]")].map(
    (el) => el.textContent ?? "",
  );

interface PhoneBookSurface {
  readonly name: string;
  readonly element: (nxtEnabled: boolean, liveActive?: boolean) => ReactElement;
  readonly readyTestId: string;
  readonly noteTestId: string;
  readonly slotTestId: string | null;
  readonly quantities: () => string[];
}

const SURFACES: readonly PhoneBookSurface[] = [
  {
    name: "StockBookSection",
    element: (nxtEnabled, liveActive = true) => (
      <StockBookSection cellId={CELL} code={CODE} info={symbolInfoOf(nxtEnabled)} liveActive={liveActive} />
    ),
    readyTestId: "phone-book-ladder",
    noteTestId: "closing-book",
    slotTestId: "phone-book-status-slot",
    quantities: portraitQuantities,
  },
  {
    name: "LandscapeBookStrip",
    element: (_nxtEnabled, liveActive = true) => (
      <LandscapeBookStrip code={CODE} liveActive={liveActive} onPriceLongPress={() => {}} />
    ),
    readyTestId: "phone-stock-landscape-book",
    noteTestId: "phone-land-closing-book",
    slotTestId: null,
    quantities: landscapeQuantities,
  },
];

const activeClients: QueryClient[] = [];

function mountView(ui: ReactElement) {
  const view = renderWithProviders(ui);
  activeClients.push(view.client);
  return view;
}

resetDomAfterEach();
installPhoneSurfaceHooks();

afterEach(() => {
  for (const client of activeClients.splice(0)) client.clear();
  tradeSeq = 0;
  clearCallAuctionCache();
  vi.useRealTimers();
  unpointAllForTest();
  resetReplayStores();
  useServerClock.setState({ serverTimeOrigin: null });
  useUiStore.setState({ prefs: DEFAULT_UI_PREFS });
  useKiwoomLinkStore.setState({ status: null });
  marketSocket.stop();
  vi.restoreAllMocks();
});

test("StockBookSection: 장전 시간외에 받은 값은 정규장 시간에 정규 총잔량을 덮지 않는다", async () => {
  const env = setupPhoneBookEnv("10:00:00");
  mountView(SURFACES[0]!.element(false));
  await screen.findByTestId("phone-book-ladder");
  await emitBook(env, depthFrame("10:00:00", 1));
  await waitFor(() => expect(portraitTotal("매도")).toBe("900"));
  await emitAfterHoursTotals(env, "08:40:58", 13_770, 0);
  expect(portraitTotal("매도")).toBe("900");
  expect(portraitTotal("매수")).toBe("900");
});

test("StockBookSection: 장후 시간외 구간 안에 받은 값은 시간외 잔량으로 보인다", async () => {
  const env = setupPhoneBookEnv("15:45:00");
  mountView(SURFACES[0]!.element(false));
  await screen.findByTestId("phone-book-ladder");
  await emitBook(env, depthFrame("15:44:58", 1));
  await emitAfterHoursTotals(env, "15:44:59", 13_770, 0);
  await waitFor(() => expect(portraitTotal("매도")).toBe("13,770"));
  expect(portraitTotal("매수")).toBe("0");
});

for (const surface of SURFACES) {
  test(`${surface.name}: 15:30 뒤 잔량 0 실시간 호가가 와도 앞 잔량과 마감 호가 안내를 유지한다`, async () => {
    const env = setupPhoneBookEnv("15:29:30");
    mountView(surface.element(false));
    await screen.findByTestId(surface.readyTestId);
    await emitBook(env, depthFrame("15:29:58", 1));
    await waitFor(() => expect(surface.quantities()).toContain("500"));
    expect(screen.queryByTestId(surface.noteTestId)).toBeNull();
    if (surface.slotTestId !== null) expect(screen.queryByTestId(surface.slotTestId)).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(33_000);
    });
    await emitBook(env, zeroQuantities("15:30:02"));
    expect(surface.quantities()).toContain("500");
    expect(surface.quantities()).toContain("600");
    await waitFor(() => expect(screen.getByTestId(surface.noteTestId).textContent).toBe(CLOSING_NOTE));
  });

  test(`${surface.name}: 15:30 뒤 빈 호가로 열면 서버 마감 호가를 채우고 15:31 뒤 새 호가가 오면 안내를 지운다`, async () => {
    const env = setupPhoneBookEnv("15:40:00");
    env.orderBook = EMPTY_BOOK;
    env.quoteDepthPoints = [
      depthPoint("15:29:00", 2),
      { t: kst("15:30:00"), asks: [[BASE + 100, 0]], bids: [[BASE, 0]] },
      depthPoint("15:31:00", 9),
    ];
    mountView(surface.element(false));
    await screen.findByTestId(surface.readyTestId);
    await waitFor(() => expect(surface.quantities()).toContain("1,000"));
    expect(surface.quantities()).toContain("1,200");
    expect(surface.quantities()).not.toContain("4,500");
    expect(screen.getByTestId(surface.noteTestId).textContent).toBe(CLOSING_NOTE);
    expect(env.quoteDepthCalls()).toBe(1);

    await emitBook(env, depthFrame("15:40:05", 3));
    await waitFor(() => expect(surface.quantities()).toContain("1,500"));
    expect(screen.queryByTestId(surface.noteTestId)).toBeNull();
    expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
    if (surface.slotTestId !== null) expect(screen.queryByTestId(surface.slotTestId)).toBeNull();
  });

  test(`${surface.name}: NXT 지원 종목은 15:30 뒤에도 마감 호가를 묻지 않고 안내를 숨긴다`, async () => {
    const env = setupPhoneBookEnv("15:40:00", { nxtEnabled: true });
    env.orderBook = EMPTY_BOOK;
    env.quoteDepthPoints = [depthPoint("15:29:00", 1)];
    mountView(surface.element(true));
    await screen.findByTestId(surface.readyTestId);
    await waitFor(() => expect(env.socket.subsOf("book", CODE).length).toBeGreaterThan(0));
    expect(env.quoteDepthCalls()).toBe(0);
    expect(screen.queryByTestId(surface.noteTestId)).toBeNull();
    expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
    if (surface.slotTestId !== null) expect(screen.queryByTestId(surface.slotTestId)).toBeNull();
  });

  test(`${surface.name}: 15:30 전에는 마감 호가를 묻지 않고 안내를 숨긴다`, async () => {
    const env = setupPhoneBookEnv("15:00:00", { nxtEnabled: false });
    env.quoteDepthPoints = [depthPoint("14:59:00", 1)];
    mountView(surface.element(false));
    await screen.findByTestId(surface.readyTestId);
    await emitBook(env, depthFrame("15:00:01", 1));
    await waitFor(() => expect(surface.quantities()).toContain("500"));
    expect(env.quoteDepthCalls()).toBe(0);
    expect(screen.queryByTestId(surface.noteTestId)).toBeNull();
    expect(screen.queryByText(CLOSING_NOTE)).toBeNull();
    if (surface.slotTestId !== null) expect(screen.queryByTestId(surface.slotTestId)).toBeNull();
  });

  test(`${surface.name}: 화면이 잠시 비활성이 되어도 15:30 마감 잔량과 안내를 잃지 않는다`, async () => {
    const env = setupPhoneBookEnv("15:40:00");
    env.orderBook = EMPTY_BOOK;
    env.quoteDepthPoints = [depthPoint("15:29:00", 2)];
    let setLiveActive!: (active: boolean) => void;
    function Harness() {
      const [liveActive, update] = useState(true);
      setLiveActive = update;
      return surface.element(false, liveActive);
    }
    mountView(<Harness />);
    await screen.findByTestId(surface.readyTestId);
    await waitFor(() => expect(surface.quantities()).toContain("1,000"));
    expect(screen.getByTestId(surface.noteTestId).textContent).toBe(CLOSING_NOTE);

    await act(async () => {
      setLiveActive(false);
    });
    expect(surface.quantities()).toContain("1,000");
    expect(surface.quantities()).toContain("1,200");
    expect(screen.getByTestId(surface.noteTestId).textContent).toBe(CLOSING_NOTE);
  });
}

test("StockBookSection: 복기 실시간 모드에서는 복기 줄과 마감 호가 안내를 함께 보이고 과거 모드에서는 마감 안내를 숨긴다", async () => {
  const env = setupPhoneBookEnv("15:40:00", { bookReplay: true });
  env.orderBook = EMPTY_BOOK;
  env.quoteDepthPoints = [depthPoint("15:29:00", 2)];
  useReplayStore.getState().open(PHONE_SCOPE_KEY, CELL, CODE);
  mountView(
    <StockBookSection cellId={CELL} code={CODE} info={symbolInfoOf(false)} liveActive />,
  );
  await screen.findByTestId("phone-book-ladder");
  await waitFor(() => expect(screen.getByTestId("closing-book-note").textContent).toBe(CLOSING_NOTE));
  expect(screen.getByTestId("replay-strip").getAttribute("data-kind")).toBe("live");
  expect(screen.queryByTestId("closing-book")).toBeNull();

  await act(async () => {
    pointForTest(CODE, barInterval(kst("09:00:00"), "5m"), BASE + 100, CELL);
  });
  await waitFor(() => expect(screen.getByTestId("replay-strip").getAttribute("data-kind")).toBe("past"));
  expect(screen.queryByTestId("closing-book-note")).toBeNull();
  expect(screen.queryByTestId("closing-book")).toBeNull();
});

test("StockBookSection: 10:00:00 정규장에서 실시간 미니 체결을 위해 체결 피드를 구독한다", async () => {
  const env = setupPhoneBookEnv("10:00:00");
  mountView(SURFACES[0]!.element(false));
  await screen.findByTestId("phone-book-ladder");
  await emitBook(env, depthFrame("10:00:00", 1));
  await waitFor(() => expect(portraitTotal("매도")).toBe("900"));
  expect(openTradesSubs(env).length).toBeGreaterThan(0);
});

test("StockBookSection: NXT 미지원 종목은 15:30 이후 KRX 체결이 오면 15:33 전에 체결 대기를 끝낸다", async () => {
  const env = setupPhoneBookEnv("15:30:05", { nxtEnabled: false });
  mountView(SURFACES[0]!.element(false, true));
  await screen.findByTestId("phone-book-ladder");
  await emitBook(env, { ...depthFrame("15:30:05", 1), expected: { price: BASE + 100, qty: 100 } });
  await waitFor(() => expect(expectedHeadLabel()).toContain("체결 대기"));
  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThan(0));

  await emitTrade(env, "15:30:10", "krx");
  await waitFor(() => expect(document.querySelector("button.od-xhead-main")).toBeNull());
});

test("StockBookSection: NXT 지원 통합 호가는 NXT 체결은 무시하고 KRX 체결이 오면 애프터 동시호가로 넘어간다", async () => {
  const env = setupPhoneBookEnv("15:30:05", { nxtEnabled: true });
  mountView(SURFACES[0]!.element(true, true));
  await screen.findByTestId("phone-book-ladder");
  await emitBook(env, { ...depthFrame("15:30:05", 1), expected: { price: BASE + 100, qty: 100 } });
  await waitFor(() => expect(expectedHeadLabel()).toContain("체결 대기"));
  await waitFor(() => expect(env.socket.subsOf("trades", CODE).length).toBeGreaterThan(0));

  await emitTrade(env, "15:30:08", "nxt");
  expect(expectedHeadLabel()).toContain("체결 대기");

  await emitTrade(env, "15:30:10", "krx");
  await waitFor(() => expect(expectedHeadLabel()).toMatch(/애프터 동시호가/));
});

test("StockBookSection: 매도 호가가 비어도 시가·고가·저가 정보 패널을 유지하고 매수 호가가 비어도 체결 모두 단추를 유지한다", async () => {
  const env = setupPhoneBookEnv("10:00:00");
  mountView(
    <StockBookSection
      cellId={CELL}
      code={CODE}
      info={symbolInfoOf(false)}
      liveActive
      daySummary={{
        symbol: CODE,
        venue: "combined",
        price: BASE,
        previousClose: BASE - 500,
        open: BASE - 100,
        high: BASE + 300,
        low: BASE - 200,
        volume: 100_000,
        tradeValueWon: 7_000_000_000,
        t: kst("10:00:00"),
      }}
    />,
  );
  await screen.findByTestId("phone-book-ladder");

  await emitBook(env, {
    t: kst("10:00:01"),
    asks: [],
    bids: [{ price: BASE, qty: 500 }],
    totalAskQty: 0,
    totalBidQty: 500,
    expected: null,
  });
  await waitFor(() => expect(screen.getByTestId("phone-book-total-ask").textContent).toContain("0"));
  expect(screen.getByTestId("phone-book-side-info").textContent).toContain("시가");
  expect(screen.getByTestId("phone-book-all-trades")).toBeTruthy();

  await emitBook(env, {
    t: kst("10:00:02"),
    asks: [{ price: BASE + 100, qty: 400 }],
    bids: [],
    totalAskQty: 400,
    totalBidQty: 0,
    expected: null,
  });
  await waitFor(() => expect(screen.getByTestId("phone-book-total-bid").textContent).toContain("0"));
  expect(screen.getByTestId("phone-book-side-info").textContent).toContain("시가");
  expect(screen.getByTestId("phone-book-all-trades")).toBeTruthy();
  expect(screen.getByTestId("phone-book-mini-trades")).toBeTruthy();
});
