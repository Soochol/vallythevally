import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { Period } from "../src/api/generated/Period";
import { SAVED_CHART_BASE_SETTINGS, extractPeriodSettings } from "../src/chart/settings";
import { formatEokAmount, formatPercent, formatPrice, formatUnsignedPercent, formatVolume } from "../src/lib/format";
import { installChartProbe } from "./chart-probe";
import { openChartSettings } from "./chart-settings-menu";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, pickChartPeriod, type Scenario, test, withFirstChart } from "./harness";
import { pressChart } from "./phone-chart-touch";

test.use({ clockStart: "20261109100000" });

const BASE_TIME = Date.parse("2026-11-09T09:00:00+09:00") / 1000;
const DAY_SEC = 86_400;

function makeSeries(period: Period, count: number): Bar[] {
  const step = period === "3m" ? 180
    : period === "5m" ? 300
    : period === "D" ? DAY_SEC
    : period === "W" ? DAY_SEC * 7
    : period === "M" ? DAY_SEC * 31
    : period === "Q" ? DAY_SEC * 92
    : DAY_SEC * 366;
  const bars: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const prevClose = i === 0 ? 50_000 : bars[i - 1]!.c;
    const delta = i % 3 === 0 ? 500 : i % 3 === 1 ? -500 : 0;
    const c = prevClose + delta;
    const o = prevClose + (i % 2 === 0 ? 400 : -400);
    const h = Math.max(o, c, prevClose) + 700;
    const l = Math.min(o, c, prevClose) - 600;
    const minute = period === "3m" || period === "5m";
    bars.push({ t: BASE_TIME - (count - 1 - i) * step, o, h, l, c, v: 1_000 + i * 10, ...(minute ? {} : { a: 30_000_000_000 + i * 1_000_000_000 }) });
  }
  return bars;
}

function expectedOhlc(bar: Bar, prev: Bar) {
  const price = (value: number) => formatPrice(value, false);
  const priceChange = (value: number) => formatPercent(((value - prev.c) / prev.c) * 100);
  const traded = (value: Bar) => value.a ?? ((value.h + value.l + value.c) / 3) * value.v;
  const ratio = (value: number, base: number) => `${value > base ? "+" : ""}${formatUnsignedPercent((value / base) * 100)}`;
  const entries = [
    ["시", price(bar.o), bar.o, prev.c, priceChange(bar.o)],
    ["고", price(bar.h), bar.h, prev.c, priceChange(bar.h)],
    ["저", price(bar.l), bar.l, prev.c, priceChange(bar.l)],
    ["종", price(bar.c), bar.c, prev.c, priceChange(bar.c)],
    ["량", formatVolume(bar.v), bar.v, prev.v, ratio(bar.v, prev.v)],
    ["대금", `${bar.a === undefined ? "약 " : ""}${formatEokAmount(traded(bar))}`, traded(bar), traded(prev), ratio(traded(bar), traded(prev))],
  ] as const;
  return {
    texts: entries.map(([label, text, , , change]) => `${label}${text} (${change})`),
    classes: entries.map(([, , value, base]) => (value > base ? "text-up" : value < base ? "text-down" : "text-text-2")),
  };
}

function replySeries(scenario: Scenario, period: Period, bars: Bar[]): void {
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === period,
    { body: { symbol: "005930", venue: "combined", period, bars, current: null, nextBefore: null, seq: null } },
  );
}

const ohlc = (page: Page) => cell(page).locator("[data-ohlc]");
const ohlcSpans = (page: Page) => ohlc(page).locator(":scope > span");

async function choosePeriod(page: Page, label: string): Promise<void> {
  await pickChartPeriod(page, label);
  await expect(cell(page)).toHaveAttribute("aria-label", new RegExp(` ${label}$`));
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.mouse.move(0, 0);
}

async function expectOhlcMatches(page: Page, bar: Bar, prev: Bar): Promise<void> {
  const expected = expectedOhlc(bar, prev);
  await expect.poll(() => ohlcSpans(page).allTextContents()).toEqual(expected.texts);
  for (let i = 0; i < expected.classes.length; i++) {
    await expect(ohlcSpans(page).nth(i).locator("span")).toHaveClass(expected.classes[i]!);
  }
}

async function hoverBar(page: Page, index: number): Promise<void> {
  const x = await page.evaluate((i) => window.chartProbe.chart.timeScale().timeToCoordinate(window.chartProbe.main.dataByIndex(i)!.time), index);
  const box = (await chartOf(cell(page)).boundingBox())!;
  await page.mouse.move(box.x + x!, box.y + box.height / 3);
}

test("일봉에서 켠 봉 값 옆 등락률이 분봉과 주봉 전환 후에도 시·고·저·종 %와 색상을 표시하고 호버를 따른다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dailyBars = makeSeries("D", 60);
  const min3Bars = makeSeries("3m", 60);
  const min5Bars = makeSeries("5m", 60);
  const weeklyBars = makeSeries("W", 60);
  replySeries(scenario, "D", dailyBars);
  replySeries(scenario, "3m", min3Bars);
  replySeries(scenario, "5m", min5Bars);
  replySeries(scenario, "W", weeklyBars);

  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "D",
      chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 40 },
    }),
  });

  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const popover = await openChartSettings(page);
  await popover.getByRole("switch", { name: /^봉 값 옆 등락률/ }).click();
  await popover.press("Escape");
  await expect(popover).toBeHidden();
  await page.mouse.move(0, 0);
  await expectOhlcMatches(page, dailyBars.at(-1)!, dailyBars.at(-2)!);

  for (const [label, bars] of [["3분", min3Bars], ["5분", min5Bars], ["주", weeklyBars]] as const) {
    await choosePeriod(page, label);
    await expectOhlcMatches(page, bars.at(-1)!, bars.at(-2)!);
    const hovered = bars.length - 10;
    await hoverBar(page, hovered);
    await expectOhlcMatches(page, bars[hovered]!, bars[hovered - 1]!);
    await page.mouse.move(0, 0);
  }
});

for (const showLegend of [true, false]) {
  test(`범례 ${showLegend ? "켬" : "끔"}: 봉 값 옆 등락률은 차트에 마우스를 올린 동안에만 보이고 봉 값과 가격 패널 위 여백은 그대로다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const bars = makeSeries("D", 60);
    replySeries(scenario, "D", bars);
    const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
    scenario.documents.saveLayout({
      ...layout,
      revision: layout.revision + 1,
      windows: withFirstChart(layout, {
        symbol: "005930",
        venue: "combined",
        period: "D",
        chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 40, showLegend, showOhlcChange: true },
      }),
    });
    await page.addInitScript(installChartProbe);
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expectOhlcMatches(page, bars.at(-1)!, bars.at(-2)!);

    const changes = ohlcSpans(page).locator("span");
    const topMargin = () => page.evaluate(() => window.chartProbe.chart.priceScale("right").options().scaleMargins.top);
    const expectChangesHidden = async () => {
      await expect(changes).toHaveCount(6);
      for (const change of await changes.all()) await expect(change).toBeHidden();
      for (const value of await ohlcSpans(page).all()) await expect(value).toBeVisible();
    };

    await page.mouse.move(0, 0);
    await expectChangesHidden();
    const margin = await topMargin();

    const hovered = bars.length - 10;
    await hoverBar(page, hovered);
    for (const change of await changes.all()) await expect(change).toBeVisible();
    await expectOhlcMatches(page, bars[hovered]!, bars[hovered - 1]!);
    expect(await topMargin()).toBe(margin);

    await page.mouse.move(0, 0);
    await expectChangesHidden();
    expect(await topMargin()).toBe(margin);
  });
}

test("월봉·분기봉·연봉 전환과 새로고침 뒤에도 봉 값 옆 등락률이 유지되고 구버전 byPeriod에 덮이지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const dailyBars = makeSeries("D", 40);
  const monthlyBars = makeSeries("M", 40);
  const quarterlyBars = makeSeries("Q", 28);
  const yearlyBars = makeSeries("Y", 12);
  replySeries(scenario, "D", dailyBars);
  replySeries(scenario, "M", monthlyBars);
  replySeries(scenario, "Q", quarterlyBars);
  replySeries(scenario, "Y", yearlyBars);

  const legacySlot = { ...extractPeriodSettings(SAVED_CHART_BASE_SETTINGS), showOhlcChange: false };
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "D",
      chartSettings: {
        ...SAVED_CHART_BASE_SETTINGS,
        visibleBars: 40,
        showOhlcChange: true,
        byPeriod: { M: legacySlot, Q: legacySlot, Y: legacySlot },
      },
    }),
  });

  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expectOhlcMatches(page, dailyBars.at(-1)!, dailyBars.at(-2)!);

  for (const [label, bars] of [["월", monthlyBars], ["분기", quarterlyBars], ["년", yearlyBars]] as const) {
    await choosePeriod(page, label);
    await expectOhlcMatches(page, bars.at(-1)!, bars.at(-2)!);
    const hovered = bars.length - 4;
    await hoverBar(page, hovered);
    await expectOhlcMatches(page, bars[hovered]!, bars[hovered - 1]!);
    await page.mouse.move(0, 0);
  }

  await expect.poll(() =>
    page.evaluate((layoutId) => {
      const raw = localStorage.getItem(`vv.layout.draft.${layoutId}`);
      if (!raw) return null;
      const draft = JSON.parse(raw) as { body?: string; dirty?: boolean };
      const parsed = draft.body ? (JSON.parse(draft.body) as { windows?: { kind?: string; period?: string }[] }) : null;
      return parsed ? { period: parsed.windows?.find((w) => w.kind === "chart")?.period ?? null, dirty: draft.dirty ?? null } : null;
    }, DEFAULT_LAYOUT_ID),
  ).toEqual({ period: "Y", dirty: false });
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-label", / 년$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expectOhlcMatches(page, yearlyBars.at(-1)!, yearlyBars.at(-2)!);
});

test("좁은 데스크톱과 휴대폰 폭에서도 분봉 봉 값 옆 등락률이 범례 폭 안에서 줄바꿈되어 표시된다", async ({ page, scenario }) => {
  const min5Bars = makeSeries("5m", 60);
  replySeries(scenario, "5m", min5Bars);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "5m",
      chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 40, showOhlcChange: true },
    }),
  });

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expectOhlcMatches(page, min5Bars.at(-1)!, min5Bars.at(-2)!);

  const legend = (await cell(page).locator(".chart-legend").boundingBox())!;
  for (const span of await ohlcSpans(page).all()) {
    const box = (await span.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(legend.x + legend.width + 0.5);
  }

  const popover = await openChartSettings(page);
  await popover.getByRole("switch", { name: /^범례/ }).click();
  await popover.press("Escape");
  await page.evaluate((settings) => {
    localStorage.setItem(
      "vally.phone.state",
      JSON.stringify({ symbol: "005930", period: "5m", lastMinute: "5m", priceAlerts: [], chartSettings: settings }),
    );
  }, { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 40, showLegend: false, showOhlcChange: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=stock&code=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const phoneLegend = page.getByTestId("phone-chart-legend-bar");
  await expect(phoneLegend).toBeVisible();
  const finger = await pressChart(page);
  await expect(phoneLegend).toContainText("시");
  await expect(phoneLegend).toContainText("종");
  const phoneLegendBox = (await phoneLegend.boundingBox())!;
  expect(phoneLegendBox.x + phoneLegendBox.width).toBeLessThanOrEqual(390 + 0.5);
  await finger.lift();
});
