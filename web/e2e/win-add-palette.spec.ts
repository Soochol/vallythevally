import type { Page } from "@playwright/test";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test } from "./harness";

test.use({ clockStart: "20261109100000" });

const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const addButton = (page: Page) => page.getByRole("button", { name: "이 묶음에 창 더하기" }).first();
const palette = (page: Page) => page.getByRole("menu", { name: "창 더하기", exact: true });

async function openGroupPalette(page: Page) {
  await page.locator(".tabbed-head-line").first().hover();
  await addButton(page).click();
  await expect(palette(page)).toBeVisible();
}

const filterInput = (page: Page) => palette(page).getByRole("textbox", { name: "창 종류 찾기" });
const kindItem = (page: Page, name: string) => palette(page).getByRole("menuitem", { name: new RegExp(`^${name}( |$)`) });

test.beforeEach(async ({ page, scenario }) => {
  const uiState = scenario.documents.uiState();
  scenario.documents.saveUiState({ ...uiState, placementMode: "dock", revision: uiState.revision + 1 });
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("도킹 묶음 + 창 더하기 팔레트에도 화살표 표시와 연동 그룹 안내가 없다", async ({ page }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await openGroupPalette(page);
  const groupMenu = palette(page);
  await expect(groupMenu).toBeVisible();
  await expect(groupMenu.locator(".window-palette-link")).toHaveCount(0);
  await expect(groupMenu).not.toContainText("↙");
  await expect(groupMenu).not.toContainText("↗");
  await expect(groupMenu).not.toContainText("연동 그룹");
  await expect(groupMenu).not.toContainText("종목을 따름");
  await expect(groupMenu).not.toContainText("종목을 보냄");
  await expect(groupMenu).toContainText("누른 채 고르면 열어 둠");
  await page.keyboard.press("Escape");
  await expect(groupMenu).toBeHidden();
});

test("팔레트 검색은 이름과 초성으로 종류를 좁히고 Enter로 첫 항목을 더하며 없는 검색어는 안내를 보인다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await openGroupPalette(page);
  await filterInput(page).fill("ㅎㄱㅈㅁ");
  await expect(palette(page).getByRole("menuitem")).toHaveCount(1);
  await expect(kindItem(page, "호가주문")).toBeVisible();

  await filterInput(page).fill("없는창종류");
  await expect(palette(page).getByRole("menuitem")).toHaveCount(0);
  await expect(palette(page)).toContainText("없는창종류");

  await filterInput(page).fill("ㅊㄱ");
  await expect(kindItem(page, "체결")).toBeVisible();
  await page.keyboard.press("Enter");

  await expect(palette(page)).toBeHidden();
  await expect(page.getByRole("tab", { name: "체결" })).toBeVisible();
  await page.keyboard.press("Control+s");
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.filter((w) => w.kind === "trades").length).toBe(1);
});

test("팔레트에서 아래·좌우·위 화살표로 두 열 목록을 오가고 맨 위에서 입력란으로 돌아간다", async ({ page }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await openGroupPalette(page);
  await expect(filterInput(page)).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "차트")).toBeFocused();

  await page.keyboard.press("ArrowRight");
  await expect(kindItem(page, "유사 패턴")).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(kindItem(page, "차트")).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "지수 당일")).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "10호가")).toBeFocused();

  await page.keyboard.press("ArrowRight");
  await expect(kindItem(page, "호가주문")).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(kindItem(page, "10호가")).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(kindItem(page, "지수 당일")).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(kindItem(page, "차트")).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(filterInput(page)).toBeFocused();
});

test("낮은 화면에서도 팔레트가 상단 막대를 덮지 않고 차트 8개 한도 사유가 겹침 없이 보인다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const chartBase = base.windows.find((w) => w.kind === "chart")!;
  const extraCharts = Array.from({ length: 7 }, (_, i) => ({ ...chartBase, id: `cell-${i + 1}` }));
  const extraTrades = Array.from({ length: 10 }, (_, i) => ({ id: `trades-${i}`, kind: "trades" as const, link: null }));
  scenario.documents.saveLayout({
    ...base,
    windows: [...base.windows, ...extraCharts, ...extraTrades],
    placement: {},
    revision: base.revision + 1,
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-density", "normal");
  });

  await openGroupPalette(page);
  const menu = palette(page);
  await expect(menu).toBeVisible();

  const barBox = (await topbar(page).boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 1);

  const tradesRow = kindItem(page, "체결");
  await expect(tradesRow.locator("[data-menu-label]")).toBeVisible();
  await expect(tradesRow.locator(".window-palette-link")).toHaveCount(0);
  await expect(menu.locator("[data-menu-hint]")).toHaveCount(0);

  const chartTile = kindItem(page, "차트");
  await expect(chartTile).toBeDisabled();
  const chartReason = chartTile.locator(".ui-menu-reason");
  await expect(chartReason).toContainText("차트 창은 8개까지 둘 수 있습니다");
  const reasonBox = (await chartReason.boundingBox())!;
  expect(reasonBox.width).toBeGreaterThan(20);
  expect(reasonBox.height).toBeGreaterThan(10);

  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1024, height: 640 });
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-density", "compact");
  });
  await openGroupPalette(page);
  await expect(menu).toBeVisible();
  const compactBarBox = (await topbar(page).boundingBox())!;
  const compactMenuBox = (await menu.boundingBox())!;
  expect(compactMenuBox.y).toBeGreaterThanOrEqual(compactBarBox.y + compactBarBox.height - 1);
});
