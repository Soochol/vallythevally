import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { cell, expect, type Scenario, test } from "./harness";
import { overlapCount, runCommand } from "./fixtures/layout-commands";
import { dragHeadTo } from "./window-grab";
import { layoutTrigger } from "./workspace-overview";

test.use({ clockStart: "20261109100000", actionTimeout: 10_000 });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 40 };
const frame = (page: Page, id: string) => page.locator(`[data-canvas-window="${id}"]`);
const head = (page: Page, id: string) => page.locator(`[data-window-header="${id}"]`);
const chartWindow = (id: string): LayoutWindow => ({ id, kind: "chart", link: null, symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS });

function seed(scenario: Scenario) {
  const base = scenario.documents.layout();
  scenario.documents.saveLayout({ ...base, windows: ["cell-0", "cell-1", "cell-2"].map(chartWindow), placement: {}, revision: base.revision + 1 });
}

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("요소가 보이지 않습니다");
  return rect;
}

test("창이 겹쳐 가려지면 차트 단추가 가려진 수를 말하고 가지런히 놓기로 모두 드러난다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/chart");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await expect(layoutTrigger(page)).toHaveAccessibleDescription(/^열린 창 3(?!, 가려진)/);
  const target = await box(frame(page, "cell-0"));
  await dragHeadTo(page, head(page, "cell-1"), { x: target.x + 80, y: target.y + 20 });
  await dragHeadTo(page, head(page, "cell-2"), { x: target.x + 80, y: target.y + 20 });
  await expect(layoutTrigger(page)).toHaveAccessibleDescription(/가려진 창 \d+/);
  await expect.poll(() => overlapCount(page)).toBeGreaterThan(0);
  await runCommand(page, "가지런히 놓기");
  await expect.poll(() => overlapCount(page)).toBe(0);
  await expect(layoutTrigger(page)).toHaveAccessibleDescription(/^열린 창 3(?!, 가려진)/);
});
