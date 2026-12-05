import type { Page } from "@playwright/test";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { FeedKind } from "../src/api/generated/FeedKind";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { type Scenario, activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test } from "./harness";
import { FUNDAMENTAL_FIGURES, pinQuote } from "./order-window";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const CODE = "005930";
const BASE = 70_000;

const ladderRows = (page: Page) => page.getByTestId("price-ladder").locator(".mw-lr");

function snapshot(): OrderBook {
  return {
    symbol: CODE,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: BASE + 100 * (i + 1), quantity: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: BASE - 100 * i, quantity: 20 + i })),
    totalAskQuantity: 1000,
    totalBidQuantity: 3000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

const liveOf = (asks: [number, number][], bids: [number, number][], t: number): FeedBook => ({
  t,
  asks: asks.map(([price, qty]) => ({ price, qty })),
  bids: bids.map(([price, qty]) => ({ price, qty })),
  totalAskQty: 1000,
  totalBidQty: 3000,
  expected: null,
});

async function subOf(scenario: Scenario, kind: FeedKind): Promise<string> {
  let sub = "";
  await pollSaved(() => {
    const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === kind && m.symbol === CODE);
    sub = message?.type === "subscribe_feed" ? message.sub : "";
    return sub;
  }).not.toBe("");
  return sub;
}

async function openBook(page: Page, scenario: Scenario, width: number) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
  const windows: LayoutWindow[] = [chart, ...layout.windows.filter((w) => w.kind !== "chart"), { id: "book", link: null, kind: "book" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: CODE, upperLimit: 91_000, lowerLimit: 49_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: snapshot() });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  pinQuote(scenario, CODE, BASE, 1000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "10호가");
  await canvasWindow(page, "book").evaluate((el, value) => { el.style.left = "960px"; el.style.width = `${value}px`; }, width);
}

async function emitChange(scenario: Scenario) {
  const bookSub = await subOf(scenario, "book");
  const asks = Array.from({ length: 10 }, (_, i): [number, number] => [BASE + 100 * (i + 1), 10 + i]);
  const bids = Array.from({ length: 10 }, (_, i): [number, number] => [BASE - 100 * i, 20 + i]);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf(asks, bids, 1) });
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf(asks.map(([price, qty], i) => [price, i === 0 ? qty + 20 : qty]), bids, 2) });
}

test("기본 폭 320px 창에서도 잔량 증감 숫자가 보인다", async ({ page, scenario }) => {
  await openBook(page, scenario, 320);
  await emitChange(scenario);
  await expect(page.locator(".mw-qty-change")).toHaveCount(1);
  await expect(page.locator(".mw-qty-change")).toBeVisible();
  await expect(page.locator(".mw-qty-change")).toHaveText("+20");
});

test("현재가 테두리는 한 상자가 사다리 위에서 현재가 줄을 따라간다", async ({ page, scenario }) => {
  await openBook(page, scenario, 380);
  await expect(page.getByTestId("ladder-current-box")).toHaveCount(1);
  const current = ladderRows(page).locator(":scope[data-current]");
  await expect(current).toHaveCount(1);
  const rowBox = (await current.boundingBox())!;
  const boxLayer = (await page.getByTestId("ladder-current-box").boundingBox())!;
  expect(Math.abs(boxLayer.y + boxLayer.height / 2 - (rowBox.y + rowBox.height / 2))).toBeLessThanOrEqual(2);
});
