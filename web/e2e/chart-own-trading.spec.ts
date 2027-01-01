import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { closeChartSettings, openChartSettings } from "./chart-settings-menu";
import { expect, type Scenario } from "./harness";
import { CODE, HELD, openOrderWindow, ordersOn, test, tradingApi } from "./order-window";

const KST_MS = 9 * 3_600_000;
const DAY_SECONDS = 86_400;
const FILL = { code: CODE, name: "삼성전자", venue: "krx" } as const;
const line = (page: Page) => page.getByTestId("own-average-line");
const marks = (page: Page) => page.locator("[data-fill-marks]");
const tip = (page: Page) => page.getByTestId("own-trading-tip");
const countdown = (page: Page) => page.getByTestId("bar-countdown");
const todayStart = (scenario: Scenario) => (Math.floor((scenario.now + KST_MS) / 86_400_000) * 86_400_000 - KST_MS) / 1_000;

function barsFrom(start: number, step: number, count: number): Bar[] {
  return Array.from({ length: count }, (_, i) => {
    const c = 69_300 + ((i * 7) % 9) * 100;
    return { t: start + i * step, o: c - 100, h: c + 200, l: c - 300, c, v: 1_000 + (i % 5) * 300 };
  });
}

async function open(page: Page, scenario: Scenario, period: "D" | "5m", bars: readonly Bar[]): Promise<void> {
  scenario.reply((url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === CODE && url.searchParams.get("period") === period,
    { body: { symbol: CODE, venue: "combined", period, bars, current: null, nextBefore: null, seq: null } });
  await openOrderWindow(page, scenario, false, "krx", undefined, false, undefined, (windows) =>
    windows.map((window) => (window.kind === "chart" ? { ...window, period, chartSettings: SAVED_CHART_BASE_SETTINGS } : window)));
}

async function turnOn(page: Page, ...names: readonly string[]): Promise<void> {
  const panel = await openChartSettings(page);
  for (const name of names) {
    const toggle = panel.getByRole("switch", { name, exact: true });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  }
  await closeChartSettings(page);
}

test("일봉은 켠 때만 내 평단 선과 사고판 날을 보이고 가리키면 수량과 가격을 알려 준다", async ({ page, scenario }) => {
  ordersOn(scenario);
  const api = tradingApi(scenario, []);
  api.holdings = [{ ...HELD, averagePrice: 69_500 }];
  api.executions = [
    { ...FILL, orderNo: "0004001", side: "buy", quantity: 30, price: 69_000, time: "090500" },
    { ...FILL, orderNo: "0004002", side: "buy", quantity: 10, price: 69_400, time: "090700" },
    { ...FILL, orderNo: "0004003", side: "sell", quantity: 10, price: 70_000, time: "091500" },
  ];
  await open(page, scenario, "D", barsFrom(todayStart(scenario) - 59 * DAY_SECONDS, DAY_SECONDS, 60));
  await expect(line(page)).toHaveCount(0);
  await expect(marks(page)).toHaveCount(0);
  const asked = () => api.seen.filter(({ path }) => path === "/api/trading/executions").length;
  expect(asked()).toBeLessThanOrEqual(1);

  await turnOn(page, "내 평단 선", "내 매매");
  await expect(line(page)).toHaveAttribute("data-price", "69500");
  await expect(page.getByTestId("own-average-price")).toHaveText("69,500");
  await expect(marks(page)).toHaveCount(1);
  await expect.poll(asked).toBeGreaterThan(5);

  await page.mouse.move(700, 800);
  const box = (await line(page).boundingBox())!;
  await page.mouse.move(box.x + 60, box.y);
  await expect(tip(page)).toContainText("내 평단 69,500원");
  await page.mouse.move(1244, box.y - 150);
  await expect(tip(page)).toContainText("매수 40주 · 69,100원");
  await expect(tip(page)).toContainText("매도 10주 · 70,000원");
  await page.mouse.move(700, 800);
  await expect(tip(page)).toHaveCount(0);
});

test("분봉은 켠 때만 현재가 아래에 지금 봉이 끝날 때까지 남은 시간을 센다", async ({ page, scenario }) => {
  ordersOn(scenario);
  tradingApi(scenario, []);
  const start = todayStart(scenario) + 9 * 3_600;
  const now = scenario.now / 1_000;
  await open(page, scenario, "5m", barsFrom(start, 300, Math.floor((now - start) / 300) + 1));
  await expect(countdown(page)).toHaveCount(0);

  await turnOn(page, "봉 남은 시간");
  await expect(countdown(page).getByTestId("bar-countdown-left")).toHaveText(/^0[0-4]:[0-5]\d$/);
});
