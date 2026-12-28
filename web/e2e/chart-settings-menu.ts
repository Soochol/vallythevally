import type { Locator, Page } from "@playwright/test";
import { expect, expectMenuOpened } from "./harness";

export const settingsPanel = (page: Page) => page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });

export async function openChartSettingsButton(page: Page) {
  const activeToggle = page.locator("[data-active-cell] [data-chart-panel-toggle]").first();
  if (await activeToggle.isVisible()) return activeToggle;
  const activeMore = page.locator("[data-active-cell] [data-testid='chart-head-more']").first();
  if (await activeMore.isVisible()) {
    await activeMore.click();
    return page.getByTestId("chart-head-tools").getByRole("button", { name: "지표·설정", exact: true });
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
  await expectMenuOpened(panel);
  return panel;
}

export async function closeChartSettings(page: Page) {
  const panel = settingsPanel(page);
  if (await panel.isVisible()) await panel.getByRole("tab", { name: "차트 설정", exact: true }).press("Escape");
  await expect(panel).toBeHidden();
}

export type BarCountName = "보이는 봉" | "오른쪽 여백";

const barCountRow = (page: Page, name: BarCountName): Locator => settingsPanel(page).getByRole("group", { name, exact: true });

export const expectBarCount = (page: Page, name: BarCountName, choice: string) =>
  expect(barCountRow(page, name).getByRole("button", { pressed: true })).toHaveAccessibleName(new RegExp(`^(직접 )?${choice}$`));

export async function pickBarCount(page: Page, name: BarCountName, choice: string) {
  await barCountRow(page, name).getByRole("button", { name: choice, exact: true }).click();
  await expectBarCount(page, name, choice);
}

export async function openBarCountInput(page: Page, name: BarCountName): Promise<Locator> {
  await barCountRow(page, name).getByRole("button").last().click();
  return barCountRow(page, name).getByRole("textbox");
}

export async function typeBarCount(page: Page, name: BarCountName, text: string) {
  const input = await openBarCountInput(page, name);
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toBeHidden();
}

export const expectChartSettingsChanged = (page: Page, changed: boolean) =>
  expect(settingsPanel(page).getByText(/^바꾼 것 \d+$/)).toHaveCount(changed ? 1 : 0);
