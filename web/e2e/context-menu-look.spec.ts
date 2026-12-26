import type { Page } from "@playwright/test";
import { cell, expect, openChart, reloadChart, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const LOOK_LABEL = { current: "현재", invert: "반전", magnify: "돋보기" } as const;
type Look = keyof typeof LOOK_LABEL;

const chartMenu = (page: Page) => page.getByRole("menu", { name: "드로잉 메뉴", exact: true });
const pickedRow = (page: Page) => chartMenu(page).locator("[data-row-on]");

async function openChartMenu(page: Page) {
  const box = (await cell(page).boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.45, { button: "right" });
  await expect(chartMenu(page)).toBeVisible();
}

async function chooseLook(page: Page, look: Look) {
  await page.keyboard.press("Alt+Comma");
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await settings.getByRole("tab", { name: /^화면/ }).click();
  const choice = settings.getByRole("radiogroup", { name: "우클릭 메뉴" }).getByRole("radio", { name: LOOK_LABEL[look] });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
}

test("반전은 밝은 면이 가리킨 줄과 방향키로 고른 줄에 놓인다", async ({ page }) => {
  await openChart(page, "/chart?symbol=005930");
  await chooseLook(page, "invert");
  await openChartMenu(page);
  await expect(chartMenu(page)).toHaveAttribute("data-context-look", "invert");
  const rows = chartMenu(page).getByRole("menuitem");
  await rows.nth(1).hover();
  await expect(pickedRow(page)).toContainText("관심종목에 넣기");
  const plate = chartMenu(page).locator("[data-row-plate]");
  const topGap = async () => Math.abs((await plate.boundingBox())!.y - (await pickedRow(page).boundingBox())!.y);
  await expect.poll(topGap).toBeLessThan(1);
  await page.keyboard.press("ArrowDown");
  await expect(pickedRow(page)).toHaveCount(1);
  await expect(pickedRow(page)).toBeFocused();
  await expect.poll(topGap).toBeLessThan(1);
});

test("처음에는 돋보기이고 시스템 설정에서 고른 모양은 바로 바뀌고 새로고침 뒤에도 남는다", async ({ page }) => {
  await openChart(page, "/chart?symbol=005930");
  await openChartMenu(page);
  await expect(chartMenu(page)).toHaveAttribute("data-context-look", "magnify");
  const row = chartMenu(page).getByRole("menuitem").nth(1);
  const before = (await row.boundingBox())!;
  await row.hover();
  await expect.poll(() => row.locator("[data-menu-body]").evaluate((node) => new DOMMatrix(getComputedStyle(node).transform).a)).toBeCloseTo(1.25, 2);
  expect(await row.boundingBox()).toEqual(before);
  await page.keyboard.press("Escape");

  await chooseLook(page, "current");
  await reloadChart(page);
  await openChartMenu(page);
  await expect(chartMenu(page)).not.toHaveAttribute("data-context-look");
  await expect(chartMenu(page).locator("[data-menu-icon]")).toHaveCount(0);
});

const putRow = (page: Page) => chartMenu(page).getByRole("menuitem", { name: /관심종목에 넣기/ });
const sideList = (page: Page) => page.getByRole("menu", { name: /관심종목에 넣기$/ });

test("관심종목에 넣기를 가리키면 옆에 목록이 나오고, 다른 줄로 옮기면 닫히며, 바깥을 누르면 함께 닫힌다", async ({ page }) => {
  await openChart(page, "/chart?symbol=005930");
  await openChartMenu(page);
  await putRow(page).hover();
  await expect(sideList(page)).toBeVisible();
  const menuBox = (await chartMenu(page).boundingBox())!;
  const listBox = (await sideList(page).boundingBox())!;
  expect(listBox.x).toBeGreaterThan(menuBox.x + menuBox.width);
  expect(listBox.x - menuBox.x - menuBox.width).toBeLessThan(8);
  const rowBox = (await putRow(page).boundingBox())!;
  const firstBox = (await sideList(page).getByRole("menuitemcheckbox").first().boundingBox())!;
  expect(Math.abs(firstBox.y + firstBox.height / 2 - rowBox.y - rowBox.height / 2)).toBeLessThan(2);

  await sideList(page).getByRole("menuitemcheckbox").first().hover();
  await expect(putRow(page)).toHaveAttribute("data-row-on");
  await sideList(page).getByRole("menuitemcheckbox").first().click();
  await expect(sideList(page)).toBeVisible();
  await expect(chartMenu(page)).toBeVisible();

  await chartMenu(page).getByRole("menuitem", { name: /차트 이미지 복사/ }).hover();
  await expect(sideList(page)).toHaveCount(0);
  await expect(chartMenu(page)).toBeVisible();
  await putRow(page).hover();
  await expect(sideList(page)).toBeVisible();
  await page.mouse.click(menuBox.x - 60, menuBox.y - 30);
  await expect(sideList(page)).toHaveCount(0);
  await expect(chartMenu(page)).toHaveCount(0);
});

test("옆 목록은 방향키로 드나든다", async ({ page }) => {
  await openChart(page, "/chart?symbol=005930");
  await openChartMenu(page);
  await putRow(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(sideList(page).getByRole("menuitemcheckbox").first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(sideList(page)).toHaveCount(0);
  await expect(putRow(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(chartMenu(page)).toHaveCount(0);
});
