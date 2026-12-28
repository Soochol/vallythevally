import type { Locator, Page } from "@playwright/test";
import { expect, expectMenuOpened } from "./harness";

export const addDialog = (page: Page): Locator => page.getByRole("dialog", { name: /^(지표와 차트 설정|지표 더하기)$/ });
export const addInput = (page: Page): Locator => addDialog(page).getByRole("combobox", { name: "지표·비교 찾기" });
export const kindOption = (page: Page, label: string): Locator => addDialog(page).getByRole("option", { name: label, exact: true });

export async function openAdd(page: Page): Promise<Locator> {
  if (!(await addDialog(page).isVisible())) {
    const phoneIndicators = page.getByRole("button", { name: "지표", exact: true });
    if (await phoneIndicators.isVisible()) {
      await phoneIndicators.click();
    } else {
      await page.evaluate(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && (active.matches("input, textarea, select") || active.isContentEditable)) active.blur();
      });
      await page.keyboard.press("i");
    }
  }
  await expect(addDialog(page)).toBeVisible();
  await expectMenuOpened(addDialog(page));
  return addDialog(page);
}

export async function closeAdd(page: Page): Promise<void> {
  await addInput(page).press("Escape");
  await expect(addDialog(page)).toBeHidden();
}

export async function switchOn(page: Page, label: string): Promise<void> {
  await openAdd(page);
  await addInput(page).fill(label);
  await kindOption(page, label).click();
  await expectOnChart(page, label);
}

export async function expectOnChart(page: Page, label: string): Promise<void> {
  if (await rightPanel(page).isVisible()) await expect(kindOption(page, label)).toContainText("차트에");
  else await expect(kindOption(page, label)).toHaveAttribute("aria-selected", "true");
}

export async function addTyped(page: Page, query: string): Promise<void> {
  await openAdd(page);
  await addInput(page).fill(query);
  await addInput(page).press("Enter");
  await expect(addInput(page)).toHaveValue("");
}

export async function openCompare(page: Page): Promise<Locator> {
  const dialog = await openAdd(page);
  await dialog.getByRole("button", { name: "종목 비교", exact: true }).click();
  await expect(dialog.getByRole("listbox", { name: "비교 종목" })).toBeVisible();
  return dialog;
}

export const indicatorBubble = (page: Page, name: string | RegExp): Locator => page.getByRole("dialog", { name });
export const rightPanel = (page: Page): Locator => page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });
export const legendCard = (page: Page): Locator => page.locator("[data-legend-pop]");
export const detailRegion = (page: Page, name: string | RegExp): Locator => legendCard(page).filter({ has: page.getByRole("region", { name }) });

export const kindRow = (page: Page, label: string): Locator => rightPanel(page).getByRole("option", { name: label, exact: true });

export async function closeGear(page: Page): Promise<void> {
  if (await legendCard(page).isVisible()) await page.keyboard.press("Escape");
  await expect(legendCard(page)).toBeHidden();
  if (await rightPanel(page).isVisible()) await page.keyboard.press("Escape");
  await expect(rightPanel(page)).toBeHidden();
}

export async function openGear(page: Page): Promise<Locator> {
  if (await legendCard(page).isVisible()) await page.keyboard.press("Escape");
  if (!(await rightPanel(page).isVisible())) await page.locator("[data-chart-panel-toggle]").first().click();
  await expect(rightPanel(page)).toBeVisible();
  const indicators = rightPanel(page).getByRole("tab", { name: /^지표/ });
  if ((await indicators.getAttribute("aria-selected")) !== "true") await indicators.click();
  return rightPanel(page);
}

export async function openGearDetail(page: Page, label: string): Promise<Locator> {
  await closeGear(page);
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.getByRole("button", { name: new RegExp(`^${escaped}( .*)? 설정 열기$`) }).first().click();
  const detail = detailRegion(page, /설정$/);
  await expect(detail).toBeVisible();
  return detail;
}

export async function openSettingsFromLegend(page: Page, trigger: string | Locator): Promise<Locator> {
  const name = typeof trigger === "string" ? page.locator(`[data-indicator-row="${trigger}"] [data-indicator-edit]`) : trigger;
  if (await legendCard(page).isVisible()) await page.keyboard.press("Escape");
  await expect(legendCard(page)).toBeHidden();
  await name.click();
  const detail = detailRegion(page, /설정$/);
  await expect(detail).toBeVisible();
  return detail;
}

export async function openPanelPlace(page: Page, label: string): Promise<Locator> {
  await openGearDetail(page, label);
  const detail = detailRegion(page, /설정$/);
  await expect(detail).toBeVisible();
  const toggle = detail.getByRole("button", { name: /자세히/ });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return detail;
}
