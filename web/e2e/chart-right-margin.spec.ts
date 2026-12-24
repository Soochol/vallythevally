import type { Page } from "@playwright/test";
import type { Bar } from "../src/api/generated/Bar";
import type { BarsPage } from "../src/api/generated/BarsPage";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { type ChartSettings, parseChartPeriodTemplates, SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { toChartTime } from "../src/lib/time";
import { installChartProbe, nextChartFrame } from "./chart-probe";
import { closeChartSettings, openChartSettings, settingsPanel } from "./chart-settings-menu";
import {
  cell,
  chartOf,
  DEFAULT_LAYOUT_ID,
  expect,
  firstChart,
  openChart,
  pickChartPeriod,
  pollSaved,
  reloadChart,
  saveLayout,
  test,
  withFirstChart,
  type Scenario,
} from "./harness";

test.use({ clockStart: "20261109100000" });

const kst = (date: string) => Math.floor(Date.parse(`${date}T00:00:00+09:00`) / 1000);

const saved = (scenario: Scenario) =>
  firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings as ChartSettings;

const savedById = (scenario: Scenario, id: string) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const found = layout.windows.find((w) => w.kind === "chart" && w.id === id);
  if (!found || found.kind !== "chart") throw new Error(`차트 ${id} 없음`);
  return found.chartSettings as ChartSettings;
};

const rightOffsetGroup = (page: Page) => settingsPanel(page).getByRole("group", { name: "오른쪽 여백", exact: true });
const rightOffsetInput = (page: Page) => settingsPanel(page).getByRole("spinbutton", { name: "오른쪽 여백 직접 입력", exact: true });
const barsGroup = (page: Page) => settingsPanel(page).getByRole("group", { name: "화면에 보이는 봉", exact: true });
const timeTab = (page: Page) => settingsPanel(page).getByRole("tab", { name: "시간", exact: true });

interface RangeSnapshot {
  readonly from: number;
  readonly to: number;
  readonly lastIndex: number;
  readonly rightMargin: number;
}

async function readRange(page: Page, chartIndex = 1): Promise<RangeSnapshot | null> {
  const lastBarAttr = await chartOf(cell(page, chartIndex)).getAttribute("data-last-bar-t");
  const lastBarT = lastBarAttr ? Number(lastBarAttr) : Number.NaN;
  if (!Number.isFinite(lastBarT)) return null;
  const chartTime = toChartTime(lastBarT);
  return page.evaluate(({ index, time }) => {
    const probe = window.chartProbes?.find(
      (p) => p.chart.chartElement().closest("section")?.getAttribute("aria-label")?.startsWith(`칸 ${index}: `),
    ) ?? (index === 1 ? window.chartProbe : undefined);
    if (!probe) return null;
    const scale = probe.chart.timeScale();
    const range = scale.getVisibleLogicalRange();
    const lastIndex = scale.timeToIndex(time, false);
    if (!range || lastIndex === null) return null;
    return {
      from: range.from,
      to: range.to,
      lastIndex,
      rightMargin: range.to - lastIndex,
    };
  }, { index: chartIndex, time: chartTime });
}

async function expectRightMargin(page: Page, expected: number, chartIndex = 1): Promise<void> {
  await expect.poll(async () => {
    const snap = await readRange(page, chartIndex);
    return snap === null ? null : Math.round(snap.rightMargin * 10) / 10;
  }).toBeCloseTo(expected, 1);
}

function makeQuarterYearPage(period: "Q" | "Y", count: number): BarsPage {
  const bars: Bar[] = Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(2026, period === "Q" ? 9 - 3 * i : 0, 1));
    if (period === "Y") date.setUTCFullYear(2026 - i);
    const price = 80_000 + (count - i) * 500;
    return { t: kst(date.toISOString().slice(0, 10)), o: price - 100, h: price + 200, l: price - 200, c: price, v: 1_000 + i };
  }).reverse();
  const current = bars.pop() ?? null;
  return { symbol: "005930", venue: "combined", period, bars, current, seq: null, nextBefore: null };
}

test("일봉 차트에서 오른쪽 여백 프리셋과 직접 입력 클램핑이 즉시 반영된다", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(installChartProbe);
  await openChart(page, "/chart?symbol=005930");
  await expectRightMargin(page, 6);

  await openChartSettings(page, "시간");
  await expect(rightOffsetInput(page)).toHaveValue("6");
  await expect(rightOffsetGroup(page).getByRole("button", { name: "6", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(settingsPanel(page).getByText("마지막 봉 오른쪽에 비워 두는 폭", { exact: true })).toBeVisible();

  for (const preset of [0, 3, 6, 12, 24]) {
    await rightOffsetGroup(page).getByRole("button", { name: String(preset), exact: true }).click();
    await expect(rightOffsetInput(page)).toHaveValue(String(preset));
    await expect(rightOffsetGroup(page).getByRole("button", { name: String(preset), exact: true })).toHaveAttribute("aria-pressed", "true");
    await expectRightMargin(page, preset);
  }

  await rightOffsetInput(page).fill("150");
  await rightOffsetInput(page).press("Enter");
  await expect(rightOffsetInput(page)).toHaveValue("100");
  await expect(rightOffsetGroup(page).getByRole("button", { pressed: true })).toHaveCount(0);
  await expectRightMargin(page, 100);

  await rightOffsetInput(page).fill("-1");
  await rightOffsetInput(page).press("Enter");
  await expect(rightOffsetInput(page)).toHaveValue("0");
  await expect(rightOffsetGroup(page).getByRole("button", { name: "0", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expectRightMargin(page, 0);

  await rightOffsetInput(page).fill("");
  await rightOffsetInput(page).press("Enter");
  await expect(rightOffsetInput(page)).toHaveValue("6");
  await expect(rightOffsetGroup(page).getByRole("button", { name: "6", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expectRightMargin(page, 6);
});

test("일목균형표가 켜져 있으면 구름 바닥 30봉을 보장하고 40봉 설정 시 설정값을 적용한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings: ChartSettings = {
    ...SAVED_CHART_BASE_SETTINGS,
    visibleBars: 60,
    rightOffset: 6,
    indicators: [
      ...SAVED_CHART_BASE_SETTINGS.indicators,
      {
        id: "ichi-e2e",
        spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
        panel: "price",
        visible: true,
        style: { colors: ["ind-1", "ind-2", "up", "down", "ind-5"], width: 1 },
      },
    ],
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings }),
  });

  await page.addInitScript(installChartProbe);
  await openChart(page, "/chart");
  await expectRightMargin(page, 30);

  await openChartSettings(page, "시간");
  await expect(settingsPanel(page).getByText("일목균형표 구름이 보이게 30봉으로 늘림", { exact: true })).toBeVisible();

  await rightOffsetInput(page).fill("40");
  await rightOffsetInput(page).press("Enter");
  await expectRightMargin(page, 40);
  await expect(settingsPanel(page).getByText("마지막 봉 오른쪽에 비워 두는 폭", { exact: true })).toBeVisible();
  await expect(settingsPanel(page).getByText("일목균형표 구름이 보이게 30봉으로 늘림")).toHaveCount(0);

  await rightOffsetGroup(page).getByRole("button", { name: "6", exact: true }).click();
  await expectRightMargin(page, 30);
  await expect(settingsPanel(page).getByText("일목균형표 구름이 보이게 30봉으로 늘림", { exact: true })).toBeVisible();

  await cell(page).getByRole("button", { name: "일목균형표 9 26 52 26 설정 열기", exact: true }).click();
  await settingsPanel(page).getByRole("button", { name: "지표 숨기기", exact: true }).click();
  await settingsPanel(page).getByRole("tab", { name: "차트 설정", exact: true }).click();
  await settingsPanel(page).getByRole("tab", { name: "시간", exact: true }).click();
  await expect(settingsPanel(page).getByText("마지막 봉 오른쪽에 비워 두는 폭", { exact: true })).toBeVisible();
  await cell(page).focus();
  await page.keyboard.press("Alt+End");
  await expectRightMargin(page, 6);
});

test("분기·연봉 자동 첫 화면은 오른쪽 여백 설정과 무관하게 최대 2.5봉을 유지하고 봉 수를 고정하면 설정값을 적용한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === "Q",
    { body: makeQuarterYearPage("Q", 38) },
  );
  scenario.reply(
    (url) => url.pathname === "/api/bars" && url.searchParams.get("symbol") === "005930" && url.searchParams.get("period") === "Y",
    { body: makeQuarterYearPage("Y", 12) },
  );
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "Q",
      chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: null, rightOffset: 6 },
    }),
  });

  await page.addInitScript(installChartProbe);
  await openChart(page, "/chart");
  await expectRightMargin(page, 2.4);

  await openChartSettings(page, "시간");
  await expect(settingsPanel(page).getByText("전체 기간을 보는 중에는 최대 2.5봉", { exact: true })).toBeVisible();

  await rightOffsetGroup(page).getByRole("button", { name: "0", exact: true }).click();
  await nextChartFrame(page);
  await expectRightMargin(page, 2.4);

  await rightOffsetGroup(page).getByRole("button", { name: "24", exact: true }).click();
  await nextChartFrame(page);
  await expectRightMargin(page, 2.4);

  await barsGroup(page).getByRole("button", { name: "60", exact: true }).click();
  await expect(settingsPanel(page).getByText("마지막 봉 오른쪽에 비워 두는 폭", { exact: true })).toBeVisible();
  await expectRightMargin(page, 24);

  await closeChartSettings(page);
  await pickChartPeriod(page, "년");
  await expect(cell(page)).toHaveAttribute("aria-label", / 년$/);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expectRightMargin(page, 1.1);

  await openChartSettings(page, "시간");
  await expect(settingsPanel(page).getByText("전체 기간을 보는 중에는 최대 2.5봉", { exact: true })).toBeVisible();
  await rightOffsetGroup(page).getByRole("button", { name: "24", exact: true }).click();
  await nextChartFrame(page);
  await expectRightMargin(page, 1.1);
});

test("과거 구간을 보는 중에는 오른쪽 여백 변경이 화면을 옮기지 않고 최신 복귀 시 새 여백을 적용한다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "D",
      chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 60, rightOffset: 6 },
    }),
  });

  await page.addInitScript(installChartProbe);
  await openChart(page, "/chart");
  await expectRightMargin(page, 6);

  await openChartSettings(page, "시간");
  await nextChartFrame(page);

  await page.evaluate(() => {
    window.chartProbe.chart.timeScale().setVisibleLogicalRange({ from: 80, to: 140 });
  });
  await expect.poll(async () => (await readRange(page))?.to).toBeCloseTo(140, 1);
  const scrolledBefore = (await readRange(page))!;

  await rightOffsetGroup(page).getByRole("button", { name: "24", exact: true }).click();
  await nextChartFrame(page);
  const scrolledAfter = (await readRange(page))!;
  expect(scrolledAfter.from).toBeCloseTo(scrolledBefore.from, 1);
  expect(scrolledAfter.to).toBeCloseTo(scrolledBefore.to, 1);

  await cell(page).focus();
  await page.keyboard.press("Alt+End");
  await expectRightMargin(page, 24);
  const latestBarT = await chartOf(cell(page)).getAttribute("data-last-bar-t");

  await cell(page).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("[data-jump-chip]").first()).toBeVisible();
  await expect.poll(() => chartOf(cell(page)).getAttribute("data-last-bar-t")).not.toBe(latestBarT);
  const jumpBefore = (await readRange(page))!;

  await rightOffsetGroup(page).getByRole("button", { name: "12", exact: true }).click();
  await nextChartFrame(page);
  const jumpAfter = (await readRange(page))!;
  expect(jumpAfter.from).toBeCloseTo(jumpBefore.from, 1);
  expect(jumpAfter.to).toBeCloseTo(jumpBefore.to, 1);

  await cell(page).focus();
  await page.keyboard.press("Alt+End");
  await expect(page.locator("[data-jump-chip]")).toHaveCount(0);
  await expect.poll(() => chartOf(cell(page)).getAttribute("data-last-bar-t")).toBe(latestBarT);
  await expectRightMargin(page, 12);
});

test("오른쪽 여백은 주기 프로필별 분리·새로고침 복원·모두 적용·기본값 복원·탭 변경 표시에 반영된다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const c1: LayoutWindow = {
    id: "cell-0",
    link: null,
    kind: "chart",
    symbol: "005930",
    venue: "combined",
    period: "D",
    chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 60, rightOffset: 6 },
  };
  const c2: LayoutWindow = {
    id: "cell-1",
    link: null,
    kind: "chart",
    symbol: "000660",
    venue: "combined",
    period: "D",
    chartSettings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 60, rightOffset: 6 },
  };
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: [c1, c2],
    placement: {
      v: 1,
      dock: {
        root: {
          kind: "split",
          dir: "row",
          ratio: 0.5,
          first: { kind: "group", id: "g1", tabs: ["cell-0"], active: "cell-0" },
          second: { kind: "group", id: "g2", tabs: ["cell-1"], active: "cell-1" },
        },
        floats: [],
      },
      canvas: null,
    },
  });

  await page.addInitScript(installChartProbe);
  await openChart(page, "/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expectRightMargin(page, 6, 1);
  await expectRightMargin(page, 6, 2);

  await cell(page, 1).click();
  await openChartSettings(page, "시간");
  await rightOffsetGroup(page).getByRole("button", { name: "24", exact: true }).click();
  await expect(timeTab(page)).toHaveAttribute("data-modified", "true");
  await expectRightMargin(page, 24, 1);
  await expectRightMargin(page, 6, 2);

  await saveLayout(page);
  await pollSaved(() => saved(scenario).rightOffset).toBe(24);
  expect(savedById(scenario, "cell-1").rightOffset).toBe(6);

  await closeChartSettings(page);
  await reloadChart(page);
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  await expectRightMargin(page, 24, 1);
  await expectRightMargin(page, 6, 2);

  await cell(page, 1).click();
  await pickChartPeriod(page, "주");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 주$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expectRightMargin(page, 6, 1);

  await openChartSettings(page, "시간");
  await rightOffsetGroup(page).getByRole("button", { name: "12", exact: true }).click();
  await expectRightMargin(page, 12, 1);
  await closeChartSettings(page);

  await pickChartPeriod(page, "일");
  await expect(cell(page, 1)).toHaveAttribute("aria-label", / 일$/);
  await expect(cell(page, 1)).toHaveAttribute("aria-busy", "false");
  await expectRightMargin(page, 24, 1);

  await openChartSettings(page, "시간");
  await settingsPanel(page).getByRole("button", { name: "일봉에 모두 적용", exact: true }).click();
  await expectRightMargin(page, 24, 2);
  await expect(timeTab(page)).not.toHaveAttribute("data-modified", "true");
  await pollSaved(() => parseChartPeriodTemplates(scenario.documents.uiState().chartPeriodTemplates).templates.D?.rightOffset).toBe(24);

  await rightOffsetGroup(page).getByRole("button", { name: "0", exact: true }).click();
  await expect(timeTab(page)).toHaveAttribute("data-modified", "true");
  await expectRightMargin(page, 0, 1);

  await settingsPanel(page).getByRole("button", { name: "기본값 복원", exact: true }).click();
  await expectRightMargin(page, 24, 1);
  await expect(rightOffsetInput(page)).toHaveValue("24");
  await expect(timeTab(page)).not.toHaveAttribute("data-modified", "true");
});
