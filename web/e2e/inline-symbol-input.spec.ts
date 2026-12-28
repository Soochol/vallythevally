import type { Locator, Page } from "@playwright/test";
import type { FeedBrokers } from "../src/api/generated/FeedBrokers";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { PreMarketDaySeries } from "../src/api/generated/PreMarketDaySeries";
import type { ProgramTradePoint } from "../src/api/generated/ProgramTradePoint";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { cell, DEFAULT_LAYOUT_ID, expect, expectMenuOpened, pollSaved, type Scenario } from "./harness";
import { chartHead } from "./chart-head";
import { headSymbol } from "./window-grab";
import { FUNDAMENTAL_FIGURES, ordersOn, pinQuote, test, tradingApi } from "./order-window";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const BARE_SETTINGS = { ...SETTINGS, showLegend: false };
const at = (clock: string) => Date.parse(`2026-11-09T${clock}+09:00`) / 1000;

const bookOf = (symbol: string): OrderBook => ({
  symbol,
  asks: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 + 100 * (i + 1), quantity: 1_000 + i })),
  bids: Array.from({ length: 10 }, (_, i) => ({ price: 70_000 - 100 * i, quantity: 1_000 + i })),
  totalAskQuantity: 10_000,
  totalBidQuantity: 10_000,
  afterHoursAskQuantity: null,
  afterHoursBidQuantity: null,
  bookTime: null,
  expected: null,
});

const TAPE: TradePrint[] = [
  { time: "10:00:02", price: 71_200, quantity: 15, exchange: "krx" },
  { time: "10:00:01", price: 71_100, quantity: -20, exchange: "krx" },
];

const POINTS: ProgramTradePoint[] = [
  { time: "09:00:00", price: 70_000, buyQuantity: 100, sellQuantity: 60, netQuantity: 40, buyAmount: 0, sellAmount: 0, netAmount: 0 },
];

const BROKERS: FeedBrokers = {
  t: at("09:30:00"),
  buys: [{ code: "151", name: "키움", qty: 400, qtyChange: 0 }],
  sells: [{ code: "141", name: "삼성", qty: 120, qtyChange: 0 }],
};

const PREMARKET_SERIES: PreMarketDaySeries = {
  date: "20261127",
  source: "store",
  points: [
    { secOfDay: 31800, expectedPriceWon: 74_700, expectedReturnPct: 1.8, expectedQty: 28_000, expectedTurnoverMillionWon: 2_091.6 },
    { secOfDay: 32390, expectedPriceWon: 76_200, expectedReturnPct: 5.4, expectedQty: 168_000, expectedTurnoverMillionWon: 12_801.6 },
  ],
  lateDropPct: 0,
  classification: "genuineGap",
  openPriceWon: 76_200,
  return0900Pct: 5.4,
  return0905Pct: 5.4,
  return0910Pct: 5.4,
};

function serveSymbols(scenario: Scenario) {
  for (const code of ["005930", "000660", "035420", "035720"]) {
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/fundamentals`, {
      body: { symbol: code, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES },
    });
    pinQuote(scenario, code, 70_000, 1_000);
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/order-book`, { body: bookOf(code) });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/trades`, {
      body: { symbol: code, venue: "combined", trades: TAPE, skippedRows: 0 },
    });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/program-trades`, {
      body: { symbol: code, points: POINTS, skippedRows: 0 },
    });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/brokers`, {
      body: {
        date: "20261109",
        source: "flow",
        snapshots: [BROKERS],
        cursor: "f:1:1",
        venueScope: null,
      },
    });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/premarket/days`, {
      body: { symbol: code, days: ["20261127"] },
    });
    scenario.reply((url) => url.pathname === `/api/symbols/${code}/premarket/compare`, {
      body: { symbol: code, series: [PREMARKET_SERIES] },
    });
  }
}

function seedWindows(scenario: Scenario, windows: LayoutWindow[], rects: Record<string, { x: number; y: number; w: number; h: number }>) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const order = windows.map((w) => w.id);
  scenario.documents.saveLayout({
    ...layout,
    windows,
    placement: { v: 1, canvas: { rects, order } },
    revision: layout.revision + 1,
  });
  const lists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    lists: lists.lists.map((list, i) => (i === 0 ? { ...list, symbols: ["005930", "000660", "035420", "035720"] } : list)),
    revision: lists.revision + 1,
  });
}

function canvasWindow(page: Page, id: string) {
  return page.locator(`[data-canvas-window="${id}"]`);
}

test.beforeEach(async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  ordersOn(scenario);
  tradingApi(scenario);
  serveSymbols(scenario);
});

test("7종 연동 창 어디에서나 종목명을 눌러 인라인 입력으로 같은 그룹 창을 함께 이동한다", async ({ page, scenario }) => {
  seedWindows(
    scenario,
    [
      { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "cell-1", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "W", chartSettings: SETTINGS },
      { id: "book", link: "a", kind: "book" },
      { id: "trades", link: "a", kind: "trades" },
      { id: "program", link: "a", kind: "program" },
      { id: "brokers", link: "a", kind: "brokers" },
      { id: "order", link: "a", kind: "order", venue: "combined" },
      { id: "premarket", link: "a", kind: "premarket" },
    ],
    {
      "cell-0": { x: 0.0, y: 0.0, w: 0.24, h: 0.49 },
      "cell-1": { x: 0.25, y: 0.0, w: 0.24, h: 0.49 },
      book: { x: 0.5, y: 0.0, w: 0.24, h: 0.49 },
      order: { x: 0.75, y: 0.0, w: 0.25, h: 0.49 },
      brokers: { x: 0.0, y: 0.51, w: 0.34, h: 0.49 },
      trades: { x: 0.35, y: 0.51, w: 0.16, h: 0.49 },
      program: { x: 0.52, y: 0.51, w: 0.15, h: 0.49 },
      premarket: { x: 0.68, y: 0.51, w: 0.32, h: 0.49 },
    },
  );

  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "005930");
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "005930");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "005930");
  await expect(page.getByTestId("brokers-window")).toHaveAttribute("data-symbol", "005930");
  await expect(headSymbol(page, "order")).toHaveText("삼성전자");
  await expect(page.getByTestId("premarket-window")).toHaveAttribute("data-symbol", "005930");

  const chartTrigger = chartHead(page, 1).locator("[data-inline-symbol-trigger]");
  await chartTrigger.click();
  const chartInput = page.getByTestId("inline-symbol-input");
  await expect(chartInput).toBeFocused();
  await expect(page.getByTestId("inline-symbol-scope")).toHaveCount(0);
  await expect(page.getByTestId("inline-symbol-popover")).not.toContainText("함께 이동");
  await chartInput.fill("000660");
  await chartInput.press("Enter");

  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: SK하이닉스 /);
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "000660");
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "000660");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "000660");
  await expect(page.getByTestId("brokers-window")).toHaveAttribute("data-symbol", "000660");
  await expect(headSymbol(page, "order")).toHaveText("SK하이닉스");
  await expect(page.getByTestId("premarket-window")).toHaveAttribute("data-symbol", "000660");

  const bookSymbolName = headSymbol(page, "book");
  await expect(bookSymbolName).toHaveText("SK하이닉스");
  await expect(page.getByTestId("book-window").getByTestId("market-symbol-price")).toHaveCount(0);
  await expect(page.getByTestId("trades-window").getByTestId("market-symbol-name")).toHaveCount(0);
  await expect(page.getByTestId("program-window").getByTestId("market-symbol-name")).toHaveCount(0);
  await expect(page.getByTestId("brokers-window").getByTestId("market-symbol-name")).toHaveCount(0);
  await expect(page.getByTestId("premarket-symbol-name")).toHaveCount(0);

  await headSymbol(page, "order").click();
  await expect(page.getByTestId("window-head-symbol-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(headSymbol(page, "order")).toHaveText("SK하이닉스");

  await headSymbol(page, "order").click();
  await page.getByTestId("inline-symbol-popover").getByRole("option", { name: /NAVER/ }).click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: NAVER /);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: NAVER /);
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "035420");
  await expect(bookSymbolName).toHaveText("NAVER");
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "035420");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "035420");
  await expect(page.getByTestId("brokers-window")).toHaveAttribute("data-symbol", "035420");
  await expect(headSymbol(page, "order")).toHaveText("NAVER");
  await expect(page.getByTestId("premarket-window")).toHaveAttribute("data-symbol", "035420");

  await bookSymbolName.click();
  const bookInput = page.getByTestId("window-head-symbol-input");
  await expect(bookInput).toBeFocused();
  await bookInput.fill("035720");
  await bookInput.press("Enter");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 카카오 /);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 카카오 /);
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "035720");
  await expect(bookSymbolName).toHaveText("카카오");
  await expect(page.getByTestId("trades-window")).toHaveAttribute("data-symbol", "035720");
  await expect(page.getByTestId("program-window")).toHaveAttribute("data-symbol", "035720");
  await expect(page.getByTestId("brokers-window")).toHaveAttribute("data-symbol", "035720");
  await expect(headSymbol(page, "order")).toHaveText("카카오");
  await expect(page.getByTestId("premarket-window")).toHaveAttribute("data-symbol", "035720");

  await chartHead(page, 2).locator("[data-inline-symbol-trigger]").click();
  await page.getByTestId("inline-symbol-popover").getByRole("option", { name: /삼성전자/ }).click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
  await expect(page.getByTestId("premarket-window")).toHaveAttribute("data-symbol", "005930");
});

test("범례 숨김 차트, 종목 고정 창, 미연동 시세 창, 차트 없는 색의 장전 창에서도 인라인 종목 입력이 규칙대로 동작한다", async ({ page, scenario }) => {
  seedWindows(
    scenario,
    [
      { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: BARE_SETTINGS },
      { id: "cell-1", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "W", chartSettings: SETTINGS },
      { id: "book", link: null, kind: "book" },
      { id: "premarket", link: "b", kind: "premarket" },
    ],
    {
      "cell-0": { x: 0.0, y: 0.0, w: 0.49, h: 0.49 },
      "cell-1": { x: 0.51, y: 0.0, w: 0.49, h: 0.49 },
      book: { x: 0.0, y: 0.51, w: 0.49, h: 0.49 },
      premarket: { x: 0.51, y: 0.51, w: 0.49, h: 0.49 },
    },
  );

  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const cell1Dot = canvasWindow(page, "cell-1").locator(".link-dot");
  await cell1Dot.click();
  await page.getByRole("switch", { name: "이 창 종목 고정" }).click();
  await page.keyboard.press("Escape");
  await expect(cell1Dot).toHaveAttribute("data-locked", "");

  const bareTrigger = chartHead(page, 1).locator("[data-inline-symbol-trigger]");
  await expect(bareTrigger).toBeVisible();
  await expect(bareTrigger).toHaveText("삼성전자");
  await bareTrigger.click();
  const bareInput = page.getByTestId("inline-symbol-input");
  await bareInput.fill("000660");
  await bareInput.press("Enter");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: 삼성전자 /);

  await chartHead(page, 2).locator("[data-inline-symbol-trigger]").click();
  await expect(page.getByTestId("inline-symbol-scope")).toHaveCount(0);
  await expect(page.getByTestId("inline-symbol-popover")).not.toContainText("이 창만 변경");
  const lockedInput = page.getByTestId("inline-symbol-input");
  await lockedInput.fill("035420");
  await lockedInput.press("Enter");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: NAVER /);
  await expect(cell1Dot).toHaveAttribute("data-locked", "");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await headSymbol(page, "book").click();
  await expect(page.getByTestId("inline-symbol-scope")).toHaveCount(0);
  await expect(page.getByTestId("inline-symbol-popover")).not.toContainText("이 창만 변경");
  const bookInput = page.getByTestId("window-head-symbol-input");
  await bookInput.fill("035720");
  await bookInput.press("Enter");
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "035720");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: SK하이닉스 /);

  await headSymbol(page, "book").click();
  await expect(page.getByTestId("inline-symbol-scope")).toHaveCount(0);
  await expect(page.getByTestId("inline-symbol-popover")).not.toContainText("이 창만 변경");
  await page.keyboard.press("Escape");

  await expect(page.getByTestId("premarket-window")).toHaveAttribute("data-symbol", "005930");
  await expect(page.getByTestId("premarket-window").getByTestId("unlinked-empty-state")).toHaveCount(0);
});

test("드로잉 도구 활성·좁은 차트 폭·지수/미연동 시세·주문 창에서도 인라인 종목 입력이 간섭이나 잘림 없이 동작한다", async ({ page, scenario }) => {
  seedWindows(
    scenario,
    [
      { id: "cell-0", link: "a", kind: "chart", symbol: "IDX:001", venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "book", link: "a", kind: "book" },
      { id: "order", link: "b", kind: "order", venue: "combined" },
    ],
    {
      "cell-0": { x: 0.0, y: 0.0, w: 0.16, h: 0.49 },
      book: { x: 0.25, y: 0.0, w: 0.35, h: 0.49 },
      order: { x: 0.62, y: 0.0, w: 0.35, h: 0.49 },
    },
  );

  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");

  await expect(canvasWindow(page, "book").getByTestId("market-symbol-name")).toHaveCount(0);
  await expect(canvasWindow(page, "book")).toContainText("이 창은 주식만 보입니다");

  await page.getByRole("navigation", { name: "드로잉 도구" }).getByRole("button", { name: "추세선 고정 도구", exact: true }).click();
  const chartTrigger = chartHead(page, 1).locator("[data-inline-symbol-trigger]");
  await chartTrigger.click();
  const chartInput = page.getByTestId("inline-symbol-input");
  await expect(chartInput).toBeFocused();
  const inputBox = (await chartInput.boundingBox())!;
  expect(inputBox.width).toBeGreaterThanOrEqual(115);

  await chartInput.click({ button: "right" });
  await expect(page.getByRole("menu", { name: "드로잉 메뉴" })).toHaveCount(0);
  await page.getByTestId("inline-symbol-popover").getByRole("option", { name: /삼성전자/ }).click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "005930");

  await chartHead(page, 1).locator("[data-inline-symbol-trigger]").click();
  await page.getByTestId("inline-symbol-input").fill("IDX:001");
  await page.keyboard.press("Escape");

  const orderEmptyTrigger = headSymbol(page, "order");
  await expect(orderEmptyTrigger).toHaveText("종목 미선택");
  await orderEmptyTrigger.click();
  await page.getByTestId("window-head-symbol-input").fill("000660");
  await page.getByTestId("window-head-symbol-input").press("Enter");
  await expect(headSymbol(page, "order")).toHaveText("SK하이닉스");
});

test("최소폭 좌측축 차트·기본폭 체결·최소폭 시세 창에서도 트리거 노출과 편집 입력 잘림·넘침이 없다", async ({ page, scenario }) => {
  seedWindows(
    scenario,
    [
      {
        id: "cell-0",
        link: "a",
        kind: "chart",
        symbol: "005930",
        venue: "combined",
        period: "D",
        chartSettings: {
          ...SETTINGS,
          indicators: [{ id: "ma-left", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, axis: "left", style: { colors: ["ind-2"], width: 1 } }],
        },
      },
      { id: "trades", link: null, kind: "trades", symbol: "005930" },
      { id: "book", link: null, kind: "book", symbol: "005930" },
      { id: "program", link: null, kind: "program", symbol: "005930" },
      { id: "brokers", link: null, kind: "brokers", symbol: "005930" },
    ],
    {
      "cell-0": { x: 0.0, y: 0.0, w: 0.19, h: 0.48 },
      trades: { x: 0.21, y: 0.0, w: 0.21, h: 0.48 },
      book: { x: 0.43, y: 0.0, w: 0.16, h: 0.48 },
      program: { x: 0.60, y: 0.0, w: 0.19, h: 0.48 },
      brokers: { x: 0.0, y: 0.50, w: 0.26, h: 0.48 },
    },
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");

  await canvasWindow(page, "cell-0").evaluate((el) => { el.style.width = "280px"; });
  await canvasWindow(page, "trades").evaluate((el) => { el.style.width = "300px"; });
  await canvasWindow(page, "book").evaluate((el) => { el.style.width = "220px"; });
  await canvasWindow(page, "program").evaluate((el) => { el.style.width = "200px"; });
  await canvasWindow(page, "brokers").evaluate((el) => { el.style.width = "360px"; });

  const chartTrigger = chartHead(page, 1).locator("[data-inline-symbol-trigger]");
  await expect(chartTrigger).toBeVisible();
  expect((await chartTrigger.boundingBox())!.width).toBeGreaterThanOrEqual(40);
  await chartTrigger.click();
  const chartInput = page.getByTestId("inline-symbol-input");
  await expectMenuOpened(page.getByTestId("inline-symbol-popover"));
  const chartPopBox = (await page.getByTestId("inline-symbol-popover").boundingBox())!;
  const chartInputBox = (await chartInput.boundingBox())!;
  expect(chartInputBox.width).toBeGreaterThanOrEqual(115);
  expect(chartInputBox.x + chartInputBox.width).toBeLessThanOrEqual(chartPopBox.x + chartPopBox.width + 1);
  await page.keyboard.press("Escape");

  const tradesTrigger = headSymbol(page, "trades");
  await expect(tradesTrigger).toBeVisible();
  expect((await tradesTrigger.boundingBox())!.width).toBeGreaterThan(20);

  for (const id of ["book", "program", "brokers"] as const) {
    const win = canvasWindow(page, id);
    const trigger = headSymbol(page, id);
    await expect(trigger).toBeVisible();
    await trigger.click();
    const input = page.getByTestId("window-head-symbol-input");
    await expect(input).toBeVisible();
    await expectMenuOpened(page.getByTestId("inline-symbol-popover"));
    const viewport = page.viewportSize()!;
    const winBox = (await win.boundingBox())!;
    const headBox = (await win.locator("[data-window-header]").boundingBox())!;
    const popBox = (await page.getByTestId("inline-symbol-popover").boundingBox())!;
    const inputBox = (await input.boundingBox())!;
    expect(headBox.x + headBox.width).toBeLessThanOrEqual(winBox.x + winBox.width + 1);
    expect(popBox.x).toBeGreaterThanOrEqual(0);
    expect(popBox.x + popBox.width).toBeLessThanOrEqual(viewport.width);
    expect(inputBox.x).toBeGreaterThanOrEqual(popBox.x);
    expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(popBox.x + popBox.width + 1);
    await page.keyboard.press("Escape");
  }
});

async function hoverDrag(page: Page, source: Locator, target: Locator) {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.move(to.x + to.width / 2 + 2, to.y + to.height / 2);
}

test("인라인 종목 검색 결과 행을 드래그 앤 드롭해 관심종목과 다른 창에 넣을 수 있다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: [
      { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "book", link: null, kind: "book", symbol: "005930" },
      { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "watchlist", link: "a", kind: "watchlist" },
    ],
    placement: {
      v: 1,
      canvas: {
        rects: {
          "cell-0": { x: 0.0, y: 0.0, w: 0.34, h: 0.49 },
          book: { x: 0.35, y: 0.0, w: 0.33, h: 0.49 },
          "cell-1": { x: 0.0, y: 0.51, w: 0.68, h: 0.49 },
          watchlist: { x: 0.69, y: 0.0, w: 0.31, h: 1.0 },
        },
        order: ["cell-0", "book", "cell-1", "watchlist"],
      },
    },
  });
  const lists = scenario.documents.watchlists();
  scenario.documents.saveWatchlists({
    lists: lists.lists.map((list, i) => (i === 0 ? { ...list, symbols: [], groups: [{ id: "g1", name: "관찰", symbols: [] }, { id: "g2", name: "보조", symbols: [] }] } : list)),
    revision: lists.revision + 1,
  });

  await page.goto("/chart");
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "005930");

  const watchPanel = page.getByRole("complementary", { name: "관심종목" });
  const dropArea = watchPanel.locator("[data-watch-drop-area]");
  const watchGroupHead = watchPanel.locator("[data-memo-row]").filter({ has: page.getByRole("button", { name: "메모 관찰", exact: true }) });

  const chartTrigger = chartHead(page, 1).locator("[data-inline-symbol-trigger]");
  await chartTrigger.click();
  await page.getByTestId("inline-symbol-input").fill("삼성전자");
  const samsungOption = page.getByTestId("inline-symbol-popover").locator('.inline-sym-row[data-code="005930"]');
  await expect(samsungOption).toBeVisible();
  await expect(samsungOption).not.toHaveAttribute("data-stale");
  await samsungOption.dragTo(dropArea);
  await pollSaved(() => (scenario.publicMode.documents.body("watchlists", "main") as ReturnType<typeof scenario.documents.watchlists>).lists[0]!.symbols).toEqual(["005930"]);
  await expect(watchPanel.locator('li[data-code="005930"]')).toBeVisible();
  await expect(page.getByTestId("inline-symbol-input")).toHaveCount(0);

  await chartTrigger.click();
  const chartInput = page.getByTestId("inline-symbol-input");
  await chartInput.fill("카카오");
  const kakaoOption = page.getByTestId("inline-symbol-popover").locator('.inline-sym-row[data-code="035720"]');
  await expect(kakaoOption).toBeVisible();
  await expect(kakaoOption).not.toHaveAttribute("data-stale");
  await expect(kakaoOption).toHaveAttribute("draggable", "true");
  await expect(kakaoOption).toHaveCSS("cursor", "grab");

  const popover = page.getByTestId("inline-symbol-popover");
  await expectMenuOpened(popover);
  await hoverDrag(page, kakaoOption, watchGroupHead);
  await expect(popover).toHaveAttribute("data-dragging", "");
  await expect(popover).toHaveCSS("opacity", "0");
  await expect(popover).toHaveCSS("pointer-events", "none");
  await expect(page.locator("[data-symbol-drag-chip]")).toContainText("카카오");
  await expect(watchGroupHead).toHaveAttribute("data-drop-state", "accept");

  await page.mouse.up();
  await expect(popover).toHaveCount(0);
  await expect(page.getByTestId("inline-symbol-input")).toHaveCount(0);
  await expect(page.locator("[data-symbol-drag-chip]")).toHaveCount(0);
  await pollSaved(() => (scenario.publicMode.documents.body("watchlists", "main") as ReturnType<typeof scenario.documents.watchlists>).lists[0]!.groups[0]!.symbols).toEqual(["035720"]);
  await expect(watchPanel.locator('li[data-code="035720"]')).toBeVisible();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", /^칸 1: 삼성전자 /);

  await headSymbol(page, "book").click();
  const bookInput = page.getByTestId("window-head-symbol-input");
  await bookInput.fill("NAVER");
  const naverOption = page.getByTestId("inline-symbol-popover").locator('.inline-sym-row[data-code="035420"]');
  await expect(naverOption).toBeVisible();
  await expect(naverOption).not.toHaveAttribute("data-stale");
  await naverOption.dragTo(canvasWindow(page, "cell-1").locator(".window-panel"));
  await expect(page.getByTestId("inline-symbol-popover")).toHaveCount(0);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", /^칸 2: NAVER /);
  await expect(page.getByTestId("book-window")).toHaveAttribute("data-symbol", "005930");
});
