import type { Page } from "@playwright/test";
import { installAxisProbe } from "./axis-probe";
import { installChartProbe } from "./chart-probe";
import { chartPriceRow } from "./chart-head";
import { headWords } from "./fixtures/head-words";
import { test, tradingMs, tradingStamp } from "./fixtures/direct-app";
import { captureOpening, ETF, expectFilledLadders, hubDayBar, hubExpected, hubTrade, type OpeningApp, type OpeningOptions, openOpening, openPhoneOpening, sendBook, sendTrade } from "./fixtures/krx-only-opening";
import { cell, chartFrame, chartOf, chartPeriods, expect } from "./harness";
import { PHONE } from "./phone";

const NXT_STOCK: OpeningOptions = { nxtEnabled: true, lastTradeMs: tradingMs("08:49:59"), tape: true };
const VENUE_CELLS: OpeningOptions = { nxtEnabled: true, tape: true, tapeCells: [{ symbol: ETF }, { symbol: ETF, venue: "krx" }, { symbol: ETF, venue: "nxt" }] };
const PREVIOUS_CLOSE = { previousClose: 35_000 };

async function installProbes(page: Page) {
  await page.addInitScript(installChartProbe);
  await page.addInitScript(installAxisProbe);
}

const axisTags = (page: Page) => page.evaluate(() => window.axisTexts().flatMap((axis) => axis.texts.map((label) => label.text)));

async function expectChartTag(page: Page, text: string) {
  await expect.poll(() => axisTags(page)).toContain(text);
  if (!text.endsWith("*")) await expect.poll(async () => (await axisTags(page)).filter((label) => label.endsWith("*"))).toEqual([]);
}

async function expectTape(page: Page, index: number, price: string, rate: string) {
  await expect(page.getByTestId(`tape-price-${index}`)).toHaveText(price);
  await expect(page.getByTestId(`tape-rate-${index}`)).toHaveText(rate);
}

async function expectChartTitle(page: Page, price: string, changeAndRate: string) {
  const row = chartPriceRow(page);
  await expect(row.locator(":scope > span").first()).toHaveText(price);
  await expect(row.locator("[data-legend-change]")).toHaveText(changeAndRate);
  await expect(row.getByTitle("예상체결가")).toHaveCount(price.endsWith("*") ? 1 : 0);
  expect(await row.evaluate((element) => element.firstElementChild!.getBoundingClientRect().right - element.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
}

async function expectPhoneHead(page: Page, price: string, changeRate: string, change: string) {
  await expect(page.getByTestId("phone-stock-price")).toHaveText(price);
  await expect(page.getByTestId("phone-stock-change")).toContainText(changeRate);
  await expect(page.getByTestId("phone-stock-change")).toContainText(change);
}

async function expectTitleWords(app: OpeningApp, visible: readonly string[], capture: string) {
  const row = chartPriceRow(app.page);
  await expect.poll(async () => {
    const words = await headWords(row);
    return { cut: words.cut, visible: words.visible };
  }).toEqual({ cut: [], visible });
  const { frameWidth, rowWidth, nameWidth, widths } = await headWords(row);
  console.log(capture, JSON.stringify({ frameWidth, rowWidth, nameWidth, widths }));
  await captureOpening(app, capture);
}

async function resizeChartFrame(page: Page, target: number) {
  const width = async () => (await chartFrame(page).boundingBox())!.width;
  await expect(async () => {
    const viewport = page.viewportSize()!;
    const viewportPerFrame = viewport.width / (await width());
    await page.setViewportSize({ ...viewport, width: Math.round(viewport.width + (target - (await width())) * viewportPerFrame) });
    expect(Math.abs((await width()) - target)).toBeLessThanOrEqual(1);
  }).toPass();
}

async function expectTitleFits(page: Page, words: readonly string[], periods: "compact" | "expanded") {
  await expect(chartPeriods(page).getByRole("button")).toHaveCount(periods === "compact" ? 1 : 6);
  const read = () => headWords(chartPriceRow(page));
  await expect.poll(async () => {
    const { visible, cut } = await read();
    return { cut, missing: words.filter((word) => !visible.includes(word)) };
  }).toEqual({ cut: [], missing: [] });
  const { frameWidth, rowWidth, nameWidth, nameOverflow, visible, widths } = await read();
  console.log("chart-title", JSON.stringify({ periods, frameWidth, rowWidth, nameWidth, nameOverflow, visible, widths }));
  return nameOverflow;
}

const tagBox = (page: Page, text: string) => page.evaluate((wanted) => {
  for (const axis of window.axisTexts()) {
    const label = axis.texts.find((candidate) => candidate.text === wanted);
    if (label) return { left: label.x, right: label.x + label.width, axisWidth: axis.width };
  }
  return null;
}, text);

const coordinateInPane = (page: Page, price: number) => page.evaluate((value) => {
  const y = window.chartProbe.main.priceToCoordinate(value);
  return y !== null && y >= 0 && y <= window.chartProbe.chart.panes()[0]!.getHeight();
}, price);

async function expectUnclippedTag(page: Page, text: string) {
  await expectChartTag(page, text);
  const box = (await tagBox(page, text))!;
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(box.axisWidth);
}

test.describe("창과 차트의 장 시작 동시호가", () => {
  test.use({ clockStart: tradingStamp("08:55:00") });

  test("08:55 차트 태그와 호가 미니 그리드 머리가 예상체결가를 보이고 09:00이 지나도 유지하다가 첫 체결에 체결가로 돌아간다", async ({ page, scenario, kiwoom, hub }) => {
    await installProbes(page);
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    await expectChartTag(page, "35,400");
    await expectChartTitle(page, "35,400", "+400 +1.14%");
    await expectTape(page, 0, "35,400", "+1.14%");
    sendBook(app, "08:59:58", 35_700, 35_700);
    await expectChartTag(page, "35,700*");
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectTape(page, 0, "35,700*", "+2.00%");
    await captureOpening(app, "window-expected-grid-0859");
    await page.clock.fastForward(tradingMs("09:00:10") - scenario.now);
    await expect(app.book).not.toContainText("장전동시");
    await expectChartTag(page, "35,700*");
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectTape(page, 0, "35,700*", "+2.00%");
    sendTrade(app, "09:00:20", 35_650, 50_000, PREVIOUS_CLOSE);
    await expectChartTitle(page, "35,650", "+650 +1.86%");
    await expectTape(page, 0, "35,650", "+1.86%");
    await expect.poll(async () => (await axisTags(page)).filter((label) => label.endsWith("*"))).toEqual([]);
    await captureOpening(app, "window-expected-grid-first-trade");
  });

  test("354px 차트 창의 제목은 자리가 모자라면 등락폭을 통째로 숨기고 가격과 등락률을 끝까지 보인다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectTitleWords(app, ["35,700", "*", "+700", "+2.00%"], "window-title-narrow-expected");
    sendBook(app, "08:55:02", 1_200_000, 1_200_000);
    await expectChartTitle(page, "1,200,000*", "+1,165,000 +3,328.57%");
    await expectTitleWords(app, ["1,200,000", "*", "+3,328.57%"], "window-title-narrow-expected-long");
    sendTrade(app, "09:00:20", 35_650, 50_000, PREVIOUS_CLOSE);
    await expectChartTitle(page, "35,650", "+650 +1.86%");
    await expectTitleWords(app, ["35,650", "+650", "+1.86%"], "window-title-narrow-trade");
    await page.setViewportSize({ width: 2150, height: 1000 });
    await expectTitleWords(app, ["35,650", "+650", "+1.86%"], "window-title-wide-trade");
  });

  for (const { width, periods } of [
    { width: 480, periods: "compact" },
    { width: 500, periods: "compact" },
    { width: 540, periods: "compact" },
    { width: 600, periods: "compact" },
    { width: 800, periods: "expanded" },
  ] as const) {
    test(`${width}px 차트 창의 제목은 종목명 전체와 가격, 등락률을 보이고 일곱 자리 예상체결가의 등락률도 숨기지 않는다`, async ({ page, scenario, kiwoom, hub }) => {
      const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
      await resizeChartFrame(page, width);
      sendBook(app, "08:55:02", 1_200_000, 1_200_000);
      await expectChartTitle(page, "1,200,000*", "+1,165,000 +3,328.57%");
      await expectTitleFits(page, ["1,200,000", "*", "+3,328.57%"], periods);
      sendTrade(app, "09:00:20", 35_650, 50_000, PREVIOUS_CLOSE);
      await expectChartTitle(page, "35,650", "+650 +1.86%");
      expect(await expectTitleFits(page, ["35,650", "+1.86%"], periods)).toBeLessThanOrEqual(0);
      await captureOpening(app, `window-title-${width}-trade`);
    });
  }

  test("10호가 창 머리에는 가격이 없고 주문 창은 예상체결가를 가격 칸에 넣지 않는다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectFilledLadders(app, 35_705, 35_700);
    await expect(page.getByTestId("tape-price-0")).toHaveText("35,700*");
    await expect(app.book.locator(".mw-head-price")).toHaveCount(0);
    await expect(app.book).toContainText("장전동시");
    await expect(app.order).not.toContainText("35,700*");
    await captureOpening(app, "window-expected-book-0855");
  });

  test("일반 주문 창의 가격, 가격 칩, 최대 수량, 매수가능 금액은 예상체결가를 따라가지 않는다", async ({ page, scenario, kiwoom, hub }) => {
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...NXT_STOCK, orderWindow: "normal_order" });
    const price = app.order.getByTestId("normal-order-price-input");
    const chips = app.order.locator('[data-testid^="normal-order-price-chip-"]');
    const chipTitles = () => chips.evaluateAll((buttons) => buttons.map((button) => button.getAttribute("title")));
    const maxQuantity = app.order.getByTestId("normal-order-qty-max");
    const buyable = app.order.getByTestId("summary-buyable");
    const expectTradedOrderEntry = async () => {
      await expect(price).toHaveValue("35,400");
      expect(await chipTitles()).toEqual(["매도1 35,505원", "현재가 35,400원", "매수1 35,500원"]);
      await expect(maxQuantity).toHaveText("최대 6주");
      await expect(buyable).toHaveText("현금213,000원");
    };
    const buyingPowerPrices = () => kiwoom.apiRequests.filter((request) => request.apiId === "kt00011").map((request) => request.body.uv);
    sendTrade(app, "08:55:00", 35_400, 2_500_100, { previousClose: 35_000, exchange: "NXT" });
    sendBook(app, "08:55:01", 35_500, null);
    await expect.poll(chipTitles).toContain("매수1 35,500원");
    await expectTradedOrderEntry();
    sendBook(app, "08:55:02", 35_500, 36_500);
    await expect(app.row.locator('[data-cell="price"]')).toHaveText("36,500*");
    await expectChartTitle(page, "36,500*", "+1,500 +4.29%");
    await expectTradedOrderEntry();
    const askedBeforeRefetch = buyingPowerPrices().length;
    await page.clock.fastForward(16_000);
    await expect.poll(() => buyingPowerPrices().length).toBeGreaterThan(askedBeforeRefetch);
    expect([...new Set(buyingPowerPrices())]).toEqual(["35400"]);
    await expect(app.row.locator('[data-cell="price"]')).toHaveText("36,500*");
    await expectTradedOrderEntry();
    await captureOpening(app, "window-expected-normal-order-0855");
  });

  test("거래소를 따로 고른 미니 그리드 칸은 KRX면 예상체결가를 보이다가 첫 체결에 돌아가고 NXT면 그대로다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, VENUE_CELLS);
    await expectTape(page, 1, "35,400", "+1.14%");
    await expectTape(page, 2, "35,400", "+1.14%");
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expectTape(page, 0, "35,700*", "+0.85%");
    await expectTape(page, 1, "35,700*", "+0.85%");
    await expect(page.getByTestId("tape-price-2")).toHaveText("35,400");
    await captureOpening(app, "window-expected-venue-cells");
    sendTrade(app, "09:00:20", 35_650, 50_000);
    await expectTape(page, 0, "35,650", "+0.71%");
    await expectTape(page, 1, "35,650", "+0.71%");
    await expectTape(page, 2, "35,400", "+1.14%");
  });

  test("앱 전체 거래소가 NXT이면 KRX 동시호가의 예상체결가가 차트 태그와 그 거래소를 따르는 칸을 바꾸지 않는다", async ({ page, scenario, kiwoom, hub }) => {
    await installProbes(page);
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...VENUE_CELLS, venue: "nxt" });
    await expectChartTag(page, "35,400");
    await expectChartTitle(page, "35,400", "+400 +1.14%");
    sendBook(app, "08:55:01", 35_700, 35_700);
    await expectTape(page, 1, "35,700*", "+0.85%");
    await expect(page.getByTestId("tape-price-0")).toHaveText("35,400");
    await expectChartTag(page, "35,400");
    await expectChartTitle(page, "35,400", "+400 +1.14%");
    expect(await axisTags(page)).not.toContain("35,700*");
  });

  test("멀리 떨어진 예상체결가도 눈금 안에 들어오고 축에서 잘리지 않으며 손으로 정한 눈금은 그대로다", async ({ page, scenario, kiwoom, hub }) => {
    await installProbes(page);
    const app = await openOpening({ page, scenario, kiwoom, hub }, NXT_STOCK);
    await expectChartTag(page, "35,400");
    expect(await coordinateInPane(page, 1_200_000)).toBe(false);
    sendBook(app, "08:55:01", 1_200_000, 1_200_000);
    await expectUnclippedTag(page, "1,200,000*");
    await expect.poll(() => coordinateInPane(page, 1_200_000)).toBe(true);
    await captureOpening(app, "window-expected-chart-wide-desktop");
    await page.evaluate(() => window.chartProbe.chart.priceScale("right").applyOptions({ autoScale: false }));
    sendBook(app, "08:55:02", 2_400_000, 2_400_000);
    await expect(page.getByTestId("tape-price-0")).toHaveText("2,400,000*");
    expect(await coordinateInPane(page, 2_400_000)).toBe(false);
  });
});

test.describe("키 없는 사용자의 차트와 미니 그리드 장 시작 동시호가", () => {
  test.use({ clockStart: tradingStamp("08:55:00") });

  test("허브만으로 08:55 차트 태그와 미니 그리드 칸이 예상체결가를 보이고 09:00이 지나도 유지하다가 첫 체결에 체결가로 돌아간다", async ({ page, scenario, kiwoom, hub }) => {
    await installProbes(page);
    await page.clock.install({ time: scenario.now });
    hubTrade(hub, ETF, { atMs: tradingMs("08:49:59"), price: 35_400, previousClose: 35_000 });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...NXT_STOCK, keyless: true, collected: true });
    await expectChartTag(page, "35,400");
    await expectChartTitle(page, "35,400", "+400 +1.14%");
    await expectTape(page, 0, "35,400", "+1.14%");
    hubExpected(hub, ETF, tradingMs("08:55:01"), 35_700, 35_000);
    await expectChartTag(page, "35,700*");
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectTape(page, 0, "35,700*", "+2.00%");
    await captureOpening(app, "hub-keyless-window-expected-0855");
    await page.clock.fastForward(tradingMs("09:00:10") - scenario.now);
    await expect(app.book).not.toContainText("장전동시");
    await expectChartTag(page, "35,700*");
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectTape(page, 0, "35,700*", "+2.00%");
    hubTrade(hub, ETF, { atMs: tradingMs("09:00:20"), price: 35_650, previousClose: 35_000 });
    hubDayBar(hub, ETF, tradingMs("08:00:00"), tradingMs("09:00:00"), 35_650, 50_000);
    await expectChartTitle(page, "35,650", "+650 +1.86%");
    await expectTape(page, 0, "35,650", "+1.86%");
    await expect.poll(async () => (await axisTags(page)).filter((label) => label.endsWith("*"))).toEqual([]);
    expect(kiwoom.sockets).toEqual([]);
  });
});

test.describe("창과 차트의 장 마감 동시호가", () => {
  test.use({ clockStart: tradingStamp("15:25:00") });

  test("15:25 예상체결가를 15:30이 지나도 유지하고 종가 체결이 오면 체결가로 돌아간다", async ({ page, scenario, kiwoom, hub }) => {
    await installProbes(page);
    await page.clock.install({ time: scenario.now });
    const app = await openOpening({ page, scenario, kiwoom, hub }, { nxtEnabled: true, lastTradeMs: tradingMs("15:19:59"), tape: true });
    sendBook(app, "15:25:01", 35_700, 35_700);
    await expectChartTag(page, "35,700*");
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectTape(page, 0, "35,700*", "+2.00%");
    await page.clock.fastForward(tradingMs("15:30:10") - scenario.now);
    await expectChartTag(page, "35,700*");
    await expectChartTitle(page, "35,700*", "+700 +2.00%");
    await expectTape(page, 0, "35,700*", "+2.00%");
    sendTrade(app, "15:30:12", 35_650, 2_600_000, PREVIOUS_CLOSE);
    await expectChartTitle(page, "35,650", "+650 +1.86%");
    await expectTape(page, 0, "35,650", "+1.86%");
    await expect.poll(async () => (await axisTags(page)).filter((label) => label.endsWith("*"))).toEqual([]);
  });
});

test.describe("창과 차트의 정규장 중 VI", () => {
  test.use({ clockStart: tradingStamp("10:00:00") });

  test("예상체결가가 와도 차트 태그와 미니 그리드 머리는 체결가만 보인다", async ({ page, scenario, kiwoom, hub }) => {
    await installProbes(page);
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...NXT_STOCK, lastTradeMs: tradingMs("09:59:59") });
    sendTrade(app, "10:00:01", 35_450, 2_600_001, PREVIOUS_CLOSE);
    await expectTape(page, 0, "35,450", "+1.29%");
    sendBook(app, "10:00:02", 36_000, 36_000);
    await expectFilledLadders(app, 36_005, 36_000);
    await expectChartTitle(page, "35,450", "+450 +1.29%");
    await expectTape(page, 0, "35,450", "+1.29%");
    expect((await axisTags(page)).filter((label) => label.endsWith("*"))).toEqual([]);
  });
});

test.describe("체결이 없는 당일 요약의 조회 시각이 첫 체결보다 늦을 때", () => {
  test.use({ clockStart: tradingStamp("08:55:00") });

  for (const order of ["첫 체결 뒤에 온 요약", "첫 체결 전에 온 요약"] as const) {
    test(`${order}이 거래소를 따로 고른 칸의 첫 체결가를 옛 가격으로 돌리지 않는다`, async ({ page, scenario, kiwoom, hub }) => {
      await page.clock.install({ time: scenario.now });
      const app = await openOpening({ page, scenario, kiwoom, hub }, { ...VENUE_CELLS, lastTradeMs: tradingMs("08:49:59") });
      const untradedAt = tradingMs("09:01:00") / 1000;
      let summary = { price: 35_400, volume: null as number | null, t: untradedAt };
      let served = 0;
      scenario.on((url) => url.pathname === `/api/symbols/${ETF}/day-summary`, () => {
        served += 1;
        return { body: { symbol: ETF, venue: "krx", previousClose: 35_400, open: null, high: null, low: null, tradeValueWon: null, ...summary } };
      });
      const pollSummary = async () => {
        const seen = served;
        await page.clock.fastForward(5_100);
        await expect.poll(() => served).toBeGreaterThan(seen + 1);
        await page.clock.runFor(500);
      };
      sendBook(app, "08:55:01", 35_700, 35_700);
      await expect(page.getByTestId("tape-price-1")).toHaveText("35,700*");
      await page.clock.fastForward(tradingMs("09:00:54") - scenario.now);
      if (order === "첫 체결 전에 온 요약") await pollSummary();
      sendTrade(app, "09:00:59", 35_650, 50_000);
      await expectTape(page, 0, "35,650", "+0.71%");
      if (order === "첫 체결 뒤에 온 요약") await pollSummary();
      await expectTape(page, 1, "35,650", "+0.71%");
      summary = { price: 35_600, volume: 10, t: untradedAt + 1 };
      await pollSummary();
      await expectTape(page, 1, "35,600", "+0.56%");
    });
  }
});

test.describe("허브가 거절한 종목의 거래소를 따로 고른 미니 그리드 칸", () => {
  test.use({ clockStart: tradingStamp("10:00:00") });

  test("직결 체결이 오면 그 거래소의 칸만 머리 가격과 등락률이 바뀐다", async ({ page, scenario, kiwoom, hub }) => {
    const app = await openOpening({ page, scenario, kiwoom, hub }, { ...VENUE_CELLS, lastTradeMs: tradingMs("09:59:59") });
    await expectTape(page, 1, "35,400", "+1.14%");
    await expectTape(page, 2, "35,400", "+1.14%");
    sendTrade(app, "10:00:01", 35_450, 2_600_001, PREVIOUS_CLOSE);
    await expectTape(page, 0, "35,450", "+1.29%");
    await expectTape(page, 1, "35,450", "+1.29%");
    await expectTape(page, 2, "35,400", "+1.14%");
    sendTrade(app, "10:00:02", 35_700, 2_600_002, { ...PREVIOUS_CLOSE, exchange: "NXT" });
    await expectTape(page, 2, "35,700", "+2.00%");
    await expectTape(page, 1, "35,450", "+1.29%");
  });
});

test.describe("휴대폰 차트의 장 시작 동시호가", () => {
  test.use({ ...PHONE, clockStart: tradingStamp("08:55:00") });

  test("휴대폰 종목 차트의 태그가 예상체결가와 *로 바뀌고 폭 안에 들어온다", async ({ page, scenario, kiwoom, hub }) => {
    await installProbes(page);
    const phone = await openPhoneOpening({ page, scenario, kiwoom, hub }, "watch", { nxtEnabled: false });
    await phone.row.click();
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await expectChartTag(page, "35,400");
    await expectPhoneHead(page, "35,400", "+1.14%", "+400");
    sendBook(phone, "08:55:01", 35_700, 35_700);
    await expectUnclippedTag(page, "35,700*");
    await expectPhoneHead(page, "35,700*", "+0.85%", "+300");
    await captureOpening(phone, "window-expected-chart-phone");
    sendBook(phone, "08:55:02", 1_200_000, 1_200_000);
    await expectUnclippedTag(page, "1,200,000*");
    await expectPhoneHead(page, "1,200,000*", "+3,289.83%", "+1,164,600");
    await expect.poll(() => coordinateInPane(page, 1_200_000)).toBe(true);
    await captureOpening(phone, "window-expected-chart-wide-phone");
    sendTrade(phone, "09:00:20", 35_650, 50_000);
    await expectPhoneHead(page, "35,650", "+0.71%", "+250");
    await expect.poll(async () => (await axisTags(page)).filter((label) => label.endsWith("*"))).toEqual([]);
  });
});
