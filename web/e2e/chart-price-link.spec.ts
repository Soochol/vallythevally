import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, expect, pollSaved } from "./harness";
import { BASE, CODE, cellAt, confirmOrdersOn, openOrderWindow, ordersOn, test, tradingApi, win, writesTo } from "./order-window";

const DAY = 86_400;
const BARS = 60;

test.beforeEach(async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  const last = Math.floor((scenario.now / 1000 + 9 * 3600) / DAY) * DAY - 9 * 3600;
  const bars = Array.from({ length: BARS }, (_, i): Bar => ({ t: last - (BARS - 1 - i) * DAY, o: BASE - 500, h: BASE + 1_000, l: BASE - 1_000, c: BASE, v: 1_000 }));
  scenario.on((url) => url.pathname === "/api/bars", (request) => {
    const query = new URL(request.url()).searchParams;
    return { body: { symbol: query.get("symbol"), venue: query.get("venue"), period: query.get("period"), bars, current: null, nextBefore: null, seq: null } };
  });
});

async function hoverChartAt(page: Page, price: number) {
  const point = await page.evaluate((price) => {
    const probe = window.chartProbes.at(-1)!;
    const y = probe.chart.panes()[0]!.getSeries()[0]!.priceToCoordinate(price);
    const box = probe.chart.chartElement().getBoundingClientRect();
    if (y === null) throw new Error("가격이 화면 밖입니다");
    return { x: box.x + box.width * 0.5, y: box.y + y };
  }, price);
  await page.mouse.move(point.x - 5, point.y);
  await page.mouse.move(point.x, point.y);
}

const chartImage = (page: Page) =>
  page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return window.chartProbes.at(-1)!.chart.takeScreenshot(true, false).toDataURL();
  });

const plus = (page: Page) => cell(page).getByTestId("chart-price-plus");
const priceDialog = (page: Page) => page.getByRole("dialog", { name: "이 가격 주문", exact: true });
const linkedRow = (page: Page) => win(page).locator(".mw-lr[data-linked]");

test("차트에서 가리킨 가격이 호가주문 창 줄에, 호가 줄에서 가리킨 가격이 차트에 보인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await hoverChartAt(page, BASE + 200);
  await expect(linkedRow(page)).toHaveCount(1);
  await expect(linkedRow(page)).toHaveAttribute("data-price", String(BASE + 200));

  await expect(chartOf(cell(page))).not.toHaveAttribute("data-linked-price");

  await page.mouse.move(2, 2);
  await expect(linkedRow(page)).toHaveCount(0);
  const still = await chartImage(page);
  await cellAt(page, "buy", BASE - 100).hover();
  await expect(chartOf(cell(page))).toHaveAttribute("data-linked-price", String(BASE - 100));
  expect(await chartImage(page)).not.toBe(still);
  await page.mouse.move(2, 2);
  await expect(chartOf(cell(page))).not.toHaveAttribute("data-linked-price");
  expect(await chartImage(page)).toBe(still);
});

test("차트에서 가리킨 가격은 매도·매수 줄 모두 가격·등락률 칸에만 표시된다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  for (const [price, side] of [[BASE + 200, "ask"], [BASE - 200, "bid"]] as const) {
    await hoverChartAt(page, price);
    await expect(linkedRow(page)).toHaveAttribute("data-price", String(price));
    await expect(linkedRow(page)).toHaveAttribute("data-side", side);
    await expect(linkedRow(page)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(linkedRow(page).locator(".mw-px")).toHaveCSS("background-image", /linear-gradient/);
  }
  await page.mouse.move(2, 2);
  await expect(win(page).locator(`.mw-lr[data-price="${BASE - 200}"] .mw-px`)).toHaveCSS("background-image", "none");
});

test("차트에서 가리킨 가격은 같은 종목의 다른 차트에 가로선을 만들지 않는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario, true, undefined, undefined, undefined, undefined, (windows) => windows.map((w) => (w.id === "cell-1" ? { ...w, symbol: CODE, period: "5m" } : w)));
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await hoverChartAt(page, BASE + 200);
  await expect(linkedRow(page)).toHaveAttribute("data-price", String(BASE + 200));
  await expect(chartOf(cell(page, 1))).not.toHaveAttribute("data-linked-price");
  await expect(chartOf(cell(page, 2))).not.toHaveAttribute("data-linked-price");

  await cellAt(page, "buy", BASE - 100).hover();
  await expect(chartOf(cell(page, 1))).toHaveAttribute("data-linked-price", String(BASE - 100));
  await expect(chartOf(cell(page, 2))).toHaveAttribute("data-linked-price", String(BASE - 100));
});

test("포인터를 두고 있는 동안 새 체결이 와도 가리킨 가격과 + 단추가 남는다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await hoverChartAt(page, BASE + 200);
  await expect(plus(page)).toHaveAttribute("data-price", String(BASE + 200));
  await page.evaluate(async (close) => {
    const series = window.chartProbes.at(-1)!.chart.panes()[0]!.getSeries()[0]!;
    series.update({ ...series.data().at(-1)!, close });
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }, BASE + 100);
  await expect(plus(page)).toHaveAttribute("data-price", String(BASE + 200));
  await expect(linkedRow(page)).toHaveAttribute("data-price", String(BASE + 200));
});

test("그리기 도구를 켰다 끄면 + 단추는 새로 가리킨 가격을 따른다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await hoverChartAt(page, BASE + 200);
  await cell(page).focus();
  await plus(page).hover();
  await page.keyboard.press("Alt+h");
  await expect(plus(page)).toHaveCount(0);
  await hoverChartAt(page, BASE + 400);
  await page.keyboard.press("Escape");
  await hoverChartAt(page, BASE - 200);
  await expect(plus(page)).toHaveAttribute("data-price", String(BASE - 200));
});

test("가격축 옆 + 팝오버의 매수는 마지막으로 쓴 수량으로 그 가격에 한 건을 낸다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await hoverChartAt(page, BASE - 300);
  await expect(plus(page)).toHaveAttribute("data-price", String(BASE - 300));
  await plus(page).click();
  await expect(priceDialog(page)).toContainText("69,700");
  await priceDialog(page).getByRole("button", { name: /^내리면 매수/ }).click();
  await pollSaved(() => writesTo(api, "place")).toHaveLength(1);
  expect(writesTo(api, "place")[0]!.body).toMatchObject({ code: CODE, side: "buy", quantity: 10, price: BASE - 300 });
  await expect(priceDialog(page)).toHaveCount(0);
});

test("주문 확인이 켜져 있으면 + 팝오버의 매도도 확인을 거친다", async ({ page, scenario }) => {
  ordersOn(scenario);
  confirmOrdersOn(scenario);
  const api = tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await hoverChartAt(page, BASE + 300);
  await plus(page).click();
  await priceDialog(page).getByRole("button", { name: /^오르면 매도/ }).click();
  await expect(page.getByRole("dialog")).toContainText("70,300");
  expect(writesTo(api, "place")).toHaveLength(0);
});

test("+ 팝오버의 수평선은 가리킨 호가에 놓인다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario);
  await openOrderWindow(page, scenario);
  await hoverChartAt(page, BASE + 400);
  await plus(page).click();
  const saved = page.waitForRequest((request) => request.method() === "PATCH" && (request.postData() ?? "").includes('"tool":"hline"'));
  await priceDialog(page).getByRole("button", { name: "이 가격에 수평선" }).click();
  expect((await saved).postData()).toContain(`"price":${BASE + 400}`);
});

for (const { name, fromAxisEdge } of [
  { name: "가격축 바로 앞", fromAxisEdge: -5 },
  { name: "가격축 위", fromAxisEdge: 30 },
]) {
  test(`+ 단추는 포인터가 ${name}에서 위아래로 움직여도 그 높이에 남는다`, async ({ page, scenario }) => {
    ordersOn(scenario);
    tradingApi(scenario);
    await openOrderWindow(page, scenario);
    await hoverChartAt(page, BASE + 200);
    const edge = await page.evaluate(() => {
      const { chart } = window.chartProbes.at(-1)!;
      const box = chart.chartElement().getBoundingClientRect();
      return { x: box.right - chart.priceScale("right").width(), y: box.y };
    });
    for (const price of [BASE + 400, BASE - 200, BASE + 300]) {
      const y = await page.evaluate((price) => window.chartProbes.at(-1)!.chart.panes()[0]!.getSeries()[0]!.priceToCoordinate(price)!, price);
      await page.mouse.move(edge.x + fromAxisEdge, edge.y + y);
      await expect(plus(page)).toHaveAttribute("data-price", String(price));
    }
    await plus(page).click();
    await expect(priceDialog(page)).toContainText("70,300");
    await page.keyboard.press("Escape");
    await page.mouse.move(2, 2);
    await expect(plus(page)).toHaveCount(0);
  });
}
