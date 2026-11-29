import type { Page } from "@playwright/test";
import { installChartProbe } from "./chart-probe";
import { chartPoint, drawings, mirror, open } from "./drawing-probe";
import { cell, expect, pollSaved, test } from "./harness";
import { addInput, closeAdd, kindOption, openAdd, switchOn } from "./indicator-ui";

const paneCount = (page: Page) => page.evaluate(() => window.chartProbe.chart.panes().length);

async function paneHasVLinePixels(page: Page, paneIndex: number, cssX: number): Promise<boolean> {
  return page.evaluate(({ paneIndex, cssX }) => {
    const pane = window.chartProbe.chart.panes()[paneIndex];
    const row = pane?.getHTMLElement();
    if (!pane || !row) return false;
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--draw").trim();
    const hex = raw.startsWith("#") ? raw.slice(1) : "";
    if (hex.length !== 6) return false;
    const target = [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
    const plotWidth = window.chartProbe.chart.timeScale().width();
    const canvases = [...row.querySelectorAll("canvas")].filter((canvas) => {
      const rect = canvas.getBoundingClientRect();
      return Math.abs(rect.width - plotWidth) <= 4 && rect.height >= 20;
    });
    for (const canvas of canvases) {
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const scaleX = canvas.width / rect.width;
      const centerX = Math.round(cssX * scaleX);
      const startX = Math.max(0, centerX - 2);
      const width = Math.min(canvas.width - startX, 5);
      if (width <= 0) continue;
      const startY = Math.floor(canvas.height * 0.1);
      const height = Math.max(1, Math.floor(canvas.height * 0.8));
      const data = ctx.getImageData(startX, startY, width, height).data;
      let matchingRows = 0;
      for (let y = 0; y < height; y++) {
        let rowMatched = false;
        for (let x = 0; x < width; x++) {
          const offset = (y * width + x) * 4;
          const r = data[offset]!;
          const g = data[offset + 1]!;
          const b = data[offset + 2]!;
          const a = data[offset + 3]!;
          if (a >= 120 && Math.abs(r - target[0]!) <= 35 && Math.abs(g - target[1]!) <= 35 && Math.abs(b - target[2]!) <= 35) {
            rowMatched = true;
            break;
          }
        }
        if (rowMatched) matchingRows++;
      }
      if (matchingRows >= Math.max(8, Math.floor(height * 0.5))) return true;
    }
    return false;
  }, { paneIndex, cssX });
}

test("수직선은 RSI를 더하고 지운 뒤에도 아래 패널에 남는다", async ({ page, scenario }) => {
  await page.addInitScript(installChartProbe);
  await open(page);
  await expect.poll(() => paneCount(page)).toBe(2);

  await cell(page).focus();
  await page.keyboard.press("Shift+V");
  const at = await chartPoint(page, 0.55, 0.25);
  await page.mouse.click(at.x, at.y);
  await pollSaved(async () => (await drawings(scenario)).length).toBe(1);

  await expect.poll(async () => (await mirror(page))[0]?.points[0]?.x ?? null).not.toBeNull();
  const vlineX = (await mirror(page))[0]!.points[0]!.x;
  await expect.poll(() => paneHasVLinePixels(page, 1, vlineX)).toBe(true);

  await switchOn(page, "RSI");
  await closeAdd(page);
  await expect.poll(() => paneCount(page)).toBe(3);

  await expect.poll(() => paneHasVLinePixels(page, 1, vlineX)).toBe(true);
  await expect.poll(() => paneHasVLinePixels(page, 2, vlineX)).toBe(true);

  await openAdd(page);
  await addInput(page).fill("RSI");
  await kindOption(page, "RSI").click();
  await expect(kindOption(page, "RSI")).toHaveAttribute("aria-selected", "false");
  await closeAdd(page);
  await expect.poll(() => paneCount(page)).toBe(2);

  await expect.poll(() => paneHasVLinePixels(page, 1, vlineX)).toBe(true);
});
