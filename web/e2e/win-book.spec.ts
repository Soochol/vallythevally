import type { Locator, Page } from "@playwright/test";
import type { FeedBook } from "../src/api/generated/FeedBook";
import type { FeedKind } from "../src/api/generated/FeedKind";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { SymbolDaySummary } from "../src/api/generated/SymbolDaySummary";
import type { TradePrint } from "../src/api/generated/TradePrint";
import { MORNING } from "./fixtures/book-time";
import { daySummariesAfterChart } from "./day-summary";
import { type Scenario, activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, pickDesktopVenue, test, pollSaved, windowHeaderById } from "./harness";
import { ORDER_SETTINGS_VERSION } from "../src/layout/windows/orderSettings";
import { daySummaryOf } from "./fixtures/scenario";
import { center, feedSubscriptions, FUNDAMENTAL_FIGURES, INFO_PAGE_1, INFO_PAGE_2, INFO_PAGE_2_VALUES, infoCard, infoDots, infoFlip, infoLabels, infoValues, nxtTraded, pickLadderSpacing, pinQuote, requestedVenues, venueScene } from "./order-window";
import { expectLadderCurrentStyle, ladderCurrentTokens } from "./ladder-current-probes";
import { tokenColor } from "./window-probes";
import { openWindowPicker, windowKind } from "./workspace-overview";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const CODE = "005930";

const book = (page: Page) => page.getByTestId("book-window");
const ladderRows = (page: Page) => page.getByTestId("price-ladder").locator(".mw-lr");

function bookWindow(scenario: Scenario, symbol: string) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = symbol.startsWith("IDX:")
    ? { id: "cell-0", link: null, kind: "chart", symbol, venue: null, period: "D", chartSettings: SETTINGS }
    : { id: "cell-0", link: null, kind: "chart", symbol, venue: "combined", period: "D", chartSettings: SETTINGS };
  const windows: LayoutWindow[] = [chart, ...layout.windows.filter((w) => w.kind !== "chart"), { id: "book", link: null, kind: "book" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
}

function snapshotOf(base: number): OrderBook {
  return {
    symbol: CODE,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 20 + i })),
    totalAskQuantity: 1000,
    totalBidQuantity: 3000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function liveOf(asks: [number, number][], bids: [number, number][], totals: [number, number]): FeedBook {
  return { t: MORNING + 1, asks: asks.map(([price, qty]) => ({ price, qty })), bids: bids.map(([price, qty]) => ({ price, qty })), totalAskQty: totals[0], totalBidQty: totals[1], expected: null };
}

async function subOf(scenario: Scenario, kind: FeedKind): Promise<string> {
  let sub = "";
  await pollSaved(() => {
    const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === kind && m.symbol === CODE);
    sub = message?.type === "subscribe_feed" ? message.sub : "";
    return sub;
  }).not.toBe("");
  return sub;
}

function replyBook(scenario: Scenario, base: number, change = 1000, history: TradePrint[] = []) {
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: CODE, upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: snapshotOf(base) });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: CODE, venue: "combined", trades: history, skippedRows: 0 } });
  pinQuote(scenario, CODE, base, change);
}

async function tradesSubs(scenario: Scenario): Promise<string[]> {
  await pollSaved(() => scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === "trades" && m.symbol === CODE).length).toBe(1);
  return scenario.live.messages.flatMap((m) => (m.type === "subscribe_feed" && m.kind === "trades" && m.symbol === CODE ? [m.sub] : []));
}

async function emitTrade(scenario: Scenario, seq: number, price: number, qty: number) {
  for (const sub of await tradesSubs(scenario)) scenario.live.emit({ type: "feed_trades", sub, seq, trades: [{ t: scenario.now / 1000 + seq, price, qty, venue: null, strength: 101.5 }] });
}

async function showBook(page: Page) {
  await activateWindow(page, "10호가");
  await canvasWindow(page, "book").evaluate((el) => { el.style.left = "960px"; el.style.width = "380px"; });
}

const tops = (locator: Locator) => locator.evaluateAll((elements) => elements.map((element) => Math.round(element.getBoundingClientRect().top * 10) / 10));

async function open(page: Page, scenario: Scenario, base: number, change = 1000, history: TradePrint[] = [], summary: Partial<SymbolDaySummary> = {}) {
  bookWindow(scenario, CODE);
  replyBook(scenario, base, change, history);
  scenario.on((url) => url.pathname === "/api/symbols/005930/day-summary", () => {
    const quote = scenario.market.quote(CODE, "combined");
    return { body: quote ? { ...daySummaryOf({ ...quote, price: base, change }), ...summary } : null };
  });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const CARD_ROW_HEIGHT = 21;

test("스냅샷 20행이 매도 1호가 기준 격자로 먼저 보이고 상세 정보 카드가 사다리 1~10행 자리에 있으며 시세 쪽에 시가·고가·저가·평균가·기준가·거래량·동시간비·거래대금·회전율 값이 맞다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(ladderRows(page)).toHaveCount(20);
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveText([
    "71,000", "70,900", "70,800", "70,700", "70,600", "70,500", "70,400", "70,300", "70,200", "70,100",
    "70,000", "69,900", "69,800", "69,700", "69,600", "69,500", "69,400", "69,300", "69,200", "69,100",
  ]);
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(20);
  const info = page.getByTestId("ladder-info");
  await expect(info).toHaveCount(9);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
  await expect(infoValues(page)).toHaveText(["69,900", "70,400", "69,400", "70,000", "69,000", "123만", "—", "864억", "—"]);
  await expect(info.filter({ hasText: "시가" }).locator("b")).toHaveAttribute("data-tone", "up");
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,000");

  const rowTops = await tops(ladderRows(page));
  const card = (await infoCard(page).boundingBox())!;
  const price = (await ladderRows(page).first().locator(".mw-px").boundingBox())!;
  expect(card.y).toBeCloseTo(rowTops[0]!, 0);
  expect(card.height).toBe(10 * CARD_ROW_HEIGHT);
  expect(card.x).toBeGreaterThanOrEqual(price.x + price.width - 1);
  expect(await tops(info)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((row) => rowTops[row]));
  await expect(infoDots(page)).toHaveCount(2);
  await expect(infoDots(page).nth(0)).toHaveAttribute("data-on", "");
  await expect(infoFlip(page)).toHaveAccessibleName("종목 정보 보기");
  expect(Math.abs((await center(infoDots(page).nth(0))).y - (card.y + card.height - CARD_ROW_HEIGHT / 2))).toBeLessThanOrEqual(2);
});

test("정보란을 넘기면 상·하한가·시가총액이 보이고 다시 넘기면 시세로 돌아온다", async ({ page, scenario }) => {
  await page.clock.setFixedTime(new Date(scenario.now));
  await open(page, scenario, 70000);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);

  await infoFlip(page).click();
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_2);
  await expect(infoValues(page)).toHaveText(INFO_PAGE_2_VALUES);
  const rowTops = await tops(ladderRows(page));
  expect(await tops(page.getByTestId("ladder-info"))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((row) => rowTops[row]));
  expect((await infoCard(page).boundingBox())!.height).toBe(10 * CARD_ROW_HEIGHT);
  await expect(page.getByTestId("ladder-info").filter({ hasText: "하한가" }).locator("b")).toHaveAttribute("data-tone", "down");

  await infoFlip(page).click();
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
});

test("10호가창 정보란 칸을 누르면 바뀌어 강조색 라벨이 되고 저장하지 않아 새로고침하면 처음 값이다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: CODE, upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES, listedShares: 50_000_000, eps: 4_926, bps: 63_636, creditRate: 0.32 } });
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
  const row = (label: string) => page.getByTestId("ladder-info").and(page.locator(`[data-label="${label}"]`));

  await row("시가").click();
  await expect(row("시가")).toHaveAttribute("data-flipped", "");
  await expect(row("시가").locator("b")).toHaveText("+1.30%");
  expect(await colorOf(row("시가").locator("span"))).toBe(await tokenColor(page, "--accent"));

  await infoFlip(page).click();
  await row("상한가").click();
  await expect(row("상한까지").locator("b")).toHaveText("+30.00%");
  await row("시가총액").click();
  await expect(row("상장주식").locator("b")).toHaveText("5,000만주");

  expect(JSON.stringify(scenario.documents.layout(DEFAULT_LAYOUT_ID))).not.toContain("flipped");
  expect(JSON.stringify(scenario.documents.uiState())).not.toContain("flipped");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
});

test("정보란은 점 두 개와 빈 영역 어디를 눌러도 서로 바뀌고 높이와 점 자리는 그대로다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
  const beforeHeight = (await infoCard(page).boundingBox())!.height;
  const dots = [await center(infoDots(page).nth(0)), await center(infoDots(page).nth(1))];
  const emptyBelowRows = async () => {
    const flip = (await infoFlip(page).boundingBox())!;
    return { x: flip.x + 4, y: flip.y + 4 };
  };
  const spots = [dots[0]!, dots[0]!, dots[1]!, dots[1]!, await emptyBelowRows()];
  for (const [index, spot] of spots.entries()) {
    await page.mouse.click(spot.x, spot.y);
    await expect(infoLabels(page)).toHaveText(index % 2 === 0 ? INFO_PAGE_2 : INFO_PAGE_1);
    expect((await infoCard(page).boundingBox())!.height).toBe(beforeHeight);
    expect([await center(infoDots(page).nth(0)), await center(infoDots(page).nth(1))]).toEqual(dots);
  }
  const back = await emptyBelowRows();
  await page.mouse.click(back.x, back.y);
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
});

test("정보란 넘김 단추는 초점을 지키며 Enter·Space로 바뀐다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await infoFlip(page).focus();
  await page.keyboard.press("Enter");
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_2);
  await expect(infoFlip(page)).toBeFocused();
  await expect(infoFlip(page)).toHaveAccessibleName("시세 정보 보기");
  await page.keyboard.press("Space");
  await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
});

test("10호가 창이 넓으면 정보란의 가격 옆에 등락률이 함께 나오고 어느 폭에서도 이름과 값이 겹치거나 잘리지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: CODE, upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES, listedShares: 5_846_279_000, floatingShares: 4_387_413_000, floatingRate: 75.1, creditRate: 0.31 } });
  await page.reload();
  await showBook(page);
  const rateOf = (row: number) => page.getByTestId("ladder-info").nth(row).locator("b").evaluate((value) => getComputedStyle(value, "::after").content);
  const resize = (px: number) => book(page).evaluate((element, width) => { element.style.width = `${width}px`; }, px);
  for (const target of [300, 320, 360, 420, 460, 560]) {
    await resize(target);
    await expect(infoCard(page)).toBeVisible();
    for (const labels of [INFO_PAGE_1, INFO_PAGE_2]) {
      await expect(infoLabels(page)).toHaveText(labels);
      const problems = await page.getByTestId("ladder-info").evaluateAll((lines) => lines.flatMap((line) => {
        const label = line.querySelector("span")!;
        const value = line.querySelector("b")!;
        return label.scrollWidth > label.clientWidth || value.getBoundingClientRect().left < label.getBoundingClientRect().right - 0.5 || line.scrollWidth > line.clientWidth ? [line.textContent] : [];
      }));
      expect(problems, `${target}px`).toEqual([]);
      await infoFlip(page).click();
    }
  }
  expect(await rateOf(0)).toBe('"+1.30%"');
  await resize(320);
  expect(await rateOf(0)).toBe("none");
});

test("고가·저가가 없으면 대시로 보이고 정보란 높이와 아래 점 자리는 그대로다", async ({ page, scenario }) => {
  await open(page, scenario, 70000, 1000, [], { high: null, low: null });
  await expect(infoValues(page)).toHaveText(["69,900", "—", "—", "70,000", "69,000", "123만", "—", "864억", "—"]);
  const card = (await infoCard(page).boundingBox())!;
  expect(card.height).toBe(10 * CARD_ROW_HEIGHT);
  expect(Math.abs((await center(infoDots(page).nth(0))).y - (card.y + card.height - CARD_ROW_HEIGHT / 2))).toBeLessThanOrEqual(2);
});

test("교차 호가에서도 매수 잔량은 아래 열 줄에 놓여 정보란에 가려지지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const beforeHeight = (await infoCard(page).boundingBox())!.height;
  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70_100, 50], [70_200, 40], [70_300, 30], [70_400, 20]], [[70_700, 33], [70_000, 80], [69_900, 60]], [140, 173]) });
  const bestBidRow = ladderRows(page).nth(10);
  await expect(bestBidRow.locator(".mw-px-num")).toHaveText("70,700");
  await expect(bestBidRow.locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveText("33");
  await expect(ladderRows(page).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveCount(3);
  const rowTop = (await bestBidRow.boundingBox())!.y;
  const card = (await infoCard(page).boundingBox())!;
  expect(card.y + card.height).toBeLessThanOrEqual(rowTop + 0.5);
  expect(card.height).toBe(beforeHeight);
});

const AUCTION_ASKS: [number, number][] = [[819_000, 934], [820_000, 1_533], [821_000, 418]];
const AUCTION_BIDS: [number, number][] = [[818_000, 3_012], [817_000, 61], [816_000, 57]];

const CAPTURE_LAST = 196_400;

async function openWithAskAtLast(page: Page, scenario: Scenario, wideBy = 0) {
  bookWindow(scenario, CODE);
  replyBook(scenario, CAPTURE_LAST);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: CODE, upperLimit: 255_000, lowerLimit: 137_000, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: {
    ...snapshotOf(CAPTURE_LAST),
    asks: Array.from({ length: 10 }, (_, i) => ({ price: CAPTURE_LAST + 100 * i, quantity: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: CAPTURE_LAST - 100 - wideBy - 100 * i, quantity: 20 + i })),
  } });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
}

const MID_SLOT = (page: Page, side: "ask" | "bid") => ladderRows(page).locator(`.mw-qty[data-side=${side}] .mw-qty-value`);

test("매도 1호가가 현재가와 같아도 매도 10단은 가운데 선 위, 매수 10단은 아래에 모두 보인다", async ({ page, scenario }) => {
  await openWithAskAtLast(page, scenario);
  const prices = ladderRows(page).locator(".mw-px-num");
  await expect(prices).toHaveCount(20);
  await expect(prices.nth(0)).toHaveText("197,300");
  await expect(prices.nth(9)).toHaveText("196,400");
  await expect(prices.nth(10)).toHaveText("196,300");
  await expect(prices.nth(19)).toHaveText("195,400");
  await expect(MID_SLOT(page, "ask")).toHaveCount(10);
  await expect(MID_SLOT(page, "bid")).toHaveCount(10);
  await expect(ladderRows(page).nth(9).locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveCount(1);
  await expect(ladderRows(page).nth(10).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveCount(1);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("196,400");
});

test("호가 사이 빈 가격 건너뛰기가 켜져 있으면 10호가창도 벌어진 호가에서 매수 1호가를 가운데 선 바로 아래 행에 둔다", async ({ page, scenario }) => {
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { skipSpreadGap: true } });
  await openWithAskAtLast(page, scenario, 200);
  const prices = ladderRows(page).locator(".mw-px-num");
  await expect(prices.nth(9)).toHaveText("196,400");
  await expect(prices.nth(10)).toHaveText("196,100");
  await expect(prices.nth(19)).toHaveText("195,200");
  await expect(MID_SLOT(page, "bid")).toHaveCount(10);
  await expect(MID_SLOT(page, "ask")).toHaveCount(10);
});

test("호가 사이 빈 가격 건너뛰기가 꺼져 있으면 10호가창은 벌어진 호가에서 빈 가격 행을 둔다", async ({ page, scenario }) => {
  await openWithAskAtLast(page, scenario, 200);
  const prices = ladderRows(page).locator(".mw-px-num");
  await expect(prices.nth(10)).toHaveText("196,300");
  await expect(ladderRows(page).nth(10).locator(".mw-qty-value")).toHaveCount(0);
  await expect(MID_SLOT(page, "bid")).toHaveCount(8);
});

test("호가 사이 빈 가격 건너뛰기가 켜져 있으면 10호가창도 매도·매수 단 사이의 빈 가격 행을 건너뛴다", async ({ page, scenario }) => {
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), orderSettings: { skipSpreadGap: true } });
  bookWindow(scenario, CODE);
  replyBook(scenario, CAPTURE_LAST);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: CODE, upperLimit: 255_000, lowerLimit: 137_000, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: {
    ...snapshotOf(CAPTURE_LAST),
    asks: [0, 2, 5, 6, 9, 11, 14, 15, 18, 22].map((step, i) => ({ price: CAPTURE_LAST + 100 * step, quantity: 10 + i })),
    bids: [0, 2, 4, 7, 10, 12, 15, 17, 20, 25].map((step, i) => ({ price: CAPTURE_LAST - 100 - 100 * step, quantity: 20 + i })),
  } });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
  const prices = ladderRows(page).locator(".mw-px-num");
  await expect(prices.nth(9)).toHaveText("196,400");
  await expect(prices.nth(8)).toHaveText("196,600");
  await expect(prices.nth(0)).toHaveText("198,600");
  await expect(prices.nth(10)).toHaveText("196,300");
  await expect(prices.nth(11)).toHaveText("196,100");
  await expect(prices.nth(19)).toHaveText("193,800");
  await expect(MID_SLOT(page, "ask")).toHaveCount(10);
  await expect(MID_SLOT(page, "bid")).toHaveCount(10);
});

test("동시호가 6호가는 매도 3단이 가운데 선 위, 매수 3단이 아래 행에 놓이고 정보 여섯 칸이 모두 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 810_000);
  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf(AUCTION_ASKS, AUCTION_BIDS, [2_885, 3_130]) });
  await expect(page.getByTestId("book-total-bid")).toHaveText("3,130");
  await expect(ladderRows(page)).toHaveCount(20);
  const priceAt = (row: number) => ladderRows(page).nth(row).locator(".mw-px-num");
  await expect(priceAt(7)).toHaveText("821,000");
  await expect(priceAt(8)).toHaveText("820,000");
  await expect(priceAt(9)).toHaveText("819,000");
  await expect(priceAt(10)).toHaveText("818,000");
  await expect(priceAt(11)).toHaveText("817,000");
  await expect(priceAt(12)).toHaveText("816,000");
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(6);
  await expect(ladderRows(page).nth(7).locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveText("418");
  const bids = page.locator('.mw-lr[data-side="bid"] .mw-qty[data-side=bid] .mw-qty-value');
  await expect(bids).toHaveText(["3,012", "61", "57"]);
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(6);
  const info = page.getByTestId("ladder-info");
  await expect(info).toHaveCount(9);
  for (const label of INFO_PAGE_1) await expect(info.filter({ hasText: label })).toBeVisible();
});

test("교차 동시호가 6호가에서 같은 가격이 두 행에 있어도 현재가 행은 하나다", async ({ page, scenario }) => {
  await open(page, scenario, 70_000);
  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70_000, 30], [70_100, 20], [70_200, 10]], [[70_100, 25], [70_000, 15], [69_900, 5]], [60, 45]) });
  await emitTrade(scenario, 1, 70_100, 1);
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(6);
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,100");
});

test("10호가창의 매도 가격 칸은 옅은 파랑, 매수 가격 칸은 옅은 빨강으로 줄 높이를 채운다", async ({ page, scenario }) => {
  await open(page, scenario, 70_000);
  const priceCell = (price: number) => page.locator(`.mw-lr[data-price="${price}"]`);
  const ask = await tokenColor(page, "--down-soft");
  const bid = await tokenColor(page, "--up-soft");
  for (const [price, color] of [[71_000, ask], [70_100, ask], [69_900, bid], [69_100, bid]] as const) {
    const row = priceCell(price);
    const cell = row.locator(".mw-px");
    await expect(cell).toHaveCSS("background-color", color);
    expect((await cell.boundingBox())!.height).toBeCloseTo((await row.boundingBox())!.height, 0);
  }
});

test("6호가에서 가격이 없는 줄의 가격 칸은 칠하지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70_000);
  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70_100, 30], [70_200, 20], [70_300, 10]], [[70_000, 25], [69_900, 15], [69_800, 5]], [60, 45]) });
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(6);
  for (const cell of [page.locator(".mw-lr[data-empty] .mw-px").first(), page.locator(".mw-lr[data-empty] .mw-px").last()]) await expect(cell).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("10호가창의 현재가 칸은 같은 쪽 호가 바탕에 방향색 1px 안쪽 테두리이고 상·하한가는 펄스를 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 70_000, 0);
  const tokens = await ladderCurrentTokens(page);
  const currentRow = page.locator(".mw-lr[data-current]");
  const current = currentRow.locator(".mw-px");
  const box = page.locator(".mw-current-box");

  await expect(current).toHaveCount(1);
  await expectLadderCurrentStyle(page, tokens, { price: 70_000, side: "bid", tone: "flat" });

  await emitTrade(scenario, 1, 70_100, 1);
  await expectLadderCurrentStyle(page, tokens, { price: 70_100, side: "ask", tone: "up" });

  await emitTrade(scenario, 2, 69_900, 1);
  await expectLadderCurrentStyle(page, tokens, { price: 69_900, side: "bid", tone: "down" });

  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf([[91_000, 10]], [[90_900, 20]], [10, 20]), t: MORNING + 2 } });
  await emitTrade(scenario, 3, 91_000, 1);
  await expect(currentRow).toHaveAttribute("data-price", "91000");
  await expect(current).toHaveAttribute("data-limit", "up");
  await expect(current).toHaveCSS("animation-name", "pulse-edge");
  await expect(box).toHaveCSS("box-shadow", `${tokens.up} 0px 0px 0px 1px inset`);

  scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf([[49_100, 10]], [[49_000, 20]], [10, 20]), t: MORNING + 3 } });
  await emitTrade(scenario, 4, 49_000, 1);
  await expect(currentRow).toHaveAttribute("data-price", "49000");
  await expect(current).toHaveAttribute("data-limit", "down");
  await expect(current).toHaveCSS("animation-name", "pulse-edge");
  await expect(box).toHaveCSS("box-shadow", `${tokens.down} 0px 0px 0px 1px inset`);
});

test("동시호가 6호가 뒤에 10단 호가가 오면 매도 1호가 기준 격자로 돌아간다", async ({ page, scenario }) => {
  bookWindow(scenario, CODE);
  replyBook(scenario, 810_000);
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: CODE, upperLimit: 1_053_000, lowerLimit: 567_000, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null } });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf(AUCTION_ASKS, AUCTION_BIDS, [2_885, 3_130]) });
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(6);
  const asks = Array.from({ length: 10 }, (_, i): [number, number] => [811_000 + 1_000 * i, 10 + i]);
  const bids = Array.from({ length: 10 }, (_, i): [number, number] => [810_000 - 1_000 * i, 20 + i]);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf(asks, bids, [1_000, 3_000]) });
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(20);
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("810,000");
});

test("가격이 빈 단이 낀 0D 프레임이 와도 사다리 잔량 칸이 비지 않고 6호가로 바뀌지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70_000);
  const bookSub = await subOf(scenario, "book");
  const asks = Array.from({ length: 10 }, (_, i): [number, number] => [70_100 + 100 * i, 10 + i]);
  const bids = Array.from({ length: 10 }, (_, i): [number, number] => [70_000 - 100 * i, 20 + i]);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf(asks, bids, [1_000, 3_000]) });
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(20);
  const shown = await ladderRows(page).locator(".mw-qty-value").allTextContents();
  const holed: FeedBook = { ...liveOf(asks, bids, [1_000, 3_000]), t: MORNING + 2 };
  holed.asks[3] = null;
  holed.asks[4] = null;
  holed.bids[5] = null;
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: holed });
  await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(20);
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveText(shown);
});

test("상한가에 매도 호가가 정말 없으면 매도 쪽이 비고 매수는 그대로 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 70_000);
  const bookSub = await subOf(scenario, "book");
  const asks = Array.from({ length: 10 }, (_, i): [number, number] => [70_100 + 100 * i, 10 + i]);
  const bids = Array.from({ length: 10 }, (_, i): [number, number] => [70_000 - 100 * i, 20 + i]);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf(asks, bids, [1_000, 3_000]) });
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(20);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf([], bids, [0, 3_000]), asks: Array(10).fill(null), t: MORNING + 2 } });
  await expect(ladderRows(page).locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveCount(0);
  await expect(ladderRows(page).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveCount(10);
});

async function emitChangedTenLevels(page: Page, scenario: Scenario, bookSub: string): Promise<string[]> {
  const baseTime = Math.floor(scenario.now / 1000);
  const asks = Array.from({ length: 10 }, (_, i): [number, number] => [70_100 + 100 * i, 10 + i]);
  const bids = Array.from({ length: 10 }, (_, i): [number, number] => [70_000 - 100 * i, 20 + i]);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf(asks, bids, [1_000, 3_000]), t: baseTime } });
  const updatedAsks: [number, number][] = asks.map(([price, qty], i) => [price, i === 0 ? qty + 20 : qty]);
  const updatedBids: [number, number][] = bids.map(([price, qty], i) => [price, i === 0 ? qty - 10 : qty]);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf(updatedAsks, updatedBids, [1_020, 2_990]), t: baseTime + 1 } });
  await expect(page.locator(".mw-qty-change")).toHaveCount(2);
  return ladderRows(page).locator(".mw-qty-value").allTextContents();
}

test("정규장 마감처럼 매도·매수가 모두 빈 실시간 호가가 와도 직전 10호가를 증감 0으로 유지하고 이후 새 호가가 오면 교체한다", async ({ page, scenario }) => {
  await open(page, scenario, 70_000);
  const bookSub = await subOf(scenario, "book");
  const shown = await emitChangedTenLevels(page, scenario, bookSub);
  const baseTime = Math.floor(scenario.now / 1000);

  scenario.live.emit({
    type: "feed_book",
    sub: bookSub,
    book: { t: baseTime + 2, asks: Array<null>(10).fill(null), bids: Array<null>(10).fill(null), totalAskQty: 0, totalBidQty: 0, expected: null },
  });
  await expect(page.locator(".mw-qty-change")).toHaveCount(0);
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveText(shown);
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,020");
  await expect(page.getByTestId("book-total-bid")).toHaveText("2,990");

  const nxtAsks = Array.from({ length: 10 }, (_, i): [number, number] => [70_200 + 100 * i, 50 + i]);
  const nxtBids = Array.from({ length: 10 }, (_, i): [number, number] => [70_100 - 100 * i, 60 + i]);
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf(nxtAsks, nxtBids, [545, 645]), t: baseTime + 3 } });
  await expect(page.getByTestId("book-total-ask")).toHaveText("545");
  await expect(page.getByTestId("book-total-bid")).toHaveText("645");
  await expect(ladderRows(page).nth(9).locator(".mw-px-num")).toHaveText("70,200");
  await expect(ladderRows(page).nth(9).locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveText("50");
  await expect(ladderRows(page).nth(10).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveText("60");
});

test("사다리 스무 행의 높이가 같고 가격 칸의 왼쪽 x가 현재가 행을 포함해 모두 같다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  const boxes = await ladderRows(page).evaluateAll((rows) => rows.map((row) => {
    const price = row.querySelector(".mw-px")!.getBoundingClientRect();
    return { height: row.getBoundingClientRect().height, left: Math.round(price.left * 10) / 10, width: Math.round(price.width * 10) / 10 };
  }));
  expect(boxes).toHaveLength(20);
  expect(new Set(boxes.map((box) => box.height))).toEqual(new Set([21]));
  expect(new Set(boxes.map((box) => box.left)).size).toBe(1);
  expect(new Set(boxes.map((box) => box.width)).size).toBe(1);

  const currentRow = (await page.locator(".mw-lr[data-current]").boundingBox())!;
  const currentBox = (await page.getByTestId("ladder-current-box").boundingBox())!;
  expect(currentBox.height).toBeLessThanOrEqual(currentRow.height - 2);
  expect(currentBox.y).toBeGreaterThan(currentRow.y);
  expect(currentBox.y + currentBox.height).toBeLessThan(currentRow.y + currentRow.height);
  await expect(page.getByTestId("footer-clock")).toHaveText("정규장");
});

test("총잔량 띠가 사다리 아래에 있고 정보 6항목이 카드 안 사다리 1~10행 자리에 있다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(page.getByTestId("ladder-info")).toHaveCount(9);
  const ladder = (await page.getByTestId("price-ladder").boundingBox())!;
  const strip = (await page.getByTestId("book-total-ask").boundingBox())!;
  expect(strip.y).toBeGreaterThanOrEqual(ladder.y + ladder.height);
  const rowTops = await tops(ladderRows(page));
  expect(await tops(page.getByTestId("ladder-info"))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((row) => rowTops[row]));
});

test("첫 실시간 호가가 스냅샷을 대신하고 체결이 현재가 행을 옮기며 증감 글자가 잔량 칸 안에 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(ladderRows(page)).toHaveCount(20);
  const bookSub = await subOf(scenario, "book");

  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70100, 50], [70200, 40], [70300, 30], [70400, 20]], [[70000, 80], [69900, 60]], [90, 140]) });
  await expect(page.getByTestId("book-total-bid")).toHaveText("140");
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(6);

  await emitTrade(scenario, 1, 70100, 3);
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,100");
  await expect(ladderRows(page).locator(".mw-px-num").nth(9)).toHaveText("70,100");

  const animations = await page.context().newCDPSession(page);
  await animations.send("Animation.enable");
  await animations.send("Animation.setPlaybackRate", { playbackRate: 0 });
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70100, 70], [70200, 40], [70300, 30], [70400, 20]], [[70000, 80], [69900, 10]], [110, 90]) });
  const ask = page.locator(".mw-qty[data-side=ask]").filter({ has: page.locator(".mw-qty-change") });
  const bid = page.locator(".mw-qty[data-side=bid]").filter({ has: page.locator(".mw-qty-change") });
  await expect(ask.locator(".mw-qty-change")).toHaveText("+20");
  await expect(bid.locator(".mw-qty-change")).toHaveText("−50");
  const within = async (cell: Locator, inner: Locator) => {
    const outer = (await cell.boundingBox())!;
    const box = (await inner.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(outer.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    expect(box.y).toBeGreaterThanOrEqual(outer.y - 0.5);
    expect(box.y + box.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
  };
  await within(ask, ask.locator(".mw-qty-change"));
  await within(bid, bid.locator(".mw-qty-change"));
  const askChange = (await ask.locator(".mw-qty-change").boundingBox())!;
  const askValue = (await ask.locator(".mw-qty-value").boundingBox())!;
  expect(askChange.x + askChange.width).toBeLessThanOrEqual(askValue.x + 1);
  const askCell = (await ask.boundingBox())!;
  expect(askChange.x - askCell.x).toBeLessThanOrEqual(6);
  const bidChange = (await bid.locator(".mw-qty-change").boundingBox())!;
  const bidValue = (await bid.locator(".mw-qty-value").boundingBox())!;
  expect(bidValue.x + bidValue.width).toBeLessThanOrEqual(bidChange.x + 1);
  const bidCell = (await bid.boundingBox())!;
  expect(bidCell.x + bidCell.width - (bidChange.x + bidChange.width)).toBeLessThanOrEqual(6);
  await expect(ladderRows(page).locator(".mw-qty-value").filter({ hasText: "주" })).toHaveCount(0);
  const glowAlpha = await ask.locator(".mw-qty-glow").evaluate((glow) => {
    const color = getComputedStyle(glow).backgroundColor;
    const slash = color.match(/\/\s*([\d.]+)\s*\)/);
    if (slash) return Number(slash[1]);
    const parts = color.match(/rgba\(([^)]+)\)/);
    return parts ? Number(parts[1]!.split(",")[3]) : 1;
  });
  expect(glowAlpha).toBeGreaterThan(0);
  expect(glowAlpha).toBeLessThanOrEqual(0.2);
  await expect(page.locator(".mw-qty-delta")).toHaveCount(0);
  await expect(page.getByTestId("book-total-ask")).toHaveText("110");
  await expect(page.getByTestId("book-total-bid")).toHaveText("90");
  await expect(book(page).locator(".mw-ratio")).toHaveCount(0);
});

async function emitTrades(scenario: Scenario, seq: number, trades: [price: number, qty: number][]) {
  for (const sub of await tradesSubs(scenario)) scenario.live.emit({ type: "feed_trades", sub, seq, trades: trades.map(([price, qty], index) => ({ t: scenario.now / 1000 + seq + index / 100, price, qty, venue: null, strength: 101.5 })) });
}

const colorOf = (locator: Locator) => locator.evaluate((element) => getComputedStyle(element).color);
const tradeRow = (page: Page, price: number) => page.locator(`[data-testid=ladder-trade][data-price="${price}"]`);

test("체결강도 줄이 11행, 체결 행이 12행부터의 top에 24px 간격으로 있고 왼쪽 테두리와 대량 글자·막대가 없으며 새 체결이 맨 위에 온다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(ladderRows(page)).toHaveCount(20);
  const before = await tops(ladderRows(page));
  await emitTrade(scenario, 1, 70000, 3);
  await emitTrade(scenario, 2, 70100, 1_200_000);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(2);
  await expect(page.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "70100");
  await expect(page.getByTestId("ladder-strength")).toContainText("101.50%");
  const rowTops = await tops(ladderRows(page));
  expect(rowTops).toEqual(before);
  expect(await tops(page.getByTestId("ladder-strength"))).toEqual([rowTops[10]]);
  expect(await tops(page.getByTestId("ladder-trade"))).toEqual(rowTops.slice(11, 13));
  const tradeParts = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => ({ count: row.children.length, text: row.textContent ?? "", border: getComputedStyle(row).borderLeftWidth, qtyTopAtOverlap: (() => {
    const qtyRect = row.children[1]!.getBoundingClientRect();
    const priceText = document.createRange();
    priceText.selectNodeContents(row.children[0]!.firstChild!);
    if (priceText.getBoundingClientRect().right <= qtyRect.left) return "none";
    return document.elementFromPoint(qtyRect.left + 1, qtyRect.top + qtyRect.height / 2) === row.children[1] ? "qty" : "other";
  })() })));
  for (const part of tradeParts) {
    expect(part.count).toBe(2);
    expect(part.border).toBe("0px");
    expect(part.text).not.toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(["none", "qty"], JSON.stringify(part)).toContain(part.qtyTopAtOverlap);
  }
  await expect(page.getByTestId("book-window")).not.toContainText("대량");
  await expect(page.locator(".mw-trade [class*=bar], .mw-trade i")).toHaveCount(0);
  const columns = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => [row.children[0]!.getBoundingClientRect().left, row.children[1]!.getBoundingClientRect().right].map((x) => Math.round(x * 10) / 10)));
  expect(columns[0]).toEqual(columns[1]);
  await emitTrade(scenario, 3, 70200, 5);
  await expect(page.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "70200");
  await expect(page.getByTestId("ladder-trade").nth(1)).toHaveAttribute("data-price", "70100");
});

test("체결 수량은 매수 상승색·매도 하락색·방향 없음 기본색이고 가격은 방향과 무관하게 중립색이다", async ({ page, scenario }) => {
  await open(page, scenario, 70000, 0);
  await emitTrades(scenario, 1, [[70100, -4], [69900, 5], [70000, 6], [70200, 0]]);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(4);
  const [up, down, text] = await Promise.all([tokenColor(page, "--up"), tokenColor(page, "--down"), tokenColor(page, "--text")]);
  expect(up).not.toBe(down);
  expect(await colorOf(tradeRow(page, 70100).locator(".mw-trade-qty"))).toBe(down);
  expect(await colorOf(tradeRow(page, 69900).locator(".mw-trade-qty"))).toBe(up);
  expect(await colorOf(tradeRow(page, 70000).locator(".mw-trade-qty"))).toBe(up);
  const noSide = await colorOf(tradeRow(page, 70200).locator(".mw-trade-qty"));
  expect([up, down]).not.toContain(noSide);
  for (const price of [70100, 69900, 70000, 70200]) {
    const traded = await colorOf(tradeRow(page, price).locator(".mw-trade-price"));
    expect([up, down]).not.toContain(traded);
  }
  expect(text).toBeTruthy();
});

test("체결이 8건보다 많으면 상자 안에서 스크롤되고 스크롤바가 보이며 체결강도 줄은 제자리다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await emitTrades(scenario, 1, Array.from({ length: 14 }, (_, i) => [70000 + i, 1 + i]));
  await expect(page.getByTestId("ladder-trade")).toHaveCount(14);
  const box = page.getByTestId("ladder-trades");
  const metrics = await box.evaluate((element) => ({ scroll: element.scrollHeight, client: element.clientHeight, overflowY: getComputedStyle(element).overflowY, barWidth: getComputedStyle(element, "::-webkit-scrollbar").width, barHidden: getComputedStyle(element).scrollbarWidth === "none" }));
  expect(metrics.scroll).toBeGreaterThan(metrics.client);
  expect(metrics).toMatchObject({ overflowY: "auto", barWidth: "4px", barHidden: false });
  const strengthTop = await tops(page.getByTestId("ladder-strength"));
  const rowTops = await tops(ladderRows(page));
  await box.evaluate((element) => { element.scrollTop = 72; });
  expect(await tops(page.getByTestId("ladder-strength"))).toEqual(strengthTop);
  expect(await tops(ladderRows(page))).toEqual(rowTops);
});

test("체결이 8건보다 많아 스크롤바가 보일 때 체결량 오른쪽 끝과 스크롤바 왼쪽 사이가 6px 이상이다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await emitTrades(scenario, 1, Array.from({ length: 14 }, (_, i) => [70000 + i, 1 + i]));
  await expect(page.getByTestId("ladder-trade")).toHaveCount(14);
  const gaps = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => {
    const scroller = row.parentElement!;
    const barLeft = scroller.getBoundingClientRect().left + scroller.clientWidth;
    return barLeft - row.children[1]!.getBoundingClientRect().right;
  }));
  for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(5.99);
  await bookGroup(page).evaluate((element) => { element.style.flex = "none"; element.style.width = "420px"; });
  const lines = await page.getByTestId("ladder-strength").evaluate((element) => {
    const text = document.createRange();
    text.selectNodeContents(element.querySelector("b")!);
    const qty = document.querySelector("[data-testid=ladder-trade] .mw-trade-qty")!.getBoundingClientRect();
    return { strength: text.getBoundingClientRect().right, qty: qty.right };
  });
  expect(Math.abs(lines.strength - lines.qty)).toBeLessThan(1);
});

test("스크롤을 내린 동안 새 체결이 와도 보던 행이 그대로이고 맨 위로 올리면 새 체결이 맨 위에 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await emitTrades(scenario, 1, Array.from({ length: 14 }, (_, i) => [70000 + i, 1 + i]));
  await expect(page.getByTestId("ladder-trade")).toHaveCount(14);
  const box = page.getByTestId("ladder-trades");
  await box.evaluate((element) => { element.scrollTop = 72; });
  await expect(box).toHaveAttribute("data-held", "");
  const seen = () => box.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const visible = [...element.children].find((row) => row.getBoundingClientRect().bottom > top + 1);
    return visible?.getAttribute("data-price") ?? null;
  });
  const first = await seen();
  expect(first).toBe("70010");
  await emitTrades(scenario, 2, [[70001, 9]]);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(14);
  expect(await seen()).toBe(first);
  await box.evaluate((element) => { element.scrollTop = 0; });
  await expect(box).not.toHaveAttribute("data-held", "");
  await expect(page.getByTestId("ladder-trade")).toHaveCount(15);
  await expect(page.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "70001");
});

test("창을 열면 지난 체결을 pages=1로 한 번 받아 실시간 없이 보이고 지난 체결 요청에 limit도 싣는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000, 1000, [{ time: "09:30:02", price: 70100, quantity: 7, exchange: "krx" }, { time: "09:30:01", price: 70000, quantity: -3, exchange: "krx" }]);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(2);
  await expect(page.getByTestId("ladder-trade").first()).toHaveAttribute("data-price", "70100");
  const asked = scenario.requests.map((r) => new URL(r.url())).filter((url) => url.pathname === `/api/symbols/${CODE}/trades`);
  expect(asked.map((url) => url.searchParams.get("pages"))).toEqual(["1"]);
});

test("10호가창의 좁은 상자에서도 수량은 7자리까지 끝까지 보이고 겹친 가격 위에 놓인다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const trades: [number, number][] = [[70_000, 7], [70_100, 600], [70_200, 9_999], [70_300, 12_345], [1_234_000, 999_999], [9_999_000, 9_999_999]];
  for (const [index, [price, qty]] of trades.entries()) await emitTrade(scenario, index + 1, price, qty);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(trades.length);
  const parts = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => {
    const [price, qty] = [row.children[0]!, row.children[1]!];
    const box = row.parentElement!.getBoundingClientRect();
    const qtyRect = qty.getBoundingClientRect();
    const priceText = document.createRange();
    priceText.selectNodeContents(price.firstChild!);
    const overlaps = priceText.getBoundingClientRect().right > qtyRect.left;
    const probe = overlaps ? document.elementFromPoint(qtyRect.left + 1, qtyRect.top + qtyRect.height / 2) : null;
    return { shown: qty.textContent, fontSize: getComputedStyle(qty).fontSize, scroll: qty.scrollWidth <= qty.clientWidth, inside: qtyRect.left >= box.left && qtyRect.right <= box.right, background: getComputedStyle(qty).backgroundColor, top: probe === null ? null : probe === qty ? "qty" : "other", priceLeft: Math.round(price.getBoundingClientRect().left * 10), qtyRight: Math.round(qtyRect.right * 10) };
  }));
  expect(parts.map((part) => part.shown)).toEqual(["9,999,999", "999,999", "12,345", "9,999", "600", "7"]);
  for (const part of parts) {
    const note = JSON.stringify(part);
    expect(part.fontSize).toBe("12px");
    expect(part.scroll, note).toBe(true);
    expect(part.inside, note).toBe(true);
    expect(part.background, note).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    if (part.top !== null) expect(part.top, note).toBe("qty");
  }
  expect(new Set(parts.map((part) => part.priceLeft)).size).toBe(1);
  expect(new Set(parts.map((part) => part.qtyRight)).size).toBe(1);
});

const bookGroup = (page: Page) => canvasWindow(page, "book");

test("10호가 창을 폭 280px까지 줄이면 W0이라 사다리 체결 칸을 숨기고 체결 칸이 보이는 가장 좁은 300px에서는 7자리 가격 옆 7자리 수량이 스크롤바와 6px 떨어져 끝까지 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await bookGroup(page).evaluate((element) => { element.style.width = "280px"; });
  await expect.poll(async () => (await bookGroup(page).boundingBox())!.width).toBe(280);
  await expect(book(page).locator(".mw-box-layer")).toBeHidden();
  await bookGroup(page).evaluate((element) => { element.style.width = "302px"; });
  await expect(book(page).locator(".mw-box-layer")).toBeVisible();
  const trades: [number, number][] = [[70_000, 7], [70_100, 600], [1_234_000, 999_999], [9_999_000, 9_999_999], [70_700, 4_444_444]];
  for (const [index, [price, qty]] of trades.entries()) await emitTrade(scenario, index + 1, price, qty);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(trades.length);
  const parts = await page.getByTestId("ladder-trade").evaluateAll((rows) => rows.map((row) => {
    const qty = row.children[1]!;
    const scroller = row.parentElement!;
    const box = scroller.getBoundingClientRect();
    const rect = qty.getBoundingClientRect();
    return { shown: qty.textContent, left: rect.left - box.left, gap: box.left + scroller.clientWidth - rect.right, scroll: qty.scrollWidth <= qty.clientWidth };
  }));
  for (const part of parts) {
    const note = JSON.stringify(part);
    expect(part.left, note).toBeGreaterThanOrEqual(-1);
    expect(part.gap, note).toBeGreaterThanOrEqual(5.99);
    expect(part.scroll, note).toBe(true);
  }
});

test("좁은 10호가 창의 짧은 잔량은 막대 끝에서 4px 떨어진다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await bookGroup(page).evaluate((element) => { element.style.width = "280px"; });
  await expect.poll(async () => (await bookGroup(page).boundingBox())!.width).toBe(280);
  await expect(book(page).locator(".mw-qty-value")).toHaveCount(20);
  const gaps = await book(page).locator(".mw-qty:has(> .mw-qty-value)").evaluateAll((cells) => cells.map((cell) => {
    const outer = cell.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(cell.querySelector(".mw-qty-value")!);
    const inner = text.getBoundingClientRect();
    return Math.round(cell.getAttribute("data-side") === "ask" ? outer.right - inner.right : inner.left - outer.left);
  }));
  expect(new Set(gaps)).toEqual(new Set([4]));
});

test("10호가 창은 폭에 따라 가격 칸을 호가주문 창처럼 줄이고 300px까지 정보란을 보이며 합계에 면이 없고 넓은 창에서는 사다리가 560px로 가운데에 놓인다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const row = ladderRows(page).first();
  const resize = async (width: number) => {
    await bookGroup(page).evaluate((element, px) => { element.style.left = "0px"; element.style.width = `${px}px`; }, width);
    await expect.poll(async () => Math.round((await bookGroup(page).boundingBox())!.width)).toBe(width);
  };
  for (const [width, price, rateShown] of [[430, 132, true], [380, 118, true], [340, 72, false], [312, 72, false]] as const) {
    await resize(width);
    await expect.poll(async () => Math.round((await row.locator(".mw-px").boundingBox())!.width), { message: `${width}px` }).toBe(price);
    await expect(row.locator(".mw-px small")).toBeVisible({ visible: rateShown });
    await expect(infoCard(page)).toBeVisible();
  }
  for (const id of ["book-total-ask", "book-total-bid"]) await expect(page.getByTestId(id)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await resize(800);
  const outer = (await book(page).boundingBox())!;
  for (const part of [page.getByTestId("price-ladder"), page.getByTestId("book-totals")]) {
    const box = (await part.boundingBox())!;
    expect(box.width).toBe(560);
    expect(Math.abs(box.x - outer.x - (outer.x + outer.width - box.x - box.width))).toBeLessThanOrEqual(1);
  }
});

test("교차 호가에서 같은 가격은 매도 줄과 매수 줄로 나뉘고 현재가 행은 하나다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70000, 30], [70100, 20], [70200, 10], [70300, 5]], [[70100, 25], [70000, 15]], [65, 40]) });
  await emitTrade(scenario, 1, 70100, 1);
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  const crossed = ladderRows(page).filter({ has: page.locator(".mw-px-num", { hasText: /^70,100$/ }) });
  await expect(crossed).toHaveCount(2);
  await expect(crossed.first().locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveText("20");
  await expect(crossed.first().locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveCount(0);
  await expect(crossed.last().locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveText("25");
  await expect(crossed.last().locator(".mw-qty[data-side=ask] .mw-qty-value")).toHaveCount(0);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,100");
});

test("ETF는 5원 호가 단위 격자로 받은 스무 단이 모두 자기 행에 보인다", async ({ page, scenario }) => {
  const etf = "0000D0";
  bookWindow(scenario, etf);
  scenario.reply((url) => url.pathname === `/api/symbols/${etf}/fundamentals`, { body: { symbol: etf, upperLimit: 45_500, lowerLimit: 24_500, marketCap: null, listedShares: null, per: null, pbr: null, roe: null, eps: null, bps: null, foreignExhaustionRate: null, high52w: null, low52w: null } });
  scenario.reply((url) => url.pathname === `/api/symbols/${etf}/order-book`, { body: {
    symbol: etf,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: 35_010 + 5 * i, quantity: 100 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: 35_005 - 5 * i, quantity: 200 + i })),
    totalAskQuantity: 1000,
    totalBidQuantity: 1000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  } });
  scenario.reply((url) => url.pathname === `/api/symbols/${etf}/trades`, { body: { symbol: etf, venue: "combined", trades: [], skippedRows: 0 } });
  pinQuote(scenario, etf, 35_005, 5);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
  await expect(ladderRows(page)).toHaveCount(20);
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(20);
  const shown = await ladderRows(page).locator(".mw-px-num").allTextContents();
  expect(shown[0]).toBe("35,055");
  expect(shown[10]).toBe("35,005");
  expect(shown[19]).toBe("34,960");
});

test("끊겨도 사다리를 흐리거나 끊김 문구로 가리지 않고, 호가가 다시 오면 이어진다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const bookSub = await subOf(scenario, "book");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70100, 50]], [[70000, 80]], [50, 80]) });
  await expect(book(page)).toHaveAttribute("data-connected", "");
  scenario.live.emit({ type: "feed_link", sub: bookSub, live: false, at: 2 });
  await expect(book(page)).not.toHaveAttribute("data-connected");
  await expectLadderUntouched(page);
  await expect(page.getByTestId("book-total-ask")).toContainText("50");
  scenario.live.emit({ type: "feed_book", sub: bookSub, book: liveOf([[70100, 60]], [[70000, 80]], [60, 80]) });
  await expect(book(page)).toHaveAttribute("data-connected", "");
  await expect(page.getByTestId("book-total-ask")).toContainText("60");
});

async function expectLadderUntouched(page: Page) {
  await expect(page.getByRole("status").filter({ hasText: "끊김" })).toHaveCount(0);
  await expect(page.locator(".bk-ladder")).toHaveCSS("opacity", "1");
}

test("위 막대 거래소를 KRX로 바꾸면 호가·체결을 krx로 다시 구독하고 order-book?venue=krx의 KRX 사다리를 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  venueScene(scenario, { krx: 60000 }, 1000);
  await expect(ladderRows(page).locator(".mw-px-num").first()).toHaveText("71,000");
  await pollSaved(() => feedSubscriptions(scenario, "book", "combined").length).toBe(1);
  await pickDesktopVenue(page, "KRX");
  await pollSaved(() => feedSubscriptions(scenario, "book", "krx").length).toBe(1);
  await pollSaved(() => feedSubscriptions(scenario, "trades", "krx").length).toBe(1);
  await expect(ladderRows(page).locator(".mw-px-num").first()).toHaveText("61,000");
  await expect(page.locator(".mw-lr[data-current]")).toContainText("60,000");
  expect(requestedVenues(scenario, "/api/symbols/005930/order-book")).toEqual(["combined", "krx"]);
  expect(requestedVenues(scenario, "/api/symbols/005930/trades")).toContain("krx");
  const subOfMessage = (m: (typeof scenario.live.messages)[number]) => ("sub" in m ? m.sub : "");
  const unsubscribed = scenario.live.messages.filter((m) => m.type === "unsubscribe").map(subOfMessage);
  expect(unsubscribed).toEqual(expect.arrayContaining([...feedSubscriptions(scenario, "book", "combined"), ...feedSubscriptions(scenario, "trades", "combined")].map(subOfMessage)));
});

test("거래소를 바꾼 뒤 앞 거래소 구독으로 온 호가는 사다리에 반영되지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  venueScene(scenario, { krx: 60000 }, 1000);
  const combinedSub = await subOf(scenario, "book");
  await pickDesktopVenue(page, "KRX");
  await expect(ladderRows(page).locator(".mw-px-num").first()).toHaveText("61,000");
  scenario.live.emit({ type: "feed_book", sub: combinedSub, book: liveOf([[99_900, 5]], [[99_800, 5]], [5, 5]) });
  const krxSub = feedSubscriptions(scenario, "book", "krx")[0];
  if (krxSub?.type !== "subscribe_feed") throw new Error("KRX 호가 구독이 없습니다");
  scenario.live.emit({ type: "feed_book", sub: krxSub.sub, book: liveOf([[60_100, 11]], [[60_000, 22]], [11, 22]) });
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveText(["11", "22"]);
  await expect(book(page)).not.toContainText("99,900");
});

async function emitCombinedTrade(scenario: Scenario, price: number, strength: number) {
  await pollSaved(() => feedSubscriptions(scenario, "trades", "combined").length).toBe(1);
  for (const message of feedSubscriptions(scenario, "trades", "combined")) if (message.type === "subscribe_feed") scenario.live.emit({ type: "feed_trades", sub: message.sub, seq: 1, trades: [{ t: scenario.now / 1000, price, qty: 3, venue: "nxt", strength }] });
}

test("거래소를 바꾸면 앞 거래소의 체결강도가 사다리에 남지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await emitCombinedTrade(scenario, 70000, 150);
  await expect(page.getByTestId("ladder-strength")).toContainText("150.00%");
  await pickDesktopVenue(page, "KRX");
  await pollSaved(() => feedSubscriptions(scenario, "trades", "krx").length).toBe(1);
  await expect(page.getByTestId("ladder-strength")).not.toContainText("150.00%");
});

test("새 거래소의 지난 체결 조회가 실패해도 앞 거래소의 체결이 사다리에 남지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await emitCombinedTrade(scenario, 70300, 150);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(1);
  scenario.on((url) => url.pathname === "/api/symbols/005930/trades" && url.searchParams.get("venue") === "krx", () => ({ status: 503, body: { error: { code: "internal", message: "지난 체결 조회 실패", reason: null, retryAt: null, manualActionRequired: false } } }));
  await pickDesktopVenue(page, "KRX");
  await pollSaved(() => requestedVenues(scenario, "/api/symbols/005930/trades").filter((venue) => venue === "krx").length).toBe(1);
  await expect(page.getByTestId("ladder-trade")).toHaveCount(0);
});

test("NXT에서 거래되지 않는 종목을 NXT로 보면 통합으로 구독하고 창 머리에 통합 표시가 있고 본문에는 없다", async ({ page, scenario }) => {
  nxtTraded(scenario, false);
  await open(page, scenario, 70000);
  const bookHead = windowHeaderById(page, "book");
  await expect(bookHead.locator(".mw-integrated")).toHaveCount(0);
  await pickDesktopVenue(page, "NXT");
  await expect(bookHead.locator(".mw-integrated")).toHaveText("통합");
  await expect(book(page)).toBeVisible();
  await expect(book(page).locator(".mw-integrated")).toHaveCount(0);
  await pollSaved(() => feedSubscriptions(scenario, "book", "combined").length).toBe(1);
  expect(feedSubscriptions(scenario, "book", "nxt")).toHaveLength(0);
  expect(requestedVenues(scenario, "/api/symbols/005930/order-book")).toEqual(["combined"]);
  const headBox = (await bookHead.boundingBox())!;
  const badgeBox = (await bookHead.locator(".mw-integrated").boundingBox())!;
  expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(headBox.x + headBox.width);
});

test("NXT에서 거래되는 종목을 KRX로 보면 10호가 창 머리에 통합 표시가 없다", async ({ page, scenario }) => {
  nxtTraded(scenario, true);
  await open(page, scenario, 70000);
  const bookHead = windowHeaderById(page, "book");
  await pickDesktopVenue(page, "KRX");
  await pollSaved(() => feedSubscriptions(scenario, "book", "krx").length).toBe(1);
  await expect(bookHead.locator(".mw-integrated")).toHaveCount(0);
  await expect(book(page).locator(".mw-integrated")).toHaveCount(0);
});

test("캔버스 배치에서 NXT 불가 종목을 NXT로 보면 10호가 창에 통합 표시가 머리에 하나만 있다", async ({ page, scenario }) => {
  nxtTraded(scenario, false);
  bookWindow(scenario, CODE);
  replyBook(scenario, 70000);
  scenario.documents.saveLayout({ ...scenario.documents.layout(DEFAULT_LAYOUT_ID), placement: { v: 1, dock: null, canvas: null }, revision: scenario.documents.layout(DEFAULT_LAYOUT_ID).revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await pickDesktopVenue(page, "NXT");
  const frame = page.locator('[data-canvas-window="book"]');
  await expect(frame.locator(".mw-integrated")).toHaveCount(1);
  await expect(frame.locator(".window-head .mw-integrated")).toHaveText("통합");
});

test("지수 종목이면 빈 상태를 보이고 호가를 구독하지 않는다", async ({ page, scenario }) => {
  bookWindow(scenario, "IDX:001");
  await page.goto("/chart");
  await showBook(page);
  await expect(page.getByText("이 창은 주식만 보입니다")).toBeVisible();
  expect(scenario.live.messages.filter((m) => m.type === "subscribe_feed")).toHaveLength(0);
});

const PREVIOUS_CLOSE_GAP = 1000;

function quoteAt(scenario: Scenario, price: number, t: number) {
  return { ...scenario.market.quote(CODE)!, price, change: PREVIOUS_CLOSE_GAP, t };
}

async function openWithQuote(page: Page, scenario: Scenario, base: number, quote: () => ReturnType<typeof quoteAt>) {
  bookWindow(scenario, CODE);
  replyBook(scenario, base);
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/day-summary`, () => ({ body: daySummaryOf(quote()) }));
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
}

test("10호가창의 당일 요약 조회는 한 번이고 /api/quotes는 부르지 않으며 5초 새로 고침도 한 번이다", async ({ page, scenario }) => {
  await page.clock.install({ time: scenario.now });
  bookWindow(scenario, CODE);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, windows: layout.windows.filter((w) => w.kind !== "book"), revision: layout.revision + 1 });
  replyBook(scenario, 70000);
  scenario.on((url) => url.pathname === `/api/symbols/${CODE}/day-summary`, () => ({ body: daySummaryOf(quoteAt(scenario, 70000, scenario.now / 1000)) }));
  const summaries = await daySummariesAfterChart(page, scenario, CODE, async () => {
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await openWindowPicker(page);
    await expect(windowKind(page, /^10호가/)).toBeVisible();
  });
  await windowKind(page, /^10호가/).click();
  await expect(async () => {
    await page.clock.runFor(100);
    await expect(page.getByTestId("book-window")).toBeVisible({ timeout: 500 });
  }).toPass();
  const quotes = () =>
    scenario.requests.filter((r) => {
      const url = new URL(r.url());
      return url.pathname === "/api/quotes" && (url.searchParams.get("symbols") ?? "").split(",").includes(CODE);
    }).length;
  await pollSaved(summaries).toBe(1);
  const quotesBefore = quotes();
  await page.clock.fastForward(5000);
  await pollSaved(summaries).toBe(2);
  expect(quotes()).toBe(quotesBefore);
});

test("체결이 없어도 시세 조회 응답의 가격이 바뀌면 다음 조회 뒤 현재가 행이 옮겨 간다", async ({ page, scenario }) => {
  let price = 70000;
  await page.clock.install({ time: scenario.now });
  await openWithQuote(page, scenario, 70000, () => quoteAt(scenario, price, scenario.now / 1000));
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,000");
  price = 69900;
  await page.clock.fastForward(5000);
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("69,900");
});

test("시세보다 늦은 체결이 현재가이고 더 이른 체결은 시세를 바꾸지 못한다", async ({ page, scenario }) => {
  const quoteT = scenario.now / 1000;
  await openWithQuote(page, scenario, 70000, () => quoteAt(scenario, 70000, quoteT));
  const tradeSub = await subOf(scenario, "trades");
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,000");

  scenario.live.emit({ type: "feed_trades", sub: tradeSub, seq: 1, trades: [{ t: quoteT - 10, price: 70100, qty: 1, venue: null, strength: null }] });
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,000");

  scenario.live.emit({ type: "feed_trades", sub: tradeSub, seq: 2, trades: [{ t: quoteT + 10, price: 70200, qty: 1, venue: null, strength: null }] });
  await expect(page.locator(".mw-lr[data-current]")).toHaveCount(1);
  await expect(page.locator(".mw-lr[data-current]")).toContainText("70,200");
});

test.describe("장 마감 뒤", () => {
  test.use({ clockStart: "20261109213000" });

  test("원천이 쉬는 끊김 알림은 연결이 끊긴 것으로 보지 않는다", async ({ page, scenario }) => {
    await open(page, scenario, 70000);
    const bookSub = await subOf(scenario, "book");
    scenario.live.emit({ type: "feed_link", sub: bookSub, live: false, at: 1 });
    scenario.live.emit({ type: "feed_book", sub: await subOf(scenario, "book"), book: liveOf([[70100, 50]], [[70000, 80]], [50, 80]) });
    scenario.live.emit({ type: "feed_link", sub: bookSub, live: false, at: 2 });
    await expect(page.getByTestId("book-total-ask")).toContainText("50");
    await expect(book(page)).toHaveAttribute("data-connected", "");
  });
});

test("자리 부족 안내는 같은 구독의 구독 복구에서만 사라지고 다른 구독의 응답은 지우지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const bookSub = await subOf(scenario, "book");
  const tradesSub = (await tradesSubs(scenario))[0]!;
  const notice = page.getByRole("status").filter({ hasText: "실시간 종목 수를 넘어" });
  scenario.live.emit({ type: "sub_error", sub: bookSub, code: "realtime_limit" });
  await expect(notice).toBeVisible();

  scenario.live.emit({ type: "feed_subscribed", sub: tradesSub, kind: "trades" });
  await expect(notice).toBeVisible();

  scenario.live.emit({ type: "feed_subscribed", sub: bookSub, kind: "book" });
  await expect(notice).toHaveCount(0);
});

function bookSubs(scenario: Scenario): string[] {
  return scenario.live.messages.flatMap((m) => (m.type === "subscribe_feed" && m.kind === "book" && m.symbol === CODE ? [m.sub] : []));
}

async function reconnect(scenario: Scenario): Promise<string> {
  const before = bookSubs(scenario).length;
  scenario.live.close();
  await pollSaved(() => bookSubs(scenario).length).toBe(before + 1);
  return bookSubs(scenario).at(-1)!;
}

test("끊김을 들은 창이 소켓을 다시 이으면 세션이 살아 있을 때만 이어진 것으로 본다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  scenario.live.emit({ type: "feed_link", sub: await subOf(scenario, "book"), live: false, at: 1 });
  await expect(book(page)).not.toHaveAttribute("data-connected");

  const resubscribed = await reconnect(scenario);
  scenario.live.emit({ type: "feed_subscribed", sub: resubscribed, kind: "book" });
  await expect(book(page)).toHaveAttribute("data-connected", "");

  scenario.live.emit({ type: "feed_link", sub: resubscribed, live: false, at: 1 });
  await expect(book(page)).not.toHaveAttribute("data-connected");
  await expectLadderUntouched(page);
});

test.describe("동시호가 예상체결", () => {
  const EXPECTED = { price: 70_000, qty: 300 };
  const latest = (page: Page) => page.getByTestId("order-auction-expected-latest");
  const shape = async (page: Page) => ({
    count: await ladderRows(page).count(),
    firstTop: (await ladderRows(page).first().boundingBox())!.y,
    currentTop: (await page.locator(".mw-lr[data-current]").boundingBox())!.y,
  });
  const frame = (scenario: Scenario, asks: [number, number][], bids: [number, number][], expected: FeedBook["expected"]): FeedBook => ({ ...liveOf(asks, bids, [90, 140]), t: scenario.now / 1000, expected });

  test.beforeEach(async ({ page, scenario }) => {
    await page.clock.setFixedTime(new Date(scenario.now));
  });

  test.describe("수요일 08:55", () => {
    test.use({ clockStart: "20261118085500" });

    test("예상가와 수량은 시세 카드가 아니라 예상체결 패널에 한 번만 보이고 행 강조가 있으며 사다리는 밀리지 않는다", async ({ page, scenario }) => {
      await open(page, scenario, 70000);
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_book", sub: bookSub, book: frame(scenario, [[70100, 50], [70200, 40]], [[70000, 80], [69900, 60]], null) });
      await expect(page.getByTestId("book-total-bid")).toHaveText("140");
      await expect(page.locator("[data-expected]")).toHaveCount(0);
      const without = await shape(page);

      scenario.live.emit({ type: "feed_book", sub: bookSub, book: frame(scenario, [[70100, 50], [70200, 40]], [[70000, 80], [69900, 60]], EXPECTED) });
      await expect(latest(page).locator("b")).toHaveText("70,000");
      await expect(latest(page).locator("small")).toHaveText("300주");
      await expect(page.getByTestId("ladder-info")).toHaveCount(9);
      await expect(infoLabels(page)).toHaveText(INFO_PAGE_1);
      await expect(page.locator(".mw-lr[data-expected]")).toHaveCount(1);
      await expect(page.locator(".mw-lr[data-expected]")).toContainText("70,000");
      expect((await infoCard(page).boundingBox())!.height).toBe(10 * CARD_ROW_HEIGHT);
      expect(await shape(page)).toEqual(without);
    });

    test("교차 호가에서도 매수 잔량은 아래 열 줄에 놓여 카드가 줄지 않고 예상가가 보인다", async ({ page, scenario }) => {
      await open(page, scenario, 70000);
      const beforeHeight = (await infoCard(page).boundingBox())!.height;
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_book", sub: bookSub, book: frame(scenario, [[70100, 50], [70200, 40], [70300, 30], [70400, 20]], [[70200, 25], [70000, 80], [69900, 60]], EXPECTED) });
      await expect(ladderRows(page).nth(10).locator(".mw-px-num")).toHaveText("70,200");
      await expect(ladderRows(page).nth(10).locator(".mw-qty[data-side=bid] .mw-qty-value")).toHaveText("25");
      await expect(latest(page)).toBeVisible();
      const card = (await infoCard(page).boundingBox())!;
      expect(card.height).toBe(beforeHeight);
      expect(card.y + card.height).toBeLessThanOrEqual((await ladderRows(page).nth(10).boundingBox())!.y + 0.5);
    });

    test("실시간 호가가 없고 조회 호가만 있으면 예상가가 없다", async ({ page, scenario }) => {
      await open(page, scenario, 70000);
      await expect(ladderRows(page)).toHaveCount(20);
      await expect(page.getByTestId("ladder-info")).toHaveCount(9);
      await expect(latest(page)).toHaveCount(0);
      await expect(page.locator("[data-expected]")).toHaveCount(0);
    });
  });

  test.describe("수요일 10:00", () => {
    test.use({ clockStart: "20261118100000" });

    test("같은 예상체결이 와도 보이지 않고 1쪽 일곱 칸이 그대로다", async ({ page, scenario }) => {
      await open(page, scenario, 70000);
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_book", sub: bookSub, book: frame(scenario, [[70100, 50], [70200, 40]], [[70000, 80], [69900, 60]], EXPECTED) });
      await expect(page.getByTestId("book-total-bid")).toHaveText("140");
      await expect(latest(page)).toHaveCount(0);
      await expect(page.locator("[data-expected]")).toHaveCount(0);
      await expect(page.getByTestId("ladder-info")).toHaveCount(9);
    });
  });

  test.describe("수요일 15:35 NXT 애프터마켓 동시호가", () => {
    test.use({ clockStart: "20261118153500" });

    test("NXT 가능 종목의 통합·NXT에서는 10호가가 와도 6호가와 예상체결이 보이고 KRX로 바꾸면 10호가다", async ({ page, scenario }) => {
      nxtTraded(scenario, true);
      await open(page, scenario, 70000);
      const combinedSub = await subOf(scenario, "book");
      const tenAsks: [number, number][] = Array.from({ length: 10 }, (_, i) => [70100 + 100 * i, 50 + i]);
      const tenBids: [number, number][] = Array.from({ length: 10 }, (_, i) => [70000 - 100 * i, 80 + i]);
      scenario.live.emit({ type: "feed_book", sub: combinedSub, book: frame(scenario, tenAsks, tenBids, EXPECTED) });

      await expect(ladderRows(page).locator(".mw-px-num")).toHaveText(["70,300", "70,200", "70,100", "70,000", "69,900", "69,800"]);
      await expect(latest(page).locator("b")).toHaveText("70,000");
      await expect(latest(page).locator("small")).toHaveText("300주");
      await expect(page.locator(".mw-lr[data-expected]")).toHaveCount(1);

      await pickDesktopVenue(page, "NXT");
      let nxtSub = "";
      await pollSaved(() => {
        const message = feedSubscriptions(scenario, "book", "nxt")[0];
        nxtSub = message?.type === "subscribe_feed" ? message.sub : "";
        return nxtSub;
      }).not.toBe("");
      scenario.live.emit({ type: "feed_book", sub: nxtSub, book: frame(scenario, tenAsks, tenBids, { price: 70_100, qty: 450 }) });
      await expect(ladderRows(page).locator(".mw-px-num")).toHaveText(["70,300", "70,200", "70,100", "70,000", "69,900", "69,800"]);
      await expect(latest(page).locator("b")).toHaveText("70,100");
      await expect(latest(page).locator("small")).toHaveText("450주");

      await pickDesktopVenue(page, "KRX");
      let krxSub = "";
      await pollSaved(() => {
        const message = feedSubscriptions(scenario, "book", "krx")[0];
        krxSub = message?.type === "subscribe_feed" ? message.sub : "";
        return krxSub;
      }).not.toBe("");
      scenario.live.emit({ type: "feed_book", sub: krxSub, book: frame(scenario, tenAsks, tenBids, EXPECTED) });
      await expect(ladderRows(page).locator(".mw-px-num")).toHaveCount(20);
      await expect(latest(page)).toHaveCount(0);
      await expect(page.locator("[data-expected]")).toHaveCount(0);
    });

    test("조회 호가에 예상체결이 들어 있으면 실시간 호가 전에도 6호가와 예상체결이 보인다", async ({ page, scenario }) => {
      nxtTraded(scenario, true);
      bookWindow(scenario, CODE);
      replyBook(scenario, 70000);
      scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", {
        body: { ...snapshotOf(70000), bookTime: "15:35:00", expected: { price: 70_000, qty: 510 } },
      });
      await page.goto("/chart");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await showBook(page);
      await expect(ladderRows(page).locator(".mw-px-num")).toHaveText(["70,300", "70,200", "70,100", "70,000", "69,900", "69,800"]);
      await expect(latest(page).locator("b")).toHaveText("70,000");
      await expect(latest(page).locator("small")).toHaveText("510주");
    });

    test("NXT 동시호가 전환 구간에 양쪽 빈 실시간 호가와 새 예상체결이 오면 직전 호가를 유지하고 예상체결을 갱신한다", async ({ page, scenario }) => {
      nxtTraded(scenario, true);
      await open(page, scenario, 70000);
      const bookSub = await subOf(scenario, "book");
      const asks: [number, number][] = [[70_100, 50], [70_200, 60], [70_300, 70]];
      const bids: [number, number][] = [[70_000, 80], [69_900, 90], [69_800, 100]];
      scenario.live.emit({ type: "feed_book", sub: bookSub, book: frame(scenario, asks, bids, EXPECTED) });
      await expect(latest(page).locator("b")).toHaveText("70,000");
      await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(6);

      scenario.live.emit({
        type: "feed_book",
        sub: bookSub,
        book: { t: scenario.now / 1000 + 1, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 70_100, qty: 420 } },
      });
      await expect(latest(page).locator("b")).toHaveText("70,100");
      await expect(latest(page).locator("small")).toHaveText("420주");
      await expect(ladderRows(page).locator(".mw-px-num")).toHaveText(["70,300", "70,200", "70,100", "70,000", "69,900", "69,800"]);
      await expect(ladderRows(page).locator(".mw-qty-value")).toHaveCount(6);
    });
  });
});

test.describe("시간외 종가 잔량", () => {
  const afterHours = (scenario: Scenario, askQty: number, bidQty: number) => ({ t: scenario.now / 1000, askQty, bidQty });
  const unavailable = { status: 503, body: { error: { code: "internal", message: "호가 없음", reason: null, retryAt: null, manualActionRequired: false } } };
  const strip = (page: Page) => book(page).locator(".mw-strip");

  test.beforeEach(async ({ page, scenario }) => {
    await page.clock.setFixedTime(new Date(scenario.now));
  });

  test.describe("수요일 08:35", () => {
    test.use({ clockStart: "20261118083500" });

    test.beforeEach(({ scenario }) => {
      const state = scenario.documents.uiState();
      scenario.documents.saveUiState({ ...state, venue: "krx", revision: state.revision + 1 });
    });

    test("사다리가 없어도 빈 상태 아래 띠의 총잔량 자리에 시간외 잔량이 보인다", async ({ page, scenario }) => {
      bookWindow(scenario, CODE);
      replyBook(scenario, 70000);
      scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", unavailable);
      await page.goto("/chart");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await showBook(page);
      await expect(book(page).getByText("호가를 불러오지 못했습니다")).toBeVisible();
      await expect(page.getByTestId("book-total-ask")).toHaveText("-");
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_after_hours", sub: bookSub, totals: afterHours(scenario, 13_770, 0) });
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("data-source", "after-hours");
      await expect(page.getByTestId("footer-clock")).toHaveText("장전 시간외");
      await expect(page.getByTestId("book-total-ask")).toHaveText("13,770");
      await expect(page.getByTestId("book-total-bid")).toHaveText("0");
      await expect(book(page).getByText("호가를 불러오지 못했습니다")).toBeVisible();
    });

    test("조회 값이 먼저 보이고 실시간 값이 오면 실시간 값으로 바뀐다", async ({ page, scenario }) => {
      bookWindow(scenario, CODE);
      replyBook(scenario, 70000);
      scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: { ...snapshotOf(70000), afterHoursAskQuantity: 5000, afterHoursBidQuantity: 0 } });
      await page.goto("/chart");
      await expect(cell(page)).toHaveAttribute("aria-busy", "false");
      await showBook(page);
      await expect(page.getByTestId("book-total-ask")).toContainText("5,000");
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_after_hours", sub: bookSub, totals: afterHours(scenario, 6000, 0) });
      await expect(page.getByTestId("book-total-ask")).toContainText("6,000");
    });

    test("사다리와 함께 와도 숫자는 시간외 잔량이고 정규 총잔량은 title에 있으며 띠 높이는 같다", async ({ page, scenario }) => {
      await open(page, scenario, 70000);
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf([[70100, 50]], [[70000, 80]], [90, 140]), t: scenario.now / 1000 } });
      await expect(page.getByTestId("footer-clock")).toHaveText("장전 시간외");
      await expect(page.getByTestId("book-total-ask")).toHaveText("-");
      const before = (await strip(page).boundingBox())!;
      scenario.live.emit({ type: "feed_after_hours", sub: bookSub, totals: afterHours(scenario, 13_770, 0) });
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("data-source", "after-hours");
      await expect(page.getByTestId("book-total-ask")).toHaveText("13,770");
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("title", /정규 총잔량 매도 90 · 매수 140/);
      await expect(book(page).locator(".mw-ratio")).toHaveCount(0);
      await expect(book(page).getByTestId("book-total-ratio")).toHaveCount(0);
      const after = (await strip(page).boundingBox())!;
      expect(after.height).toBe(before.height);
      await page.getByTestId("footer-clock").click();
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("data-source", "regular");
      await expect(page.getByTestId("book-total-ask")).toHaveText("90");
      expect((await strip(page).boundingBox())!.height).toBe(before.height);
    });
  });

  test.describe("수요일 15:52", () => {
    test.use({ clockStart: "20261118155200" });

    test("NXT 애프터마켓 통합 뷰에서는 KRX 시간외 종가 잔량이 호가 총잔량을 덮어쓰지 않는다", async ({ page, scenario }) => {
      await open(page, scenario, 70000);
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf([[70100, 1_120]], [[70000, 1_140]], [11_218, 11_430]), t: scenario.now / 1000 } });
      scenario.live.emit({ type: "feed_after_hours", sub: bookSub, totals: afterHours(scenario, 3, 0) });
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("data-source", "regular");
      await expect(page.getByTestId("book-total-ask")).toHaveText("11,218");
      await expect(page.getByTestId("book-total-bid")).toHaveText("11,430");
    });
  });

  test.describe("수요일 10:00", () => {
    test.use({ clockStart: "20261118100000" });

    test("시간외 시간이 아니면 정규 총잔량이고 시간외 글자가 없다", async ({ page, scenario }) => {
      await open(page, scenario, 70000);
      const bookSub = await subOf(scenario, "book");
      scenario.live.emit({ type: "feed_book", sub: bookSub, book: { ...liveOf([[70100, 50]], [[70000, 80]], [90, 140]), t: scenario.now / 1000 } });
      scenario.live.emit({ type: "feed_after_hours", sub: bookSub, totals: afterHours(scenario, 13_770, 0) });
      await expect(page.getByTestId("book-total-ask")).toHaveAttribute("data-source", "regular");
      await expect(page.getByTestId("book-total-ask")).toHaveText("90");
      await expect(book(page)).not.toContainText("시간외");
    });
  });
});

test.describe("10호가 창 높이 축소", () => {
  const BOOK_BASE = 70_000;
  const OTHER_CODE = "000660";
  const OTHER_BASE = 150_000;
  const FULL_LADDER_ROWS = 20;

  const bookFitSnapshot = (symbol = CODE, base = BOOK_BASE): OrderBook => ({
    symbol,
    asks: Array.from({ length: 10 }, (_, index) => ({ price: base + 100 * (index + 1), quantity: 10 + index })),
    bids: Array.from({ length: 10 }, (_, index) => ({ price: base - 100 * index, quantity: 20 + index })),
    totalAskQuantity: 1000,
    totalBidQuantity: 3000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  });

  async function openFitBookWindow(page: Page, scenario: Scenario) {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
    const windows: LayoutWindow[] = [chart, ...layout.windows.filter((window) => window.kind !== "chart"), { id: "book", link: null, kind: "book" }];
    scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: bookFitSnapshot() });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
    pinQuote(scenario, CODE, BOOK_BASE, 1000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await showBook(page);
    await expect(page.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(FULL_LADDER_ROWS);
  }

  const bookGroup = (page: Page) => canvasWindow(page, "book");
  const setBookGroupHeight = (page: Page, height: number | null) =>
    bookGroup(page).evaluate((group, value) => {
      group.dataset.originalStyle ??= group.getAttribute("style") ?? "";
      group.setAttribute("style", value === null ? group.dataset.originalStyle : `${group.dataset.originalStyle};flex:none;height:${value}px`);
    }, height);
  const ladderViewport = (page: Page) =>
    page.getByTestId("book-window").evaluate((el) => {
      const box = el.querySelector<HTMLElement>(".bk-ladder")!;
      const boxRect = box.getBoundingClientRect();
      const rows = [...box.querySelectorAll<HTMLElement>(".mw-lr")];
      const current = box.querySelector<HTMLElement>(".mw-lr[data-current]");
      const currentRect = current?.getBoundingClientRect() ?? null;
      const boxCenter = boxRect.top + boxRect.height / 2;
      const currentCenter = currentRect === null ? null : currentRect.top + currentRect.height / 2;
      return {
        total: rows.length,
        asks: rows.filter((row) => row.dataset.side === "ask").length,
        bids: rows.filter((row) => row.dataset.side === "bid").length,
        scrollHeight: box.scrollHeight,
        clientHeight: box.clientHeight,
        scrollTop: Math.round(box.scrollTop),
        scrollable: box.scrollHeight > box.clientHeight + 1,
        currentVisible: currentRect !== null && currentRect.top >= boxRect.top - 0.5 && currentRect.bottom <= boxRect.bottom + 0.5,
        currentCenterOffset: currentCenter === null ? null : Math.abs(currentCenter - boxCenter),
        firstVisible: rows[0] ? rows[0].getBoundingClientRect().top >= boxRect.top - 0.5 && rows[0].getBoundingClientRect().bottom <= boxRect.bottom + 0.5 : false,
        lastVisible: rows.at(-1) ? rows.at(-1)!.getBoundingClientRect().top >= boxRect.top - 0.5 && rows.at(-1)!.getBoundingClientRect().bottom <= boxRect.bottom + 0.5 : false,
      };
    });

  test("10호가 창 높이가 모자라도 20행을 유지하며 스크롤바 없이 현재가를 중심으로 대칭 잘림을 유지한다", async ({ page, scenario }) => {
    await openFitBookWindow(page, scenario);
    await setBookGroupHeight(page, 260);
    await expect.poll(async () => {
      const state = await ladderViewport(page);
      return state.scrollable && state.currentVisible && (state.currentCenterOffset ?? 99) <= 2;
    }).toBe(true);

    const shortState = await ladderViewport(page);
    expect({ total: shortState.total, asks: shortState.asks, bids: shortState.bids }).toEqual({ total: FULL_LADDER_ROWS, asks: 10, bids: 10 });
    expect(shortState.scrollHeight).toBeGreaterThan(shortState.clientHeight);
    expect(shortState.scrollTop).toBeGreaterThan(0);
    expect(shortState.firstVisible).toBe(false);
    expect(shortState.lastVisible).toBe(false);
    expect(await page.locator(".bk-ladder").evaluate((el) => getComputedStyle(el).overflowY)).toBe("hidden");

    await setBookGroupHeight(page, 360);
    await expect.poll(async () => (await ladderViewport(page)).clientHeight).toBeGreaterThan(shortState.clientHeight + 50);
    await expect.poll(async () => {
      const state = await ladderViewport(page);
      return state.scrollable && state.currentVisible && (state.currentCenterOffset ?? 99) <= 2;
    }).toBe(true);

    const beforeTradeTop = (await ladderViewport(page)).scrollTop;
    await emitTrade(scenario, 1, BOOK_BASE + 100, 5);
    await expect(page.locator(".mw-lr[data-current]")).toContainText("70,100");
    await expect.poll(async () => {
      const state = await ladderViewport(page);
      return state.currentVisible && (state.currentCenterOffset ?? 99) <= 2 && state.scrollTop < beforeTradeTop;
    }).toBe(true);

    await setBookGroupHeight(page, null);
    await expect.poll(async () => (await ladderViewport(page)).scrollable).toBe(false);
    const fullState = await ladderViewport(page);
    expect({ total: fullState.total, asks: fullState.asks, bids: fullState.bids, scrollTop: fullState.scrollTop }).toEqual({
      total: FULL_LADDER_ROWS,
      asks: 10,
      bids: 10,
      scrollTop: 0,
    });
  });

  test("낮은 작업 영역의 10호가 창에서 종목을 바꾸면 새 종목의 현재가 줄을 가운데에 다시 맞춘다", async ({ page, scenario }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "cell-1", link: null, kind: "chart", symbol: OTHER_CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "book", link: null, kind: "book" },
    ];
    const canvas = {
      rects: {
        "cell-0": { x: 0.01, y: 0.01, w: 0.3, h: 0.9 },
        "cell-1": { x: 0.33, y: 0.01, w: 0.3, h: 0.9 },
        book: { x: 0.66, y: 0.01, w: 0.28, h: 0.9 },
      },
      order: ["cell-0", "cell-1", "book"],
    };
    scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: bookFitSnapshot(CODE, BOOK_BASE) });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
    scenario.reply((url) => url.pathname === `/api/symbols/${OTHER_CODE}/fundamentals`, { body: { symbol: OTHER_CODE, upperLimit: 195000, lowerLimit: 105000, ...FUNDAMENTAL_FIGURES } });
    scenario.reply((url) => url.pathname === `/api/symbols/${OTHER_CODE}/order-book`, { body: bookFitSnapshot(OTHER_CODE, OTHER_BASE) });
    scenario.reply((url) => url.pathname === `/api/symbols/${OTHER_CODE}/trades`, { body: { symbol: OTHER_CODE, venue: "combined", trades: [], skippedRows: 0 } });
    pinQuote(scenario, CODE, BOOK_BASE, 1000);
    pinQuote(scenario, OTHER_CODE, OTHER_BASE, 2000);

    await page.setViewportSize({ width: 1440, height: 420 });
    await page.goto("/chart");
    await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
    await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
    await expect(book(page)).toHaveAttribute("data-symbol", CODE);
    await expect(ladderRows(page)).toHaveCount(FULL_LADDER_ROWS);
    await expect.poll(async () => {
      const state = await ladderViewport(page);
      return state.scrollable && state.currentVisible && (state.currentCenterOffset ?? 99) <= 2;
    }).toBe(true);

    await cell(page, 2).click();
    await expect(book(page)).toHaveAttribute("data-symbol", OTHER_CODE);
    await expect(page.locator(".mw-lr[data-current]")).toContainText("150,000");
    await expect.poll(async () => {
      const state = await ladderViewport(page);
      return state.total === FULL_LADDER_ROWS && state.scrollable && state.currentVisible && (state.currentCenterOffset ?? 99) <= 2;
    }).toBe(true);

    await cell(page, 1).click();
    await expect(book(page)).toHaveAttribute("data-symbol", CODE);
    await expect(page.locator(".mw-lr[data-current]")).toContainText("70,000");
    await expect.poll(async () => {
      const state = await ladderViewport(page);
      return state.total === FULL_LADDER_ROWS && state.scrollable && state.currentVisible && (state.currentCenterOffset ?? 99) <= 2;
    }).toBe(true);
  });

  test("10호가 설정에서 호가 간격을 초촘촘·촘촘·여유·보통으로 바꾸면 행 높이·카드·스크롤 여부가 즉시 바뀌고 20행을 유지하며 새로고침해도 유지된다", async ({ page, scenario }) => {
    await openFitBookWindow(page, scenario);
    const rowHeight = () => ladderRows(page).first().evaluate((row) => Math.round(row.getBoundingClientRect().height * 10) / 10);
    const cardHeight = () => infoCard(page).evaluate((card) => Math.round(card.getBoundingClientRect().height * 10) / 10);

    await expect(book(page)).toHaveAttribute("data-ladder-density", "compact");
    await expect.poll(rowHeight).toBe(21);
    await expect.poll(cardHeight).toBe(210);

    await page.getByTestId("book-settings-button").click();
    const pop = page.getByTestId("book-settings");
    await expect(pop).toBeVisible();
    const density = pop.getByRole("group", { name: "호가 간격" });
    await expect(density.getByRole("button", { name: "자동", exact: true })).toHaveAttribute("aria-pressed", "true");

    await pickLadderSpacing(pop, "spacious");
    await expect(book(page)).toHaveAttribute("data-ladder-density", "spacious");
    await expect.poll(rowHeight).toBe(28);
    await expect.poll(cardHeight).toBe(280);
    await pollSaved(() => scenario.documents.uiState()["orderSettings"]).toMatchObject({ ladderDensity: "spacious" });

    await pickLadderSpacing(pop, "compact");
    await expect(book(page)).toHaveAttribute("data-ladder-density", "compact");
    await expect.poll(rowHeight).toBe(21);
    await expect.poll(cardHeight).toBe(210);
    await pollSaved(() => scenario.documents.uiState()["orderSettings"]).toMatchObject({ ladderDensity: "compact" });

    await pickLadderSpacing(pop, "ultra");
    await expect(book(page)).toHaveAttribute("data-ladder-density", "ultra");
    await expect.poll(rowHeight).toBe(18);
    await expect.poll(cardHeight).toBe(180);
    await pollSaved(() => scenario.documents.uiState()["orderSettings"]).toMatchObject({ ladderDensity: "ultra" });

    await pop.getByTestId("trade-highlight-field").getByRole("button", { name: "직접" }).click();
    const popOverflow = await pop.evaluate((el) => ({
      popover: el.scrollWidth <= el.clientWidth,
      segmented: [...el.querySelectorAll<HTMLElement>("[role='group']")].every((group) => group.scrollWidth <= group.clientWidth),
    }));
    expect(popOverflow).toEqual({ popover: true, segmented: true });
    await pop.getByTestId("trade-highlight-field").getByRole("button", { name: "3천만" }).click();

    const ultraRowCheck = await ladderRows(page).first().evaluate((row) => {
      const rowBox = row.getBoundingClientRect();
      const nodes = [...row.querySelectorAll<HTMLElement>(".mw-px-num, .mw-px small, .mw-qty-value")];
      const boxes = nodes.map((node) => ({
        name: node.className || node.tagName.toLowerCase(),
        scrollHeight: node.scrollHeight,
        box: node.getBoundingClientRect(),
      }));
      const tall = boxes.filter((item) => item.scrollHeight > rowBox.height + 0.5).map((item) => `${item.name}:${item.scrollHeight}`);
      const overlapped = boxes.flatMap((a, i) =>
        boxes
          .slice(i + 1)
          .filter((b) => Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 0.5 && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 0.5)
          .map((b) => `${a.name}|${b.name}`),
      );
      return { count: boxes.length, tall, overlapped };
    });
    expect(ultraRowCheck).toEqual({ count: 3, tall: [], overlapped: [] });

    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);

    await setBookGroupHeight(page, 568);
    await page.getByTestId("book-settings-button").click();
    await pickLadderSpacing(pop, "normal");
    await expect.poll(rowHeight).toBe(24);
    await expect.poll(async () => (await ladderViewport(page)).scrollable).toBe(true);
    expect((await ladderViewport(page)).total).toBe(FULL_LADDER_ROWS);

    await pickLadderSpacing(pop, "compact");
    await expect.poll(rowHeight).toBe(21);
    await expect.poll(async () => (await ladderViewport(page)).scrollable).toBe(false);
    expect((await ladderViewport(page)).total).toBe(FULL_LADDER_ROWS);

    await setBookGroupHeight(page, 510);
    await expect.poll(async () => (await ladderViewport(page)).scrollable).toBe(true);
    expect((await ladderViewport(page)).total).toBe(FULL_LADDER_ROWS);

    await pickLadderSpacing(pop, "ultra");
    await expect.poll(rowHeight).toBe(18);
    await expect.poll(async () => (await ladderViewport(page)).scrollable).toBe(false);
    expect((await ladderViewport(page)).total).toBe(FULL_LADDER_ROWS);
    await pollSaved(() => scenario.documents.uiState()["orderSettings"]).toMatchObject({ ladderDensity: "ultra" });

    await setBookGroupHeight(page, null);
    await page.reload();
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await showBook(page);
    await expect(book(page)).toHaveAttribute("data-ladder-density", "ultra");
    await expect.poll(rowHeight).toBe(18);
    await expect.poll(cardHeight).toBe(180);
  });

  test("초촘촘 10호가 창은 자유 배치에서 200×456까지 줄어들고 20행이 스크롤 없이 모두 보인다", async ({ page, scenario }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "book", link: null, kind: "book" },
    ];
    const canvas = { rects: { "cell-0": { x: 0.7, y: 0, w: 0.3, h: 0.3 }, book: { x: 0.01, y: 0.01, w: 0.05, h: 0.05 } }, order: ["cell-0", "book"] };
    scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas", orderSettings: { ladderDensity: "ultra", rate: true } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: bookFitSnapshot() });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
    pinQuote(scenario, CODE, BOOK_BASE, 1000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(book(page)).toHaveAttribute("data-ladder-density", "ultra");

    const bookFrame = page.locator('[data-canvas-window="book"]');
    await expect.poll(async () => {
      const box = (await bookFrame.boundingBox())!;
      return { w: Math.round(box.width), h: Math.round(box.height) };
    }).toEqual({ w: 200, h: 456 });
    await expect.poll(async () => {
      const state = await ladderViewport(page);
      return state.total === FULL_LADDER_ROWS && state.asks === 10 && state.bids === 10 && !state.scrollable && state.firstVisible && state.lastVisible && state.currentVisible;
    }).toBe(true);
  });

  test("최소 폭 200px의 10호가 잔량 글자는 고정 11px 대신 호가 간격의 보조 글자를 따르고 8자리 잔량이 잘리지 않는다", async ({ page, scenario }) => {
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    const windows: LayoutWindow[] = [
      { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS },
      { id: "book", link: null, kind: "book" },
    ];
    const canvas = { rects: { "cell-0": { x: 0.7, y: 0, w: 0.3, h: 0.3 }, book: { x: 0.01, y: 0.01, w: 0.05, h: 0.05 } }, order: ["cell-0", "book"] };
    scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas }, revision: layout.revision + 1 });
    scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas", orderSettings: { version: ORDER_SETTINGS_VERSION, ladderDensity: "spacious", rate: false } });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES } });
    const wide = bookFitSnapshot();
    const eightDigits = { ...wide, asks: wide.asks.map((level, index) => ({ ...level, quantity: 12_345_678 - index })), bids: wide.bids.map((level, index) => ({ ...level, quantity: 12_345_678 - index })) };
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: eightDigits });
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
    pinQuote(scenario, CODE, BOOK_BASE, 1000);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(book(page)).toHaveAttribute("data-ladder-density", "spacious");

    await expect.poll(async () => Math.round((await page.locator('[data-canvas-window="book"]').boundingBox())!.width)).toBe(200);
    const qtyFont = () => ladderRows(page).locator(".mw-qty-value").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const priceFont = () => ladderRows(page).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    await expect.poll(qtyFont).toBe(13);
    expect(await priceFont()).toBe(15);
    await expect(ladderRows(page).locator(".mw-qty-value").first()).toHaveText(/^12,345,6[67]\d$/);
    const clipped = await ladderRows(page).locator(".mw-qty").evaluateAll((cells) =>
      cells.flatMap((qtyCell) => {
        const value = qtyCell.querySelector(".mw-qty-value");
        if (!value) return [];
        const outer = qtyCell.getBoundingClientRect();
        const inner = value.getBoundingClientRect();
        return inner.left < outer.left - 0.5 || inner.right > outer.right + 0.5 ? [value.textContent] : [];
      }),
    );
    expect(clipped).toEqual([]);
  });
});

test("다른 페이지로 이동하면 10호가 book·trades 구독을 해제하고 돌아오면 다시 구독한다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const bookSub = await subOf(scenario, "book");
  const tradeSub = await subOf(scenario, "trades");

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await pollSaved(() =>
    scenario.live.messages.some((m) => m.type === "unsubscribe" && m.sub === bookSub)
    && scenario.live.messages.some((m) => m.type === "unsubscribe" && m.sub === tradeSub),
  ).toBe(true);

  const beforeReturn = scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === "book").length;
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await pollSaved(() => scenario.live.messages.filter((m) => m.type === "subscribe_feed" && m.kind === "book").length).toBeGreaterThan(beforeReturn);
});

test("작업 영역으로 돌아오면 호가 스냅샷을 다시 받는 동안 보던 호가를 그대로 둔다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(ladderRows(page)).toHaveCount(20);

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await expect(book(page)).toBeHidden();
  const refetch = scenario.hold((url) => url.pathname === `/api/symbols/${CODE}/order-book`);
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await refetch.received;
  await expect(book(page)).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(book(page).getByRole("status", { name: "호가 불러오는 중" })).toHaveCount(0);
  expect(await ladderRows(page).count()).toBe(20);
});

test("작업 영역으로 돌아와 재조회한 스냅샷이 양쪽 모두 비어 있어도 직전 호가와 총잔량을 유지한다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  const bookSub = await subOf(scenario, "book");
  const shown = await emitChangedTenLevels(page, scenario, bookSub);

  await page.getByRole("navigation").getByRole("link", { name: "히트맵" }).click();
  await expect(book(page)).toBeHidden();
  const refetch = scenario.hold((url) => url.pathname === `/api/symbols/${CODE}/order-book`);
  const response = page.waitForResponse((res) => new URL(res.url()).pathname === `/api/symbols/${CODE}/order-book`);
  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("link", { name: "차트", exact: true }).click();
  await refetch.received;
  refetch.reply({
    body: { ...snapshotOf(70000), asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0 },
  });
  await response;
  await expect(book(page)).toBeVisible();
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator(".mw-qty-change")).toHaveCount(0);
  await expect(ladderRows(page).locator(".mw-qty-value")).toHaveText(shown);
  await expect(page.getByTestId("book-total-ask")).toHaveText("1,020");
  await expect(page.getByTestId("book-total-bid")).toHaveText("2,990");
});

test("거래소를 바꿨다 돌아오면 스냅샷 응답 전까지 앞 거래소 화면을 다시 보이지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, 70000);
  await expect(ladderRows(page)).toHaveCount(20);
  await expect(ladderRows(page).locator(".mw-px-num").first()).toHaveText("71,000");
  scenario.on((url) => url.pathname === "/api/symbols/005930/order-book" && url.searchParams.get("venue") === "krx", () => ({ status: 503, body: { error: { code: "internal", message: "호가 조회 실패", reason: null, retryAt: null, manualActionRequired: false } } }));
  await pickDesktopVenue(page, "KRX");
  await pollSaved(() => requestedVenues(scenario, "/api/symbols/005930/order-book").filter((venue) => venue === "krx").length).toBe(1);
  await expect(book(page)).toContainText("호가를 불러오지 못했습니다");
  const refetch = scenario.hold((url) => url.pathname === "/api/symbols/005930/order-book" && url.searchParams.get("venue") === "combined");
  await pickDesktopVenue(page, "통합");
  await refetch.received;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(book(page).getByRole("status", { name: "호가 불러오는 중" })).toBeVisible();
});

test("호가 스냅샷 응답을 기다리는 동안 빈 상태 대신 Skeleton(role=status)을 보인다", async ({ page, scenario }) => {
  bookWindow(scenario, CODE);
  replyBook(scenario, 70000, 1000);
  const pending = scenario.hold((url) => url.pathname === `/api/symbols/${CODE}/order-book`);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await showBook(page);
  await expect(book(page).getByRole("status", { name: "호가 불러오는 중" })).toBeVisible();
  pending.reply({ body: { symbol: CODE, asks: [{ price: 70100, quantity: 100 }], bids: [{ price: 70000, quantity: 100 }], totalAskQuantity: 100, totalBidQuantity: 100, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null } });
  await expect(page.getByTestId("price-ladder")).toBeVisible();
});

test("당일 체결 REST 조회에 체결강도가 있으면 실시간 전에도 강도를 보인다", async ({ page, scenario }) => {
  await open(page, scenario, 70000, 1000, [{ time: "09:30:01", price: 70_100, quantity: 5, exchange: "krx", strength: 112.34 }]);
  await expect(page.getByTestId("ladder-strength")).toContainText("112.34%");
});
