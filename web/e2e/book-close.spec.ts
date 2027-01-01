import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { OrderBook } from "../src/api/generated/OrderBook";
import type { QuoteDepthPoint } from "../src/api/generated/QuoteDepthPoint";
import type { SymbolDaySummary } from "../src/api/generated/SymbolDaySummary";
import type { SymbolKrxClose } from "../src/api/generated/SymbolKrxClose";
import { type Scenario, activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test } from "./harness";
import { CODE, FUNDAMENTAL_FIGURES, infoFlip, infoRowTops, nxtTraded, pinQuote } from "./order-window";

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const BASE = 190_000;
const at = (clock: string): number => Math.floor(Date.parse(`2026-11-09T${clock}+09:00`) / 1000);
const bar = (clock: string, close: number): Bar => ({ t: at(clock), o: close, h: close, l: close, c: close, v: 100 });

const emptyBook = (): OrderBook => ({ symbol: CODE, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: null, expected: null });

const depthPoint = (clock: string, scale: number): QuoteDepthPoint => ({
  t: at(clock),
  asks: [[BASE + 100, 500 * scale], [BASE + 200, 400 * scale]],
  bids: [[BASE, 600 * scale], [BASE - 100, 300 * scale]],
});

const info = (page: Page, label: string) => page.getByTestId("ladder-info").and(page.locator(`[data-label="${label}"]`));

function prepareBook(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart: LayoutWindow = { id: "cell-0", link: null, kind: "chart", symbol: CODE, venue: "combined", period: "D", chartSettings: SETTINGS };
  const windows: LayoutWindow[] = [chart, ...layout.windows.filter((w) => w.kind !== "chart"), { id: "book", link: null, kind: "book" }];
  scenario.documents.saveLayout({ ...layout, windows, placement: {}, revision: layout.revision + 1 });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/fundamentals`, { body: { symbol: CODE, upperLimit: 247_000, lowerLimit: 133_000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/trades`, { body: { symbol: CODE, venue: "combined", trades: [], skippedRows: 0 } });
  pinQuote(scenario, CODE, BASE, 1000);
}

async function gotoBook(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "10호가");
  await canvasWindow(page, "book").evaluate((el) => { el.style.left = "960px"; el.style.width = "380px"; });
}

async function openBook(page: Page, scenario: Scenario) {
  prepareBook(scenario);
  await gotoBook(page);
}

const krxMinuteBarRequests = (scenario: Scenario) =>
  scenario.requests.filter((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/bars" && url.searchParams.get("venue") === "krx" && url.searchParams.get("period") === "1m";
  });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.describe("정규장 마감 뒤", () => {
  test.use({ clockStart: "20261109170000" });

  test("KRX종가는 정규장 일봉 종가를 당일 요약과 동시에 조회해 보이고 애프터마켓 체결이 와도 바뀌지 않는다", async ({ page, scenario }) => {
    prepareBook(scenario);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/krx-close`, {
      body: { symbol: CODE, date: "2026-11-09", price: 171_700 } satisfies SymbolKrxClose,
    });
    const daySummary = scenario.hold((url) => url.pathname === `/api/symbols/${CODE}/day-summary`);

    await gotoBook(page);
    await daySummary.received;
    await pollSaved(() => scenario.requests.filter((r) => new URL(r.url()).pathname === `/api/symbols/${CODE}/krx-close`).length).toBe(1);

    daySummary.reply({
      body: {
        symbol: CODE,
        venue: "combined",
        price: BASE,
        previousClose: BASE - 1000,
        open: BASE - 500,
        high: BASE + 500,
        low: BASE - 1000,
        volume: 100_000,
        tradeValueWon: 19_000_000_000,
        t: at("16:55:00"),
      } satisfies SymbolDaySummary,
    });

    await expect(info(page, "KRX종가").locator("b")).toHaveText("171,700");
    await expect(page.getByTestId("ladder-info").locator(":scope > span:first-child")).toHaveText(["시가", "고가", "저가", "평균가", "KRX종가", "거래량", "동시간비", "거래대금", "회전율"]);
    expect(krxMinuteBarRequests(scenario)).toHaveLength(0);

    let sub = "";
    await pollSaved(() => {
      const message = scenario.live.messages.find((m) => m.type === "subscribe_feed" && m.kind === "trades" && m.symbol === CODE);
      sub = message?.type === "subscribe_feed" ? message.sub : "";
      return sub;
    }).not.toBe("");
    scenario.live.emit({ type: "feed_trades", sub, seq: 1, trades: [{ t: scenario.now / 1000 + 1, price: 172_000, qty: 3, venue: "krx", strength: 101.5 }] });
    await expect(page.getByTestId("price-ladder").locator("[data-current]")).toHaveAttribute("data-price", "172000");
    await expect(info(page, "KRX종가").locator("b")).toHaveText("171,700");

    await info(page, "KRX종가").click();
    await expect(info(page, "기준가")).toHaveAttribute("data-flipped", "");
    await expect(info(page, "시가")).not.toHaveAttribute("data-flipped", "");
    await info(page, "기준가").click();
    await expect(info(page, "KRX종가").locator("b")).toHaveText("171,700");
    expect(krxMinuteBarRequests(scenario)).toHaveLength(0);
  });

  test("10호가창은 KRX종가를 받기 전에는 그 자리에 기준가를 두고 받은 뒤에도 아래 줄이 밀리지 않는다", async ({ page, scenario }) => {
    const closeDaily = scenario.hold((url) => url.pathname === `/api/symbols/${CODE}/krx-close`);
    await openBook(page, scenario);
    await closeDaily.received;
    await expect(info(page, "KRX종가")).toHaveCount(0);
    const before = await infoRowTops(page);

    closeDaily.reply({ body: { symbol: CODE, date: "2026-11-09", price: 171_700 } satisfies SymbolKrxClose });
    await expect(info(page, "KRX종가").locator("b")).toHaveText("171,700");
    expect(await infoRowTops(page)).toEqual(before);
    expect(krxMinuteBarRequests(scenario)).toHaveLength(0);
  });

  test("정규장 일봉 종가 조회가 500 오류면 KRX 1분봉 15:30 종가로 폴백한다", async ({ page, scenario }) => {
    const krxBars = [bar("15:18:00", 188_300), bar("15:29:00", 188_500), bar("15:30:00", 188_700), bar("16:40:00", 193_500)];
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/krx-close`, { status: 500, body: { error: { code: "internal", message: "종가 조회 실패" } } });
    scenario.on(
      (url) => url.pathname === "/api/bars" && url.searchParams.get("venue") === "krx" && url.searchParams.get("period") === "1m",
      () => ({ body: { symbol: CODE, venue: "krx", period: "1m", bars: krxBars, current: null, nextBefore: null, seq: null } }),
    );
    await openBook(page, scenario);
    await expect(info(page, "KRX종가").locator("b")).toHaveText("188,700");
  });

  test("정규장 일봉 종가가 전날 행이면 쓰지 않고 KRX 1분봉 15:30 종가로 폴백한다", async ({ page, scenario }) => {
    const krxBars = [bar("15:18:00", 188_300), bar("15:29:00", 188_500), bar("15:30:00", 188_700), bar("16:40:00", 193_500)];
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/krx-close`, {
      body: { symbol: CODE, date: "2026-11-06", price: 170_000 } satisfies SymbolKrxClose,
    });
    scenario.on(
      (url) => url.pathname === "/api/bars" && url.searchParams.get("venue") === "krx" && url.searchParams.get("period") === "1m",
      () => ({ body: { symbol: CODE, venue: "krx", period: "1m", bars: krxBars, current: null, nextBefore: null, seq: null } }),
    );
    await openBook(page, scenario);
    await expect(info(page, "KRX종가").locator("b")).toHaveText("188,700");
  });

  test("NXT 미지원 종목은 창을 15:30 뒤에 새로 열어도 마지막 잔량이 15:30 마감 호가로 보인다", async ({ page, scenario }) => {
    nxtTraded(scenario, false);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: emptyBook() });
    scenario.on(
      (url) => url.pathname === `/api/symbols/${CODE}/quote-depth` && url.searchParams.get("source") === "close" && url.searchParams.get("period") === "1m",
      () => ({ body: { available: true, venue: "combined", source: "close", days: [], points: [depthPoint("15:29:00", 2), { t: at("15:30:00"), asks: [[BASE + 100, 0]], bids: [[BASE, 0]] }, depthPoint("15:31:00", 9)] } }),
    );
    await openBook(page, scenario);
    await expect(page.getByTestId("closing-book")).toHaveText("15:30 마감 호가");
    await expect(page.getByTestId("price-ladder").locator(".mw-qty-value")).toHaveText(["800", "1,000", "1,200", "600"]);
  });
});

test.describe("다음 날 새벽", () => {
  test.use({ clockStart: "20261110011535" });

  test("NXT 거래 종목은 새벽에 새로 열어도 전날 20:00 마감 호가의 잔량을 보이고 06:00에 비운다", async ({ page, scenario }) => {
    await page.clock.install({ time: scenario.now });
    nxtTraded(scenario, true);
    scenario.reply((url) => url.pathname === `/api/symbols/${CODE}/order-book`, { body: emptyBook() });
    scenario.on(
      (url) => url.pathname === `/api/symbols/${CODE}/quote-depth` && url.searchParams.get("source") === "close" && url.searchParams.get("from") === "2026-11-09",
      () => ({ body: { available: true, venue: "combined", source: "close", days: [], points: [depthPoint("15:30:00", 1), depthPoint("19:59:00", 2)] } }),
    );
    await openBook(page, scenario);
    const quantities = page.getByTestId("price-ladder").locator(".mw-qty-value");
    await expect(page.getByTestId("closing-book")).toHaveText("11/09 20:00 마감 호가");
    await expect(quantities).toHaveText(["800", "1,000", "1,200", "600"]);

    await page.clock.fastForward(Date.parse("2026-11-10T06:00:01+09:00") - scenario.now);
    await expect(page.getByTestId("closing-book")).toHaveCount(0);
    await expect(quantities).toHaveCount(0);
  });
});

test("상한가나 하한가 하나만 눌러도 둘 다 상한까지·하한까지로 바뀌고 다시 누르면 둘 다 가격으로 돌아온다", async ({ page, scenario }) => {
  await openBook(page, scenario);
  await infoFlip(page).click();
  await expect(info(page, "상한가").locator("b")).toHaveText("247,000");
  await expect(info(page, "하한가").locator("b")).toHaveText("133,000");

  await info(page, "하한가").click();
  await expect(info(page, "상한까지").locator("b")).toHaveText("+30.00%");
  await expect(info(page, "하한까지").locator("b")).toHaveText("−30.00%");

  await info(page, "상한까지").click();
  await expect(info(page, "상한가").locator("b")).toHaveText("247,000");
  await expect(info(page, "하한가").locator("b")).toHaveText("133,000");
});
