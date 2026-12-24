import type { Page } from "@playwright/test";
import type { ChartSettings } from "../src/chart/settings";
import { PALETTE_HEX } from "../src/lib/colors";
import { installChartProbe } from "./chart-probe";
import { openChartSettings } from "./chart-settings-menu";
import { DEFAULT_LAYOUT_ID, expect, firstChart, openChart, pollSaved, reloadChart, test, type Scenario } from "./harness";

const saved = (scenario: Scenario) =>
  (firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID)).chartSettings as ChartSettings).priceLine;

const paintedLine = (page: Page) =>
  page.evaluate(() => {
    const { chart, main } = window.chartProbe;
    const last = main.dataByIndex(Number.MAX_SAFE_INTEGER, -1);
    if (last === null || !("close" in last)) return null;
    const y = main.priceToCoordinate(last.close);
    const pane = chart.panes()[0]?.getHTMLElement()?.querySelectorAll("td")[1];
    if (y === null || !pane) return null;
    const colors: string[] = [];
    for (const canvas of pane.querySelectorAll("canvas")) {
      const ratio = canvas.height / canvas.clientHeight;
      const context = canvas.getContext("2d");
      if (!context) continue;
      const { data } = context.getImageData(0, Math.round((y - 2) * ratio), Math.round(60 * ratio), Math.round(5 * ratio));
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 255) colors.push(`#${[data[i]!, data[i + 1]!, data[i + 2]!].map((v) => v.toString(16).padStart(2, "0")).join("")}`.toUpperCase());
      }
    }
    return colors;
  });

test("현재가 선은 고른 색으로 그려지고, 끄면 사라지며, 새로고침해도 그대로다", async ({ page, scenario }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(installChartProbe);
  await openChart(page, "/chart");
  const panel = await openChartSettings(page, "봉 · 선");
  const yellow = PALETTE_HEX.dark["pal-yellow-base"];
  await expect.poll(() => paintedLine(page)).not.toBeNull();
  expect(await paintedLine(page)).not.toContain(yellow);

  await panel.getByRole("button", { name: "현재가 선 색" }).click();
  await page.getByRole("dialog", { name: "현재가 선 색" }).getByRole("button", { name: /^노랑 / }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => paintedLine(page)).toContain(yellow);

  await page.keyboard.press("Control+s");
  await pollSaved(() => saved(scenario)).toEqual({ on: true, color: "pal-yellow-base", width: 1, dash: "solid" });
  await reloadChart(page);
  await expect.poll(() => paintedLine(page)).toContain(yellow);

  await (await openChartSettings(page, "봉 · 선")).getByRole("switch", { name: "현재가 선" }).click();
  await expect.poll(() => paintedLine(page)).not.toContain(yellow);
});
