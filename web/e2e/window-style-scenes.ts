import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { DEFAULT_ORDER_SETTINGS } from "../src/layout/windows/orderSettings";
import type { WindowKind } from "../src/layout/kinds";
import { whaleSummaryOf } from "../src/test/whaleSummary";
import { expect, type Scenario } from "./harness";
import { BASE, CODE, FUNDAMENTAL_FIGURES, HELD, openOrder, orderConnected, ordersOn, otherAccount, pinQuote, seedDirectRig, snapshot, tradingApi } from "./order-window";
import { serveMarketData, serveWindowData } from "./ui-audit-data";
import { CHART_SETTINGS, serveBrokers, serveIndexBars, servePremarket, serveSimilar, serveTapeBooks, TAPE_CODES } from "./window-style-data";

export interface Size { readonly w: number; readonly h: number }

export interface WindowScene {
  readonly name: string;
  readonly kind: WindowKind;
  readonly size: Size;
  readonly window: LayoutWindow;
  readonly clockStart?: string;
  readonly prepare: (page: Page, scenario: Scenario) => Promise<void> | void;
  readonly ready: (page: Page, scenario: Scenario) => Promise<void>;
}

export const DEFAULT_CLOCK = "20261109100000";
export const CHART_WINDOW: LayoutWindow = { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: CHART_SETTINGS };

const serveMarket = (scenario: Scenario) => { serveMarketData(scenario); pinQuote(scenario, "005930", 70_000); };

const whaleReady = async (page: Page, scenario: Scenario) => {
  const at = 1_764_200_000;
  const emit = () => scenario.live.emit({
    type: "whale_snapshot",
    events: [
      { id: 1, at, symbol: "005930", side: "buy", price: 70_000, quantity: 3_000, amountWon: 210_000_000 },
      { id: 2, at: at - 30, symbol: "000660", side: "sell", price: 180_000, quantity: 1_200, amountWon: 216_000_000 },
      { id: 3, at: at - 60, symbol: "035420", side: "buy", price: 200_000, quantity: 1_500, amountWon: 300_000_000 },
    ],
    summaries: [
      whaleSummaryOf("005930", [210_000_000, 210_000_000, -120_000_000].map((signedWon) => ({ at, signedWon }))),
      whaleSummaryOf("000660", [-216_000_000, 150_000_000].map((signedWon) => ({ at: at - 30, signedWon }))),
      whaleSummaryOf("035420", [300_000_000].map((signedWon) => ({ at: at - 60, signedWon }))),
    ],
    watchedCount: 3,
  });
  await expect(async () => {
    emit();
    await expect(page.getByTestId("whale-table").locator("tbody tr").first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000, intervals: [250] });
};

const BROKER_VIEWS: readonly (readonly [view: string, marker: string])[] = [
  ["입체", '[data-testid="broker-card"]'],
  ["거래원", '[data-testid="broker-row"]'],
  ["기본", '[data-testid$="-table"]'],
  ["이동", '[data-testid="broker-transfer-view"]'],
];

const brokersScene = (view: string, marker: string): WindowScene => ({
  name: `거래원 ${view}`,
  kind: "brokers",
  size: { w: 742, h: 625 },
  window: { id: "brokers", link: "a", kind: "brokers" },
  prepare: (_page, scenario) => serveBrokers(scenario),
  ready: async (page) => {
    const brokers = page.getByTestId("brokers-window");
    await expect(brokers.getByTestId("broker-card").first()).toBeVisible();
    await brokers.getByRole("group", { name: "보기" }).getByText(view, { exact: true }).click();
    await expect(brokers.locator(marker).first()).toBeVisible();
  },
});

const tapeWindow = { id: "tape_matrix", link: null, kind: "tape_matrix", grid: { cols: 3, rows: 2, cells: [...TAPE_CODES.slice(0, 5).map((symbol) => ({ symbol })), null] } } as LayoutWindow;

export const orderPrepare = async (page: Page, scenario: Scenario) => {
  ordersOn(scenario, [otherAccount()]);
  const api = tradingApi(scenario, [
    openOrder("0000001", "sell", 70_200, 30),
    openOrder("0000002", "sell", 70_300, 40),
    openOrder("0000003", "buy", 69_900, 20),
    openOrder("0000004", "buy", 69_800, 15),
    openOrder("0000005", "buy", 69_700, 10),
  ]);
  api.holdings = [{ ...HELD, quantity: 120, sellableQuantity: 120, averagePrice: 69_240, evaluationProfit: 4_200, profitRateCenti: 4 }];
  api.executions = [
    { orderNo: "0000010", code: CODE, name: "삼성전자", side: "buy", quantity: 20, price: 69_900, time: "093015", venue: "krx" },
    { orderNo: "0000011", code: CODE, name: "삼성전자", side: "sell", quantity: 10, price: 70_100, time: "094502", venue: "krx" },
  ];
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { ...DEFAULT_ORDER_SETTINGS, confirmOrders: true } });
  await seedDirectRig(page, scenario);
  pinQuote(scenario, CODE, BASE);
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshot(BASE) });
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/trades`, (request) => ({ body: { symbol: CODE, venue: new URL(request.url()).searchParams.get("venue") ?? "combined", trades: [], skippedRows: 0 } }));
};

export const SCENES: readonly WindowScene[] = [
  { name: "차트", kind: "chart", size: { w: 759, h: 625 }, window: CHART_WINDOW, prepare: (_page, scenario) => serveMarketData(scenario), ready: async (page) => { await expect(page.locator("[data-bar-count]").first()).toBeVisible(); } },
  { name: "10호가", kind: "book", size: { w: 332, h: 737 }, window: { id: "book", link: "a", kind: "book" }, prepare: (_page, scenario) => serveMarket(scenario), ready: async (page) => { await expect(page.getByTestId("book-window")).toContainText("70,000"); } },
  { name: "호가주문", kind: "order", size: { w: 424, h: 737 }, window: { id: "order", link: "a", kind: "order", venue: "krx" }, prepare: orderPrepare, ready: async (page) => {
    const order = page.getByTestId("order-window");
    await orderConnected(page);
    await expect(order.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
    await expect(order.locator("[data-order-cell]").filter({ hasText: "30" }).first()).toBeVisible();
  } },
  { name: "체결", kind: "trades", size: { w: 297, h: 625 }, window: { id: "trades", link: "a", kind: "trades" }, prepare: (_page, scenario) => serveMarket(scenario), ready: async (page) => { await expect(page.getByTestId("trade-row").first()).toBeVisible(); } },
  { name: "프로그램 체결", kind: "program", size: { w: 315, h: 625 }, window: { id: "program", link: "a", kind: "program" }, prepare: (_page, scenario) => serveMarket(scenario), ready: async (page) => { await expect(page.getByTestId("program-window")).toBeVisible(); await expect(page.getByTestId("program-row").first()).toBeVisible(); } },
  { name: "고래 체결", kind: "whale", size: { w: 386, h: 565 }, window: { id: "whale", link: "a", kind: "whale" }, prepare: (_page, scenario) => serveMarket(scenario), ready: whaleReady },
  ...BROKER_VIEWS.map(([view, marker]) => brokersScene(view, marker)),
  { name: "장전", kind: "premarket", size: { w: 684, h: 565 }, clockStart: "20261127093000", window: { id: "premarket", link: "a", kind: "premarket" }, prepare: (_page, scenario) => servePremarket(scenario), ready: async (page) => { await expect(page.getByTestId("premarket-window")).toBeVisible(); await expect(page.getByTestId("premarket-date-list")).toBeVisible(); } },
  { name: "테마", kind: "themes", size: { w: 368, h: 565 }, window: { id: "themes", link: null, kind: "themes" }, prepare: (_page, scenario) => serveWindowData(scenario), ready: async (page) => { await expect(page.getByTestId("theme-row-319")).toBeVisible(); } },
  { name: "호가 미니 그리드", kind: "tape_matrix", size: { w: 684, h: 625 }, window: tapeWindow, prepare: (_page, scenario) => serveTapeBooks(scenario), ready: async (page) => { await expect(page.getByTestId("tape-matrix-window").locator('[data-tape-cell][data-state="filled"]')).toHaveCount(5); } },
  { name: "유사 패턴", kind: "similar", size: { w: 386, h: 685 }, window: { id: "similar", link: "a", kind: "similar" }, prepare: (_page, scenario) => serveSimilar(scenario), ready: async (page) => { await page.getByTestId("similar-empty-recent-5").click(); await expect(page.getByTestId("similar-match-row").first()).toBeVisible(); } },
  { name: "지수 당일", kind: "index_intraday", size: { w: 457, h: 425 }, window: { id: "index_intraday", link: "a", kind: "index_intraday" }, prepare: (_page, scenario) => serveIndexBars(scenario), ready: async (page) => { await expect(page.locator("[data-index-intraday-window] [data-series-line]")).toHaveCount(3); } },
  { name: "일별 투자자", kind: "investors", size: { w: 549, h: 565 }, window: { id: "investors", link: "a", kind: "investors" }, prepare: (_page, scenario) => serveWindowData(scenario), ready: async (page) => { await expect(page.getByTestId("investors-row").first()).toBeVisible(); } },
];
