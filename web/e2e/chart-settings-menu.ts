import type { Locator, Page } from "@playwright/test";
import { expect } from "./harness";

export const settingsPanel = (page: Page) => page.getByRole("dialog", { name: "차트 설정 패널", exact: true });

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

export async function openChartSettings(page: Page) {
  const panel = settingsPanel(page);
  if (!(await panel.isVisible())) {
    const button = await openChartSettingsButton(page);
    await button.click();
    await expect(panel).toBeVisible();
  }
  await panel.getByRole("tab", { name: "차트 설정", exact: true }).click();
  await expect(panel.getByRole("region", { name: "차트 설정", exact: true })).toBeVisible();
  return panel;
}

export async function closeChartSettings(page: Page) {
  const panel = settingsPanel(page);
  if (await panel.isVisible()) await panel.getByRole("tab", { name: "차트 설정", exact: true }).press("Escape");
  await expect(panel).toBeHidden();
}

export type BarCountName = "보이는 봉" | "오른쪽 여백";

export const barCountButton = (page: Page, name: BarCountName): Locator => settingsPanel(page).getByRole("button", { name: new RegExp(`^${name} `) });

export async function pickBarCount(page: Page, name: BarCountName, choice: string) {
  await barCountButton(page, name).click();
  await page.getByRole("dialog", { name, exact: true }).getByRole("radio", { name: choice, exact: true }).click();
  await expect(barCountButton(page, name)).toHaveAccessibleName(`${name} ${choice}`);
}

export async function typeBarCount(page: Page, name: BarCountName, text: string) {
  await barCountButton(page, name).click();
  const input = page.getByRole("dialog", { name, exact: true }).getByRole("spinbutton");
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toBeHidden();
}
