import type { Locator } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import type { BookReplayTrades } from "../src/api/generated/BookReplayTrades";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { toChartTime } from "../src/chart/time";
import { installChartProbe } from "./chart-probe";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, pollSaved, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES } from "./order-window";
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

test.beforeEach(({ scenario }) => {
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
  });
});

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
  await expect(dialog.getByRole("region", { name: "시세 연결 안내" })).toBeVisible();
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

  const colheadBefore = (await dialog.getByTestId("phone-book-colhead").boundingBox())!;
  const tabBefore = (await dialog.getByRole("tablist", { name: "호가 체결" }).boundingBox())!;
  const firstRowBefore = (await dialog.locator("[data-book-row]").first().boundingBox())!;

  const bookSub = await latestFeedSub(scenario, "book", CODE);
  const triggeredAt = REG_SEC - 20;
  scenario.live.emit({
    type: "vi_update",
    state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
  });
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000, triggeredAt + 5, { price: 77_200, qty: 300 }) });

  const viTop = dialog.getByTestId("order-vi-top");
  await expect(viTop).toBeVisible();
  await expect(dialog.getByTestId("phone-book-colhead")).toHaveCount(0);
  await expect(dialog.getByTestId("order-vi-expected-latest")).toContainText("77,200");

  const viTopBox = (await viTop.boundingBox())!;
  const tabAfter = (await dialog.getByRole("tablist", { name: "호가 체결" }).boundingBox())!;
  const firstRowAfter = (await dialog.locator("[data-book-row]").first().boundingBox())!;
  expect(Math.abs(tabAfter.y - tabBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(viTopBox.y - colheadBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(viTopBox.height - colheadBefore.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(firstRowAfter.y - firstRowBefore.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(firstRowAfter.height - firstRowBefore.height)).toBeLessThanOrEqual(1);
  await assertPhoneSlotFits(viTop);

  await viTop.locator("button.od-xhead-main").click();
  const miniCard = page.getByTestId("order-expected-popover");
  await expect(miniCard).toBeVisible();
  const popoverState = await miniCard.evaluate((el) => {
    const host = el.closest('[popover="manual"]');
    const rect = el.getBoundingClientRect();
    const close = el.querySelector<HTMLElement>('[data-testid="expected-mini-close"]')!;
    const closeRect = close.getBoundingClientRect();
    const hit = document.elementFromPoint(closeRect.left + closeRect.width / 2, closeRect.top + closeRect.height / 2);
    return {
      inTopLayer: host !== null && host.matches(":popover-open"),
      topHitInsideCard: hit !== null && el.contains(hit),
      closeFits: closeRect.right <= rect.right + 0.5,
    };
  });
  expect(popoverState.inTopLayer).toBe(true);
  expect(popoverState.topHitInsideCard).toBe(true);
  expect(popoverState.closeFits).toBe(true);

  await page.keyboard.press("Escape");
  await expect(miniCard).toHaveCount(0);
  await expect(dialog).toBeVisible();

  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: sampleTrades(70_000), skippedRows: 0 } });
  await dialog.getByRole("tab", { name: "체결", exact: true }).click();
  await expect(dialog.getByTestId("order-vi-top")).toHaveCount(0);
  await dialog.getByRole("tab", { name: "호가", exact: true }).click();
  await expect(viTop).toBeVisible();
});

async function assertPhoneSlotFits(slot: Locator): Promise<void> {
  const result = await slot.evaluate((el) => {
    const slotRect = el.getBoundingClientRect();
    const overflow = el.scrollWidth - el.clientWidth;
    const isVisible = (node: Element) => {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const checkSiblings = (parent: Element): string[] => {
      const children = [...parent.children].filter(isVisible);
      const problems: string[] = [];
      for (let i = 0; i < children.length; i++) {
        const a = children[i]!.getBoundingClientRect();
        if (a.right > slotRect.right + 1) {
          problems.push(`clip ${children[i]!.className} (${a.right.toFixed(1)} > ${slotRect.right.toFixed(1)})`);
        }
        for (let j = i + 1; j < children.length; j++) {
          const b = children[j]!.getBoundingClientRect();
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 0.5 && overlapY > 0.5) {
            problems.push(`overlap ${children[i]!.className} vs ${children[j]!.className}`);
          }
        }
      }
      return problems;
    };
    const problems = [...checkSiblings(el)];
    const main = el.querySelector(".od-xhead-main");
    if (main) {
      if (main.scrollWidth > main.clientWidth + 1) problems.push(`main overflow ${main.scrollWidth} > ${main.clientWidth}`);
      problems.push(...checkSiblings(main));
    }
    return { overflow, problems };
  });
  expect(result.overflow).toBeLessThanOrEqual(0);
  expect(result.problems).toEqual([]);
}

test.describe("모바일 장전 동시호가 열 머리 슬롯 통합", () => {
  test.use({ ...PHONE, clockStart: "20261118084800" });

  test("390px 모바일 호가 시트에서 동시호가 전환 시 세로 점프가 0이고 넘침·겹침이 없으며 체결 탭에서는 숨긴다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshotOf(70_000) });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: sampleTrades(70_000), skippedRows: 0 } });

    await page.goto(`/?symbol=${CODE}`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await page.locator("[class*='grid-area:mhead']").getByRole("button", { name: "호가", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "삼성전자 호가", exact: true });
    const colhead = dialog.getByTestId("phone-book-colhead");
    await expect(colhead).toBeVisible();
    const colheadBefore = (await colhead.boundingBox())!;
    const firstRowBefore = (await dialog.locator("[data-book-row]").first().boundingBox())!;

    await page.clock.fastForward(155_000);

    const auctionTop = dialog.getByTestId("order-auction-top");
    await expect(auctionTop).toBeVisible();
    await expect(colhead).toHaveCount(0);

    const bookSub = await latestFeedSub(scenario, "book", CODE);
    const nowSec = Math.floor((scenario.now + 155_000) / 1000);
    scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000, nowSec, { price: 1_234_000, qty: 98_120_000 }) });
    await expect(auctionTop.getByTestId("order-auction-expected-latest")).toContainText("1,234,000");

    const auctionBox = (await auctionTop.boundingBox())!;
    const firstRowAfter = (await dialog.locator("[data-book-row]").first().boundingBox())!;
    expect(Math.abs(auctionBox.y - colheadBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(auctionBox.height - colheadBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(firstRowAfter.y - firstRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(firstRowAfter.height - firstRowBefore.height)).toBeLessThanOrEqual(1);
    await assertPhoneSlotFits(auctionTop);
    await expectNoHorizontalScroll(page);

    await dialog.getByRole("tab", { name: "체결", exact: true }).click();
    await expect(dialog.getByTestId("order-auction-top")).toHaveCount(0);
  });
});

test("390×844 모바일에서 호가 복기를 켜고 봉을 고르면 호가 시트가 과거 호가·체결과 상태 띠를 보인다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  const midnight = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
  const at = (hour: number, minute: number) => midnight + hour * 3600 + minute * 60;
  const bars: Bar[] = Array.from({ length: 12 }, (_, i) => ({
    t: at(9, i * 5),
    o: 71_000 + i * 50,
    h: 71_300 + i * 50,
    l: 70_900 + i * 50,
    c: 71_200 + i * 50,
    v: 1_000 + i * 10,
  }));
  const replayDay: BookReplayDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: 70_000,
    covered: [[540, 560]],
    books: [
      {
        minute: 540,
        asks: [
          [71_200, 120],
          [71_300, 230],
        ],
        bids: [
          [71_100, 150],
          [71_000, 260],
        ],
        totalAsk: 1_200,
        totalBid: 2_400,
      },
    ],
    trades: [[540, 32_420, 71_200, 25]],
  };
  const replayTrades: BookReplayTrades = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: 70_000,
    venue: "combined",
    gaps: [],
    cumVolume: 25,
    cumBuyQty: 25,
    cumSellQty: 0,
    strength: 100,
    trades: [{ secondOfDay: 32_420, price: 71_200, quantity: 25, side: "buy", venue: "krx" }],
  };

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    windows: [
      {
        id: "cell-0",
        link: "a",
        kind: "chart",
        symbol: CODE,
        venue: "combined",
        period: "5m",
        chartSettings: { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 25 },
      },
    ],
    placement: { v: 1, dock: { root: { kind: "group", id: "g-chart", tabs: ["cell-0"], active: "cell-0" }, floats: [] }, canvas: null },
    revision: layout.revision + 1,
  });
  scenario.reply((url) => url.pathname === "/api/bars", {
    body: { symbol: CODE, venue: "combined", period: "5m", bars, current: null, nextBefore: at(8, 55), seq: null },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshotOf(80_000) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: sampleTrades(80_000), skippedRows: 0 },
  });
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay`, { body: replayDay });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/trades`, { body: replayTrades });

  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  await page.getByTestId("phone-replay-toggle").click();
  const phoneToolbar = page.getByRole("toolbar", { name: "호가 복기 툴바" });
  await expect(phoneToolbar).toBeVisible();

  const barPos = await page.evaluate((t) => {
    const probe = window.chartProbes.find((p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith("칸 1: "));
    if (!probe) throw new Error("차트 프로브가 없습니다");
    const x = probe.chart.timeScale().timeToCoordinate(t);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (x === null || x < 0 || x > probe.chart.timeScale().width()) throw new Error("봉이 차트 화면 밖입니다");
    return { x: box.x + x, y: box.y + box.height * 0.5 };
  }, toChartTime(at(9, 0)));
  await page.mouse.move(barPos.x, barPos.y);
  await expect(phoneToolbar.getByTestId("tick-replay-clock")).toHaveText("09:00:00");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  await page.locator("[class*='grid-area:mhead']").getByRole("button", { name: "호가", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "삼성전자 호가", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("phone-book-body")).toHaveAttribute("data-replay", "past");
  await expect(dialog.getByTestId("replay-strip")).toContainText("수집 호가 · 11/09 09:04:59");
  await expect(dialog.getByTestId("phone-book-ladder")).toContainText("71,200");
  await expect(dialog.getByTestId("phone-book-totals")).toContainText("1,200");
  await expect(dialog.getByTestId("phone-book-totals")).toContainText("2,400");
  await expectNoHorizontalScroll(page);

  await dialog.getByRole("tab", { name: "체결", exact: true }).click();
  await expect(dialog.getByTestId("phone-book-trades")).toContainText("71,200");
  await expect(dialog.getByTestId("replay-strip")).toContainText("수집 체결 · 11/09 09:04:59");

  await dialog.getByRole("button", { name: "호가 닫기", exact: true }).click();
  await expect(dialog).toBeHidden();
});
