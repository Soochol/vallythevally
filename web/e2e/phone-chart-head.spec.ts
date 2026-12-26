import type { Locator, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { formatPercent, formatPrice } from "../src/lib/format";
import { expect, test } from "./harness";
import { PHONE } from "./phone";
import { CODE, moveOntoBar, openPhoneStockChart, pressChart, sevenDigitBars } from "./phone-chart-touch";

test.use({ ...PHONE, clockStart: "20261109103000" });

const headerOf = (page: Page) => page.getByTestId("phone-stock-header");
const priceOf = (page: Page) => page.getByTestId("phone-stock-price");
const changeOf = (page: Page) => page.getByTestId("phone-stock-change");
const dateOf = (page: Page) => page.getByTestId("phone-stock-bar-time");

const kst = (t: number): string => new Date((t + 9 * 3_600) * 1000).toISOString();
const dayOf = (bar: Bar): string => kst(bar.t).slice(0, 10);
const minuteOf = (bar: Bar): string => `${dayOf(bar).slice(5)} ${kst(bar.t).slice(11, 16)}`;

async function headerState(page: Page) {
  return { text: await headerOf(page).innerText(), box: await headerOf(page).boundingBox() };
}

async function expectApart(page: Page): Promise<void> {
  const boxOf = async (part: Locator) => (await part.boundingBox())!;
  const price = await boxOf(priceOf(page));
  const change = await boxOf(changeOf(page));
  const tools = await boxOf(page.getByTestId("phone-stock-alert-btn"));
  expect(price.x).toBeGreaterThanOrEqual(0);
  expect(price.x + price.width).toBeLessThanOrEqual(change.x + 0.5);
  expect(change.x + change.width).toBeLessThanOrEqual(tools.x + 0.5);
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
] as const) {
  test(`${viewport.width}×${viewport.height} 길게 누르면 머리가 그 봉의 종가·등락률·날짜를 보이고 떼면 돌아온다`, async ({ page, scenario }) => {
    await page.setViewportSize(viewport);
    const bars = sevenDigitBars();
    await openPhoneStockChart(page, scenario, bars);
    await expect(priceOf(page)).toHaveText(formatPrice(bars.at(-1)!.c, false));
    await expect(dateOf(page)).toHaveCount(0);
    const resting = await headerState(page);

    const finger = await pressChart(page, 0.3);
    await expect(dateOf(page)).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
    const date = await dateOf(page).textContent();
    const at = bars.findIndex((bar) => dayOf(bar) === date);
    const bar = bars[at]!;
    const previous = bars[at - 1]!;
    await expect(priceOf(page)).toHaveText(formatPrice(bar.c, false));
    await expect(changeOf(page)).toContainText(formatPercent(((bar.c - previous.c) / previous.c) * 100));
    expect((await headerState(page)).box).toEqual(resting.box);
    await expectApart(page);

    await finger.lift();
    await expect(dateOf(page)).toHaveCount(0);
    await expect.poll(() => headerState(page)).toEqual(resting);
  });
}

test("분봉은 날짜와 시각을 보이고 일곱 자리 가격과 겹치지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const bars = sevenDigitBars().map((bar, i, all) => ({ ...bar, t: Date.parse("2026-11-09T10:30:00+09:00") / 1000 - (all.length - 1 - i) * 300 }));
  await openPhoneStockChart(page, scenario, bars, "5m");

  const finger = await pressChart(page);
  await expect(dateOf(page)).toHaveText(/^\d{2}-\d{2} \d{2}:\d{2}$/);
  const time = await dateOf(page).textContent();
  const bar = bars.find((item) => minuteOf(item) === time)!;
  await expect(priceOf(page)).toHaveText(formatPrice(bar.c, false));
  await expectApart(page);
  await finger.lift();
  await expect(dateOf(page)).toHaveCount(0);
});

test("앞 봉이 없는 봉은 종가와 날짜만 보이고 등락률을 비운다", async ({ page, scenario }) => {
  const bars = sevenDigitBars().slice(-30);
  await openPhoneStockChart(page, scenario, bars, "D", 30);

  const finger = await pressChart(page, 0.005);
  await expect(dateOf(page)).toHaveText(dayOf(bars[0]!));
  await expect(priceOf(page)).toHaveText(formatPrice(bars[0]!.c, false));
  await expect(changeOf(page)).toHaveText(dayOf(bars[0]!));
  await finger.lift();
  await expect(dateOf(page)).toHaveCount(0);
});

test("십자선이 나온 채로 그 봉이 실시간으로 바뀌면 머리도 따라 바뀐다", async ({ page, scenario }) => {
  const bars = sevenDigitBars();
  const last = bars.at(-1)!;
  await openPhoneStockChart(page, scenario, bars);

  const finger = await pressChart(page);
  await expect(dateOf(page)).toBeVisible();
  await expect(page.getByTestId("phone-stock-indicator-btn")).toBeVisible();
  await moveOntoBar(page, finger, async () => (await dateOf(page).allTextContents()).join("") === dayOf(last));
  await expect.poll(() => scenario.live.bar(CODE, { ...last, c: 1_300_000, h: 1_300_000 })).toBeGreaterThan(0);
  await expect(priceOf(page)).toHaveText("1,300,000");
  await expect(changeOf(page)).toContainText(formatPercent(((1_300_000 - bars.at(-2)!.c) / bars.at(-2)!.c) * 100));
  await finger.lift();
  await expect(priceOf(page)).toHaveText("1,300,000");
});
