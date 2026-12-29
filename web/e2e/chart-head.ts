import type { Locator, Page } from "@playwright/test";
import { chartFrame, expect } from "./harness";

export const chartHead = (page: Page, n = 1): Locator => chartFrame(page, n).locator("[data-legend-head]");

export const chartPriceRow = (page: Page, n = 1): Locator => chartHead(page, n).locator("[data-price-row]");

export const chartSymbol = (page: Page, n = 1): Locator => chartHead(page, n).getByRole("heading");

export async function expectLegendContentArrived(page: Page): Promise<void> {
  await expect(chartHead(page).getByTestId("move-reason-badge")).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}
