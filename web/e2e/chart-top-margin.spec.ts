import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { installChartProbe } from "./chart-probe";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, chartOf, expect, type Scenario, test } from "./harness";
import { PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const GAP = 4;
const TOLERANCE = 2;

function seedSingleChart(scenario: Scenario) {
  const layout = scenario.documents.layout();
  const window: LayoutWindow = {
    id: "cell-0",
    kind: "chart",
    link: null,
    symbol: "005930",
    venue: "combined",
    period: "D",
    chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 40, indicators: SAVED_CHART_BASE_SETTINGS.indicators.filter((indicator) => indicator.panel !== "price") },
  };
  scenario.documents.saveLayout({ ...layout, windows: [window], placement: {}, revision: layout.revision + 1 });
}

async function frames(page: Page, count = 12) {
  await page.evaluate(async (count) => {
    await document.fonts.ready;
    for (let i = 0; i < count; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, count);
}

async function open(page: Page, scenario: Scenario, viewport: { width: number; height: number }) {
  await page.addInitScript(installChartProbe);
  seedSingleChart(scenario);
  await page.setViewportSize(viewport);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(page.locator("[data-legend-tier]").first()).toHaveAttribute("data-legend-tier", /^(compact|minimal)$/);
  await frames(page, 24);
}

interface Measured {
  paneHeight: number;
  topMargin: number;
  ohlcBottom: number | null;
  candleTop: number | null;
}

const measure = (page: Page) => page.evaluate<Measured>(() => {
  const { chart, main } = window.chartProbe;
  const pane = chart.panes()[0]!;
  const paneTop = pane.getHTMLElement()!.getBoundingClientRect().top;
  const line = chart.chartElement().parentElement?.querySelector<HTMLElement>(".chart-legend [data-ohlc-line]");
  const lineBox = line?.getBoundingClientRect();
  const range = chart.timeScale().getVisibleLogicalRange();
  let highest: number | null = null;
  if (range) {
    for (let index = Math.ceil(range.from); index <= Math.floor(range.to); index++) {
      const item = main.dataByIndex(index) as { high?: number } | null;
      if (item?.high !== undefined && (highest === null || item.high > highest)) highest = item.high;
    }
  }
  const y = highest === null ? null : main.priceToCoordinate(highest);
  return {
    paneHeight: pane.getHeight(),
    topMargin: chart.priceScale("right").options().scaleMargins?.top ?? 0,
    ohlcBottom: lineBox && lineBox.height > 0 ? lineBox.bottom : null,
    candleTop: y === null ? null : paneTop + y,
  };
});

const stable = async (page: Page) => {
  let last = "";
  let same = 0;
  await expect.poll(async () => {
    const now = JSON.stringify(await measure(page));
    same = now === last ? same + 1 : 0;
    last = now;
    return same;
  }).toBeGreaterThanOrEqual(3);
  return measure(page);
};

async function resizeToPaneHeight(page: Page, target: number, width = 1440) {
  let height = 900;
  const log: number[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    await page.setViewportSize({ width, height });
    await frames(page, 12);
    const { paneHeight } = await measure(page);
    log.push(paneHeight);
    if (Math.abs(paneHeight - target) <= 1) return;
    height += Math.round((target - paneHeight) / 0.8);
  }
  throw new Error(`pane 높이를 ${target}px로 맞추지 못했다: ${log.join(",")}`);
}

for (const target of [420, 700]) {
  test(`pane 높이 ${target}px에서 가장 높은 캔들의 위 끝이 시·고·저·종 줄 아래 끝에서 4px 밑에 온다`, async ({ page, scenario }) => {
    await open(page, scenario, { width: 1440, height: 900 });
    await resizeToPaneHeight(page, target);
    const measured = await stable(page);
    expect(Math.abs(measured.paneHeight - target)).toBeLessThanOrEqual(1);
    expect(measured.ohlcBottom).not.toBeNull();
    expect(measured.candleTop! - measured.ohlcBottom!).toBeGreaterThanOrEqual(GAP - TOLERANCE);
    expect(measured.candleTop! - measured.ohlcBottom!).toBeLessThanOrEqual(GAP + TOLERANCE);
    expect(measured.topMargin).toBeLessThanOrEqual(0.25);
    expect(measured.topMargin).toBeGreaterThan(0);
  });
}

test("낮은 pane에서는 위 여백을 pane 높이의 25%까지만 쓴다", async ({ page, scenario }) => {
  await open(page, scenario, { width: 1440, height: 900 });
  await resizeToPaneHeight(page, 120);
  const measured = await stable(page);
  expect(measured.paneHeight).toBeLessThan(150);
  expect(measured.topMargin).toBeCloseTo(0.25, 5);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("휴대폰 폭에서는 위 여백 8%를 유지한다", async ({ page }) => {
    await page.addInitScript(installChartProbe);
    await page.goto("/?screen=stock&code=005930");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    await frames(page, 24);
    const measured = await stable(page);
    expect(measured.topMargin).toBe(0.08);
  });
});

test("테마를 바꾼 뒤에도 위 여백을 유지한다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  await open(page, scenario, { width: 1440, height: 900 });
  const before = await stable(page);
  expect(before.topMargin).not.toBe(0.08);
  await page.getByTestId("account-menu-button").click();
  const menu = page.getByRole("menu", { name: "계정 메뉴" });
  await menu.getByRole("menuitemradio", { name: "화이트" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const light = await stable(page);
  expect(light.topMargin).toBeCloseTo(before.topMargin, 5);
  expect(light.candleTop! - light.ohlcBottom!).toBeGreaterThanOrEqual(GAP - TOLERANCE);
  expect(light.candleTop! - light.ohlcBottom!).toBeLessThanOrEqual(GAP + TOLERANCE);
  await menu.getByRole("menuitemradio", { name: "다크" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const dark = await stable(page);
  expect(dark.topMargin).toBeCloseTo(before.topMargin, 5);
});
