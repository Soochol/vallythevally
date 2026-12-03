import type { Page } from "@playwright/test";
import { expect } from "./harness";

export type SettingsMenu = "봉 · 선" | "축 · 눈금" | "시간" | "봉·선" | "축·눈금";

const MENU_ALIAS: Record<SettingsMenu, "봉 · 선" | "축 · 눈금" | "시간"> = {
  "봉 · 선": "봉 · 선",
  "축 · 눈금": "축 · 눈금",
  "시간": "시간",
  "봉·선": "봉 · 선",
  "축·눈금": "축 · 눈금",
};

export const settingsPanel = (page: Page) => page.getByRole("complementary", { name: "차트 설정 패널", exact: true });

export async function openChartSettingsButton(page: Page) {
  const activeToggle = page.locator("[data-active-cell] [data-chart-panel-toggle]").first();
  if (await activeToggle.isVisible()) return activeToggle;
  const activeMore = page.locator("[data-active-cell] [data-testid='chart-head-more']").first();
  if (await activeMore.isVisible()) {
    await activeMore.click();
    return page.getByTestId("chart-head-tools").getByRole("button", { name: "차트 설정 패널", exact: true });
  }
  return page.locator("[data-chart-panel-toggle]").first();
}

export async function chooseSettingsMenu(page: Page, menu: SettingsMenu) {
  const target = MENU_ALIAS[menu];
  const panel = settingsPanel(page);
  await panel.getByRole("tab", { name: target, exact: true }).click();
  await expect(panel.getByRole("region", { name: target, exact: true })).toBeVisible();
}

export async function openChartSettings(page: Page, menu: SettingsMenu = "봉 · 선") {
  const panel = settingsPanel(page);
  if (!(await panel.isVisible())) {
    const button = await openChartSettingsButton(page);
    await button.click();
    await expect(panel).toBeVisible();
  }
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await chooseSettingsMenu(page, menu);
  return panel;
}

export async function closeChartSettings(page: Page) {
  const panel = settingsPanel(page);
  if (await panel.isVisible()) {
    await panel.getByRole("button", { name: "패널 닫기", exact: true }).click();
  }
  await expect(panel).toBeHidden();
}
