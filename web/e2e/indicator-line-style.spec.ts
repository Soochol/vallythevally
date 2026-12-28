import { parseChartSettings, SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { installFrameProbe } from "./frame-probe";
import { cell, DEFAULT_LAYOUT_ID, expect, firstChart, pollSaved, test, withFirstChart } from "./harness";
import { openLineStyle } from "./indicator-line-style";
import { detailRegion, openSettingsFromLegend } from "./indicator-ui";

const BOLLINGER = { id: "b1", spec: { kind: "bollinger", period: 20, k: 2 }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } };

test("볼린저 밴드의 선을 하나씩 끄고 굵기와 모양을 바꾸며, 가리키는 동안은 차트에만 보이고 새로고침 뒤에도 남는다", async ({ page, scenario }, info) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings: { ...SAVED_CHART_BASE_SETTINGS, indicators: [BOLLINGER], panels: [] } }),
  });
  await page.addInitScript(installFrameProbe);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const lines = () => page.evaluate(() => window.frameProbe.snapshot().filter((series) => series.type === "Custom" && series.data.length > 0).map((series) => [series.visible, series.style.width]));
  const values = page.locator('[data-indicator-row="b1"] [data-indicator-values] > span');
  const savedLines = () => parseChartSettings(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings).indicators[0]?.style.lines;
  await expect.poll(lines).toEqual([[true, 1], [true, 1], [true, 1]]);

  await openSettingsFromLegend(page, "b1");
  const card = detailRegion(page, /볼린저 밴드.*설정/);
  await card.getByRole("switch", { name: "중심", exact: true }).click();
  await expect.poll(lines).toEqual([[true, 1], [false, 1], [true, 1]]);
  await expect(values).toHaveCount(2);

  const upper = await openLineStyle(page, card, "상단");
  await upper.getByRole("button", { name: "4px", exact: true }).hover();
  await expect.poll(lines).toEqual([[true, 4], [false, 1], [true, 1]]);
  expect(savedLines()).toBeUndefined();
  await upper.getByRole("button", { name: "점선", exact: true }).click();
  await upper.getByRole("button", { name: "3px", exact: true }).click();
  await expect.poll(lines).toEqual([[true, 3], [false, 1], [true, 1]]);
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: info.outputPath("bollinger-line-style.png") });
  await page.keyboard.press("Escape");
  await expect(upper).toBeHidden();

  await card.getByRole("switch", { name: "하단", exact: true }).click();
  await expect(card.getByRole("switch", { name: "상단", exact: true })).toBeDisabled();

  await page.keyboard.press("Control+s");
  await pollSaved(savedLines).toEqual({ upper: { dash: "dotted", width: 3 }, middle: { hidden: true }, lower: { hidden: true } });
  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect.poll(lines).toEqual([[true, 3], [false, 1], [false, 1]]);
});
