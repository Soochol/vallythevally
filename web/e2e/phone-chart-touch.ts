import type { CDPSession, Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { Period } from "../src/api/generated/Period";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { cell, chartOf, expect, type Scenario } from "./harness";

export const CODE = "005930";
export const BASE_PRICE = 1_234_500;
const DAY_SEC = 86_400;
const LAST_DAY = Date.parse("2026-11-09T00:00:00+09:00") / 1000;
const BAR_COUNT = 180;

export function sevenDigitBars(): Bar[] {
  return Array.from({ length: BAR_COUNT }, (_, i) => {
    const c = BASE_PRICE + ((i % 7) - 3) * 1_000;
    return { t: LAST_DAY - (BAR_COUNT - 1 - i) * DAY_SEC, o: c - 500, h: c + 1_500, l: c - 1_500, c, v: 1_000 + i };
  });
}

export async function openPhoneStockChart(page: Page, scenario: Scenario, bars: Bar[], period: Period = "D", visibleBars: number | null = null): Promise<void> {
  scenario.reply((url) => url.pathname === "/api/bars", {
    body: { ...scenario.market.page({ symbol: CODE }), period, bars: bars.slice(0, -1), current: bars.at(-1) ?? null, nextBefore: null },
  });
  await page.addInitScript(
    (state) => {
      localStorage.setItem("vally.phone.state", JSON.stringify(state));
    },
    {
      symbol: CODE,
      period,
      lastMinute: "5m",
      priceAlerts: [],
      chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars, indicators: SAVED_CHART_BASE_SETTINGS.indicators.filter((item) => item.spec.kind === "ma"), panels: [] },
    },
  );
  await page.goto(`/?screen=stock&code=${CODE}`);
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", String(bars.length));
}

export interface Finger {
  moveTo(x: number): Promise<void>;
  lift(): Promise<void>;
}

export async function pressChart(page: Page, ratio = 0.5): Promise<Finger> {
  const session: CDPSession = await page.context().newCDPSession(page);
  const box = (await page.getByTestId("phone-stock-chart-stage").boundingBox())!;
  const y = box.y + box.height * 0.5;
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width * ratio, y }] });
  return {
    async moveTo(x) {
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
    },
    async lift() {
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await session.detach();
    },
  };
}

export async function moveOntoBar(page: Page, finger: Finger, shows: () => Promise<boolean>): Promise<void> {
  const box = (await page.getByTestId("phone-stock-chart-stage").boundingBox())!;
  let x = box.x + box.width;
  await expect
    .poll(async () => {
      x -= 2;
      await finger.moveTo(x);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      return shows();
    }, { intervals: [0] })
    .toBe(true);
}
