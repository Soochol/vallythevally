import type { Page, TestInfo } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { installChartProbe } from "./chart-probe";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, openChart, reloadChart, type Scenario, test } from "./harness";

test.use({ clockStart: "20261109100000", viewport: { width: 1440, height: 900 } });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const CAPTURE_SHOTS = process.env.VALLY_E2E_SCREENSHOTS === "1";
const CHARTS: LayoutWindow[] = [
  { id: "cell-0", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS },
  { id: "cell-1", link: "b", kind: "chart", symbol: "000660", venue: "combined", period: "D", chartSettings: SETTINGS },
];

function seedTabbedCharts(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const root = { kind: "group", id: "g1", tabs: ["cell-0", "cell-1"], active: "cell-0" };
  scenario.documents.saveLayout({ ...layout, windows: CHARTS, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
}

const viewOf = (page: Page, number: number) => page.evaluate((label) => {
  const probe = (window.chartProbes ?? []).find(({ chart }) => chart.chartElement().isConnected && chart.chartElement().closest(`[aria-label^="${label}"]`));
  const range = probe?.chart.timeScale().getVisibleLogicalRange();
  return probe && range ? { barSpacing: Number(probe.chart.timeScale().options().barSpacing.toFixed(2)), from: Number(range.from.toFixed(1)), to: Number(range.to.toFixed(1)) } : null;
}, `칸 ${number}:`);

async function showTab(page: Page, number: number) {
  await page.locator(`#window-tab-cell-${number - 1}`).click();
  await expect(cell(page, number)).toBeVisible();
  await expect(cell(page, number)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page, number))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
}

async function shot(page: Page, info: TestInfo, name: string) {
  if (CAPTURE_SHOTS) await page.screenshot({ path: info.outputPath(name) });
}

test.beforeEach(async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  seedTabbedCharts(scenario);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
});

test("새로 고친 뒤 가려져 있던 차트 탭을 고르면 처음부터 보이던 차트와 같은 봉 간격으로 최근 봉이 보인다", async ({ page }, info) => {
  await reloadChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => viewOf(page, 1)).not.toBeNull();
  const shown = await viewOf(page, 1);
  await shot(page, info, "first-chart.png");
  await showTab(page, 2);
  await shot(page, info, "hidden-chart.png");
  await expect.poll(() => viewOf(page, 2)).toEqual(shown);
});

test("이미 본 차트를 가렸다가 다시 고르면 맞춰 둔 범위가 그대로다", async ({ page }) => {
  await showTab(page, 2);
  await expect.poll(() => viewOf(page, 2)).not.toBeNull();
  const initial = await viewOf(page, 2);
  const box = (await chartOf(cell(page, 2)).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -300);
  await page.keyboard.up("Control");
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 3, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await viewOf(page, 2))?.barSpacing).not.toBe(initial?.barSpacing);
  await expect.poll(async () => (await viewOf(page, 2))?.to).not.toBe(initial?.to);
  const adjusted = await viewOf(page, 2);
  await showTab(page, 1);
  await expect(cell(page, 2)).toBeHidden();
  await showTab(page, 2);
  await expect.poll(() => viewOf(page, 2)).toEqual(adjusted);
});
