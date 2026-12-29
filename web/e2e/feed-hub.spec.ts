import type { Page } from "@playwright/test";
import type { ClientMessage } from "../src/api/generated/ClientMessage";
import type { FeedClientMessage } from "../src/api/generated/contract/FeedClientMessage";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { VI_STREAM_SYMBOL } from "../src/feed/frame";
import type { StreamRef } from "../src/feed/protocol";
import { disableSharedWorker, FakeFeedHub, setVisible, showFeedHubMeta } from "./fixtures/feed-hub";
import type { PublicSession } from "./fixtures/public-mode-data";
import { ScreenAccountGuard } from "./fixtures/screen-account";
import { PHONE } from "./phone";
import { type Scenario, activateWindow, cell, DEFAULT_LAYOUT_ID, expect, expectSaved, pickDesktopVenue, test as base, shellAlert, openShellAlert, windowHeader } from "./harness";
import { grabPoint } from "./window-grab";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const CODE = "005930";
const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: CODE };
const BOOK: StreamRef = { channel: "book", venue: "combined", symbol: CODE };
const QUOTE: StreamRef = { channel: "quote", venue: "combined", symbol: CODE };
const PROGRAM: StreamRef = { channel: "program", venue: "combined", symbol: CODE };
const BROKERS: StreamRef = { channel: "brokers", venue: "combined", symbol: CODE };
const AFTER_HOURS: StreamRef = { channel: "after_hours", venue: "combined", symbol: CODE };
const INDEX: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };
const VI: StreamRef = { channel: "vi", venue: "combined", symbol: VI_STREAM_SYMBOL };
const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const at = (clock: string): number => Date.parse(`2026-11-09T${clock}+09:00`);

const test = base.extend<{ hub: FakeFeedHub }>({
  hub: async ({ context }, use) => {
    const hub = await FakeFeedHub.start();
    await showFeedHubMeta(context, hub.url);
    await hub.routeApi(context);
    await use(hub);
    await hub.close();
  },
});

function marketWindows(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
    ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "trades" && w.kind !== "book"),
    { id: "trades", link: null, kind: "trades", symbol: CODE },
    { id: "book", link: null, kind: "book", symbol: CODE },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, () => ({ body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } }));
  const fundamentals = { marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null };
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...fundamentals } });
  const levels = (from: number, step: number, quantity: number) => Array.from({ length: 10 }, (_, i) => ({ price: from + step * i, quantity }));
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { symbol: CODE, asks: levels(71_500, 100, 10), bids: levels(71_400, -100, 20), totalAskQuantity: 1_000, totalBidQuantity: 3_000, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } });
}

async function showTab(page: Page, name: RegExp, testId: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, name);
  await expect(page.getByTestId(testId)).toBeVisible();
}

const subscribes = (hub: FakeFeedHub, stream: StreamRef) => hub.messages().filter((m): m is Extract<FeedClientMessage, { type: "subscribe" }> => m.type === "subscribe" && m.channel === stream.channel && m.venue === stream.venue && m.symbol === stream.symbol);
const unsubscribes = (hub: FakeFeedHub, stream: StreamRef) => hub.messages().filter((m) => m.type === "unsubscribe" && m.channel === stream.channel && m.symbol === stream.symbol);
const legacyMarketFeeds = (scenario: Scenario) => scenario.live.messages.filter((m: ClientMessage) => m.type === "subscribe_feed" && (m.kind === "trades" || m.kind === "book"));
const rows = (page: Page) => page.getByTestId("trade-row");

test("탭 두 개가 시세 허브 WSS 하나를 나누고, 두 탭의 체결 창이 허브 체결을 그린다", async ({ page, context, scenario, hub }) => {
  marketWindows(scenario);
  await showTab(page, /^체결/, "trades-window");
  await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
  expect(hub.bindings).toHaveLength(1);
  expect(hub.issued).toHaveLength(1);

  const second = await context.newPage();
  await showTab(second, /^체결/, "trades-window");
  await expect.poll(() => hub.connections.length).toBe(1);
  expect(subscribes(hub, TRADES)).toHaveLength(1);
  expect(hub.issued).toHaveLength(1);

  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:04"), price: 71_400, quantity: 5, side: "sell", venue: "unknown", strengthCenti: 11_234 }] });
  for (const tab of [page, second]) {
    await expect(rows(tab).first()).toContainText("71,400");
    await expect(rows(tab).first()).toContainText("10:00:04");
    await expect(tab.getByTestId("trade-strength")).toHaveText("112.34%");
  }
  expect(legacyMarketFeeds(scenario)).toEqual([]);
  expect(hub.open()).toHaveLength(1);
});

test("늦게 온 호가는 몇 초 늦었는지 호가 창에 보이고, 이어받은 첫 호가는 늦었다고 하지 않는다", async ({ page, scenario, hub }) => {
  marketWindows(scenario);
  await showTab(page, /^10호가/, "book-window");
  await expect.poll(() => subscribes(hub, BOOK).length).toBe(1);
  const book = (atMs: number, totalAskQuantity: number) =>
    hub.push(BOOK, { channel: "book", data: { atMs, asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity, totalBidQuantity: 8_765, expected: null } });

  book(at("09:58:00"), 4_000);
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,000");
  await expect(page.getByTestId("quote-late")).toHaveCount(0);
  book(at("09:59:50"), 4_100);
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,100");
  await expect(page.getByTestId("quote-late")).toHaveText(/^호가 \d+초 늦음$/);
  book(at("10:05:00"), 4_200);
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,200");
  await expect(page.getByTestId("quote-late")).toHaveCount(0);
});

test("호가 창이 허브 호가를 그린다", async ({ page, scenario, hub }) => {
  marketWindows(scenario);
  const fundamentals = { marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null };
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...fundamentals } });
  const levels = (from: number, step: number, quantity: number) => Array.from({ length: 10 }, (_, i) => ({ price: from + step * i, quantity }));
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: { symbol: CODE, asks: levels(71_500, 100, 10), bids: levels(71_400, -100, 20), totalAskQuantity: 1_000, totalBidQuantity: 3_000, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } });
  await showTab(page, /^10호가/, "book-window");
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");
  await expect.poll(() => subscribes(hub, BOOK).length).toBe(1);
  hub.push(BOOK, { channel: "book", data: { atMs: at("10:00:05"), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: 4_321, totalBidQuantity: 8_765, expected: null } });
  await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:05"), price: 71_400, quantity: 5, side: "buy", venue: "krx", strengthCenti: 10_850, sameTimeRatioCenti: 9_395 }] });
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,321");
  await expect(page.getByTestId("book-total-bid")).toHaveText("8,765");
  await expect(page.getByTestId("ladder-strength")).toContainText("108.50%");
  const bookHead = windowHeader(page, "10호가");
  const grab = await grabPoint(bookHead);
  await page.mouse.dblclick(grab.x, grab.y);
  await expect(page.getByRole("button", { name: "10호가 원래 크기로" })).toHaveAttribute("aria-pressed", "true");
  const infoCard = page.getByTestId("ladder-info-card");
  await infoCard.getByText("거래량").click();
  await expect(infoCard.getByText("동시간비")).toBeVisible();
  await expect(infoCard.getByText("93.95%")).toBeVisible();
  expect(legacyMarketFeeds(scenario)).toEqual([]);
});

test("KRX·NXT 호가 창도 허브의 거래소별 호가를 그린다", async ({ page, scenario, hub }) => {
  marketWindows(scenario);
  scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
  await showTab(page, /^10호가/, "book-window");
  const book = page.getByTestId("book-window");
  for (const step of [{ label: "KRX", venue: "krx", ask: 4_321 }, { label: "NXT", venue: "nxt", ask: 1_234 }] as const) {
    await pickDesktopVenue(page, step.label);
    const stream: StreamRef = { channel: "book", venue: step.venue, symbol: CODE };
    await expect.poll(() => subscribes(hub, stream).length).toBe(1);
    for (const [second, ask] of [["05", step.ask], ["06", step.ask + 111]] as const) {
      hub.push(stream, { channel: "book", data: { atMs: at(`10:00:${second}`), asks: [{ price: 71_500, quantity: 321 }], bids: [{ price: 71_400, quantity: 654 }], totalAskQuantity: ask, totalBidQuantity: 8_765, expected: null } });
      await expect(book.getByTestId("book-total-ask")).toHaveText(ask.toLocaleString("en-US"));
    }
  }
});

test("가려진 창의 호가 구독은 내려가고 돌아오면 마지막 순번부터 이어 받으며 체결 구독은 유지된다", async ({ page, context, scenario, hub }) => {
  marketWindows(scenario);
  await showTab(page, /^10호가/, "book-window");
  const second = await context.newPage();
  await showTab(second, /^10호가/, "book-window");
  await expect.poll(() => subscribes(hub, BOOK).length).toBe(1);
  await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
  hub.push(BOOK, { channel: "book", data: { atMs: at("10:00:04"), asks: [{ price: 71_500, quantity: 100 }], bids: [{ price: 71_400, quantity: 200 }], totalAskQuantity: 4_100, totalBidQuantity: 8_100, expected: null } });
  await expect(second.getByTestId("book-total-ask")).toHaveText("4,100");

  await setVisible(second, false);
  hub.push(BOOK, { channel: "book", data: { atMs: at("10:00:05"), asks: [{ price: 71_500, quantity: 100 }], bids: [{ price: 71_400, quantity: 200 }], totalAskQuantity: 4_200, totalBidQuantity: 8_200, expected: null } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,200");
  expect(unsubscribes(hub, BOOK)).toHaveLength(0);
  expect(unsubscribes(hub, TRADES)).toHaveLength(0);
  await setVisible(page, false);
  await expect.poll(() => unsubscribes(hub, BOOK).length).toBe(1);
  expect(unsubscribes(hub, TRADES)).toHaveLength(0);

  hub.push(BOOK, { channel: "book", data: { atMs: at("10:00:06"), asks: [{ price: 71_500, quantity: 100 }], bids: [{ price: 71_400, quantity: 200 }], totalAskQuantity: 4_300, totalBidQuantity: 8_300, expected: null } });
  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:06"), price: 71_600, quantity: 7, side: "buy", venue: "krx", strengthCenti: 10_950 }] });
  await setVisible(page, true);
  await expect.poll(() => subscribes(hub, BOOK).at(-1)).toEqual({ type: "subscribe", ...BOOK, resumeAfter: 2, resumeEpoch: hub.epoch });
  expect(subscribes(hub, TRADES)).toHaveLength(1);
  expect(hub.connections).toHaveLength(1);
  await expect(page.getByTestId("book-total-ask")).toHaveText("4,300");
  await expect(page.getByTestId("ladder-strength")).toContainText("109.50%");
});

test("분 차트의 봉 갱신은 허브 분봉으로 받고 기존 소켓에는 봉 구독을 보내지 않는다", async ({ page, scenario, hub }) => {
  const BARS: StreamRef = { channel: "bars", venue: "combined", symbol: CODE };
  const t = (clock: string) => at(clock) / 1000;
  const history = Array.from({ length: 6 }, (_, i) => ({ t: t(`09:${String(i * 5).padStart(2, "0")}:00`), o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 100 }));
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "5m", { body: { symbol: CODE, venue: "combined", period: "5m", bars: history, current: null, nextBefore: null, seq: 500 } });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [{ id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "5m", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const chart = cell(page).locator("[data-bar-count]");
  await expect(chart).toHaveAttribute("data-bar-count", String(history.length));
  await expect.poll(() => subscribes(hub, BARS).length).toBe(1);

  const minute = (clock: string, open: number, close: number, volume: number) => ({ startMs: at(clock), open, high: Math.max(open, close), low: Math.min(open, close), close, volume });
  hub.push(BARS, { channel: "bars", data: { coveredFromMs: at("09:29:30"), bars: [minute("09:30:00", 70_100, 70_300, 7), minute("09:31:00", 70_300, 70_400, 3)] } });
  await expect(chart).toHaveAttribute("data-last-bar-t", String(t("09:30:00")));
  await expect(chart).toHaveAttribute("data-last-close", "70400");
  hub.push(BARS, { channel: "bars", data: { coveredFromMs: at("09:29:30"), bars: [minute("09:35:00", 70_400, 70_600, 2)] } });
  await expect(chart).toHaveAttribute("data-last-bar-t", String(t("09:35:00")));
  await expect(chart).toHaveAttribute("data-last-close", "70600");
  await expect(chart).toHaveAttribute("data-bar-count", String(history.length + 2));
  expect(scenario.live.subscriptions().filter((s) => s.symbol === CODE && s.period === "5m")).toEqual([]);
});

test.describe("일봉 이상", () => {
  test.use({ clockStart: "20261109093200" });

  test("일 차트의 봉 갱신은 REST 진행 중 봉에 허브 분봉을 더해 받고 기존 소켓에는 봉 구독을 보내지 않는다", async ({ page, scenario, hub }) => {
    const BARS: StreamRef = { channel: "bars", venue: "combined", symbol: CODE };
    const day = (date: string) => Date.parse(`${date}T00:00:00+09:00`) / 1000;
    const history = ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"].map((date) => ({ t: day(date), o: 70_000, h: 70_500, l: 69_500, c: 70_000, v: 1_000 }));
    const current = { t: day("2026-11-09"), o: 70_000, h: 70_300, l: 69_800, c: 70_100, v: 500 };
    scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "D", { body: { symbol: CODE, venue: "combined", period: "D", bars: history, current, nextBefore: null, seq: null } });
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [{ id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    await page.clock.install({ time: scenario.now });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const chart = cell(page).locator("[data-bar-count]");
    await expect(chart).toHaveAttribute("data-bar-count", String(history.length + 1));
    await expect.poll(() => subscribes(hub, BARS).length).toBe(1);
    const seedRequests = () => scenario.requests.map((request) => new URL(request.url())).filter((url) => url.pathname === "/api/bars" && url.searchParams.get("limit") === "1").length;
    expect(seedRequests()).toBe(0);

    const minute = (clock: string, open: number, close: number, volume: number) => ({ startMs: at(clock), open, high: Math.max(open, close), low: Math.min(open, close), close, volume });
    hub.push(BARS, { channel: "bars", data: { coveredFromMs: at("09:29:30"), bars: [minute("09:31:00", 70_100, 70_200, 3), minute("09:32:00", 70_200, 70_900, 4)] } });
    await expect.poll(seedRequests).toBe(1);
    await expect(chart).toHaveAttribute("data-last-close", "70900");
    await expect(chart).toHaveAttribute("data-last-volume", "504");
    await expect(chart).toHaveAttribute("data-last-bar-t", String(current.t));
    await expect(chart).toHaveAttribute("data-bar-count", String(history.length + 1));
    expect(scenario.live.subscriptions().filter((s) => s.symbol === CODE && s.period === "D")).toEqual([]);
  });
});

test.describe("확장 실시간 채널", () => {
  test.use({ clockStart: "20261109100000" });

  test("프로그램 창이 허브 프로그램 체결을 그리고 기존 소켓에는 구독을 보내지 않는다", async ({ page, scenario, hub }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
      ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "program"),
      { id: "program", link: null, kind: "program", symbol: CODE },
    ];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-trades`, { body: { symbol: CODE, date: "2026-11-09", points: [], truncated: false } });
    await showTab(page, /^프로그램/, "program-window");
    await expect.poll(() => subscribes(hub, PROGRAM).length).toBe(1);

    hub.push(PROGRAM, {
      channel: "program",
      data: [
        { atMs: at("10:00:05"), price: 71_500, sellQty: 100, sellAmountMw: 7, buyQty: 450, buyAmountMw: 32, netQty: 350, netQtyChange: 350, netAmountMw: 25, netAmountChangeMw: 25 },
      ],
    });
    const program = page.getByTestId("program-window");
    await expect(program.getByTestId("program-net-qty")).toHaveText("+350");
    await expect(program.getByTestId("program-row").first()).toContainText("10:00:05");
    expect(scenario.live.messages.filter((m: ClientMessage) => m.type === "subscribe_feed" && m.kind === "program")).toEqual([]);
  });

  test("거래원 창이 허브 거래원 스냅샷을 그리고 기존 소켓에는 구독을 보내지 않는다", async ({ page, scenario, hub }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
      ...layout.windows.filter((w) => w.kind !== "chart" && w.kind !== "brokers"),
      { id: "brokers", link: null, kind: "brokers", symbol: CODE },
    ];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/brokers`, { body: { symbol: CODE, date: "2026-11-09", source: "none", cursor: "", reset: false, snapshots: [], gaps: [] } });
    await showTab(page, /^거래원/, "brokers-window");
    await expect.poll(() => subscribes(hub, BROKERS).length).toBe(1);

    hub.push(BROKERS, {
      channel: "brokers",
      data: {
        atMs: at("10:00:05"),
        sells: [{ code: "001", name: "한국투자", cumulativeQty: 1_200, changeQty: 300 }],
        buys: [{ code: "002", name: "키움증권", cumulativeQty: 2_500, changeQty: 500 }],
        foreignNet: 400,
        foreignChange: 100,
      },
    });
    const brokers = page.getByTestId("brokers-window");
    await expect(brokers.getByTestId("broker-card")).toHaveCount(2);
    await expect(brokers).toContainText("키움증권");
    await expect(brokers).toContainText("한국투자");
    expect(scenario.live.messages.filter((m: ClientMessage) => m.type === "subscribe_feed" && m.kind === "brokers")).toEqual([]);
  });

  test.describe("장외 시간외 잔량", () => {
    test.use({ clockStart: "20261109154500" });

    test("호가 창이 허브 시간외 잔량 프레임을 반영한다", async ({ page, scenario, hub }) => {
      const state = scenario.documents.uiState();
      scenario.documents.saveUiState({ ...state, venue: "krx", revision: state.revision + 1 });
      marketWindows(scenario);
      await page.clock.setFixedTime(new Date(scenario.now));
      await showTab(page, /^10호가/, "book-window");
      await expect.poll(() => subscribes(hub, { channel: "book", venue: "krx", symbol: CODE }).length).toBe(1);
      await expect.poll(() => subscribes(hub, AFTER_HOURS).length).toBe(1);

      hub.push(AFTER_HOURS, { channel: "after_hours", data: { atMs: at("15:45:00"), totalAsk: 12_340, totalBid: 56_780 } });
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("data-source", "after-hours");
      await expect(page.getByTestId("book-total-ask")).toContainText("12,340");
      await expect(page.getByTestId("book-total-bid")).toHaveAttribute("data-source", "after-hours");
      await expect(page.getByTestId("book-total-bid")).toContainText("56,780");
    });

    test("허브로 새 잔량이 오면 조회 없이 값이 바뀌고 가운데 글자를 누르면 정규 총잔량이 된다", async ({ page, scenario, hub }) => {
      const state = scenario.documents.uiState();
      scenario.documents.saveUiState({ ...state, venue: "krx", revision: state.revision + 1 });
      marketWindows(scenario);
      await page.clock.setFixedTime(new Date(scenario.now));
      await showTab(page, /^10호가/, "book-window");
      await expect.poll(() => subscribes(hub, AFTER_HOURS).length).toBe(1);
      const askedAfterHours = () => scenario.requests.filter((request) => new URL(request.url()).pathname.endsWith("/after-hours")).length;

      hub.push(AFTER_HOURS, { channel: "after_hours", data: { atMs: at("15:45:00"), totalAsk: 12_340, totalBid: 56_780 } });
      await expect(page.getByTestId("book-total-ask")).toHaveText("12,340");
      const asked = askedAfterHours();
      hub.push(AFTER_HOURS, { channel: "after_hours", data: { atMs: at("15:46:00"), totalAsk: 0, totalBid: 56_700 } });
      await expect(page.getByTestId("book-total-ask")).toHaveText("0");
      await expect(page.getByTestId("book-total-bid")).toHaveText("56,700");
      expect(askedAfterHours()).toBe(asked);

      await page.getByTestId("footer-clock").click();
      await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");
      await expect(page.getByTestId("book-total-bid")).toHaveText("3,000");
    });
  });

  test("공개 모드에서 허브 VI와 지수 시세가 관심종목에 실시간 반영된다", async ({ page, scenario, hub }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE, "IDX:001"] }] });
    scenario.on((url) => url.pathname === "/api/quotes", (request) => {
      const requested = (new URL(request.url()).searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      const quotes = requested.map((symbol) =>
        symbol === "IDX:001"
          ? { symbol, price: 2_500, change: 10, changeRate: 0.4, volume: 100_000, t: at("09:59:50") / 1000, source: "polled", venue: null }
          : { symbol, price: 70_000, change: 500, changeRate: 0.72, volume: 1_000_000, t: at("09:59:50") / 1000, source: "polled", venue: "combined" },
      );
      return { body: quotes };
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    const watch = page.getByRole("complementary", { name: "관심종목" });
    const stockRow = watch.locator(`li[data-code="${CODE}"]`);
    const indexRow = watch.locator('li[data-code="IDX:001"]');
    await expect(stockRow).toBeVisible();
    await expect(indexRow).toContainText("2,500.00");
    await expect.poll(() => subscribes(hub, VI).length).toBe(1);
    await expect.poll(() => subscribes(hub, INDEX).length).toBe(1);

    hub.push(VI, {
      channel: "vi",
      data: {
        reset: true,
        rows: [{ code: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAtMs: at("10:00:01"), releasedAtMs: null }],
      },
    });
    await expect(stockRow.getByTestId("watch-vi")).toBeVisible();

    hub.push(VI, {
      channel: "vi",
      data: {
        reset: false,
        rows: [{ code: CODE, market: "krx", active: false, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAtMs: at("10:00:01"), releasedAtMs: at("10:02:01") }],
      },
    });
    await expect(stockRow.getByTestId("watch-vi")).toHaveCount(0);

    hub.push(INDEX, { channel: "index", data: { atMs: at("10:00:05"), levelCenti: 254_321, changeCenti: -1_234, cumulativeVolume: 456_789 } });
    await expect(indexRow).toContainText("2,543.21");
    expect(scenario.live.opened).toBe(0);
  });

  test("공개 모드에서 키 없는 사용자의 지수 분봉은 종가와 거래량이 허브 지수 값으로 바로 바뀐다", async ({ page, scenario, hub }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    const t = (clock: string) => at(clock) / 1000;
    const bar = (clock: string) => ({ t: t(clock), o: 2_500, h: 2_501, l: 2_499, c: 2_500, v: 100 });
    scenario.on((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "IDX:001", () => ({ body: { symbol: "IDX:001", venue: null, period: "1m", bars: [bar("09:58:00"), bar("09:59:00")], current: bar("10:00:00"), nextBefore: null, seq: null } }));
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [{ id: "cell-0", link: null, kind: "chart", symbol: "IDX:001", venue: "combined", period: "1m", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    const chart = cell(page).locator("[data-bar-count]");
    await expect(chart).toHaveAttribute("data-bar-count", "3");
    await expect.poll(() => subscribes(hub, INDEX).length).toBe(1);

    const push = (clock: string, levelCenti: number, cumulativeVolume: number) => hub.push(INDEX, { channel: "index", data: { atMs: at(clock), levelCenti, changeCenti: 1_000, cumulativeVolume } });
    push("10:00:40", 250_321, 456_789);
    await expect(chart).toHaveAttribute("data-last-close", "2503.21");
    await expect(chart).toHaveAttribute("data-last-volume", "100");
    await expect(chart).toHaveAttribute("data-last-bar-t", String(t("10:00:00")));
    push("10:00:55", 250_380, 456_824);
    await expect(chart).toHaveAttribute("data-last-close", "2503.8");
    await expect(chart).toHaveAttribute("data-last-volume", "135");
    push("10:01:00", 250_455, 456_831);
    await expect(chart).toHaveAttribute("data-last-close", "2504.55");
    await expect(chart).toHaveAttribute("data-last-volume", "7");
    await expect(chart).toHaveAttribute("data-last-bar-t", String(t("10:01:00")));
    await expect(chart).toHaveAttribute("data-bar-count", "4");
    expect(scenario.live.opened).toBe(0);
  });

  for (const { label, venue } of [{ label: "KRX", venue: "krx" }, { label: "NXT", venue: "nxt" }] as const) {
    test(`공개 모드에서 키 없는 사용자의 ${label} 분봉은 허브의 거래소별 분봉으로 바로 바뀌고 주기 조회를 하지 않는다`, async ({ page, scenario, hub }) => {
      scenario.publicMode.enable(PUBLIC_SESSION);
      scenario.reply(`/api/symbols/${CODE}`, { body: { code: CODE, name: "삼성전자", kind: "common", market: "kospi", nxtEnabled: true } });
      const t = (clock: string) => at(clock) / 1000;
      const history = Array.from({ length: 5 }, (_, i) => ({ t: t(`09:5${i}:00`), o: 70_000, h: 70_200, l: 69_900, c: 70_100, v: 100 }));
      scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("period") === "1m", { body: { symbol: CODE, venue, period: "1m", bars: history, current: null, nextBefore: null, seq: null } });
      const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
      const windows: LayoutWindow[] = [{ id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "1m", chartSettings: SETTINGS }, ...layout.windows.filter((w) => w.kind !== "chart")];
      scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
      const polls: string[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/bars" && url.searchParams.get("limit") === "2") polls.push(url.search);
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/chart");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await pickDesktopVenue(page, label);
      const stream: StreamRef = { channel: "bars", venue, symbol: CODE };
      await expect.poll(() => subscribes(hub, stream).length).toBe(1);
      const chart = cell(page).locator("[data-bar-count]");
      const minute = (clock: string, open: number, close: number, volume: number) => ({ startMs: at(clock), open, high: Math.max(open, close), low: Math.min(open, close), close, volume });
      hub.push(stream, { channel: "bars", data: { coveredFromMs: at("09:59:30"), bars: [minute("10:00:00", 70_100, 70_300, 7)] } });
      await expect(chart).toHaveAttribute("data-last-close", "70300");
      await expect(chart).toHaveAttribute("data-last-volume", "7");
      hub.push(stream, { channel: "bars", data: { coveredFromMs: at("09:59:30"), bars: [minute("10:01:00", 70_300, 70_600, 2)] } });
      await expect(chart).toHaveAttribute("data-last-bar-t", String(t("10:01:00")));
      await expect(chart).toHaveAttribute("data-last-close", "70600");
      expect(polls).toEqual([]);
    });
  }

  test("공개 모드에서 키 없는 사용자의 10호가창 당일 요약은 허브 quote로 바로 바뀌고 조회는 처음 한 번뿐이다", async ({ page, scenario, hub }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    marketWindows(scenario);
    await showTab(page, /^10호가/, "book-window");
    const info = (label: string) => page.getByTestId("ladder-info").and(page.locator(`[data-label="${label}"]`)).locator("b");
    await expect(info("거래량")).toHaveText("123만");
    await expect.poll(() => subscribes(hub, QUOTE).length).toBe(1);
    const asked = () => scenario.requests.filter((request) => new URL(request.url()).pathname === `/api/symbols/${CODE}/day-summary`).length;
    const before = asked();
    hub.push(QUOTE, { channel: "quote", data: { atMs: at("10:00:05"), price: 72_500, previousClose: 70_000, open: 70_300, high: 72_700, low: 69_800, volume: 4_560_000, tradedWon: 320_000_000_000 } });
    await expect(info("시가")).toHaveText("70,300");
    await expect(info("고가")).toHaveText("72,700");
    await expect(info("저가")).toHaveText("69,800");
    await expect(info("거래량")).toHaveText("456만");
    await expect(info("거래대금")).toHaveText("3,200억");
    expect(asked()).toBe(before);
  });

  test("공개 모드에서 키 없는 사용자의 주식 관심종목은 허브 quote 채널로 갱신되고 /api/quotes는 처음 한 번만 부른다", async ({ page, scenario, hub }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "L", name: "기본", symbols: [CODE] }] });
    scenario.on((url) => url.pathname === "/api/quotes", () => ({
      body: [{ symbol: CODE, price: 70_000, change: 500, changeRate: 0.72, volume: 1_000_000, t: at("09:59:50") / 1000, source: "polled", venue: "combined" }],
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    const watch = page.getByRole("complementary", { name: "관심종목" });
    const stockRow = watch.locator(`li[data-code="${CODE}"]`);
    await expect(stockRow).toContainText("70,000");
    await expect.poll(() => subscribes(hub, QUOTE).length).toBe(1);

    hub.push(QUOTE, {
      channel: "quote",
      data: {
        atMs: at("10:00:05"),
        price: 72_500,
        previousClose: 70_000,
        open: 70_100,
        high: 72_600,
        low: 70_000,
        volume: 1_500_000,
        tradedWon: 108_750_000_000,
      },
    });
    await expect(stockRow).toContainText("72,500");
    const asked = scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === "/api/quotes");
    expect(asked.filter((url) => url.searchParams.get("symbols")!.split(",").includes(CODE))).toHaveLength(1);
    expect(scenario.live.opened).toBe(0);
  });

  test("허브가 4029 connection_limit으로 닫으면 빠른 재접속을 멈추고 1~2분 사이에 재시도한다", async ({ page, context, scenario, hub }) => {
    await disableSharedWorker(context);
    hub.rejectConnectionLimit = true;
    marketWindows(scenario);
    await page.clock.install({ time: scenario.now });
    await showTab(page, /^체결/, "trades-window");

    await expect.poll(() => hub.connections.length).toBe(1);
    await page.clock.runFor(16_000);
    await expect(shellAlert(page)).toHaveText("실시간 멈춤");
    const panel = await openShellAlert(page);
    await expect(panel).toContainText("동시 연결 상한을 넘었습니다");
    await page.keyboard.press("Escape");

    await page.clock.runFor(43_000);
    expect(hub.connections).toHaveLength(1);

    hub.rejectConnectionLimit = false;
    await expect
      .poll(
        async () => {
          await page.clock.runFor(1_000);
          return hub.connections.length;
        },
        { intervals: [50], timeout: 30_000 },
      )
      .toBe(2);
    await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
    await expect(shellAlert(page)).toHaveCount(0);

    hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:01:05"), price: 72_300, quantity: 9, side: "buy", venue: "unknown" }] });
    await expect(rows(page).first()).toContainText("72,300");
  });

  test("공개 모드 로그아웃 화면에서는 허브 연결과 입장권 발급을 시도하지 않는다", async ({ page, scenario, hub }) => {
    scenario.publicMode.enable(null);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("logged-in-home")).toBeVisible();
    await expect(page.locator("[data-section='river']")).toBeVisible();
    expect(scenario.requests.filter((r) => new URL(r.url()).pathname === "/v1/tickets")).toHaveLength(0);
    expect(hub.connections).toHaveLength(0);
    expect(hub.bindings).toHaveLength(0);
    expect(hub.issued).toHaveLength(0);
  });

  test("원천 멈춤, 이어지지 않는 스냅샷, 소켓 끊김이 있어도 체결과 프로그램 창은 끊김을 표시하지 않는다", async ({ page, scenario, hub }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "trades", link: null, kind: "trades", symbol: CODE },
      { id: "program", link: null, kind: "program", symbol: CODE },
    ];
    const desktop = {
      kind: "split" as const,
      dir: "row" as const,
      ratio: 0.34,
      first: { kind: "group" as const, id: "g-chart", tabs: ["cell-0"], active: "cell-0" },
      second: {
        kind: "split" as const,
        dir: "row" as const,
        ratio: 0.5,
        first: { kind: "group" as const, id: "g-trades", tabs: ["trades"], active: "trades" },
        second: { kind: "group" as const, id: "g-program", tabs: ["program"], active: "program" },
      },
    };
    scenario.documents.saveLayout({ ...layout, windows, placement: { desktop }, revision: layout.revision + 1 });
    scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, () => ({ body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } }));
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/program-trades`, { body: { symbol: CODE, date: "2026-11-09", points: [], truncated: false } });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.getByTestId("trades-window")).toBeVisible();
    await expect(page.getByTestId("program-window")).toBeVisible();
    await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
    await expect.poll(() => subscribes(hub, PROGRAM).length).toBe(1);

    const pushBoth = (clock: string, price: number, netQty: number, netQtyChange: number) => {
      hub.push(TRADES, { channel: "trades", data: [{ atMs: at(clock), price, quantity: 5, side: "buy", venue: "krx" }] });
      hub.push(PROGRAM, {
        channel: "program",
        data: [{ atMs: at(clock), price, sellQty: 100, sellAmountMw: 7, buyQty: 100 + netQty, buyAmountMw: 10, netQty, netQtyChange, netAmountMw: 3, netAmountChangeMw: 1 }],
      });
    };

    pushBoth("10:00:05", 71_000, 100, 100);
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByTestId("program-row")).toHaveCount(1);

    const expectOnlyRows = async (count: number) => {
      await expect(rows(page)).toHaveCount(count);
      await expect(page.getByTestId("program-row")).toHaveCount(count);
      await expect(page.getByTestId("trade-gap")).toHaveCount(0);
      await expect(page.getByTestId("program-gap")).toHaveCount(0);
    };

    for (const state of ["interrupted", "restored"] as const) {
      hub.sendSource(TRADES, state);
      hub.sendSource(PROGRAM, state);
    }
    pushBoth("10:00:10", 71_100, 150, 50);
    await expectOnlyRows(2);

    hub.pushSnapshot(TRADES, { channel: "trades", data: [{ atMs: at("10:00:15"), price: 71_150, quantity: 5, side: "buy", venue: "krx" }] });
    hub.pushSnapshot(PROGRAM, {
      channel: "program",
      data: [{ atMs: at("10:00:15"), price: 71_150, sellQty: 100, sellAmountMw: 7, buyQty: 270, buyAmountMw: 11, netQty: 170, netQtyChange: 20, netAmountMw: 4, netAmountChangeMw: 1 }],
    });
    pushBoth("10:00:20", 71_200, 220, 50);
    await expectOnlyRows(3);

    for (const connection of hub.open()) connection.close(1006, "");
    await expect.poll(() => subscribes(hub, TRADES).length).toBe(2);
    await expect.poll(() => subscribes(hub, PROGRAM).length).toBe(2);
    pushBoth("10:00:25", 71_250, 270, 50);
    await expectOnlyRows(4);
  });
});

test.describe("공개 모드 전역 실시간 상태", () => {
  test.use({ ...PHONE, clockStart: "20261109100000" });

  test("허브가 끊기면 휴대폰 홈 화면에 실시간 아님이 보이고 다시 이어지면 사라진다", async ({ page, context, scenario, hub }) => {
    scenario.publicMode.enable(PUBLIC_SESSION);
    const notice = page.getByTestId("phone-site-header").getByTestId("home-connection-badge");
    await page.goto("/?tab=home");
    await expect(notice).toBeVisible();
    await expect.poll(() => hub.open().length).toBe(1);
    await expect(notice).not.toContainText("실시간 아님");

    const tickets = /\/v1\/tickets$/;
    await context.route(tickets, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ code: "unavailable", message: "" }) }));
    for (const connection of hub.open()) connection.close(1001, "");
    await expect(notice).toContainText("실시간 아님");

    await context.unroute(tickets);
    await expect.poll(() => hub.open().length, { timeout: 20_000 }).toBe(1);
    await expect(notice).not.toContainText("실시간 아님");
  });
});

test("다른 탭에서 계정이 바뀐 뒤 끊긴 실시간을 다시 이을 때 새 계정으로 입장권을 받지 않고 탭이 다시 열려 알린다", async ({ page, context, scenario, hub }) => {
  scenario.publicMode.enable({ ...PUBLIC_SESSION, account: "AAAAAAAAAAAAAAAAAAAAAA" });
  const guard = await ScreenAccountGuard.install(context, scenario);
  marketWindows(scenario);
  await showTab(page, /^체결/, "trades-window");
  await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);
  await expectSaved(page);

  scenario.publicMode.enable({ ...PUBLIC_SESSION, account: "BBBBBBBBBBBBBBBBBBBBBB" });
  hub.open()[0]!.close();
  await expect.poll(() => guard.refusedPaths()).toContain("/v1/tickets");

  await expect(shellAlert(page).filter({ hasText: "계정 바뀜" })).toBeVisible();
  await expect(await openShellAlert(page)).toContainText("다른 계정으로 로그인했습니다");
  await expect.poll(() => hub.open().length).toBe(1);
  expect(guard.acceptedFromOtherScreens()).toEqual([]);
});

test("먼저 연 탭과 다른 계정으로 연 탭은 자기 계정의 입장권으로 따로 연결하고, 같은 계정의 탭은 그 연결을 나눈다", async ({ page, context, scenario, hub }) => {
  const [alice, bob] = ["AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB"];
  scenario.publicMode.enable({ ...PUBLIC_SESSION, account: alice });
  const guard = await ScreenAccountGuard.install(context, scenario);
  const ticketAccounts = () => guard.accepted.filter((entry) => entry.path === "/v1/tickets").map((entry) => entry.screen);
  marketWindows(scenario);
  await showTab(page, /^체결/, "trades-window");
  await expect.poll(() => subscribes(hub, TRADES).length).toBe(1);

  scenario.publicMode.enable({ ...PUBLIC_SESSION, account: bob });
  marketWindows(scenario);
  const second = await context.newPage();
  await showTab(second, /^체결/, "trades-window");
  await expect.poll(() => hub.connections.map((connection) => connection.received.some((m) => m.type === "subscribe" && m.channel === TRADES.channel && m.symbol === TRADES.symbol))).toEqual([true, true]);
  expect(hub.connections.map((connection) => connection.ticket)).toEqual(hub.issued);
  expect([...new Set(ticketAccounts())]).toEqual([alice, bob]);
  expect(guard.acceptedFromOtherScreens()).toEqual([]);

  const third = await context.newPage();
  await showTab(third, /^체결/, "trades-window");
  hub.push(TRADES, { channel: "trades", data: [{ atMs: at("10:00:04"), price: 71_400, quantity: 5, side: "sell", venue: "unknown", strengthCenti: 11_234 }] });
  for (const tab of [second, third]) await expect(rows(tab).first()).toContainText("71,400");
  expect(hub.connections).toHaveLength(2);
});
