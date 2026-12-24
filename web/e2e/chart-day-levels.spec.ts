import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { ChartSettings } from "../src/chart/settings";
import { PALETTE_HEX } from "../src/lib/colors";
import { installChartProbe } from "./chart-probe";
import { closeChartSettings, openChartSettings } from "./chart-settings-menu";
import { openSystemSettings } from "./system-menu";
import {
  cell,
  DEFAULT_LAYOUT_ID,
  expect,
  firstChart,
  pickChartPeriod,
  pollSaved,
  reloadChart,
  test,
  withFirstChart,
  type Scenario,
} from "./harness";

const kst = (iso: string) => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

const saved = (scenario: Scenario) =>
  firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings as ChartSettings;

function makeMinuteBars(dayIso: string, count: number, basePrice: number): Bar[] {
  const start = kst(`${dayIso}T09:00:00`);
  return Array.from({ length: count }, (_, i) => {
    const c = basePrice + ((i % 5) - 2) * 100;
    return { t: start + i * 300, o: c - 50, h: c + 100, l: c - 100, c, v: 1_000 + i * 10 };
  });
}

function seedMinuteChart(
  scenario: Scenario,
  options: {
    readonly dailyBars: Bar[];
    readonly dailyCurrent: Bar | null;
    readonly minuteBars: Bar[];
    readonly basePrice: number;
    readonly regularDailyBars?: Bar[];
    readonly regularDailyCurrent?: Bar | null;
  },
) {
  scenario.on(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === "D",
    (request) => {
      const url = new URL(request.url());
      const regular = url.searchParams.get("regular") === "1";
      return {
        body: {
          symbol: "005930",
          venue: "combined",
          period: "D",
          bars: regular && options.regularDailyBars ? options.regularDailyBars : options.dailyBars,
          current: regular && options.regularDailyCurrent !== undefined ? options.regularDailyCurrent : options.dailyCurrent,
          nextBefore: null,
          seq: null,
        },
      };
    },
  );
  scenario.reply(
    (url) =>
      url.pathname === "/api/bars"
      && url.searchParams.get("symbol") === "005930"
      && (url.searchParams.get("period") === "5m" || url.searchParams.get("period") === "1m"),
    {
      body: {
        symbol: "005930",
        venue: "combined",
        period: "5m",
        bars: options.minuteBars,
        current: null,
        nextBefore: null,
        seq: null,
      },
    },
  );
  scenario.reply(
    (url) => url.pathname === "/api/symbols/005930/day-summary",
    {
      body: {
        symbol: "005930",
        venue: "combined",
        price: 70_200,
        previousClose: options.basePrice,
        open: options.dailyCurrent?.o ?? null,
        high: options.dailyCurrent?.h ?? null,
        low: options.dailyCurrent?.l ?? null,
        volume: 100_000,
        tradeValueWon: 7_000_000_000,
        t: kst("2026-11-09T10:00:00"),
      },
    },
  );
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
    }),
  });
}

async function openSeededChart(page: Page) {
  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

const dayLevelsData = (page: Page) =>
  page.locator("[data-cell] [data-day-levels]").first().getAttribute("data-day-levels");

const dayLevelLabelsData = (page: Page) =>
  page.locator("[data-cell] [data-day-level-labels]").first().getAttribute("data-day-level-labels");

const visiblePriceRange = (page: Page) =>
  page.evaluate(() => {
    const pane = window.chartProbe?.chart.panes()[0];
    if (!pane) return null;
    const range = pane.priceScale("right").getVisibleRange();
    return range ? { from: range.from, to: range.to } : null;
  });

async function switchTheme(page: Page, theme: "dark" | "light") {
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dialog.getByRole("tab", { name: /^화면/ }).click();
  await dialog.getByRole("radiogroup", { name: "색상 모드", exact: true }).getByRole("radio", { name: theme === "light" ? "화이트" : "다크", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

test("분봉 당일·전일 가격선 설정·병합 라벨·테마 전환·유지·일봉 숨김이 동작한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedMinuteChart(scenario, {
    dailyBars: [
      { t: kst("2026-11-06T00:00:00"), o: 69_200, h: 71_600, l: 68_800, c: 70_400, v: 900_000 },
    ],
    dailyCurrent: { t: kst("2026-11-09T00:00:00"), o: 70_000, h: 70_400, l: 69_600, c: 70_500, v: 500_000 },
    minuteBars: makeMinuteBars("2026-11-09", 40, 70_300),
    basePrice: 70_000,
  });

  await openSeededChart(page);
  const panel = await openChartSettings(page, "봉 · 선");

  await expect(panel.getByText("당일", { exact: true })).toBeVisible();
  await expect(panel.getByText("전일", { exact: true })).toBeVisible();
  await expect(panel.getByText("기준가: 전 거래일 KRX 정규장 종가(15:30)")).toBeVisible();
  await expect(panel.getByRole("button", { name: "당일 시 색" })).toBeDisabled();
  await expect(page.locator("[data-cell] [data-day-levels]")).toHaveCount(0);

  await panel.getByRole("switch", { name: "당일 시 선" }).click();
  await panel.getByRole("switch", { name: "당일 고 선" }).click();
  await panel.getByRole("switch", { name: "기준가 선" }).click();

  await panel.getByRole("button", { name: "당일 고 색" }).click();
  const colorDialog = page.getByRole("dialog", { name: "당일 고 색" });
  await expect(colorDialog).toBeVisible();
  await colorDialog.getByRole("button", { name: /^주황 / }).click();
  await page.keyboard.press("Escape");

  await panel.getByRole("combobox", { name: "당일 고 굵기" }).click();
  await page.getByRole("menuitemradio", { name: "2px" }).click();

  await panel.getByRole("button", { name: "기준가 색" }).click();
  const baseColorDialog = page.getByRole("dialog", { name: "기준가 색" });
  await baseColorDialog.getByRole("button", { name: "직접 고르기" }).click();
  const hexInput = page.getByRole("textbox", { name: "HEX" });
  await hexInput.fill("#FF33AA");
  await hexInput.press("Enter");
  await page.keyboard.press("Escape");

  await panel.getByRole("switch", { name: /^가격축에 값 표시/ }).click();

  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario).dayLevels?.lines.todayHigh).toEqual({
    on: true,
    color: "pal-orange-base",
    width: 2,
    dash: "solid",
  });
  await pollSaved(() => saved(scenario).dayLevels?.lines.prevBase.color).toBe("#FF33AA");
  await pollSaved(() => saved(scenario).dayLevels?.showAxisLabels).toBe(true);

  await expect.poll(async () => {
    const raw = await dayLevelsData(page);
    return raw ? (JSON.parse(raw) as { key: string; price: number; color: string; width: number; dash: string; label: string }[]).map((item) => ({ ...item, color: item.color.toUpperCase() })) : [];
  }).toEqual([
    { key: "todayOpen", price: 70_000, color: PALETTE_HEX.dark["pal-gray-6"], width: 1, dash: "solid", label: "당일 시" },
    { key: "todayHigh", price: 70_400, color: PALETTE_HEX.dark["pal-orange-base"], width: 2, dash: "solid", label: "당일 고" },
    { key: "prevBase", price: 70_000, color: "#FF33AA", width: 1, dash: "dotted", label: "기준가" },
  ]);

  await expect.poll(async () => {
    const raw = await dayLevelLabelsData(page);
    return raw ? (JSON.parse(raw) as { price: number; text: string; color: string }[]).map((item) => ({ ...item, color: item.color.toUpperCase() })) : [];
  }).toEqual([
    { price: 70_000, text: "당일 시·기준가", color: PALETTE_HEX.dark["pal-gray-6"] },
    { price: 70_400, text: "당일 고", color: PALETTE_HEX.dark["pal-orange-base"] },
  ]);

  await closeChartSettings(page);
  await switchTheme(page, "light");

  await expect.poll(async () => {
    const raw = await dayLevelsData(page);
    const items = raw ? (JSON.parse(raw) as { key: string; color: string }[]) : [];
    return Object.fromEntries(items.map((item) => [item.key, item.color.toUpperCase()]));
  }).toEqual({
    todayOpen: PALETTE_HEX.light["pal-gray-6"],
    todayHigh: PALETTE_HEX.light["pal-orange-base"],
    prevBase: "#FF33AA",
  });

  await pickChartPeriod(page, "1분");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => dayLevelsData(page)).not.toBeNull();

  await reloadChart(page);
  await expect.poll(() => dayLevelsData(page)).not.toBeNull();

  await pickChartPeriod(page, "일");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("[data-cell] [data-day-levels]")).toHaveCount(0);
  const dailyPanel = await openChartSettings(page, "봉 · 선");
  await expect(dailyPanel.getByText("기준가: 전 거래일 KRX 정규장 종가(15:30)")).toHaveCount(0);
  await expect(dailyPanel.getByRole("switch", { name: "당일 시 선" })).toHaveCount(0);
});

test("선까지 축에 맞춤 스위치가 화면 밖 가격선의 Y축 자동 범위 확장을 제어한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedMinuteChart(scenario, {
    dailyBars: [
      { t: kst("2026-11-06T00:00:00"), o: 70_000, h: 85_000, l: 69_500, c: 70_100, v: 900_000 },
    ],
    dailyCurrent: { t: kst("2026-11-09T00:00:00"), o: 70_200, h: 70_800, l: 69_900, c: 70_300, v: 500_000 },
    minuteBars: makeMinuteBars("2026-11-09", 40, 70_300),
    basePrice: 70_100,
  });

  await openSeededChart(page);
  const panel = await openChartSettings(page, "봉 · 선");
  await panel.getByRole("switch", { name: "전일 고 선" }).click();

  await expect.poll(async () => {
    const raw = await dayLevelsData(page);
    return raw ? (JSON.parse(raw) as { key: string; price: number }[]) : [];
  }).toEqual([{ key: "prevHigh", price: 85_000, color: PALETTE_HEX.dark["pal-gray-6"], width: 1, dash: "dashed", label: "전일 고" }]);

  await expect.poll(async () => (await visiblePriceRange(page))?.to ?? 0).toBeLessThan(75_000);

  await panel.getByRole("switch", { name: /^선까지 축에 맞춤/ }).click();
  await expect.poll(async () => (await visiblePriceRange(page))?.to ?? 0).toBeGreaterThanOrEqual(84_500);

  await panel.getByRole("switch", { name: /^선까지 축에 맞춤/ }).click();
  await expect.poll(async () => (await visiblePriceRange(page))?.to ?? 0).toBeLessThan(75_000);
});

test("당일 체결이 없으면 전일 선만 그리고 정규장만 보기를 켜면 정규장 일봉 값을 쓴다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedMinuteChart(scenario, {
    dailyBars: [
      { t: kst("2026-11-06T00:00:00"), o: 69_200, h: 71_600, l: 68_800, c: 70_400, v: 900_000 },
    ],
    dailyCurrent: null,
    regularDailyBars: [
      { t: kst("2026-11-06T00:00:00"), o: 69_400, h: 71_000, l: 69_000, c: 70_200, v: 700_000 },
    ],
    regularDailyCurrent: null,
    minuteBars: makeMinuteBars("2026-11-06", 40, 70_000),
    basePrice: 70_200,
  });

  await openSeededChart(page);
  const panel = await openChartSettings(page, "봉 · 선");
  await panel.getByRole("switch", { name: "당일 고 선" }).click();
  await panel.getByRole("switch", { name: "전일 고 선" }).click();

  await expect.poll(async () => {
    const raw = await dayLevelsData(page);
    return raw ? (JSON.parse(raw) as { key: string; price: number }[]).map(({ key, price }) => ({ key, price })) : [];
  }).toEqual([{ key: "prevHigh", price: 71_600 }]);

  await panel.getByRole("tab", { name: "시간", exact: true }).click();
  await panel.getByRole("switch", { name: /^정규장만 보기/ }).click();

  await expect.poll(async () => {
    const raw = await dayLevelsData(page);
    return raw ? (JSON.parse(raw) as { key: string; price: number }[]).map(({ key, price }) => ({ key, price })) : [];
  }).toEqual([{ key: "prevHigh", price: 71_000 }]);
});
