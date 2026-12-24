import type { Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import type { DockNode } from "../src/layout/placement";
import { chartHead } from "./chart-head";
import { canvasWindow, cell, chartPeriods, DEFAULT_LAYOUT_ID, expect, firstChart, type Scenario, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const gapAfterArrayButton = async (page: Page): Promise<{ x: number; y: number }> => {
  const button = (await canvasWindow(page, "watchlist").getByTestId("watch-array-btn").boundingBox())!;
  return { x: button.x + button.width + 4, y: button.y + button.height / 2 };
};

function seedWatchlist(scenario: Scenario): void {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "main", name: "기본", symbols: ["005930", "000660"], groups: [] }] });
}

function seedCanvas(scenario: Scenario): void {
  seedWatchlist(scenario);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const windows: LayoutWindow[] = [
    { ...firstChart(layout), id: "cell-0" },
    { id: "watchlist", link: null, kind: "watchlist" },
  ];
  const rects = { "cell-0": { x: 0, y: 0, w: 0.5, h: 0.6 }, watchlist: { x: 0.3, y: 0.1, w: 0.4, h: 0.6 } };
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: null, canvas: { rects, order: ["watchlist", "cell-0"] } }, revision: layout.revision + 1 });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "canvas" });
}

function seedTwoDockedCharts(scenario: Scenario): void {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chart = firstChart(layout);
  const windows: LayoutWindow[] = [{ ...chart, id: "cell-0", link: null }, { ...chart, id: "cell-1", link: null, symbol: "000660" }];
  const leaf = (id: string, tab: string) => ({ kind: "group", id, tabs: [tab], active: tab }) as DockNode;
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), placementMode: "dock" });
  const root = { kind: "split", dir: "row", ratio: 0.5, first: leaf("g0", "cell-0"), second: leaf("g1", "cell-1") } as DockNode;
  scenario.documents.saveLayout({ ...layout, windows, placement: { v: 1, dock: { root, floats: [] }, canvas: null }, revision: layout.revision + 1 });
}

test("본문이 머리에 넣은 도구 사이 빈 곳을 끌면 창이 앞으로 나오며 움직인다", async ({ page, scenario }) => {
  seedCanvas(scenario);
  await page.goto("/chart");
  const frame = canvasWindow(page, "watchlist");
  await expect(frame.getByTestId("watch-array-btn")).toBeVisible();
  const before = (await frame.boundingBox())!;
  const from = await gapAfterArrayButton(page);

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 40, { steps: 8 });
  await page.mouse.up();

  await expect.poll(async () => (await frame.boundingBox())!.x).toBeGreaterThan(before.x + 40);
  await expect(frame).toHaveAttribute("data-active-window", "");
});

test("도킹한 차트의 머리 글자를 누르면 그 차트가 고른 칸이 된다", async ({ page, scenario }) => {
  seedTwoDockedCharts(scenario);
  await page.goto("/chart");
  await expect(cell(page, 2)).toHaveAttribute("aria-busy", "false");
  const second = page.locator('[data-dock-window="cell-1"]');
  await expect(second).not.toHaveAttribute("data-active-cell");

  const price = (await chartHead(page, 2).locator("[data-price-row]").boundingBox())!;
  await page.mouse.click(price.x + 8, price.y + price.height / 2);

  await expect(second).toHaveAttribute("data-active-cell", "");
  await expect(page.locator('[data-dock-window="cell-0"]')).not.toHaveAttribute("data-active-cell");
});

test("키보드로 머리 단추에 가도 초점 테두리가 없다", async ({ page }) => {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const period = chartPeriods(page).getByRole("button", { name: "주", exact: true });
  await expect(period).toHaveCSS("box-shadow", "none");
  await period.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(period).toBeFocused();
  await expect(period).toHaveCSS("outline-style", "none");
  await expect(period).toHaveCSS("box-shadow", "none");
});
