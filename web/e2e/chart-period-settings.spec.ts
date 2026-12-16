import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import {
  type ChartSettings,
  extractPeriodSettings,
  SAVED_CHART_BASE_SETTINGS,
  type PeriodSettingsMap,
  parseChartSettingsBundle,
} from "../src/chart/settings";
import { installChartProbe } from "./chart-probe";
import { chooseSettingsMenu, closeChartSettings, openChartSettings, settingsPanel } from "./chart-settings-menu";
import { openAdd } from "./indicator-ui";
import {
  type Scenario,
  cell,
  DEFAULT_LAYOUT_ID,
  expect,
  firstChart,
  pollSaved,
  test,
  withFirstChart,
  openChart,
  reloadChart,
} from "./harness";
import { selectMinute } from "./select-option";

const toolbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const popover = settingsPanel;
const periodGroup = (page: Page) => toolbar(page).getByRole("group", { name: "봉 주기" });
const minuteTrigger = (page: Page) => periodGroup(page).getByRole("button", { name: "분봉", exact: true });
const closeSettings = closeChartSettings;

async function pickPeriod(page: Page, label: string, closeFirst = true) {
  if (closeFirst) await closeSettings(page);
  await periodGroup(page).getByRole("button", { name: label, exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", new RegExp(` ${label}$`));
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

async function pickMinute(page: Page, label: string, closeFirst = true) {
  if (closeFirst) await closeSettings(page);
  await selectMinute(minuteTrigger(page), { label });
  await expect(cell(page)).toHaveAttribute("aria-label", new RegExp(` ${label}$`));
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

function savedChart(scenario: Scenario, id: string): Extract<LayoutWindow, { kind: "chart" }> {
  const win = scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.find(
    (item): item is Extract<LayoutWindow, { kind: "chart" }> => item.kind === "chart" && item.id === id,
  );
  if (!win) throw new Error(`차트 ${id}를 찾을 수 없습니다`);
  return win;
}

function savedTemplates(scenario: Scenario): PeriodSettingsMap {
  const ui = scenario.documents.uiState() as { chartPeriodTemplates?: PeriodSettingsMap };
  return ui.chartPeriodTemplates ?? {};
}

async function openComparedDaily(page: Page, scenario: Scenario) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "D",
      chartSettings: { ...SAVED_CHART_BASE_SETTINGS, compare: ["000660"] },
    }),
  });

  await page.addInitScript(installChartProbe);
  await openChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page).locator('[data-compare-row="000660"]')).toBeVisible();
}

async function addMovingAverage9(page: Page) {
  await openAdd(page);
  const search = page.getByRole("dialog", { name: "지표 더하기", exact: true }).getByRole("combobox", { name: "지표·비교 찾기" });
  await search.fill("이평 9");
  await search.press("Enter");
  await page.keyboard.press("Escape");
}

async function addRsiToMinute(page: Page) {
  await openAdd(page);
  const dialog = page.getByRole("dialog", { name: "지표 더하기", exact: true });
  await dialog.getByRole("combobox", { name: "지표·비교 찾기" }).fill("RSI");
  await dialog.getByRole("option", { name: "RSI", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "RSI 14" })).toHaveCount(1);
}

async function changeMinuteTimeSettings(page: Page) {
  await chooseSettingsMenu(page, "축 · 눈금");
  await popover(page).getByRole("switch", { name: /^날짜 구분선/ }).click();
  await chooseSettingsMenu(page, "시간");
  await popover(page).getByRole("switch", { name: /^정규장만 보기/ }).click();
  await closeSettings(page);
}

test("주기 프로필별로 표시·축·시간·지표를 독립 보관하고 분봉은 통합 유지하며 비교 종목을 남긴다", async ({ page, scenario }) => {
  await openComparedDaily(page, scenario);

  await openChartSettings(page, "봉 · 선");
  await expect(popover(page).getByRole("button", { name: "일봉에 모두 적용", exact: true })).toBeVisible();
  await popover(page).getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true }).click();
  await chooseSettingsMenu(page, "시간");
  await popover(page).getByRole("group", { name: "화면에 보이는 봉" }).getByRole("button", { name: "240", exact: true }).click();
  await closeSettings(page);

  await addMovingAverage9(page);
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);

  await pickMinute(page, "3분");
  await expect(cell(page).locator('[data-compare-row="000660"]')).toBeVisible();
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(0);

  await openChartSettings(page, "봉 · 선");
  await expect(popover(page).getByRole("button", { name: "분봉에 모두 적용", exact: true })).toBeVisible();
  await expect(popover(page).getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "캔들", exact: true })).toHaveAttribute("aria-pressed", "true");
  await changeMinuteTimeSettings(page);

  await addRsiToMinute(page);

  await pickMinute(page, "15분");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "RSI 14" })).toHaveCount(1);
  await expect(cell(page).locator('[data-compare-row="000660"]')).toBeVisible();
  await openChartSettings(page, "축 · 눈금");
  await expect(popover(page).getByRole("switch", { name: /^날짜 구분선/ })).toHaveAttribute("aria-checked", "false");
  await chooseSettingsMenu(page, "시간");
  await expect(popover(page).getByRole("switch", { name: /^정규장만 보기/ })).toHaveAttribute("aria-checked", "true");

  await pickPeriod(page, "일");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "RSI 14" })).toHaveCount(0);
  await expect(cell(page).locator('[data-compare-row="000660"]')).toBeVisible();
  await pollSaved(() => {
    const first = firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID));
    const bundle = parseChartSettingsBundle(first.chartSettings, first.period);
    return {
      dailyStyle: bundle.chartSettings.style,
      dailyBars: bundle.chartSettings.visibleBars,
      minuteDaySep: bundle.settingsByPeriod?.minute?.showDaySeparators,
      minuteRegular: bundle.settingsByPeriod?.minute?.regularHoursOnly,
    };
  }).toEqual({
    dailyStyle: "line",
    dailyBars: 240,
    minuteDaySep: false,
    minuteRegular: true,
  });
});

test("주기 프로필별 지표와 시간 설정은 새로고침 뒤에도 일봉과 분봉에 각각 복원된다", async ({ page, scenario }) => {
  await openComparedDaily(page, scenario);
  await addMovingAverage9(page);
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);

  await pickMinute(page, "3분");
  await openChartSettings(page, "봉 · 선");
  await changeMinuteTimeSettings(page);
  await addRsiToMinute(page);
  await pickPeriod(page, "일");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await pollSaved(() => {
    const first = firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID));
    const minute = parseChartSettingsBundle(first.chartSettings, first.period).settingsByPeriod?.minute;
    return { period: first.period, daySep: minute?.showDaySeparators, regular: minute?.regularHoursOnly, rsi: minute?.indicators.some((item) => item.spec.kind === "rsi") };
  }).toEqual({ period: "D", daySep: false, regular: true, rsi: true });

  await reloadChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await expect(cell(page).locator('[data-compare-row="000660"]')).toBeVisible();

  await pickMinute(page, "5분");
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "RSI 14" })).toHaveCount(1);
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(0);
  await openChartSettings(page, "축 · 눈금");
  await expect(popover(page).getByRole("switch", { name: /^날짜 구분선/ })).toHaveAttribute("aria-checked", "false");
  await chooseSettingsMenu(page, "시간");
  await expect(popover(page).getByRole("switch", { name: /^정규장만 보기/ })).toHaveAttribute("aria-checked", "true");
});

async function openThreeLinkedCharts(page: Page, scenario: Scenario, firstSettings: ChartSettings = SAVED_CHART_BASE_SETTINGS) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const c1: LayoutWindow = {
    id: "cell-0",
    link: "a",
    kind: "chart",
    symbol: "005930",
    venue: "combined",
    period: "3m",
    chartSettings: { ...firstSettings, compare: ["000660"] },
  };
  const c2: LayoutWindow = {
    id: "cell-1",
    link: "b",
    kind: "chart",
    symbol: "000660",
    venue: "combined",
    period: "15m",
    chartSettings: { ...SAVED_CHART_BASE_SETTINGS, style: "bar", compare: ["035420"] },
  };
  const c3: LayoutWindow = {
    id: "cell-2",
    link: null,
    kind: "chart",
    symbol: "035420",
    venue: "combined",
    period: "D",
    chartSettings: SAVED_CHART_BASE_SETTINGS,
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [c1, c2, c3],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.34,
          first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.5,
            first: { kind: "group", id: "g2", tabs: ["cell-1"], active: "cell-1" },
            second: { kind: "group", id: "g3", tabs: ["cell-2"], active: "cell-2" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
  });

  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
}

async function reloadThreeCharts(page: Page) {
  await reloadChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
}

async function prepareMinuteLineWithMovingAverage(page: Page) {
  await cell(page, 1).click();
  await openAdd(page);
  const addDialog = page.getByRole("dialog", { name: "지표 더하기", exact: true });
  await addDialog.getByRole("combobox", { name: "지표·비교 찾기" }).fill("이평 9");
  await addDialog.getByRole("combobox", { name: "지표·비교 찾기" }).press("Enter");
  await page.keyboard.press("Escape");

  await openChartSettings(page, "봉 · 선");
  await popover(page).getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true }).click();
  await chooseSettingsMenu(page, "축 · 눈금");
  await popover(page).getByRole("switch", { name: /^날짜 구분선/ }).click();

  const applyAllBtn = popover(page).getByRole("button", { name: "분봉에 모두 적용", exact: true });
  await expect(applyAllBtn).toBeVisible();
  await applyAllBtn.click();
  return applyAllBtn;
}

test("같은 주기에 모두 적용은 연동 색과 무관하게 모든 차트와 기본 템플릿에 반영하고 되돌리기 토스트로 복구한다", async ({ page, scenario }) => {
  await openThreeLinkedCharts(page, scenario);
  const applyAllBtn = await prepareMinuteLineWithMovingAverage(page);

  const toast = page.locator(".ui-toast").filter({ hasText: "분봉 차트 3개에 적용했습니다" });
  await expect(toast).toBeVisible();
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await expect(cell(page, 2).locator('[data-compare-row="035420"]')).toBeVisible();

  await pollSaved(() => ({
    c2Style: (savedChart(scenario, "cell-1").chartSettings as ChartSettings).style,
    c2DaySep: (savedChart(scenario, "cell-1").chartSettings as ChartSettings).showDaySeparators,
    c2Compare: (savedChart(scenario, "cell-1").chartSettings as ChartSettings).compare,
    c3MinuteStyle: parseChartSettingsBundle(savedChart(scenario, "cell-2").chartSettings, "D").settingsByPeriod?.minute?.style,
    templateStyle: savedTemplates(scenario).minute?.style,
  })).toEqual({
    c2Style: "line",
    c2DaySep: true,
    c2Compare: ["035420"],
    c3MinuteStyle: "line",
    templateStyle: "line",
  });

  await toast.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(0);
  await expect(cell(page, 2).locator('[data-compare-row="035420"]')).toBeVisible();
  await pollSaved(() => ({
    c2Style: (savedChart(scenario, "cell-1").chartSettings as ChartSettings).style,
    c2DaySep: (savedChart(scenario, "cell-1").chartSettings as ChartSettings).showDaySeparators,
    c3MinuteSlot: parseChartSettingsBundle(savedChart(scenario, "cell-2").chartSettings, "D").settingsByPeriod?.minute,
    templateMinute: savedTemplates(scenario).minute,
  })).toEqual({
    c2Style: "bar",
    c2DaySep: false,
    c3MinuteSlot: undefined,
    templateMinute: undefined,
  });

  await applyAllBtn.click();
  await expect(page.locator(".ui-toast").filter({ hasText: "분봉 차트 3개에 적용했습니다" })).toBeVisible();
  await pollSaved(() => savedTemplates(scenario).minute?.style).toBe("line");
});

test("같은 주기에 모두 적용한 값은 새로고침 뒤에도 남고 새로 고른 분봉에도 쓰인다", async ({ page, scenario }) => {
  await openThreeLinkedCharts(page, scenario);
  const applyAllBtn = await prepareMinuteLineWithMovingAverage(page);
  await applyAllBtn.click();
  await expect(page.locator(".ui-toast").filter({ hasText: "분봉 차트 3개에 적용했습니다" })).toBeVisible();
  await pollSaved(() => savedTemplates(scenario).minute?.style).toBe("line");
  await closeSettings(page);

  await reloadThreeCharts(page);
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);

  await cell(page, 3).click();
  await selectMinute(minuteTrigger(page), { label: "5분" });
  await expect(cell(page, 3)).toHaveAttribute("aria-label", / 5분$/);
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 3).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
});

const BOTTOM_BAR_APPLY_GROUPS: readonly { name: string; cases: readonly [string, string][]; minute: boolean }[] = [
  { name: "일·주·월", cases: [["일", "일봉에 모두 적용"], ["주", "주봉에 모두 적용"], ["월", "월봉에 모두 적용"]], minute: false },
  { name: "분기·연·분", cases: [["분기", "분기봉에 모두 적용"], ["연", "연봉에 모두 적용"]], minute: true },
];

for (const group of BOTTOM_BAR_APPLY_GROUPS) test(`하단 바 모두 적용 버튼 문구는 ${group.name} 프로필에 맞춰 바뀐다`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page, "/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  for (const [periodBtn, applyLabel] of group.cases) {
    await pickPeriod(page, periodBtn);
    await openChartSettings(page, "봉 · 선");
    await expect(popover(page).getByRole("button", { name: applyLabel, exact: true })).toBeVisible();
  }
  if (!group.minute) return;
  await pickMinute(page, "5분");
  await openChartSettings(page, "봉 · 선");
  await expect(popover(page).getByRole("button", { name: "분봉에 모두 적용", exact: true })).toBeVisible();
});

async function addMinuteIndicatorsFromRightPanel(page: Page) {
  await cell(page, 1).click();
  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  const rightPanel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await expect(rightPanel).toBeVisible();
  await expect(rightPanel.getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");

  const search = rightPanel.getByRole("combobox", { name: "지표·비교 찾기" });
  await search.fill("이평 9");
  await search.press("Enter");
  await search.fill("rsi 7");
  await search.press("Enter");
  await expect(cell(page, 1).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await expect(cell(page, 1).locator("[data-indicator-row]").filter({ hasText: "RSI 7" })).toHaveCount(1);
  return rightPanel;
}

async function switchToLineFromRightPanel(rightPanel: Locator) {
  await rightPanel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await rightPanel.getByRole("group", { name: "봉 모양" }).getByRole("button", { name: "라인", exact: true }).click();
  await rightPanel.getByRole("tab", { name: /^지표/ }).click();
}

test("우측 패널 지표 탭의 같은 주기에 모두 적용은 표시 설정과 비교 종목을 보존한 채 지표와 패널만 적용하고 되돌리기를 지원한다", async ({ page, scenario }) => {
  await openThreeLinkedCharts(page, scenario, { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 130 });
  const rightPanel = await addMinuteIndicatorsFromRightPanel(page);

  await cell(page, 1).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" }).locator("[data-indicator-edit]").click();
  const maDetail = rightPanel.getByRole("region", { name: "이동평균 설정", exact: true });
  await expect(maDetail).toBeVisible();
  await maDetail.getByRole("button", { name: "이동평균 9 색·굵기", exact: true }).click();
  await maDetail.getByRole("group", { name: "굵기" }).getByRole("button", { name: "3", exact: true }).click();
  await maDetail.getByRole("group", { name: "테마 색", exact: true }).getByRole("button", { name: /^테마 4 / }).click();
  await page.keyboard.press("Escape");
  await expect(maDetail).toHaveCount(0);

  await switchToLineFromRightPanel(rightPanel);

  const sectionGroup = rightPanel.getByRole("group", { name: "더할 것" });
  await sectionGroup.getByRole("button", { name: "종목 비교", exact: true }).click();
  await expect(rightPanel.getByRole("button", { name: "분봉에 모두 적용", exact: true })).toHaveCount(0);
  await sectionGroup.getByRole("button", { name: "지표", exact: true }).click();

  const applyAllBtn = rightPanel.getByRole("button", { name: "분봉에 모두 적용", exact: true });
  await expect(applyAllBtn).toBeVisible();
  await applyAllBtn.click();

  const defaultSpecs = SAVED_CHART_BASE_SETTINGS.indicators.map((item) => item.spec);
  const toast = page.locator(".ui-toast").filter({ hasText: "분봉 차트 3개에 지표를 적용했습니다" });
  await expect(toast).toBeVisible();
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "RSI 7" })).toHaveCount(1);
  await expect(cell(page, 2).locator('[data-compare-row="035420"]')).toBeVisible();

  await pollSaved(() => {
    const c1Settings = savedChart(scenario, "cell-0").chartSettings as ChartSettings;
    const c2Settings = savedChart(scenario, "cell-1").chartSettings as ChartSettings;
    const c3Minute = parseChartSettingsBundle(savedChart(scenario, "cell-2").chartSettings, "D").settingsByPeriod?.minute;
    const templateMinute = savedTemplates(scenario).minute;
    const c2Ma = c2Settings.indicators.find((item) => item.spec.kind === "ma" && item.spec.period === 9);
    return {
      c1Style: c1Settings.style,
      c2Style: c2Settings.style,
      c2Compare: c2Settings.compare,
      c2MaSpec: c2Ma?.spec,
      c2MaStyle: c2Ma?.style,
      c2RsiSpec: c2Settings.indicators.find((item) => item.spec.kind === "rsi")?.spec,
      c3MinuteStyle: c3Minute?.style,
      c3MinuteSpecs: c3Minute?.indicators.map((item) => item.spec),
      templateStyle: templateMinute?.style,
      templateSpecs: templateMinute?.indicators.map((item) => item.spec),
    };
  }).toEqual({
    c1Style: "line",
    c2Style: "bar",
    c2Compare: ["035420"],
    c2MaSpec: { kind: "ma", method: "sma", period: 9 },
    c2MaStyle: { colors: ["ind-4"], width: 3 },
    c2RsiSpec: { kind: "rsi", period: 7, signal: null },
    c3MinuteStyle: "candle",
    c3MinuteSpecs: [
      ...defaultSpecs,
      { kind: "ma", method: "sma", period: 9 },
      { kind: "rsi", period: 7, signal: null },
    ],
    templateStyle: "candle",
    templateSpecs: [
      ...defaultSpecs,
      { kind: "ma", method: "sma", period: 9 },
      { kind: "rsi", period: 7, signal: null },
    ],
  });

  await toast.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(0);
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "RSI 7" })).toHaveCount(0);
  await expect(cell(page, 2).locator('[data-compare-row="035420"]')).toBeVisible();

  await pollSaved(() => ({
    c2Style: (savedChart(scenario, "cell-1").chartSettings as ChartSettings).style,
    c2Specs: (savedChart(scenario, "cell-1").chartSettings as ChartSettings).indicators.map((item) => item.spec),
    c3MinuteSlot: parseChartSettingsBundle(savedChart(scenario, "cell-2").chartSettings, "D").settingsByPeriod?.minute,
    templateMinute: savedTemplates(scenario).minute,
  })).toEqual({
    c2Style: "bar",
    c2Specs: defaultSpecs,
    c3MinuteSlot: undefined,
    templateMinute: undefined,
  });

  await applyAllBtn.click();
  await expect(page.locator(".ui-toast").filter({ hasText: "분봉 차트 3개에 지표를 적용했습니다" })).toBeVisible();
  await pollSaved(() => savedTemplates(scenario).minute?.indicators.map((item) => item.spec)).toEqual([
    ...defaultSpecs,
    { kind: "ma", method: "sma", period: 9 },
    { kind: "rsi", period: 7, signal: null },
  ]);
});

test("우측 패널에서 모두 적용한 지표는 새로고침 뒤에도 남고 새로 고른 분봉에도 쓰이며 봉 모양은 바꾸지 않는다", async ({ page, scenario }) => {
  await openThreeLinkedCharts(page, scenario, { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 130 });
  const rightPanel = await addMinuteIndicatorsFromRightPanel(page);
  await switchToLineFromRightPanel(rightPanel);
  await rightPanel.getByRole("button", { name: "분봉에 모두 적용", exact: true }).click();
  await expect(page.locator(".ui-toast").filter({ hasText: "분봉 차트 3개에 지표를 적용했습니다" })).toBeVisible();
  await pollSaved(() => savedTemplates(scenario).minute?.indicators.map((item) => item.spec)).toEqual([
    ...SAVED_CHART_BASE_SETTINGS.indicators.map((item) => item.spec),
    { kind: "ma", method: "sma", period: 9 },
    { kind: "rsi", period: 7, signal: null },
  ]);

  await reloadThreeCharts(page);
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await expect(cell(page, 2).locator("[data-indicator-row]").filter({ hasText: "RSI 7" })).toHaveCount(1);

  await cell(page, 3).click();
  await selectMinute(minuteTrigger(page), { label: "5분" });
  await expect(cell(page, 3)).toHaveAttribute("aria-label", / 5분$/);
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 3).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await expect(cell(page, 3).locator("[data-indicator-row]").filter({ hasText: "RSI 7" })).toHaveCount(1);
  await pollSaved(() => (savedChart(scenario, "cell-2").chartSettings as ChartSettings).style).toBe("candle");
});

test("우측 패널 지표 탭의 모두 적용 버튼 문구는 활성 주기 프로필 6종에 맞춰 바뀐다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page, "/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await page.locator("[data-canvas-window]").first().getByRole("button", { name: "차트 설정 패널", exact: true }).click();
  const rightPanel = page.getByRole("complementary", { name: "차트 설정 패널", exact: true });
  await expect(rightPanel).toBeVisible();
  await expect(rightPanel.getByRole("tab", { name: /^지표/ })).toHaveAttribute("aria-selected", "true");

  const cases: readonly [string, string][] = [
    ["일", "일봉에 모두 적용"],
    ["주", "주봉에 모두 적용"],
    ["월", "월봉에 모두 적용"],
    ["분기", "분기봉에 모두 적용"],
    ["연", "연봉에 모두 적용"],
  ];
  for (const [periodBtn, applyLabel] of cases) {
    await pickPeriod(page, periodBtn, false);
    await expect(rightPanel.getByRole("button", { name: applyLabel, exact: true })).toBeVisible();
  }
  await pickMinute(page, "5분", false);
  await expect(rightPanel.getByRole("button", { name: "분봉에 모두 적용", exact: true })).toBeVisible();
});

test("시간 탭의 주기 전환 날짜 유지 스위치는 전역으로 저장되고 기본값 복원·모두 적용·주기 전환에 영향받지 않는다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), chartPeriodTemplates: { D: extractPeriodSettings(SAVED_CHART_BASE_SETTINGS) } });
  await openChart(page, "/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await openChartSettings(page, "시간");
  const dialog = popover(page);
  const keepSwitch = dialog.getByRole("switch", { name: /^주기를 바꿔도 보던 날짜 유지/ });
  const timeTab = dialog.getByRole("tab", { name: "시간", exact: true });
  const resetBtn = dialog.getByRole("button", { name: "기본값 복원", exact: true });

  await expect(keepSwitch).toBeVisible();
  await expect(keepSwitch).toHaveAttribute("aria-checked", "false");
  await expect(keepSwitch.locator(".cs-scope-tag")).toHaveText("모든 차트");

  await keepSwitch.click();
  await expect(keepSwitch).toHaveAttribute("aria-checked", "true");
  await expect(timeTab).not.toHaveAttribute("data-modified", "true");
  await expect(resetBtn).toBeDisabled();
  await pollSaved(() => (scenario.documents.uiState() as { keepDateOnPeriodChange?: unknown }).keepDateOnPeriodChange).toBe(true);

  const regularSwitch = dialog.getByRole("switch", { name: /^정규장만 보기/ });
  await regularSwitch.click();
  await expect(regularSwitch).toHaveAttribute("aria-checked", "true");
  await expect(timeTab).toHaveAttribute("data-modified", "true");
  await expect(resetBtn).toBeEnabled();

  await resetBtn.click();
  await expect(regularSwitch).toHaveAttribute("aria-checked", "false");
  await expect(keepSwitch).toHaveAttribute("aria-checked", "true");
  await expect(timeTab).not.toHaveAttribute("data-modified", "true");

  await dialog.getByRole("button", { name: "일봉에 모두 적용", exact: true }).click();
  const toast = page.locator(".ui-toast").filter({ hasText: "일봉 차트" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(keepSwitch).toHaveAttribute("aria-checked", "true");

  await pickMinute(page, "3분");
  await openChartSettings(page, "시간");
  await expect(popover(page).getByRole("switch", { name: /^주기를 바꿔도 보던 날짜 유지/ })).toHaveAttribute("aria-checked", "true");
  await closeSettings(page);
});

test("시간 탭의 주기 전환 날짜 유지 스위치는 새로고침 뒤에도 켜져 있고 끄면 저장된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page, "/?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await openChartSettings(page, "시간");
  await popover(page).getByRole("switch", { name: /^주기를 바꿔도 보던 날짜 유지/ }).click();
  await pollSaved(() => (scenario.documents.uiState() as { keepDateOnPeriodChange?: unknown }).keepDateOnPeriodChange).toBe(true);
  await closeSettings(page);

  await reloadChart(page);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openChartSettings(page, "시간");
  const reloadedSwitch = popover(page).getByRole("switch", { name: /^주기를 바꿔도 보던 날짜 유지/ });
  await expect(reloadedSwitch).toHaveAttribute("aria-checked", "true");

  await reloadedSwitch.click();
  await expect(reloadedSwitch).toHaveAttribute("aria-checked", "false");
  await pollSaved(() => (scenario.documents.uiState() as { keepDateOnPeriodChange?: unknown }).keepDateOnPeriodChange).toBe(false);
});

function saveMultiChartWithWatchlist(scenario: Scenario) {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const c1: LayoutWindow = {
    id: "cell-0",
    link: null,
    kind: "chart",
    symbol: "005930",
    venue: "combined",
    period: "D",
    chartSettings: SAVED_CHART_BASE_SETTINGS,
  };
  const c2: LayoutWindow = {
    id: "cell-1",
    link: null,
    kind: "chart",
    symbol: "000660",
    venue: "combined",
    period: "15m",
    chartSettings: SAVED_CHART_BASE_SETTINGS,
  };
  const watchlist: LayoutWindow = {
    id: "watchlist",
    link: null,
    kind: "watchlist",
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [c1, c2, watchlist],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.36,
          first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
          second: {
            kind: "split",
            dir: "row",
            ratio: 0.56,
            first: { kind: "group", id: "g2", tabs: ["cell-1"], active: "cell-1" },
            second: { kind: "group", id: "g3", tabs: ["watchlist"], active: "watchlist" },
          },
        },
        floats: [],
      },
      canvas: null,
    },
  });
}

test("다중 차트에서 차트에 호버하면 상단 바 주기가 즉시 동기화되고 버튼 클릭과 단축키가 호버 차트에 적용된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  saveMultiChartWithWatchlist(scenario);

  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const g1 = page.locator('[data-canvas-window="cell-0"]');
  const g2 = page.locator('[data-canvas-window="cell-1"]');
  const dayBtn = periodGroup(page).getByRole("button", { name: "일", exact: true });
  const weekBtn = periodGroup(page).getByRole("button", { name: "주", exact: true });

  await expect(g1).toHaveAttribute("data-active-cell", "");
  await expect(g2).not.toHaveAttribute("data-active-cell");
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");
  await expect(minuteTrigger(page)).toHaveAttribute("aria-pressed", "false");

  await cell(page, 2).hover();
  await expect(minuteTrigger(page)).toHaveAttribute("aria-pressed", "true");
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");
  await expect(dayBtn).toHaveAttribute("aria-pressed", "false");
  await expect(g1).toHaveAttribute("data-active-cell", "");
  await expect(g2).not.toHaveAttribute("data-active-cell");

  await weekBtn.click();
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);
  await expect(weekBtn).toHaveAttribute("aria-pressed", "true");
  await expect(g1).toHaveAttribute("data-active-cell", "");
  await expect(g2).not.toHaveAttribute("data-active-cell");

  await selectMinute(minuteTrigger(page), { label: "5분" });
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 5분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "5m");

  await page.keyboard.press("]");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 10분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);

  await page.keyboard.press("[");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 5분$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);

  await page.keyboard.press("w");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);
  await expect(g1).toHaveAttribute("data-active-cell", "");

  await cell(page, 1).hover();
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");
  await expect(minuteTrigger(page)).toHaveAttribute("aria-pressed", "false");
});

test("비차트 창 클릭·다른 차트 클릭·호버 차트 닫기 시 호버 대상이 정리되고 활성 차트 동작이 유지된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  saveMultiChartWithWatchlist(scenario);

  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const g1 = page.locator('[data-canvas-window="cell-0"]');
  const g2 = page.locator('[data-canvas-window="cell-1"]');
  const g3 = page.locator('[data-canvas-window="watchlist"]');
  const dayBtn = periodGroup(page).getByRole("button", { name: "일", exact: true });
  const weekBtn = periodGroup(page).getByRole("button", { name: "주", exact: true });

  await cell(page, 2).hover();
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");

  await g3.locator(".window-panel").click();
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");
  await expect(minuteTrigger(page)).toHaveAttribute("aria-pressed", "false");

  await page.keyboard.press("]");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 15분$/);

  await cell(page, 2).hover();
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");
  await cell(page, 1).click();
  await expect(g1).toHaveAttribute("data-active-cell", "");
  await expect(weekBtn).toHaveAttribute("aria-pressed", "true");

  await cell(page, 2).click();
  await expect(g2).toHaveAttribute("data-active-cell", "");
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");

  await cell(page, 1).hover();
  await expect(weekBtn).toHaveAttribute("aria-pressed", "true");
  await g1.getByRole("button", { name: "차트 1 닫기" }).click();
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 15분$/);
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");

  await page.keyboard.press("]");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 30분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
});

test("분봉 메뉴가 열린 채 다른 차트를 스쳐도 호버 차트에 적용되고 도킹 창 머리·우측 패널 닫기 클릭은 호버를 정리한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  saveMultiChartWithWatchlist(scenario);

  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const dayBtn = periodGroup(page).getByRole("button", { name: "일", exact: true });
  const c2Box = await cell(page, 2).boundingBox();
  const minBox = await minuteTrigger(page).boundingBox();

  await page.mouse.move(c2Box!.x + c2Box!.width / 2, c2Box!.y + 120);
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");

  await page.mouse.move(c2Box!.x + c2Box!.width / 2, minBox!.y + minBox!.height / 2, { steps: 5 });
  await page.mouse.move(minBox!.x + minBox!.width / 2, minBox!.y + minBox!.height / 2, { steps: 5 });
  await page.mouse.click(minBox!.x + minBox!.width / 2, minBox!.y + minBox!.height / 2);

  const menu = page.getByRole("menu", { name: "분봉" });
  await expect(menu).toBeVisible();
  const menuBox = await menu.boundingBox();

  await page.mouse.move(menuBox!.x - 10, 140, { steps: 3 });
  await menu.getByRole("menuitemradio", { name: "5분", exact: true }).click();
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 5분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "5m");

  await page.keyboard.press("]");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 10분$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);

  const g3Tabs = page.locator('[data-canvas-window="watchlist"] .window-head');
  const g3TabsBox = await g3Tabs.boundingBox();
  await page.mouse.click(g3TabsBox!.x + g3TabsBox!.width / 2, g3TabsBox!.y + g3TabsBox!.height / 2);
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");

  await page.locator('[data-chart-panel-toggle="cell-0"]').click();
  await expect(page.locator('[data-chart-right-panel="cell-0"]')).toBeVisible();
  await cell(page, 2).hover();
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "10m");
  await page.locator('[data-chart-panel-toggle="cell-0"]').click();
  await expect(page.locator('[data-chart-right-panel="cell-0"]')).toBeHidden();
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");

  await cell(page, 2).hover();
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "10m");
  await page.locator('[data-canvas-window="watchlist"]').getByRole("button", { name: "관심종목 닫기" }).click();
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("]");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 10분$/);
});

async function openStackedCharts(page: Page, scenario: Scenario, bottomPeriod: "15m" | "M") {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const topChart: LayoutWindow = {
    id: "cell-0",
    link: null,
    kind: "chart",
    symbol: "005930",
    venue: "combined",
    period: "D",
    chartSettings: SAVED_CHART_BASE_SETTINGS,
  };
  const bottomChart: LayoutWindow = {
    id: "cell-1",
    link: null,
    kind: "chart",
    symbol: "000660",
    venue: "combined",
    period: bottomPeriod,
    chartSettings: SAVED_CHART_BASE_SETTINGS,
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [topChart, bottomChart],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "column",
          ratio: 0.5,
          first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
          second: { kind: "group", id: "g2", tabs: ["cell-1"], active: "cell-1" },
        },
        floats: [],
      },
      canvas: null,
    },
  });

  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const dayBtn = periodGroup(page).getByRole("button", { name: "일", exact: true });
  const weekBtn = periodGroup(page).getByRole("button", { name: "주", exact: true });
  const monthBtn = periodGroup(page).getByRole("button", { name: "월", exact: true });

  const bottomBox = (await cell(page, 2).boundingBox())!;
  const weekBox = (await weekBtn.boundingBox())!;
  const monthBox = (await monthBtn.boundingBox())!;
  const topBox = (await cell(page, 1).boundingBox())!;
  return { dayBtn, weekBtn, monthBtn, bottomBox, weekBox, monthBox, topBox };
}

test("세로 도킹에서 아래 차트를 클릭하거나 호버한 뒤 위 차트를 지나 상단 바 봉 주기를 눌러도 아래 차트에 적용된다", async ({ page, scenario }) => {
  const { dayBtn, weekBtn, bottomBox, weekBox, monthBox, topBox } = await openStackedCharts(page, scenario, "15m");

  await page.mouse.click(bottomBox.x + bottomBox.width / 2, bottomBox.y + bottomBox.height / 2);
  await expect(page.locator('[data-canvas-window="cell-1"]')).toHaveAttribute("data-active-cell", "");
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");

  await page.mouse.move(weekBox.x + weekBox.width / 2, weekBox.y + weekBox.height / 2, { steps: 12 });
  await page.mouse.click(weekBox.x + weekBox.width / 2, weekBox.y + weekBox.height / 2);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);

  await page.mouse.move(topBox.x + topBox.width / 2, topBox.y + topBox.height / 2, { steps: 4 });
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");

  await page.mouse.move(bottomBox.x + bottomBox.width / 2, bottomBox.y + bottomBox.height / 2, { steps: 4 });
  await expect(weekBtn).toHaveAttribute("aria-pressed", "true");

  await page.mouse.move(monthBox.x + monthBox.width / 2, monthBox.y + monthBox.height / 2, { steps: 12 });
  await page.mouse.click(monthBox.x + monthBox.width / 2, monthBox.y + monthBox.height / 2);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 월$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);
});

test("세로 도킹에서 단축키와 상단 바 주기는 오른쪽 패널을 연 아래 차트를 포함해 마지막으로 고른 차트에 적용된다", async ({ page, scenario }) => {
  const { dayBtn, weekBtn, bottomBox, monthBox, topBox } = await openStackedCharts(page, scenario, "M");

  await page.mouse.click(bottomBox.x + bottomBox.width / 2, bottomBox.y + bottomBox.height / 2);
  await page.mouse.move(topBox.x + topBox.width / 2, topBox.y + topBox.height / 2, { steps: 4 });
  await expect(dayBtn).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("]");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 월$/);

  await page.mouse.click(topBox.x + topBox.width / 2, topBox.y + topBox.height / 2);
  await page.mouse.move(bottomBox.x + bottomBox.width / 2, bottomBox.y + bottomBox.height / 2, { steps: 4 });
  await page.keyboard.press("]");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 분기$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);

  await page.mouse.click(bottomBox.x + bottomBox.width / 2, bottomBox.y + bottomBox.height / 2);
  await page.mouse.move(topBox.x + topBox.width / 2, topBox.y + topBox.height / 2, { steps: 4 });
  await expect(weekBtn).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-chart-panel-toggle="cell-1"]').click();
  await expect(page.locator('[data-chart-right-panel="cell-1"]')).toBeVisible();
  await page.mouse.move(monthBox.x + monthBox.width / 2, monthBox.y + monthBox.height / 2, { steps: 12 });
  await page.mouse.click(monthBox.x + monthBox.width / 2, monthBox.y + monthBox.height / 2);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 월$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);
});

test("좌우 도킹에서 오른쪽 차트를 호버하거나 클릭한 뒤 왼쪽 차트를 대각선 위쪽으로 부드럽게 가로질러 상단 바 주기를 눌러도 오른쪽 차트에 적용된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  saveMultiChartWithWatchlist(scenario);

  await openChart(page);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");

  const weekBtn = periodGroup(page).getByRole("button", { name: "주", exact: true });
  const monthBtn = periodGroup(page).getByRole("button", { name: "월", exact: true });
  const c2Box = (await cell(page, 2).boundingBox())!;
  const weekBox = (await weekBtn.boundingBox())!;
  const monthBox = (await monthBtn.boundingBox())!;

  await page.mouse.move(c2Box.x + c2Box.width / 2, c2Box.y + 180);
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");

  const midX = c2Box.x - 80;
  const midY = c2Box.y + 110;
  await page.mouse.move(midX, midY, { steps: 8 });
  await page.mouse.move(midX - 4, midY + 2);
  await page.mouse.move(weekBox.x + weekBox.width / 2, weekBox.y + weekBox.height / 2, { steps: 12 });
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "15m");
  await page.mouse.click(weekBox.x + weekBox.width / 2, weekBox.y + weekBox.height / 2);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);

  await selectMinute(minuteTrigger(page), { label: "5분" });
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 5분$/);
  await page.mouse.move(monthBox.x + monthBox.width / 2, monthBox.y + monthBox.height / 2, { steps: 10 });
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "5m");

  await page.mouse.click(c2Box.x + c2Box.width / 2, c2Box.y + 180);
  await expect(page.locator('[data-canvas-window="cell-1"]')).toHaveAttribute("data-active-cell", "");
  await page.mouse.move(monthBox.x + monthBox.width / 2, monthBox.y + monthBox.height / 2, { steps: 14 });
  await expect(minuteTrigger(page)).toHaveAttribute("data-value", "5m");
  await page.mouse.click(monthBox.x + monthBox.width / 2, monthBox.y + monthBox.height / 2);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", / 월$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);
});
