import type { Locator } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BookReplayDay } from "../src/api/generated/BookReplayDay";
import type { BookReplayTradesDay } from "../src/api/generated/BookReplayTradesDay";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { QuoteDepthPoint } from "../src/api/generated/QuoteDepthPoint";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { toChartTime } from "../src/lib/time";
import { installChartProbe } from "./chart-probe";
import { CONNECTED_KIWOOM } from "./fixtures/scenario";
import { cell, chartOf, expect, pollSaved, type Scenario, test } from "./harness";
import { FUNDAMENTAL_FIGURES, nxtTraded } from "./order-window";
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

function activeFeedSubs(scenario: Scenario, kind: "book" | "trades"): number {
  const active = new Set<string>();
  for (const m of scenario.live.messages) {
    if (m.type === "subscribe_feed" && m.kind === kind) active.add(m.sub);
    else if (m.type === "unsubscribe") active.delete(m.sub);
  }
  return active.size;
}

test.use({ ...PHONE, clockStart: "20261109103000" });

test.beforeEach(({ scenario }) => {
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, {
    body: { symbol: CODE, upperLimit: 95_000, lowerLimit: 50_000, ...FUNDAMENTAL_FIGURES },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/investor-days`, {
    body: { symbol: CODE, from: "2026-08-11", to: "2026-11-09", unit: "amount", coverage: { kind: "whole_range" }, source: "kiwoom", skippedDays: [], undatedRows: [], days: [], estimatedDays: [] },
  });
});

test("종목 허브 호가 구획은 5단(10줄·44px 이상)·10단 확장·체결 전환·이탈 시 구독 해지를 지킨다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshotOf(70_000) });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: sampleTrades(70_000), skippedRows: 0 },
  });

  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const header = page.getByTestId("phone-stock-header");
  const headerMetrics = await header.evaluate((el) => {
    const price = el.querySelector("[data-testid='phone-stock-price']")!;
    const style = getComputedStyle(price);
    return {
      priceFontSize: parseFloat(style.fontSize),
      priceFontWeight: Number(style.fontWeight),
      hasAttribution: el.querySelector("a[href='https://www.tradingview.com/']") !== null,
    };
  });
  expect(headerMetrics.priceFontSize).toBe(28);
  expect(headerMetrics.priceFontWeight).toBe(600);
  expect(headerMetrics.hasAttribution).toBe(false);

  const bookSub = await latestFeedSub(scenario, "book", CODE);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000) });
  expect(activeFeedSubs(scenario, "book")).toBe(1);
  expect(activeFeedSubs(scenario, "trades")).toBe(0);

  const rows = page.locator("[data-book-row]");
  await expect(rows).toHaveCount(10);
  const rowMetrics = await rows.evaluateAll((nodes) =>
    nodes.map((node) => ({
      height: Math.round(node.getBoundingClientRect().height),
      tabular: getComputedStyle(node).fontFeatureSettings.includes("tnum") || getComputedStyle(node).fontVariantNumeric.includes("tabular-nums"),
    })),
  );
  for (const metric of rowMetrics) {
    expect(metric.height).toBeGreaterThanOrEqual(44);
    expect(metric.tabular).toBe(true);
  }
  await expectTouchTargets(page);
  await expectNoHorizontalScroll(page);

  await page.getByRole("button", { name: "10단계", exact: true }).click();
  await expect(rows).toHaveCount(20);
  await expect(page.getByTestId("phone-stock-chart-stage")).toHaveAttribute("data-chart-height", "collapsed");

  const sectionTabs = page.getByRole("tablist", { name: "종목 구획" });
  await sectionTabs.getByRole("tab", { name: "체결", exact: true }).click();

  await pollSaved(() => activeFeedSubs(scenario, "book")).toBe(0);
  const tradeSub = await latestFeedSub(scenario, "trades", CODE);
  expect(activeFeedSubs(scenario, "trades")).toBe(1);

  const tradeRows = page.locator("[data-trade-row]");
  await expect(tradeRows).toHaveCount(2);
  const tradeHeights = await tradeRows.evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
  for (const height of tradeHeights) expect(height).toBeGreaterThanOrEqual(44);

  await sectionTabs.getByRole("tab", { name: "정보", exact: true }).click();
  await pollSaved(() => scenario.live.messages.some((m) => m.type === "unsubscribe" && m.sub === tradeSub)).toBe(true);
  expect(activeFeedSubs(scenario, "book")).toBe(0);
  expect(activeFeedSubs(scenario, "trades")).toBe(0);
});

test("지수 종목에서는 호가·체결 구독을 보내지 않고 빈 안내를 보인다", async ({ page, scenario }) => {
  await page.goto("/?screen=stock&code=IDX:001&section=book");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(page.getByText("지수는 호가를 제공하지 않습니다")).toBeVisible();
  expect(scenario.live.messages.some((m) => m.type === "subscribe_feed" && (m.kind === "book" || m.kind === "trades"))).toBe(false);
});

test("연결 전 상태에서는 호가 구획 안에 안내 카드를 보이고 구독을 보내지 않는다", async ({ page, scenario }) => {
  scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "disconnected", message: "연결 안 됨" };
  scenario.live.status({ realtime: "notConnected", since: Math.floor(scenario.now / 1000), backfilling: false });
  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  const bookBody = page.getByTestId("phone-book-body");
  await expect(bookBody.getByRole("region", { name: "시세 연결 안내" })).toBeVisible();
  expect(scenario.live.messages.some((m) => m.type === "subscribe_feed" && m.kind === "book")).toBe(false);
});

test("VI 발동 중 예상 체결 표시가 호가 구획 머리에 보이고 NXT 불가 종목은 통합 배지를 표시한다", async ({ page, scenario }) => {
  const ui = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...ui, venue: "nxt", revision: ui.revision + 1 });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}`, {
    body: { code: CODE, name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: false },
  });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshotOf(70_000) });

  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

  const bookBody = page.getByTestId("phone-book-body");
  await expect(bookBody.getByText("통합", { exact: true })).toBeVisible();

  const colheadBefore = (await bookBody.getByTestId("phone-book-colhead").boundingBox())!;
  const tabBefore = (await page.getByRole("tablist", { name: "종목 구획" }).boundingBox())!;
  const firstRowBefore = (await bookBody.locator("[data-book-row]").first().boundingBox())!;

  const bookSub = await latestFeedSub(scenario, "book", CODE);
  const triggeredAt = REG_SEC - 20;
  scenario.live.emit({
    type: "vi_update",
    state: { symbol: CODE, market: "krx", active: true, direction: "up", triggerPrice: 77_000, base: 70_000, triggeredAt, releasedAt: null },
  });
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000, triggeredAt + 5, { price: 77_200, qty: 300 }) });

  const viTop = bookBody.getByTestId("order-vi-top");
  await expect(viTop).toBeVisible();
  await expect(bookBody.getByTestId("phone-book-colhead")).toHaveCount(0);
  await expect(bookBody.getByTestId("order-vi-expected-latest")).toContainText("77,200");

  const viTopBox = (await viTop.boundingBox())!;
  const tabAfter = (await page.getByRole("tablist", { name: "종목 구획" }).boundingBox())!;
  const firstRowAfter = (await bookBody.locator("[data-book-row]").first().boundingBox())!;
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

  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
    body: { symbol: CODE, venue: "combined", trades: sampleTrades(70_000), skippedRows: 0 },
  });
  const sectionTabs = page.getByRole("tablist", { name: "종목 구획" });
  await sectionTabs.getByRole("tab", { name: "체결", exact: true }).click();
  await expect(page.getByTestId("order-vi-top")).toHaveCount(0);
  await sectionTabs.getByRole("tab", { name: "호가", exact: true }).click();
  await expect(page.getByTestId("order-vi-top")).toBeVisible();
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

  test("390px 호가 구획에서 동시호가 전환 시 세로 점프가 0이고 넘침·겹침이 없으며 체결 구획에서는 숨긴다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: snapshotOf(70_000) });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, {
      body: { symbol: CODE, venue: "combined", trades: sampleTrades(70_000), skippedRows: 0 },
    });

    await page.goto(`/?screen=stock&code=${CODE}&section=book`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    const bookBody = page.getByTestId("phone-book-body");
    const colhead = bookBody.getByTestId("phone-book-colhead");
    await expect(colhead).toBeVisible();
    const colheadBefore = (await colhead.boundingBox())!;
    const firstRowBefore = (await bookBody.locator("[data-book-row]").first().boundingBox())!;

    await page.clock.fastForward(155_000);

    const auctionTop = bookBody.getByTestId("order-auction-top");
    await expect(auctionTop).toBeVisible();
    await expect(colhead).toHaveCount(0);

    const bookSub = await latestFeedSub(scenario, "book", CODE);
    const nowSec = Math.floor((scenario.now + 155_000) / 1000);
    scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000, nowSec, { price: 1_234_000, qty: 98_120_000 }) });
    await expect(auctionTop.getByTestId("order-auction-expected-latest")).toContainText("1,234,000");

    const auctionBox = (await auctionTop.boundingBox())!;
    const firstRowAfter = (await bookBody.locator("[data-book-row]").first().boundingBox())!;
    expect(Math.abs(auctionBox.y - colheadBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(auctionBox.height - colheadBefore.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(firstRowAfter.y - firstRowBefore.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(firstRowAfter.height - firstRowBefore.height)).toBeLessThanOrEqual(1);
    await assertPhoneSlotFits(auctionTop);
    await expectNoHorizontalScroll(page);

    await page.getByRole("tablist", { name: "종목 구획" }).getByRole("tab", { name: "체결", exact: true }).click();
    await expect(page.getByTestId("order-auction-top")).toHaveCount(0);
  });
});

test("390×844 모바일에서 호가 복기를 켜고 봉을 고르면 호가·체결 구획이 과거 자료와 상태 띠를 보인다", async ({ page, scenario }) => {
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
  const replayTradesDay: BookReplayTradesDay = {
    symbol: CODE,
    date: "20261109",
    coverage: "collected",
    previousClose: 70_000,
    nxtEnabled: true,
    gaps: [],
    trades: [[32_420, 71_200, 25, 1, 1]],
  };

  await page.addInitScript(() => {
    localStorage.setItem(
      "vally.phone.state",
      JSON.stringify({ symbol: "005930", period: "5m", lastMinute: "5m" }),
    );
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
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/book-replay/trades-day`, { body: replayTradesDay });

  await page.goto(`/?screen=stock&code=${CODE}&section=book`);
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

  const bookBody = page.getByTestId("phone-book-body");
  await expect(bookBody).toHaveAttribute("data-replay", "past");
  await expect(bookBody.getByTestId("replay-strip")).toContainText("수집 호가 · 11/09 09:04:59");
  await expect(bookBody.getByTestId("phone-book-ladder")).toContainText("71,200");
  await expect(bookBody.getByTestId("phone-book-totals")).toContainText("1,200");
  await expect(bookBody.getByTestId("phone-book-totals")).toContainText("2,400");
  await expectNoHorizontalScroll(page);

  await page.getByRole("tablist", { name: "종목 구획" }).getByRole("tab", { name: "체결", exact: true }).click();
  await expect(page.getByTestId("phone-book-trades")).toContainText("71,200");
  await expect(page.getByTestId("replay-strip")).toContainText("수집 체결 · 11/09 09:04:59");
});

test.describe("모바일 정규장 마감 호가", () => {
  test.use({ ...PHONE, clockStart: "20261109154000" });

  const closeAt = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);
  const emptyBook = (): OrderBook => ({
    symbol: CODE,
    asks: [],
    bids: [],
    totalAskQuantity: 0,
    totalBidQuantity: 0,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  });
  const closeDepthPoint = (clock: string, scale: number): QuoteDepthPoint => ({
    t: closeAt(clock),
    asks: [[70_100, 500 * scale], [70_200, 400 * scale]],
    bids: [[70_000, 600 * scale], [69_900, 300 * scale]],
  });

  test("NXT 미지원 종목은 15:30 뒤 잔량 0 실시간 호가가 와도 마감 잔량과 15:30 마감 호가 안내를 유지한다", async ({ page, scenario }) => {
    nxtTraded(scenario, false);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: emptyBook() });

    await page.goto(`/?screen=stock&code=${CODE}&section=book`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    const expectedQuantities = ["260", "245", "230", "215", "200", "250", "265", "280", "295", "310"];
    const bookSub = await latestFeedSub(scenario, "book", CODE);
    scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveBookOf(70_000, closeAt("15:30:00")) });
    const bookBody = page.getByTestId("phone-book-body");
    await expect(bookBody.locator(".phone-stock-book-qty")).toHaveText(expectedQuantities);

    scenario.live.emit({
      type: "feed_book",
      sub: bookSub,
      book: {
        t: closeAt("15:40:05"),
        asks: [{ price: 70_100, qty: 0 }, { price: 70_200, qty: 0 }],
        bids: [{ price: 70_000, qty: 0 }, { price: 69_900, qty: 0 }],
        totalAskQty: 0,
        totalBidQty: 0,
        expected: null,
      },
    });
    await expect(bookBody.getByTestId("closing-book")).toHaveText("15:30 마감 호가");
    await expect(bookBody.locator(".phone-stock-book-qty")).toHaveText(expectedQuantities);
    await expectNoHorizontalScroll(page);
  });

  test("NXT 미지원 종목은 15:30 뒤 빈 호가로 새로 열어도 서버 마감 호가와 15:30 마감 호가 안내를 보인다", async ({ page, scenario }) => {
    nxtTraded(scenario, false);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: emptyBook() });
    scenario.on(
      (url) => url.pathname === `/api/symbols/${CODE}/quote-depth` && url.searchParams.get("source") === "close" && url.searchParams.get("period") === "1m",
      () => ({
        body: {
          available: true,
          venue: "combined",
          source: "close",
          days: [],
          points: [
            closeDepthPoint("15:29:00", 2),
            { t: closeAt("15:30:00"), asks: [[70_100, 0]], bids: [[70_000, 0]] },
            closeDepthPoint("15:31:00", 9),
          ],
        },
      }),
    );

    await page.goto(`/?screen=stock&code=${CODE}&section=book`);
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);

    const bookBody = page.getByTestId("phone-book-body");
    await expect(bookBody.getByTestId("closing-book")).toHaveText("15:30 마감 호가");
    await expect(bookBody.locator(".phone-stock-book-qty")).toHaveText(["800", "1,000", "1,200", "600"]);
    await expectNoHorizontalScroll(page);
  });
});
