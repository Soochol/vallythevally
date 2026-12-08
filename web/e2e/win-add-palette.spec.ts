import type { Page } from "@playwright/test";
import { CREATABLE_WINDOW_KINDS } from "../src/layout/kinds";
import { cell, DEFAULT_LAYOUT_ID, expect, pollSaved, test, windowHeader } from "./harness";

test.use({ clockStart: "20261109100000" });

const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const addButton = (page: Page) => topbar(page).getByRole("button", { name: "창 더하기", exact: true });
const palette = (page: Page) => page.getByRole("menu", { name: "창 더하기", exact: true });
const filterInput = (page: Page) => palette(page).getByRole("textbox", { name: "창 종류 찾기" });
const kindItem = (page: Page, name: string) => palette(page).getByRole("menuitem", { name: new RegExp(`^${name}`) });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("창 더하기 팔레트는 4개 묶음 두 열 목록·연동 표시·꼬리 범례를 보이고 1280px 미만에서 트리거 글자를 숨긴다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect(addButton(page)).toHaveText("창");
  await addButton(page).click();

  const menu = palette(page);
  await expect(menu).toBeVisible();
  await expect(filterInput(page)).toBeFocused();
  await expect(menu.getByRole("menuitem")).toHaveCount(CREATABLE_WINDOW_KINDS.filter((kind) => kind !== "portfolio").length);

  for (const label of ["차트·분석", "호가·체결", "수급", "종목 찾기"]) {
    await expect(menu.getByRole("group", { name: label })).toBeVisible();
  }

  const chartBox = await kindItem(page, "차트").boundingBox();
  const indicatorBox = await kindItem(page, "지표").boundingBox();
  const similarBox = await kindItem(page, "유사 패턴").boundingBox();
  expect(chartBox).not.toBeNull();
  expect(indicatorBox).not.toBeNull();
  expect(similarBox).not.toBeNull();
  expect(indicatorBox!.x).toBeGreaterThan(chartBox!.x + chartBox!.width / 2);
  expect(Math.abs(indicatorBox!.y - chartBox!.y)).toBeLessThan(4);
  expect(Math.abs(similarBox!.x - chartBox!.x)).toBeLessThan(4);
  expect(similarBox!.y).toBeGreaterThan(chartBox!.y + chartBox!.height / 2);
  await expect(menu.locator("[data-menu-hint]")).toHaveCount(0);
  expect((await menu.boundingBox())!.height).toBeLessThan(560);
  const clipped = await menu.locator("[data-menu-label]").evaluateAll((labels) => labels.filter((label) => label.scrollWidth > label.clientWidth).map((label) => label.textContent));
  expect(clipped).toEqual([]);

  await expect(kindItem(page, "차트")).toContainText("↙");
  await expect(kindItem(page, "관심종목")).toContainText("↗");
  await expect(menu).toContainText("종목을 따름");
  await expect(menu).toContainText("종목을 보냄");
  await expect(menu).toContainText("누른 채 고르면 열어 둠");

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(addButton(page)).toBeFocused();

  await page.setViewportSize({ width: 1180, height: 900 });
  await expect(addButton(page)).toBeVisible();
  await expect(addButton(page).locator("span")).toBeHidden();
});

test("팔레트 검색은 이름과 초성으로 종류를 좁히고 Enter로 첫 항목을 더하며 없는 검색어는 안내를 보인다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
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
  await expect(windowHeader(page, "체결")).toBeVisible();
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.filter((w) => w.kind === "trades").length).toBe(1);
});

test("팔레트에서 아래·좌우·위 화살표로 두 열 목록을 오가고 맨 위에서 입력란으로 돌아간다", async ({ page }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
  await expect(filterInput(page)).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "차트")).toBeFocused();

  await page.keyboard.press("ArrowRight");
  await expect(kindItem(page, "지표")).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "지수 당일")).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(kindItem(page, "호가주문")).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(kindItem(page, "10호가")).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(kindItem(page, "유사 패턴")).toBeFocused();

  await page.keyboard.press("ArrowRight");
  await expect(kindItem(page, "지수 당일")).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(kindItem(page, "유사 패턴")).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(kindItem(page, "차트")).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(filterInput(page)).toBeFocused();
});

test("Shift를 누른 채 클릭하거나 Enter를 누르면 팔레트를 열어 두고 여러 창을 이어 더한다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addButton(page).click();
  await kindItem(page, "체결").click({ modifiers: ["Shift"] });

  await expect(palette(page)).toBeVisible();
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.filter((w) => w.kind === "trades").length).toBe(1);
  await expect(kindItem(page, "체결")).not.toContainText("열림");

  await filterInput(page).fill("ㅊㄱ");
  await page.keyboard.press("Shift+Enter");
  await expect(palette(page)).toBeVisible();
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.filter((w) => w.kind === "trades").length).toBe(2);

  await kindItem(page, "체결").click();
  await expect(palette(page)).toBeHidden();
  await pollSaved(() => scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.filter((w) => w.kind === "trades").length).toBe(3);
});

test("낮은 화면에서도 팔레트가 상단 막대를 덮지 않고 연동 표시·차트 8개 한도 사유가 겹침 없이 보인다", async ({ page, scenario }) => {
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
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-density", "normal");
  });

  await addButton(page).click();
  const menu = palette(page);
  await expect(menu).toBeVisible();

  const barBox = (await topbar(page).boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 1);

  const tradesRow = kindItem(page, "체결");
  const labelBox = (await tradesRow.locator("[data-menu-label]").boundingBox())!;
  const linkBox = (await tradesRow.locator(".window-palette-link").boundingBox())!;
  expect(linkBox.x).toBeGreaterThanOrEqual(labelBox.x + labelBox.width);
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
  await addButton(page).click();
  await expect(menu).toBeVisible();
  const compactBarBox = (await topbar(page).boundingBox())!;
  const compactMenuBox = (await menu.boundingBox())!;
  expect(compactMenuBox.y).toBeGreaterThanOrEqual(compactBarBox.y + compactBarBox.height - 1);
});
