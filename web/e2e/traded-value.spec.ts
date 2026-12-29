import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { parseChartSettings } from "../src/chart/settings";
import { installChartProbe } from "./chart-probe";
import { type Scenario, cell, DEFAULT_LAYOUT_ID, expect, test, firstChart, withFirstChart, pollSaved } from "./harness";
import { closeAdd, closeGear, detailRegion, openSettingsFromLegend, switchOn } from "./indicator-ui";

const VOLUME = { id: "volume", spec: { kind: "volume", maPeriod: 20 }, panel: "p-volume", visible: true, style: { colors: ["ind-1"], width: 1 } };

const saved = (scenario: Scenario) => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings);
const savedTraded = (scenario: Scenario) => saved(scenario).indicators.find((i) => i.spec.kind === "tradedValue");
const row = (page: Page, name: string) => cell(page).locator("[data-indicator-row]", { hasText: name });
const popover = (page: Page) => detailRegion(page, "거래대금 설정");
const paneCount = (page: Page) => page.evaluate(() => window.chartProbe.chart.panes().length);

function histograms(page: Page) {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const { chart, main } = window.chartProbe;
    return chart.panes().flatMap((pane, index) => pane.getSeries().filter((series) => series.seriesType() === "Histogram").map((series) => {
      const data = series.data() as readonly { time: unknown; value?: number; color?: string }[];
      const at = data.length - 1;
      const candle = main.dataByIndex(at) as { close?: number } | null;
      return {
        pane: index,
        count: data.length,
        last: data[at]?.value ?? null,
        lastClose: candle?.close ?? null,
        colors: data.map((d) => d.color?.replace(/,\s*[\d.]+\)$/, ")")),
        alphas: [...new Set(data.map((d) => Number(/,\s*([\d.]+)\)$/.exec(d.color ?? "")?.[1])))],
        lines: pane.getSeries().filter((other) => other.seriesType() === "Custom").map((other) => other.data().filter((d) => "value" in d).length).filter((count) => count > 0),
        scaleMargins: series.priceScale().options().scaleMargins,
      };
    }));
  });
}

const traded = async (page: Page) => (await histograms(page))[1] ?? null;
const tradedOnPrice = async (page: Page) => (await histograms(page)).find((bars) => bars.pane === 0) ?? null;

async function open(page: Page, scenario: Scenario, indicators: object[], panels: object[]) {
  const layout: Layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = { v: 2, style: "candle", scale: "normal", compare: [], indicators, panels };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
  await page.addInitScript(installChartProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => histograms(page).then((shown) => shown[0]?.count ?? 0)).toBeGreaterThan(0);
}

async function openTradedPopover(page: Page) {
  await openSettingsFromLegend(page, row(page, "거래대금").getByRole("button", { name: /설정 열기/ }));
  await expect(popover(page)).toBeVisible();
}

test("지표 찾기에서 거래대금을 넣으면 거래량과 나란한 패널에 봉 색 막대와 20봉 평균을 그리고 저장한다", async ({ page, scenario }, testInfo) => {
  await open(page, scenario, [VOLUME], [{ id: "p-volume", stretch: 0.25 }]);
  expect(await paneCount(page)).toBe(2);

  await switchOn(page, "거래대금");
  await closeAdd(page);
  await expect.poll(() => paneCount(page)).toBe(3);
  await expect.poll(() => traded(page).then((bars) => bars?.lines.length)).toBe(1);

  const [volume, amount] = await histograms(page);
  expect([volume!.pane, amount!.pane]).toEqual([1, 2]);
  expect(amount!.count).toBe(volume!.count);
  expect(amount!.colors).toEqual(volume!.colors);
  expect(new Set(amount!.colors).size).toBe(2);
  expect(amount!.lines).toEqual([amount!.count - 19]);
  expect(amount!.last).toBeCloseTo(volume!.last! * volume!.lastClose!, 0);
  await expect(row(page, "거래대금")).toContainText(/[억조]/);
  await expect(row(page, "거래량")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("volume-and-traded-value.png") });

  await page.keyboard.press("Control+s");
  await pollSaved(() => savedTraded(scenario)?.spec).toEqual({ kind: "tradedValue", maPeriod: 20 });
});

test("거래대금의 평균·기간·불투명도·겹치기·겹치기 높이는 새로고침 뒤에도 남는다", async ({ page, scenario }) => {
  const TRADED = { id: "traded", spec: { kind: "tradedValue", maPeriod: 20 }, panel: "p-traded", visible: true, style: { colors: ["ind-2"], width: 1 } };
  await open(page, scenario, [VOLUME, TRADED], [{ id: "p-volume", stretch: 0.25 }, { id: "p-traded", stretch: 0.25 }]);
  await expect.poll(() => traded(page).then((bars) => bars?.lines.length)).toBe(1);
  await openTradedPopover(page);

  const average = popover(page).getByRole("switch", { name: "이동평균 함께 그리기", exact: true });
  await average.click();
  await expect.poll(() => traded(page).then((bars) => bars?.lines)).toEqual([]);
  await average.click();
  await popover(page).getByRole("textbox", { name: /^이동평균/ }).fill("5");
  await expect.poll(() => traded(page).then((bars) => bars && bars.lines[0] === bars.count - 4)).toBe(true);

  await popover(page).getByRole("slider", { name: "막대 불투명도", exact: true }).fill("80");
  await expect.poll(() => traded(page).then((bars) => bars?.alphas)).toEqual([0.8]);

  await popover(page).getByRole("switch", { name: "가격 패널에 겹치기", exact: true }).click();
  await expect(popover(page).getByText("거래대금을 봉 아래쪽에 겹쳐 그립니다. 끄면 별도 패널", { exact: true })).toBeVisible();
  await expect.poll(() => paneCount(page)).toBe(2);
  await popover(page).getByRole("slider", { name: "겹치기 높이", exact: true }).fill("40");
  await expect.poll(() => tradedOnPrice(page).then((bars) => bars?.scaleMargins)).toEqual({ top: 0.6, bottom: 0 });

  await popover(page).getByRole("slider", { name: "겹치기 높이", exact: true }).blur();
  await page.keyboard.press("Control+s");
  await pollSaved(() => savedTraded(scenario)).toMatchObject({ spec: { kind: "tradedValue", maPeriod: 5 }, panel: "price", style: { barOpacity: 0.8, overlayHeight: 0.4 } });
  await closeGear(page);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => tradedOnPrice(page).then((bars) => bars && { alphas: bars.alphas, scaleMargins: bars.scaleMargins })).toEqual({ alphas: [0.8], scaleMargins: { top: 0.6, bottom: 0 } });
  await expect.poll(() => tradedOnPrice(page).then((bars) => bars && bars.lines[0] === bars.count - 4)).toBe(true);
  expect(await paneCount(page)).toBe(2);
  await expect(row(page, "거래대금")).toHaveCount(1);
});
