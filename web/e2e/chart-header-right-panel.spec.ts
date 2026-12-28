import type { Locator, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { pickBarCount, expectChartSettingsChanged } from "./chart-settings-menu";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, test, withFirstChart, type Scenario, saveLayout, expectMenuOpened } from "./harness";
import { addWindow } from "./workspace-overview";

test.use({ clockStart: "20261109100030", viewport: { width: 1440, height: 900 } });

const chartFrame = (page: Page, id = "cell-0") => page.locator(`[data-canvas-window="${id}"]`);
const sideFrame = (page: Page, id = "watchlist") => page.locator(`[data-canvas-window="${id}"]`);
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const rightPanel = (page: Page) => page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });
const settings = (scenario: Scenario) => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings);

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("화면에 없는 요소입니다");
  return box;
}

function seed(scenario: Scenario, indicators: object[]) {
  const current: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const { id, name, sync, placement, revision } = current;
  const chartSettings = { v: 2, style: "candle", scale: "normal", indicators, compare: [], panels: [] };
  scenario.documents.saveLayout({ id, name, sync, placement, revision: revision + 1, windows: withFirstChart(current, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
}

async function open(page: Page) {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

test("차트 창 머리는 종목 이름과 우측 상단 차트 설정 톱니 버튼을 가지며 다른 창에는 톱니 버튼이 없다", async ({ page }) => {
  await open(page);
  const chart = chartFrame(page);
  const side = sideFrame(page);
  await expect(chart.locator("[data-window-header]").getByRole("heading")).toHaveText("코스피");
  await expect(side.locator("[data-window-header]")).toHaveAccessibleName("관심종목 창 머리");

  const gear = chart.getByRole("button", { name: "지표·설정", exact: true });
  await expect(gear).toBeVisible();
  const headerBox = await boxOf(chart.locator("[data-window-header]"));
  const gearBox = await boxOf(gear);
  expect(gearBox.x).toBeGreaterThan(headerBox.x + headerBox.width / 2);

  await expect(side.getByRole("button", { name: "지표·설정", exact: true })).toHaveCount(0);
  await expect(cell(page).locator("[data-chart-settings-open]")).toHaveCount(0);

  await addWindow(page, /^차트/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(chartFrame(page).locator("[data-window-header]")).toHaveAccessibleName("차트 1 창 머리");
  await expect(page.getByRole("group", { name: "차트 2 창 머리", exact: true })).toBeVisible();
});

test("지표·설정 단추는 지표 탭 창을 단추 가까이에 열고, 차트 폭은 그대로 둔다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } }]);
  await open(page);

  const gear = chartFrame(page).getByRole("button", { name: "지표·설정", exact: true });
  const chartBefore = await boxOf(chartOf(cell(page)));

  await gear.click();
  await expect(gear).toHaveAttribute("aria-pressed", "true");
  await expect(rightPanel(page)).toBeVisible();
  await expect(rightPanel(page).getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");

  await expectMenuOpened(rightPanel(page));
  const panelBox = await boxOf(rightPanel(page));
  const chartAfter = await boxOf(chartOf(cell(page)));
  expect(chartAfter.width).toBe(chartBefore.width);
  const gearBox = await boxOf(gear);
  expect(panelBox.y).toBeGreaterThanOrEqual(gearBox.y + gearBox.height);
  expect(panelBox.y - gearBox.y - gearBox.height).toBeLessThanOrEqual(16);
  expect(panelBox.x).toBeGreaterThanOrEqual(0);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const panelColors = await rightPanel(page).evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--menu-drop-bg)";
    document.body.append(probe);
    const drop = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { panel: getComputedStyle(el).backgroundColor, drop };
  });
  expect(panelColors.panel).toBe(panelColors.drop);

  const search = rightPanel(page).getByRole("combobox", { name: "지표·비교 찾기" });
  await search.fill("이평 60");
  await search.press("Enter");
  await saveLayout(page);
  await pollSaved(() => settings(scenario).indicators.map((i) => i.spec)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "ma", method: "sma", period: 60 },
  ]);

  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(rightPanel(page).getByRole("tab")).toHaveCount(2);

  await rightPanel(page).getByRole("group", { name: "가격 축" }).getByRole("button", { name: "로그", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => settings(scenario).scale).toBe("log");
  await expectChartSettingsChanged(page, true);

  await pickBarCount(page, "보이는 봉", "120봉");
  await saveLayout(page);
  await pollSaved(() => settings(scenario).visibleBars).toBe(120);
});

test("지표 창이 열려 있으면 탭과 단축키로 창의 탭을 전환하고, 범례 ＋지표와 위 막대 알약은 없으며, 창이 좁아져도 화면 안에 남는다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } }]);
  await open(page);

  await expect(toolbar(page).getByRole("group", { name: "차트 개별 설정" })).toHaveCount(0);
  await expect(cell(page).locator("[data-indicator-add]")).toHaveCount(0);
  await chartFrame(page).getByRole("button", { name: "지표·설정", exact: true }).click();
  await expect(rightPanel(page)).toBeVisible();

  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "차트 설정", exact: true })).toHaveCount(0);
  await expect(rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true })).toHaveAttribute("aria-selected", "true");

  await cell(page).focus();
  await page.keyboard.press("i");
  await expect(rightPanel(page)).toHaveCount(1);
  await expect(rightPanel(page).getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");

  await page.setViewportSize({ width: 820, height: 760 });
  await expect.poll(async () => (await boxOf(rightPanel(page))).x + (await boxOf(rightPanel(page))).width).toBeLessThanOrEqual(820);
  expect((await boxOf(rightPanel(page))).x).toBeGreaterThanOrEqual(0);
});
