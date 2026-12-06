import type { Locator, Page } from "@playwright/test";
import type { LayoutWindow } from "../src/api/generated/LayoutWindow";
import { parsePlacement } from "../src/layout/placement";
import { cell, chartOf, DEFAULT_LAYOUT_ID, expect, type Scenario, test, pollSaved } from "./harness";

test.use({ clockStart: "20261109100000", actionTimeout: 10_000 });

const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [], visibleBars: 40 };
const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const chip = (page: Page) => topbar(page).getByRole("button", { name: /^열린 창 \d+/ });
const menu = (page: Page) => page.getByRole("dialog", { name: "열린 창", exact: true });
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

async function dragHeadTo(page: Page, source: Locator, to: { x: number; y: number }) {
  const rect = await box(source);
  await page.mouse.move(rect.x + Math.min(60, rect.width / 2), rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

async function zIndexOf(page: Page, id: string) {
  return Number(await frame(page, id).evaluate((element) => getComputedStyle(element).zIndex));
}

test("겹쳐 가려진 창을 열린 창 목록에서 눌러 맨 위로 올리고 새로고침 뒤에도 순서를 지킨다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  await expect(chartOf(cell(page, 3))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  await expect(chip(page)).toHaveAccessibleName("열린 창 3");
  await expect(topbar(page).getByRole("button", { name: /^겹침 \d+/ })).toHaveCount(0);

  const target = await box(frame(page, "cell-0"));
  await dragHeadTo(page, head(page, "cell-1"), { x: target.x + 80, y: target.y + 20 });
  await dragHeadTo(page, head(page, "cell-2"), { x: target.x + 80, y: target.y + 20 });
  await expect(chip(page)).toHaveAccessibleName(/가려진 창 \d+/);

  await chip(page).click();
  await expect(menu(page)).toBeVisible();
  await menu(page).getByRole("button", { name: "차트 1", exact: true }).click();
  await expect(menu(page)).toBeHidden();
  await expect(frame(page, "cell-0")).toHaveAttribute("data-front", "");
  expect(await zIndexOf(page, "cell-0")).toBeGreaterThan(await zIndexOf(page, "cell-1"));
  expect(await zIndexOf(page, "cell-0")).toBeGreaterThan(await zIndexOf(page, "cell-2"));
  await pollSaved(() => parsePlacement(scenario.documents.layout(DEFAULT_LAYOUT_ID).placement)?.canvas?.order.at(-1)).toBe("cell-0");

  await page.reload();
  await expect(frame(page, "cell-0")).toHaveAttribute("data-front", "");
});

test("가지런히 놓기와 핀·닫기 단추가 목록 안에서 동작한다", async ({ page, scenario }) => {
  seed(scenario);
  await page.goto("/");
  await expect(cell(page, 3)).toHaveAttribute("aria-busy", "false");
  const target = await box(frame(page, "cell-0"));
  await dragHeadTo(page, head(page, "cell-1"), { x: target.x + 80, y: target.y + 20 });

  await chip(page).click();
  const tidy = menu(page).getByRole("button", { name: /^가지런히 놓기/ });
  await expect(tidy).toContainText("겹침");
  const row1 = menu(page).locator("[data-window-row=cell-1]");
  const tagBeforeHover = await box(row1.locator(".ow-tag"));
  await row1.hover();
  const tagAfterHover = await box(row1.locator(".ow-tag"));
  expect(Math.abs(tagAfterHover.x - tagBeforeHover.x)).toBeLessThan(1);
  await menu(page).getByRole("button", { name: "차트 2 항상 위" }).click();
  await expect(frame(page, "cell-1")).toHaveAttribute("data-always-on-top", "");
  await tidy.click();
  await expect(menu(page)).toBeHidden();
  await chip(page).click();
  await expect(menu(page).getByRole("button", { name: /^가지런히 놓기/ })).not.toContainText("겹침");

  await menu(page).locator("[data-window-row=cell-2]").hover();
  await menu(page).getByRole("button", { name: "차트 3 닫기" }).click();
  await expect(chip(page)).toHaveAccessibleName(/^열린 창 2/);
});

for (const width of [1440, 1280, 1024]) {
  test(`${width}px 폭에서 열린 창 칩이 상단 바를 넘치게 하지 않는다`, async ({ page, scenario }) => {
    seed(scenario);
    await page.setViewportSize({ width, height: 768 });
    await page.goto("/");
    await expect(chip(page)).toBeVisible();
    const bar = await box(topbar(page));
    const chipBox = await box(chip(page));
    expect(chipBox.x + chipBox.width).toBeLessThanOrEqual(bar.x + bar.width + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await chip(page).click();
    const popover = await box(menu(page));
    expect(popover.x).toBeGreaterThanOrEqual(0);
    expect(popover.x + popover.width).toBeLessThanOrEqual(width);
  });
}
