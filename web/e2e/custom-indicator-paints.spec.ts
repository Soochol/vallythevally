import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { CustomIndicator } from "../src/api/generated/CustomIndicator";
import { installChartProbe } from "./chart-probe";
import { choose, painted } from "./custom-indicator-colors";
import { cell, DEFAULT_LAYOUT_ID, expect, openChart, test, withFirstChart, type Scenario } from "./harness";
import { openGearDetail } from "./indicator-ui";
import { useLook } from "./ui-audit-data";

const EVIDENCE_DIR = path.resolve("../target/e2e-evidence");
const BACKGROUND_OPACITY = 0.16;
const SOURCE = `average = sma(close, 20)
background(close > average, "평균 위")
bar_color(volume > sma(volume, 20), "거래 많음")
number(cross_up(close, average), close, "돌파가")
plot(average, "평균")`;
const PAINTS: CustomIndicator = { id: "paints", name: "칠하기", source: SOURCE, look: { place: null, plots: [] }, revision: 1, updatedAt: 1 };

function openWith(scenario: Scenario): void {
  scenario.reply("/api/setup/custom-indicators", { body: [PAINTS] });
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2, style: "candle", scale: "normal", compare: [], panels: [],
    indicators: [{ id: "c1", spec: { kind: "custom", indicatorId: PAINTS.id, params: {} }, panel: "price", visible: true, style: { colors: [], width: 2, plots: {} } }],
  };
  scenario.documents.saveLayout({ ...layout, revision: layout.revision + 1, placement: {}, windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings }) });
}

for (const theme of ["light", "dark"] as const) {
  test(`배경색·봉 색·숫자는 설정에서 고른 색으로 그려지고 숨기면 사라진다 (${theme})`, async ({ page, scenario }) => {
    await page.addInitScript(installChartProbe);
    await useLook(page, `editorial-${theme}`);
    openWith(scenario);
    await openChart(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(cell(page).locator('[data-indicator-row="c1"]')).toContainText(/평균 [\d,]+/);
    await mkdir(EVIDENCE_DIR, { recursive: true });
    await cell(page).screenshot({ path: path.join(EVIDENCE_DIR, `custom-indicator-paints-${theme}.png`) });

    const detail = await openGearDetail(page, "칠하기");
    const background = await choose(detail, "배경 평균 위", null, "평균 위 색", /^청록 #/);
    await expect.poll(() => painted(page, background, BACKGROUND_OPACITY)).toBeGreaterThan(1_000);
    const bars = await choose(detail, "봉 색 거래 많음", null, "거래 많음 색", /^보라 #/);
    await expect.poll(() => painted(page, bars, 1)).toBeGreaterThan(50);
    const numbers = await choose(detail, "숫자 돌파가", "한 가지 색 고르기", "돌파가 색", /^분홍 #/);
    await expect.poll(() => painted(page, numbers, 1)).toBeGreaterThan(5);
    await cell(page).screenshot({ path: path.join(EVIDENCE_DIR, `custom-indicator-paints-chosen-${theme}.png`) });

    for (const [label, color, opacity] of [["평균 위", background, BACKGROUND_OPACITY], ["거래 많음", bars, 1], ["돌파가", numbers, 1]] as const) {
      await detail.getByRole("group", { name: `${label} 보기` }).getByRole("button", { name: "숨김" }).click();
      await expect.poll(() => painted(page, color, opacity)).toBeLessThan(5);
    }
  });
}
