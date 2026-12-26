import { undoLatestToast } from "./fixtures/toasts";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { openChartSettings, settingsPanel } from "./chart-settings-menu";
import { cell, chartPeriods, expect, pollSaved, reloadChart, test } from "./harness";
import { expandDock } from "./drawing-probe";

test("공통 메뉴는 잘리지 않고 선택·키보드·포커스와 마지막 분봉 복원을 지원한다", async ({ scenario, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?screen=stock&code=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const minuteChip = page.getByRole("navigation", { name: "봉 주기" }).locator('[data-period-chip="minute"]');
  await minuteChip.click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 5분$/);
  const opener = page.getByTestId("phone-chart-more-periods");
  const menu = page.getByRole("menu", { name: "다른 주기", exact: true });
  for (const name of ["1분", "3분", "30분"]) {
    await opener.click();
    await expect(menu.locator(":scope")).toBeVisible();
    await expect(menu.getByRole("menuitemradio")).toHaveCount(11);
    for (const item of await menu.getByRole("menuitemradio").all()) {
      const bounds = await item.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.y).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
    }
    await menu.getByRole("menuitemradio", { name, exact: true }).click();
    await expect(cell(page)).toHaveAttribute("aria-label", new RegExp(` ${name}$`));
  }
  await opener.click(); await page.keyboard.press("Home"); await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem")).toBeFocused();
  await page.keyboard.press("Home"); await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "3분" })).toBeFocused();
  await page.keyboard.press("Enter"); await expect(menu).toBeHidden();
  await expect(cell(page)).toHaveAttribute("aria-label", / 3분$/);
  await opener.click(); await page.keyboard.press("Escape"); await expect(opener).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const periods = chartPeriods(page);
  const minutes = periods.getByRole("button", { name: "분봉", exact: true });
  await minutes.click();
  await expect(minutes).toHaveAttribute("aria-pressed", "true");
  await minutes.click();
  await page.getByRole("menuitemradio", { name: "10분", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", /10분/);
  await minutes.click(); await page.keyboard.press("Digit6");
  await expect(cell(page)).toHaveAttribute("aria-label", /30분/);
  await minutes.click(); await page.keyboard.press("Digit3");
  await expect(cell(page)).toHaveAttribute("aria-label", /5분/);
  await periods.getByRole("button", { name: "일", exact: true }).click();
  await expect(cell(page)).toHaveAttribute("aria-label", / 일$/);
  await pollSaved(async () => scenario.documents.uiState().lastMinute).toBe("5m");
  await page.reload();
  await expect(minutes).toHaveText("5분");
  await expect(minutes).toHaveAttribute("aria-pressed", "false");
  await minutes.click();
  await expect(minutes).toHaveText("5분");
  await expect(cell(page)).toHaveAttribute("aria-label", /5분/);
  await expandDock(page);
  const magnet = page.getByRole("button", { name: "자석", exact: true });
  await magnet.click({ button: "right" });
  await page.getByRole("menuitemradio", { name: "강", exact: true }).click();
  await expect(magnet).toBeFocused();
  await pollSaved(async () => scenario.documents.uiPrefs().drawing.magnetStrength).toBe("strong");
  await reloadChart(page); await expandDock(page); await magnet.click({ button: "right" });
  await expect(page.getByRole("menuitemradio", { name: "강", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape"); await expect(magnet).toBeFocused();
  await magnet.hover(); await page.mouse.down();
  await expect(page.getByRole("menu", { name: "자석 세기", exact: true })).toBeVisible();
  await page.mouse.up(); await page.keyboard.press("Escape");
  await expect(page.locator("select")).toHaveCount(0);
  await cell(page).focus();
  await page.keyboard.press("i");
  const dialog = page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cell(page)).toBeFocused();
});

test("공통 범례 SVG와 화면 크기별 메뉴·페이지 경계를 확인한다", async ({ page }) => {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await cell(page).focus();
  await page.keyboard.press("i");
  const dialog = page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });
  await dialog.getByRole("option", { name: "볼린저 밴드", exact: true }).click();
  await page.keyboard.press("Escape");
  const row = page.locator("[data-indicator-row]").filter({ hasText: "볼린저 밴드" }).first();
  await row.locator("[data-indicator-edit]").hover();
  for (const name of ["숨기기", "지우기"]) {
    const button = row.getByRole("button", { name: new RegExp(`${name}$`) });
    await expect(button.locator("svg")).toHaveCount(1);
    await expect(button).toHaveAttribute("title", name);
  }
  const directory = path.resolve("../target/ux-screens");
  await mkdir(directory, { recursive: true });
  for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    if (size.width > 768) {
      await openChartSettings(page);
      await expect(settingsPanel(page)).toBeVisible();
    }
    await expect.poll(() => page.evaluate(() => ({ width: document.documentElement.scrollWidth - innerWidth, height: document.documentElement.scrollHeight - innerHeight }))).toEqual({ width: 0, height: 0 });
    const panels = page.locator("[popover]:popover-open");
    for (const panel of await panels.all()) {
      const box = await panel.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width); expect(box!.y + box!.height).toBeLessThanOrEqual(size.height);
    }
    if (size.width > 768) {
      const box = await settingsPanel(page).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(size.width); expect(box!.y + box!.height).toBeLessThanOrEqual(size.height);
    }
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: path.join(directory, `shared-${size.width}x${size.height}.png`) });
    await page.keyboard.press("Escape");
  }
});

test("되돌릴 수 있는 드로잉 삭제는 공통 알림에서 복원한다", async ({ page, scenario }) => {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const bounds = await cell(page).boundingBox();
  expect(bounds).not.toBeNull();
  await cell(page).focus(); await page.keyboard.press("H");
  await page.mouse.click(bounds!.x + bounds!.width * 0.7, bounds!.y + bounds!.height * 0.3);
  const drawings = async () => scenario.documents.drawings("005930") as { id: string }[];
  await pollSaved(async () => (await drawings()).length).toBe(1);
  const original = (await drawings())[0]!.id;
  await page.mouse.click(bounds!.x + bounds!.width * 0.2, bounds!.y + bounds!.height * 0.8, { button: "right" });
  await page.getByRole("menu", { name: "드로잉 메뉴", exact: true }).getByRole("menuitem", { name: "일봉 드로잉 모두 지우기…", exact: true }).click();
  await pollSaved(async () => (await drawings()).length).toBe(0);
  const toast = page.getByRole("status").filter({ hasText: "드로잉 1개를 지웠습니다" });
  await expect(toast).toBeVisible();
  await undoLatestToast(page);
  await pollSaved(async () => (await drawings()).map((d) => d.id)).toEqual([original]);
});
