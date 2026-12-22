import type { Locator, Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, test, withFirstChart, type Scenario, saveLayout } from "./harness";

test.use({ clockStart: "20261109100030", viewport: { width: 1440, height: 900 } });

const chartFrame = (page: Page, id = "cell-0") => page.locator(`[data-canvas-window="${id}"]`);
const sideFrame = (page: Page, id = "watchlist") => page.locator(`[data-canvas-window="${id}"]`);
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const rightPanel = (page: Page) => page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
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
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

test("차트 창 머리는 종목 이름과 우측 상단 차트 설정 톱니 버튼을 가지며 다른 창에는 톱니 버튼이 없다", async ({ page }) => {
  await open(page);
  const chart = chartFrame(page);
  const side = sideFrame(page);
  await expect(chart.locator("[data-window-header]").getByRole("heading")).toHaveText("코스피");
  await expect(side.locator("[data-window-header]")).toHaveAccessibleName("관심종목 창 머리");

  const gear = chart.getByRole("button", { name: "차트 설정 패널", exact: true });
  await expect(gear).toBeVisible();
  const headerBox = await boxOf(chart.locator("[data-window-header]"));
  const gearBox = await boxOf(gear);
  expect(gearBox.x).toBeGreaterThan(headerBox.x + headerBox.width / 2);

  await expect(side.getByRole("button", { name: "차트 설정 패널", exact: true })).toHaveCount(0);
  await expect(cell(page).locator("[data-chart-settings-open]")).toHaveCount(0);

  await toolbar(page).getByRole("button", { name: "창 더하기" }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^차트/ }).click();
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(chartFrame(page).locator("[data-window-header]")).toHaveAccessibleName("차트 1 창 머리");
  await expect(page.getByRole("group", { name: "차트 2 창 머리", exact: true })).toBeVisible();
});

test("차트 설정 톱니 버튼은 300px 고정 도킹 패널을 지표 탭으로 열고, 차트 캔버스를 옆으로 밀어 가격축을 가리지 않는다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } }]);
  await open(page);

  const gear = chartFrame(page).getByRole("button", { name: "차트 설정 패널", exact: true });
  const chartBefore = await boxOf(chartOf(cell(page)));

  await gear.click();
  await expect(gear).toHaveAttribute("aria-pressed", "true");
  await expect(rightPanel(page)).toBeVisible();
  await expect(rightPanel(page)).not.toHaveAttribute("data-overlay", "true");
  await expect(rightPanel(page).getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");

  const panelBox = await boxOf(rightPanel(page));
  const chartAfter = await boxOf(chartOf(cell(page)));
  expect(Math.round(panelBox.width)).toBe(300);
  expect(chartAfter.x + chartAfter.width).toBeLessThanOrEqual(panelBox.x + 1);
  expect(Math.round(chartBefore.width - chartAfter.width)).toBe(300);
  const dockedColors = await rightPanel(page).evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--overlay)";
    document.body.append(probe);
    const overlay = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const ia = el.querySelector<HTMLElement>(".ia-panel");
    return { panel: getComputedStyle(el).backgroundColor, overlay, ia: ia ? getComputedStyle(ia).backgroundColor : null };
  });
  expect(dockedColors.panel).toBe(dockedColors.overlay);
  expect(dockedColors.ia).toBe("rgba(0, 0, 0, 0)");

  const search = rightPanel(page).getByRole("combobox", { name: "지표·비교 찾기" });
  await search.fill("이평 60");
  await search.press("Enter");
  await saveLayout(page);
  await pollSaved(() => settings(scenario).indicators.map((i) => i.spec)).toEqual([
    { kind: "ma", method: "sma", period: 20 },
    { kind: "ma", method: "sma", period: 60 },
  ]);

  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(rightPanel(page).getByRole("tab", { name: "봉 · 선", exact: true })).toBeVisible();
  await expect(rightPanel(page).getByRole("tab", { name: "축 · 눈금", exact: true })).toBeVisible();
  await expect(rightPanel(page).getByRole("tab", { name: "시간", exact: true })).toBeVisible();

  await rightPanel(page).getByRole("tab", { name: "축 · 눈금", exact: true }).click();
  await rightPanel(page).getByRole("group", { name: "가격 축" }).getByRole("button", { name: "로그", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => settings(scenario).scale).toBe("log");
  await expect(gear).toHaveAttribute("data-modified", "true");

  await rightPanel(page).getByRole("tab", { name: "시간", exact: true }).click();
  await rightPanel(page).getByRole("group", { name: "화면에 보이는 봉" }).getByRole("button", { name: "120", exact: true }).click();
  await saveLayout(page);
  await pollSaved(() => settings(scenario).visibleBars).toBe(120);
});

test("우측 패널이 열려 있을 때 범례 숫자 토큰은 패널 설정 화면을 열고 Esc는 목록 복귀 다음 패널 닫기 순으로 동작하며 바꾼 값을 유지한다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } }]);
  await open(page);

  const gear = chartFrame(page).getByRole("button", { name: "차트 설정 패널", exact: true });
  await gear.click();
  await expect(rightPanel(page)).toBeVisible();

  await cell(page).locator('[data-indicator-row="m20"] [data-indicator-token]').click();
  await expect(page.getByRole("dialog", { name: "이동평균 20 설정", exact: true })).toHaveCount(0);
  const detail = rightPanel(page).getByRole("region", { name: "이동평균 설정", exact: true });
  await expect(detail).toBeVisible();
  await expect(rightPanel(page)).toBeVisible();

  const period = detail.locator('[data-ma-line="m20"] input[data-field="period"]');
  await expect(period).toBeFocused();
  await period.fill("60");
  await saveLayout(page);
  await pollSaved(() => settings(scenario).indicators[0]?.spec).toEqual({ kind: "ma", method: "sma", period: 60 });

  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(rightPanel(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();
  await expect(gear).toHaveAttribute("aria-pressed", "false");
  expect(settings(scenario).indicators[0]?.spec).toEqual({ kind: "ma", method: "sma", period: 60 });
});

test("우측 패널이 열려 있으면 탭과 단축키로 패널 탭을 전환하고, 범례 ＋지표와 위 막대 알약은 없으며, 좁은 칸에서는 --overlay 오버레이로 열린다", async ({ page, scenario }) => {
  seed(scenario, [{ id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } }]);
  await open(page);

  await expect(toolbar(page).getByRole("group", { name: "차트 개별 설정" })).toHaveCount(0);
  await expect(cell(page).locator("[data-indicator-add]")).toHaveCount(0);
  await chartFrame(page).getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  await expect(rightPanel(page)).toBeVisible();

  await rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "차트 설정", exact: true })).toHaveCount(0);
  await expect(rightPanel(page).getByRole("tab", { name: "차트 설정", exact: true })).toHaveAttribute("aria-selected", "true");

  await cell(page).focus();
  await page.keyboard.press("i");
  await expect(page.getByRole("dialog", { name: "지표 더하기", exact: true })).toHaveCount(0);
  await expect(rightPanel(page).getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");

  await page.setViewportSize({ width: 820, height: 760 });
  await expect(rightPanel(page)).toHaveAttribute("data-overlay", "true");
  const matchesOverlay = await rightPanel(page).evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--overlay)";
    document.body.append(probe);
    const overlay = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return getComputedStyle(el).backgroundColor === overlay;
  });
  expect(matchesOverlay).toBe(true);
});
