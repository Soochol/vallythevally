import type { FeedBook } from "../src/api/generated/FeedBook";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE } from "./phone";

const CODE = "005930";
const REG_SEC = Date.parse("2026-11-09T10:30:00+09:00") / 1000;

function snapshotOf(base: number): OrderBook {
  return {
    symbol: CODE,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 120 + i * 10 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 150 + i * 10 })),
    totalAskQuantity: 1650,
    totalBidQuantity: 1950,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function liveBookOf(base: number, t = REG_SEC, expected: { price: number; qty: number } | null = null): FeedBook {
  return {
    t,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), qty: 200 + i * 15 })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, qty: 250 + i * 15 })),
    totalAskQty: 2675,
    totalBidQty: 3175,
    expected,
  };
}

function sampleTrades(base: number): TradePrint[] {
  return [
    { time: "10:30:05", price: base + 100, quantity: 42, exchange: "krx" },
    { time: "10:30:02", price: base, quantity: -18, exchange: "krx" },
  ];
}

async function latestFeedSub(scenario: Scenario, kind: "book" | "trades", symbol: string): Promise<string> {
  let sub = "";
  await pollSaved(() => {
    const matches = scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === kind && m.symbol === symbol);
    const last = matches.at(-1);
    sub = last?.type === "subscribe_feed" ? last.sub : "";
    return sub;
  }).not.toBe("");
  return sub;
}

test.use({ ...PHONE, clockStart: "20261109103000" });

test("차트 머리는 두 줄이고 호가 시트는 10줄(44px 이상)·10단계 확장·체결 탭·닫힘 시 구독 해지를 지킨다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshotOf(70_000) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: sampleTrades(70_000), skippedRows: 0 } });

  await page.goto(`/?symbol=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const header = page.locator("[class*='grid-area:mhead']");
  const headerMetrics = await header.evaluate((el) => {
    const price = el.querySelector("strong")!;
    const style = getComputedStyle(price);
    return {
      height: Math.round(el.getBoundingClientRect().height),
      priceFontSize: parseFloat(style.fontSize),
      priceFontWeight: Number(style.fontWeight),
      hasAttribution: el.querySelector("a[href='https://www.tradingview.com/']") !== null,
    };
  });
  expect(headerMetrics.height).toBeLessThanOrEqual(112);
  expect(headerMetrics.priceFontSize).toBe(28);
  expect(headerMetrics.priceFontWeight).toBe(700);
  expect(headerMetrics.hasAttribution).toBe(false);
  expect(scenario.live.messages.some((m) => m.type === "subscribe_feed" && m.kind === "book")).toBe(false);

  await header.getByRole("button", { name: "호가", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "삼성전자 호가", exact: true });
  await expect(dialog).toBeVisible();

  const bookSub = await latestFeedSub(scenario, "book", CODE);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000) });

  const rows = dialog.locator("[data-book-row]");
  await expect(rows).toHaveCount(10);
  const rowMetrics = await rows.evaluateAll((nodes) =>
    nodes.map((node) => ({
      height: Math.round(node.getBoundingClientRect().height),
      tabular: getComputedStyle(node).fontVariantNumeric.includes("tabular-nums"),
    })),
  );
  for (const metric of rowMetrics) {
    expect(metric.height).toBeGreaterThanOrEqual(44);
    expect(metric.tabular).toBe(true);
  }
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await dialog.getByRole("button", { name: "10단계", exact: true }).click();
  await expect(rows).toHaveCount(20);

  await dialog.getByRole("tab", { name: "체결", exact: true }).click();
  const tradeSub = await latestFeedSub(scenario, "trades", CODE);
  const tradeRows = dialog.locator("[data-trade-row]");
  await expect(tradeRows).toHaveCount(2);
  const tradeHeights = await tradeRows.evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
  for (const height of tradeHeights) expect(height).toBeGreaterThanOrEqual(44);

  await dialog.getByRole("button", { name: "호가 닫기", exact: true }).click();
  await expect(dialog).toBeHidden();

  await pollSaved(
    () =>
      scenario.live.messages.some((m) => m.type === "unsubscribe" && m.sub === bookSub) &&
      scenario.live.messages.some((m) => m.type === "unsubscribe" && m.sub === tradeSub),
  ).toBe(true);
});

test("지수 종목에서는 호가 단추가 숨겨진다", async ({ page }) => {
  await page.goto("/?symbol=IDX:001");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(page.getByRole("button", { name: "호가", exact: true })).toHaveCount(0);
});

test("연결 전 상태에서는 호가 시트 안에 안내 카드를 보이고 구독을 보내지 않는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "disconnected", message: "키움에 연결하지 않았습니다" };
  scenario.live.status({ realtime: "notConnected", since: Math.floor(scenario.now / 1000), backfilling: false });
  await page.goto(`/?symbol=${CODE}`);
  await page.locator("[class*='grid-area:mhead']").getByRole("button", { name: "호가", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /호가/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("region", { name: "키움 연결 안내" })).toBeVisible();
  expect(scenario.live.messages.some((m) => m.type === "subscribe_feed" && m.kind === "book")).toBe(false);
});

test("VI 발동 중 예상 체결 표시가 시트 머리에 보이고 NXT 불가 종목은 통합 배지를 표시한다", async ({ page, scenario }) => {
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, venue: "nxt", revision: ui.revision + 1 });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}`, {
    body: { code: CODE, name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: false },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshotOf(70_000) });

  await page.goto(`/?symbol=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await page.locator("[class*='grid-area:mhead']").getByRole("button", { name: "호가", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: "삼성전자 호가", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("통합", { exact: true })).toBeVisible();

  const bookSub = await latestFeedSub(scenario, "book", CODE);
  const triggeredAt = REG_SEC - 20;
  scenario.live.emit({
    type: "vi_update",
    state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
  });
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000, triggeredAt + 5, { price: 77_200, qty: 300 }) });

  await expect(dialog.getByTestId("order-vi-top")).toBeVisible();
  await expect(dialog.getByTestId("order-vi-expected-latest")).toContainText("77,200");
});
