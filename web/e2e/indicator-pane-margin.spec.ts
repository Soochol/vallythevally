import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { installChartProbe } from "./chart-probe";
import { openChartSettings } from "./chart-settings-menu";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, openChart, type Scenario, test, withFirstChart } from "./harness";
import { PHONE } from "./phone";

test.use({ clockStart: "20261109100000" });

const SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const GAP = 4;
const TOLERANCE = 1;
const VOLUME = { id: "volume", spec: { kind: "volume", maPeriod: null }, panel: "p-volume", visible: true, style: { colors: ["ind-1"], width: 1 } };
const RSI = { id: "rsi", spec: { kind: "rsi", period: 14, signal: null }, panel: "p-rsi", visible: true, style: { colors: ["ind-2"], width: 1 } };
const FAST_RSI = { ...RSI, id: "rsi-fast", spec: { kind: "rsi", period: 5, signal: null } };
const SPLIT = {
  indicators: [VOLUME, RSI],
  panels: [{ id: "p-volume", stretch: 0.25 }, { id: "p-rsi", stretch: 0.25 }],
};

interface ChartIndicators { readonly indicators: readonly object[]; readonly panels: readonly object[] }
interface PanelShape {
  height: number;
  legendBottoms: number[];
  series: { top: number; margins: { top: number; bottom: number } }[];
}

const chartSettings = ({ indicators, panels }: ChartIndicators) => ({ v: 2, style: "candle", scale: "normal", compare: [], indicators, panels });
const row = (page: Page, id: string) => cell(page).locator(`[data-indicator-row="${id}"]`);

const measure = (page: Page) => page.evaluate<PanelShape[]>(() => {
  const { chart } = window.chartProbe;
  const range = chart.timeScale().getVisibleLogicalRange();
  const rows = [...document.querySelectorAll<HTMLElement>("[data-indicator-row]")].map((element) => element.getBoundingClientRect());
  return chart.panes().slice(1).map((pane) => {
    const paneTop = pane.getHTMLElement()!.getBoundingClientRect().top;
    const height = pane.getHeight();
    return {
      height,
      legendBottoms: rows.filter((rect) => rect.top >= paneTop - 1 && rect.top < paneTop + height).map((rect) => rect.bottom - paneTop).sort((a, b) => a - b),
      series: pane.getSeries().map((series) => {
        const tops: number[] = [];
        for (let index = Math.ceil(range?.from ?? 0); index <= Math.floor(range?.to ?? -1); index++) {
          const item = series.dataByIndex(index);
          const y = item && "value" in item && typeof item.value === "number" ? series.priceToCoordinate(item.value) : null;
          if (y !== null) tops.push(y);
        }
        const { top, bottom } = series.priceScale().options().scaleMargins;
        return { top: Math.min(...tops), margins: { top, bottom } };
      }),
    };
  });
});

async function frames(page: Page, count = 4) {
  await page.evaluate(async (count) => {
    await document.fonts.ready;
    for (let i = 0; i < count; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, count);
}

async function stable(page: Page) {
  let last = "";
  let same = 0;
  await expect.poll(async () => {
    await frames(page);
    const now = JSON.stringify(await measure(page));
    same = now === last ? same + 1 : 0;
    last = now;
    return same;
  }).toBeGreaterThanOrEqual(3);
  return measure(page);
}

async function open(page: Page, scenario: Scenario, shown: ChartIndicators) {
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings: chartSettings(shown) }) });
  await page.addInitScript(installChartProbe);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => measure(page).then((panels) => panels.length > 0 && panels.every((panel) => panel.series.every((series) => Number.isFinite(series.top))))).toBe(true);
  return stable(page);
}

const highest = (panel: PanelShape) => Math.min(...panel.series.map((series) => series.top));
const gapOf = (panel: PanelShape) => highest(panel) - panel.legendBottoms.at(-1)!;
const marginsOf = (panels: PanelShape[]) => panels.map((panel) => panel.series.map((series) => series.margins));

function expectBelowLegend(panel: PanelShape, rows: number) {
  expect(panel.legendBottoms).toHaveLength(rows);
  expect(Math.abs(gapOf(panel) - GAP)).toBeLessThanOrEqual(TOLERANCE);
}

test("따로 둔 거래량과 RSI는 범례 줄 아래 4px까지만 올라오고 거래량 막대는 패널 바닥에 붙는다", async ({ page, scenario }) => {
  const [volume, rsi] = await open(page, scenario, SPLIT);
  expectBelowLegend(volume!, 1);
  expectBelowLegend(rsi!, 1);
  expect(volume!.series[0]!.margins.bottom).toBe(0);
  expect(rsi!.series[0]!.margins.bottom).toBe(0.08);
});

for (const [name, indicators] of [
  ["오른쪽·왼쪽 축으로 나뉜", [{ ...RSI, panel: "p-merged" }, { ...VOLUME, panel: "p-merged", axis: "left" }]],
  ["오른쪽 축을 함께 쓰는", [{ ...RSI, panel: "p-merged" }, { ...FAST_RSI, panel: "p-merged" }]],
  ["독립 축을 쓰는", [{ ...RSI, panel: "p-merged" }, { ...VOLUME, panel: "p-merged", axis: "overlay" }]],
] satisfies [string, object[]][]) {
  test(`합친 패널에서 ${name} 두 지표는 모두 둘째 범례 줄 아래에 그려진다`, async ({ page, scenario }) => {
    const [merged] = await open(page, scenario, { indicators, panels: [{ id: "p-merged", stretch: 0.34 }] });
    expectBelowLegend(merged!, 2);
    expect(merged!.series).toHaveLength(2);
    expect(new Set(merged!.series.map((series) => series.margins.top)).size).toBe(1);
  });
}

test("높이 48~52px 패널은 위 여백을 절반까지만 쓰고 한 줄 범례와 그래프가 겹치지 않는다", async ({ page, scenario }) => {
  await open(page, scenario, SPLIT);
  let height = 900;
  const heights: number[] = [];
  await expect.poll(async () => {
    const shortest = Math.min(...(await stable(page)).map((panel) => panel.height));
    heights.push(shortest);
    if (shortest >= 48 && shortest <= 51) return true;
    height += Math.round((50 - shortest) * 6);
    await page.setViewportSize({ width: 1440, height });
    return false;
  }, { message: `잰 높이: ${heights.join(",")}` }).toBe(true);
  for (const panel of await stable(page)) {
    expect(panel.height).toBeGreaterThanOrEqual(48);
    expect(panel.height).toBeLessThanOrEqual(52);
    expect(panel.legendBottoms).toHaveLength(1);
    expect(panel.series[0]!.margins.top).toBe(0.5);
    expect(gapOf(panel)).toBeGreaterThanOrEqual(0);
  }
});

test("테마를 바꿔도 지표 패널 여백이 그대로다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION);
  const before = marginsOf(await open(page, scenario, SPLIT));
  expect(before[0]![0]!.top).toBeGreaterThan(0.15);
  await page.getByTestId("account-menu-button").click();
  const menu = page.getByRole("menu", { name: "계정 메뉴" });
  for (const [label, theme] of [["화이트", "light"], ["다크", "dark"]] as const) {
    await menu.getByRole("menuitemradio", { name: label }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    expect(marginsOf(await stable(page))).toEqual(before);
  }
});

test("격자 설정을 바꿔도 지표 패널 여백이 그대로다", async ({ page, scenario }) => {
  const before = marginsOf(await open(page, scenario, SPLIT));
  const settings = await openChartSettings(page, "축 · 눈금");
  await settings.getByRole("switch", { name: /^가로 격자선/ }).click();
  await expect.poll(() => page.evaluate(() => window.chartProbe.chart.options().grid.horzLines.visible)).toBe(false);
  expect(marginsOf(await stable(page))).toEqual(before);
});

test("십자선을 열 번 움직여도 지표 패널 여백이 그대로다", async ({ page, scenario }) => {
  const before = marginsOf(await open(page, scenario, SPLIT));
  const box = (await chartOf(cell(page)).boundingBox())!;
  for (let i = 0; i < 10; i++) {
    await page.mouse.move(box.x + box.width * (0.2 + i * 0.06), box.y + box.height * 0.5);
    await frames(page, 2);
    expect(marginsOf(await measure(page))).toEqual(before);
  }
});

test("패널 높이를 바꾸거나 지표를 합치면 여백이 새 범례 위치에 맞게 바뀐다", async ({ page, scenario }) => {
  const [before] = await open(page, scenario, SPLIT);
  const handle = cell(page).locator('[data-panel-resize="p-volume"]');
  await handle.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => measure(page).then(([volume]) => volume!.height)).toBeGreaterThan(before!.height + 30);
  const [taller] = await stable(page);
  expectBelowLegend(taller!, 1);
  expect(taller!.series[0]!.margins.top).toBeLessThan(before!.series[0]!.margins.top);

  const grip = (await row(page, "rsi").locator("[data-indicator-grip]").boundingBox())!;
  const target = await page.evaluate(() => {
    const rect = window.chartProbe.chart.panes()[1]!.getHTMLElement()!.getBoundingClientRect();
    return { x: rect.left + rect.width * 0.45, y: rect.top + rect.height * 0.5 };
  });
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => measure(page).then((panels) => panels.length)).toBe(1);
  const [merged] = await stable(page);
  expectBelowLegend(merged!, 2);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("휴대폰 지표 패널은 위아래 여백 8%를 유지한다", async ({ page }) => {
    await page.addInitScript(installChartProbe);
    await page.addInitScript((settings) => {
      localStorage.setItem("vally.phone.state", JSON.stringify({ symbol: "005930", period: "D", lastMinute: "5m", priceAlerts: [], chartSettings: settings }));
    }, chartSettings(SPLIT));
    await page.goto("/?screen=stock&code=005930");
    await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
    expect(marginsOf(await stable(page))).toEqual([[{ top: 0.08, bottom: 0.08 }], [{ top: 0.08, bottom: 0.08 }]]);
  });
});
