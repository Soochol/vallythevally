import type { Page } from "@playwright/test";
import { expect, test } from "./harness";

const OTHER_PAGES = ["/", "/chart", "/etf", "/journal", "/board"] as const;
const TOOLS = [".shell-search-key", ".shell-search-label", ".topbar-clock-time", ".topbar-clock-date", ".shell-alert-slot", ".acct-menu-anchor"] as const;

async function toolPlaces(page: Page, path: string) {
  await page.goto(path);
  const bar = page.locator(".desktop-topbar");
  for (const tool of [".shell-search-label", ".topbar-clock-date", ".acct-menu-anchor"]) await expect(bar.locator(tool)).toBeVisible();
  return bar.evaluate((node, tools) => tools.map((tool) => {
    const box = node.querySelector(tool)!.getBoundingClientRect();
    return { tool, left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top) };
  }), TOOLS);
}

for (const width of [800, 1024, 1440] as const) {
  test(`${width}px에서 종목 찾기·시계·계정이 어느 페이지에서나 히트맵과 같은 자리에 있다`, async ({ page, scenario }) => {
    await page.clock.setFixedTime(scenario.now);
    await page.setViewportSize({ width, height: 900 });
    const heatmap = await toolPlaces(page, "/heatmap");
    for (const path of OTHER_PAGES) expect(await toolPlaces(page, path), path).toEqual(heatmap);
  });
}
