import type { Page } from "@playwright/test";
import type { ExpectedHistoryDay } from "../src/api/generated/ExpectedHistoryDay";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { type Scenario, activateWindow, cell, DEFAULT_LAYOUT_ID, expect, pollSaved } from "./harness";
import { daySummaryOf } from "./fixtures/scenario";
import { CODE as SAMSUNG, FUNDAMENTAL_FIGURES, orderConnected, ordersOn, pinQuote, test, tradingApi } from "./order-window";

const HYNIX = "000660";
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const OPENING_START_STR = "2026-11-09T08:30:00+09:00";
const OPENING_NOW_STR = "2026-11-09T08:35:00+09:00";
const OPENING_NOW_CLOCK = "20261109083500";
const OPENING_START_SEC = Math.floor(Date.parse(OPENING_START_STR) / 1000);
const OPENING_NOW_SEC = Math.floor(Date.parse(OPENING_NOW_STR) / 1000);
const VI_NOW_STR = "2026-11-09T10:01:00+09:00";
const VI_NOW_CLOCK = "20261109100100";
const VI_NOW_SEC = Math.floor(Date.parse(VI_NOW_STR) / 1000);

function snapshotOf(symbol: string, base: number): OrderBook {
  return {
    symbol,
    asks: Array.from({ length: 3 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 10 + i })),
    bids: Array.from({ length: 3 }, (_, i) => ({ price: base - 100 * i, quantity: 20 + i })),
    totalAskQuantity: 100,
    totalBidQuantity: 200,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: "08:35:00",
    expected: null,
  };
}

function liveBook(base: number, t: number, expected: { price: number; qty: number } | null): FeedBook {
  return {
    t,
    asks: [{ price: base + 100, qty: 100 }, { price: base + 200, qty: 80 }],
    bids: [{ price: base, qty: 120 }, { price: base - 100, qty: 90 }],
    totalAskQty: 180,
    totalBidQty: 210,
    expected,
  };
}

function setupSymbolApi(scenario: Scenario, code: string, base: number) {
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, { body: { symbol: code, upperLimit: base + 20_000, lowerLimit: base - 20_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: snapshotOf(code, base) });
  scenario.reply((url) => url.pathname === `/api/symbols/${code}/trades`, { body: { symbol: code, venue: "combined", trades: [], skippedRows: 0 } });
  pinQuote(scenario, code, base, 1000);
  scenario.on((url) => url.pathname === `/api/symbols/${code}/day-summary`, () => {
    const quote = scenario.market.quote(code, "combined");
    return { body: quote ? daySummaryOf({ ...quote, price: base, change: 1000 }) : null };
  });
}

function setupOrderLayout(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { id: "cell-0", link: "a", kind: "chart", symbol: SAMSUNG, venue: "combined", period: "D", chartSettings: SETTINGS },
    { id: "watch", link: "a", kind: "watchlist" },
    { id: "order", link: "a", kind: "order", venue: "krx" },
  ];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  const wl = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    ...wl,
    lists: wl.lists.map((list, idx) => (idx === 0 ? { ...list, symbols: [SAMSUNG, HYNIX] } : list)),
    revision: wl.revision + 1,
  });
}

async function latestBookSub(scenario: Scenario, code: string, afterCount = 0): Promise<string> {
  let sub = "";
  await pollSaved(() => {
    const subs = scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === "book" && m.symbol === code);
    if (subs.length <= afterCount) return "";
    const last = subs[subs.length - 1]!;
    sub = last.type === "subscribe_feed" ? last.sub : "";
    return sub;
  }).not.toBe("");
  return sub;
}

async function switchSymbol(page: Page, code: string) {
  await activateWindow(page, "관심종목");
  await page.getByRole("complementary", { name: "관심종목" }).locator(`li[data-code="${code}"]`).click();
}

test.describe("장전 동시호가 08:30 HTTP 백필 및 새로고침 복원", () => {
  test.use({ clockStart: OPENING_NOW_CLOCK });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("08:35 KRX 장전 동시호가에서 HTTP 백필과 실시간 꼬리가 합쳐지고 새로고침 뒤에도 복원된다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    ordersOn(scenario);
    tradingApi(scenario);
    setupOrderLayout(scenario);
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), venue: "krx" });
    setupSymbolApi(scenario, SAMSUNG, 70_000);
    setupSymbolApi(scenario, HYNIX, 200_000);

    const serverPoints = [
      { t: OPENING_START_SEC + 10, price: 70_200, qty: 1_200 },
      { t: OPENING_START_SEC + 120, price: 70_600, qty: 2_800 },
    ];
    scenario.on(
      (url) => url.pathname === `/api/symbols/${SAMSUNG}/expected-history`,
      (): { body: ExpectedHistoryDay } => ({
        body: {
          symbol: SAMSUNG,
          day: "2026-11-09",
          asOf: OPENING_NOW_SEC,
          sessions: [
            {
              id: `${SAMSUNG}:krx:2026-11-09:opening`,
              symbol: SAMSUNG,
              market: "krx",
              kind: "opening",
              vi: null,
              startedAt: OPENING_START_SEC,
              endedAt: null,
              outcome: null,
              points: [...serverPoints],
            },
          ],
        },
      }),
    );

    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, "호가주문");
    await orderConnected(page);
    await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", SAMSUNG);

    await expect(page.getByTestId("order-auction-top")).toBeVisible();
    await expect(page.getByTestId("order-auction-sparkline").locator("rect.xh-bar")).toHaveCount(2);
    await expect(page.getByTestId("order-auction-expected-latest")).toContainText("70,600");

    const sub1 = await latestBookSub(scenario, SAMSUNG);
    const tailPoint = { t: OPENING_NOW_SEC + 5, price: 71_100, qty: 4_100 };
    serverPoints.push(tailPoint);
    scenario.live.emit({
      type: "feed_book",
      sub: sub1,
      book: liveBook(70_000, tailPoint.t, { price: tailPoint.price, qty: tailPoint.qty }),
    });

    await expect(page.getByTestId("order-auction-sparkline").locator("rect.xh-bar")).toHaveCount(3);
    await expect(page.getByTestId("order-auction-expected-latest")).toContainText("71,100");

    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, "호가주문");
    await orderConnected(page);
    await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", SAMSUNG);
    await expect(page.getByTestId("order-auction-top")).toBeVisible();
    await expect(page.getByTestId("order-auction-sparkline").locator("rect.xh-bar")).toHaveCount(3);
    await expect(page.getByTestId("order-auction-expected-latest")).toContainText("71,100");
  });
});

test.describe("VI 도중 진입 및 종목 전환 복원", () => {
  test.use({ clockStart: VI_NOW_CLOCK });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("VI 도중 진입 시 앞부분이 HTTP로 백필되고 종목 전환 후 돌아오면 부재 중 쌓인 이력이 합쳐진다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    ordersOn(scenario);
    tradingApi(scenario);
    setupOrderLayout(scenario);
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), venue: "krx" });
    setupSymbolApi(scenario, SAMSUNG, 70_000);
    setupSymbolApi(scenario, HYNIX, 200_000);

    const triggeredAt = VI_NOW_SEC - 40;
    const hynixPoints = [
      { t: triggeredAt + 5, price: 220_000, qty: 400 },
      { t: triggeredAt + 20, price: 221_500, qty: 750 },
    ];
    scenario.on(
      (url) => url.pathname === `/api/symbols/${HYNIX}/expected-history`,
      (): { body: ExpectedHistoryDay } => ({
        body: {
          symbol: HYNIX,
          day: "2026-11-09",
          asOf: VI_NOW_SEC,
          sessions: [
            {
              id: `${HYNIX}:krx:2026-11-09:vi:${triggeredAt}`,
              symbol: HYNIX,
              market: "krx",
              kind: "vi",
              vi: { direction: "up", staticOrDynamic: "static", triggerPrice: 220_000, base: 200_000 },
              startedAt: triggeredAt,
              endedAt: null,
              outcome: null,
              points: [...hynixPoints],
            },
          ],
        },
      }),
    );

    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await activateWindow(page, "호가주문");
    await orderConnected(page);
    await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", SAMSUNG);

    scenario.live.emit({
      type: "vi_update",
      state: { symbol: HYNIX, market: "krx", active: true, direction: "up", triggerPrice: 220_000, base: 200_000, triggeredAt, releasedAt: null },
    });

    await switchSymbol(page, HYNIX);
    await activateWindow(page, "호가주문");
    await orderConnected(page);
    await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", HYNIX);

    await expect(page.getByTestId("order-vi-top")).toBeVisible();
    await expect(page.getByTestId("order-vi-sparkline").locator("rect.xh-bar")).toHaveCount(2);
    await expect(page.getByTestId("order-vi-expected-latest")).toContainText("221,500");

    await switchSymbol(page, SAMSUNG);
    await activateWindow(page, "호가주문");
    await orderConnected(page);
    await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", SAMSUNG);
    await expect(page.getByTestId("order-vi-top")).toHaveCount(0);

    hynixPoints.push({ t: triggeredAt + 35, price: 223_000, qty: 1_100 });
    await switchSymbol(page, HYNIX);
    await activateWindow(page, "호가주문");
    await orderConnected(page);
    await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", HYNIX);
    await expect(page.getByTestId("order-vi-top")).toBeVisible();
    await expect(page.getByTestId("order-vi-sparkline").locator("rect.xh-bar")).toHaveCount(3);
    await expect(page.getByTestId("order-vi-expected-latest")).toContainText("223,000");
  });

  test("예상체결 이력이 없는 채로 종료된 VI 패널은 이 날은 자료가 없습니다를 보인다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    ordersOn(scenario);
    tradingApi(scenario);
    setupOrderLayout(scenario);
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), venue: "krx" });
    setupSymbolApi(scenario, SAMSUNG, 70_000);
    setupSymbolApi(scenario, HYNIX, 200_000);

    const triggeredAt = VI_NOW_SEC - 40;
    scenario.on(
      (url) => url.pathname === `/api/symbols/${HYNIX}/expected-history`,
      (): { body: ExpectedHistoryDay } => ({
        body: {
          symbol: HYNIX,
          day: "2026-11-09",
          asOf: VI_NOW_SEC,
          sessions: [],
        },
      }),
    );

    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await switchSymbol(page, HYNIX);
    await activateWindow(page, "호가주문");
    await orderConnected(page);
    await expect(page.getByTestId("order-window")).toHaveAttribute("data-symbol", HYNIX);

    scenario.live.emit({
      type: "vi_update",
      state: { symbol: HYNIX, market: "krx", active: true, direction: "up", triggerPrice: 220_000, base: 200_000, triggeredAt, releasedAt: null },
    });
    await expect(page.getByTestId("order-vi-top")).toBeVisible();

    scenario.live.emit({
      type: "vi_update",
      state: { symbol: HYNIX, market: "krx", active: false, direction: "up", triggerPrice: 220_000, base: 200_000, triggeredAt, releasedAt: VI_NOW_SEC },
    });

    const endedBar = page.getByTestId("order-expected-ended");
    await expect(endedBar).toBeVisible();
    await endedBar.locator("button.od-xhead-main").click();
    await expect(page.locator(".xh-chart-empty")).toHaveText("이 날은 자료가 없습니다");
  });
});
